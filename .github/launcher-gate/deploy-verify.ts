import { readFileSync } from 'node:fs';
import { Api, loadPolicy } from './github.ts';
import { postOnce } from './incident.ts';
import type { Policy } from './types.ts';

export type Served = { sha: string; env: string; deploymentId: string; labEnv: string; healthy: boolean; why?: string };
type Get = (u: string) => Promise<{ status: number; text: string }>;
type J = Record<string, any>;
type Event = { action: string; sender: { login: string; id: number }; client_payload: { url?: string; target?: string; environment?: string } };

export const fetchText: Get = async (u) => {
  const res = await fetch(u, { signal: AbortSignal.timeout(10_000) });
  return { status: res.status, text: await res.text() };
};

// Everything here comes from the deployment itself: any failure to read it is an error, never a pass.
export async function readDeployment(url: string, get: Get): Promise<Served | { error: string }> {
  try {
    const v = await get(`${url}/api/version`);
    if (v.status !== 200) return { error: `version: HTTP ${v.status}` };
    const j = JSON.parse(v.text) as J;
    for (const k of ['sha', 'env', 'deploymentId', 'labEnv']) if (typeof j?.[k] !== 'string' || !j[k]) return { error: `version: missing ${k}` };
    const h = await get(`${url}/api/health`);
    let ok = false;
    try { ok = h.status === 200 && JSON.parse(h.text)?.ok === true; } catch { /* not JSON: unhealthy */ }
    // The sha goes into API paths and the id into comment markers: both come from the deployment, so pin their shape.
    if (!/^[0-9a-f]{40}$/.test(j.sha)) return { error: 'version: sha is not 40 hex characters' };
    if (!/^[A-Za-z0-9_]+$/.test(j.deploymentId)) return { error: 'version: malformed deploymentId' };
    return { sha: j.sha, env: j.env, deploymentId: j.deploymentId, labEnv: j.labEnv, healthy: ok, ...(ok ? {} : { why: `health: HTTP ${h.status} ${h.text.slice(0, 200)}` }) };
  } catch (e) { return { error: `read ${url}: ${(e as Error).message}` }; }
}

const origin = (u: unknown) => { try { return new URL(String(u)).origin; } catch { return undefined; } };

export async function verifyEvent(o: { api: Api; fullName: string; policy: Policy; event: Event; get: Get; now: () => number }): Promise<string[]> {
  const { api, policy, event, get } = o;
  const { productionUrl, vercelSender } = policy;
  // Before T0 sets them (R2) no dispatch can be shown to come from Vercel, so every one, forged or not, is ignored.
  if (!productionUrl || !vercelSender) return ['ignored: productionUrl/vercelSender not set in policy, so the sender cannot be checked'];
  if (event.sender?.login !== vercelSender.login || event.sender?.id !== vercelSender.id) return [];
  const r = `/repos/${o.fullName}`;
  const log: string[] = [];
  const url = event.client_payload?.url?.replace(/\/$/, '');
  if (!url?.startsWith('https://')) return ['no usable url in payload'];

  const pullsOf = (sha: string) => api.all<J>(`${r}/commits/${sha}/pulls?per_page=100`);
  const mainSha = async () => (await api.get<J>(`${r}/branches/main`)).commit?.sha as string;
  const checkRuns = (sha: string) => api.all<J>(`${r}/commits/${sha}/check-runs?per_page=100`, 'check_runs');
  const green = async (sha: string, runs?: J[]) => {
    runs ??= await checkRuns(sha);
    // A job skipped by its `if` (base-tests on a push run) neither passes nor blocks; at least one run must have succeeded.
    return (name: string) => { const rs = runs.filter((c) => c.name === name && c.conclusion !== 'skipped'); return rs.length > 0 && rs.every((c) => c.conclusion === 'success'); };
  };
  const say = async (pr: number, key: string, text: string) => {
    log.push(await postOnce(api, o.fullName, policy, pr, key, text) ? `comment ${key} on #${pr}` : `skip duplicate ${key}`);
  };
  // R38: /api/* is code under review, so its sha and env count only if Vercel itself recorded a GitHub Deployment of that
  // sha, in that environment, whose latest status is success at the origin read.
  const vercelDeployed = async (sha: string, env: 'production' | 'preview', at: string) => {
    for (const d of await api.all<J>(`${r}/deployments?sha=${sha}&per_page=100`)) {
      if (d.creator?.login !== vercelSender.login || d.creator?.id !== vercelSender.id || !String(d.environment).toLowerCase().startsWith(env)) continue;
      const st = (await api.get<J[]>(`${r}/deployments/${d.id}/statuses?per_page=1`))[0];
      if (st?.state === 'success' && origin(st.environment_url || st.target_url) === origin(at)) return true;
    }
    return false;
  };
  // The payload hint only routes, and production paths need it on top of the binding. Field name unconfirmed, so both are read.
  const hint = event.client_payload?.target ?? event.client_payload?.environment;
  const prodDeployed = async (sha: string) => hint === 'production' && await vercelDeployed(sha, 'production', url);
  const NO_PROD = 'cannot confirm production deployment';
  // §6.1 done late, for a head whose Preview finished before its PR opened (a completion PR): the URL comes from Vercel's own
  // GitHub Deployment of that sha, never from a payload. undefined = healthy.
  const previewProblem = async (sha: string) => {
    for (const d of await api.all<J>(`${r}/deployments?sha=${sha}&per_page=100`)) {
      if (d.creator?.login !== vercelSender.login || d.creator?.id !== vercelSender.id || !String(d.environment).toLowerCase().startsWith('preview')) continue;
      const st = (await api.get<J[]>(`${r}/deployments/${d.id}/statuses?per_page=1`))[0];
      const at = st?.state === 'success' ? origin(st.environment_url || st.target_url) : undefined;
      if (!at?.startsWith('https://')) continue;
      const p = await readDeployment(at, get);
      if ('error' in p) return p.error;
      if (p.sha !== sha) return `${at} serves ${p.sha}`;
      if (p.labEnv !== 'preview') return `LAB_ENV is ${p.labEnv}, not preview`;
      return p.healthy ? undefined : p.why ?? 'unhealthy';
    }
    return 'no Vercel Preview of it';
  };

  const served = await readDeployment(url, get);
  const failed = event.action === 'vercel.deployment.error' || event.action === 'vercel.deployment.failed';
  const reportPreview = async (sha: string, prs: J[], why: string[]) => {
    const ok = why.length === 0;
    await api.post(`${r}/check-runs`, { name: 'preview', head_sha: sha, status: 'completed', conclusion: ok ? 'success' : 'failure', output: { title: ok ? 'preview ok' : 'preview failed', summary: ok ? `${url} is healthy` : why.join('; ') } });
    log.push(`check preview ${ok ? 'success' : 'failure'} ${sha}`);
    // The gate never runs for a human PR into main.
    for (const p of prs.filter((p) => String(p.base?.ref).startsWith('integ/'))) {
      await api.post(`${r}/actions/workflows/gate.yml/dispatches`, { ref: 'main', inputs: { pr: String(p.number), head_sha: sha } });
      log.push(`dispatch gate #${p.number}`);
    }
    return log;
  };
  const openHeads = async (sha: string) => (await pullsOf(sha)).filter((p) => p.state === 'open' && p.head?.sha === sha);
  // V6: a failed build serves nothing, so the sha comes from Vercel's own GitHub Deployment at the event's origin.
  // ponytail: only the 30 newest deployments are searched; page further if failures arrive later than that.
  const failedPreviewSha = async () => {
    for (const d of await api.get<J[]>(`${r}/deployments?per_page=30`)) {
      if (d.creator?.login !== vercelSender.login || d.creator?.id !== vercelSender.id || !String(d.environment).toLowerCase().startsWith('preview')) continue;
      const st = (await api.get<J[]>(`${r}/deployments/${d.id}/statuses?per_page=1`))[0];
      if ((st?.state === 'failure' || st?.state === 'error') && origin(st.environment_url || st.target_url) === origin(url) && /^[0-9a-f]{40}$/.test(d.sha)) return d.sha as string;
    }
    return undefined;
  };

  if (event.action === 'vercel.deployment.promoted') {
    if ('error' in served) return [`error: ${served.error}`];
    const prod = await readDeployment(productionUrl, get);
    if ('error' in prod) return [`error: ${prod.error}`];
    const main = await mainSha();
    const pr = (await pullsOf(main)).find((p) => p.merge_commit_sha === main);
    if (!pr) return ['no merged PR for main HEAD; nothing posted'];
    if (prod.sha !== main) { await say(pr.number, `prod-mismatch:${prod.sha}:${main}`, `P1: production serves ${prod.sha}, main is ${main}.`); return log; }
    const why = [prod.sha !== served.sha && `production serves ${prod.sha}, the promoted deployment is ${served.sha}`, prod.env !== 'production' && `environment is ${prod.env}`, !prod.healthy && (prod.why ?? 'unhealthy')].filter(Boolean);
    if (!why.length && !await prodDeployed(served.sha)) why.push(NO_PROD);
    if (!why.length) await say(pr.number, `release:${served.deploymentId}`, `release verified: production serves ${prod.sha} (deployment ${served.deploymentId}) and is healthy.`);
    else await say(pr.number, `release-unhealthy:${served.deploymentId}`, `P1: release not verified for deployment ${served.deploymentId}: ${why.join('; ')}.`);
    return log;
  }

  if (failed && 'error' in served) {
    const sha = await failedPreviewSha();
    if (sha) {
      const prs = await openHeads(sha);
      if (!prs.length) return [`${sha} is not an open PR head; no check posted`];
      return reportPreview(sha, prs, [`Vercel build failed (${event.action}); ${url} serves nothing`]);
    }
  }
  // The payload is untrusted, so a failed production deployment is told apart only by not being a readable preview.
  if (failed && 'error' in served && hint === 'preview') return [`preview deployment error, sha unreadable: ${served.error}; nothing posted`];
  if (failed && ('error' in served || served.env === 'production')) {
    const main = await mainSha();
    const pr = (await pullsOf(main)).find((p) => p.merge_commit_sha === main);
    if (!pr) return [`deployment error; no merged PR for main HEAD ${main}; nothing posted`];
    await say(pr.number, `deploy-error:${main}`, `P1: production deployment failed for main ${main}; production unchanged. Check Vercel.`);
    return log;
  }
  if ('error' in served) return [`error: ${served.error}`];

  if (served.env === 'preview') {
    const prs = await openHeads(served.sha);
    if (!prs.length) return [`${served.sha} is not an open PR head; no check posted`];
    const why: string[] = [];
    if (!await vercelDeployed(served.sha, 'preview', url)) why.push(`cannot confirm Vercel deployment for ${served.sha}`);
    if (failed) why.push('deployment error');
    if (served.labEnv !== 'preview') why.push(`LAB_ENV is ${served.labEnv}, not preview`);
    if (!served.healthy) why.push(served.why ?? 'unhealthy');
    return reportPreview(served.sha, prs, why);
  }

  if (served.env === 'production' && event.action === 'vercel.deployment.success') {
    const main = await mainSha();
    const pr = (await pullsOf(served.sha)).find((p) => p.merge_commit_sha === served.sha && p.base?.ref === 'main');
    if (!pr) return [`${served.sha} is not the merge commit of a PR into main; nothing posted`];
    const why: string[] = [];
    if (!await prodDeployed(served.sha)) why.push(NO_PROD);
    if (served.sha !== main) why.push(`superseded: main is ${main}`);
    if (served.labEnv !== 'production') why.push(`LAB_ENV is ${served.labEnv}, not production`);
    if (!served.healthy) why.push(served.why ?? 'unhealthy');
    const onMerge = await green(served.sha);
    if (!onMerge('ci')) why.push('ci not green on the merge commit');
    const headRuns = await checkRuns(pr.head.sha);
    const onHead = await green(pr.head.sha, headRuns);
    for (const n of ['ci', 'base-tests']) if (!onHead(n)) why.push(`${n} not green on PR head ${pr.head.sha}`);
    if (headRuns.some((c) => c.name === 'preview')) { if (!onHead('preview')) why.push(`preview not green on PR head ${pr.head.sha}`); }
    else { const p = await previewProblem(pr.head.sha); if (p) why.push(`preview not green on PR head ${pr.head.sha}: ${p}`); }
    const prod = await readDeployment(productionUrl, get);
    if ('error' in prod) why.push(`cannot read production: ${prod.error}`);
    else if (prod.sha === served.sha) why.push('already live, not staged');
    await say(pr.number, `deploy:${served.deploymentId}`, why.length
      ? `do not promote: deployment ${served.deploymentId}, commit ${served.sha}: ${why.join('; ')}`
      : `safe to promote: deployment ${served.deploymentId}, commit ${served.sha}, preview URL ${url}`);
    // R4: the previous merge was never promoted, so its "safe to promote" is stale. Each staging covers its parent, so a chain is covered.
    if (!('error' in prod) && prod.sha !== served.sha) {
      const parent = (await api.get<J>(`${r}/commits/${served.sha}`)).parents?.[0]?.sha as string | undefined;
      const prev = parent && parent !== prod.sha ? (await pullsOf(parent)).find((p) => p.merge_commit_sha === parent && p.base?.ref === 'main') : undefined;
      if (prev) await say(prev.number, `superseded:${parent}`, `superseded: main is ${served.sha}; do not promote ${parent}.`);
    }
    return log;
  }
  return [`ignored ${event.action} for env ${served.env}`];
}

if (import.meta.main) {
  const { GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY, GATE_POLICY } = process.env;
  if (!GITHUB_EVENT_PATH || !GITHUB_TOKEN || !GITHUB_REPOSITORY || !GATE_POLICY) {
    console.error('deploy-verify: GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY and GATE_POLICY are required');
    process.exit(1);
  }
  try {
    const out = await verifyEvent({ api: new Api(GITHUB_TOKEN), fullName: GITHUB_REPOSITORY, policy: loadPolicy(GATE_POLICY), event: JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')), get: fetchText, now: Date.now });
    for (const l of out) console.log(`deploy-verify: ${l}`);
    if (out.some((l) => l.startsWith('error:'))) process.exit(1);
  } catch (e) { console.error(`deploy-verify: ${(e as Error).message}`); process.exit(1); }
}
