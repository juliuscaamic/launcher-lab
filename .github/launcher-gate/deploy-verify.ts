import { readFileSync } from 'node:fs';
import { Api, loadPolicy } from './github.ts';
import { noteAppRecovery, postIfChanged, postOnce } from './incident.ts';
import type { Policy } from './types.ts';

export type Served = { sha: string; env: string; deploymentId: string; appEnv: string; healthy: boolean; why?: string };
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
    for (const k of ['sha', 'env', 'deploymentId', 'appEnv']) if (typeof j?.[k] !== 'string' || !j[k]) return { error: `version: missing ${k}` };
    const h = await get(`${url}/api/health`);
    let ok = false;
    try { ok = h.status === 200 && JSON.parse(h.text)?.ok === true; } catch { /* not JSON: unhealthy */ }
    // The sha goes into API paths and the id into comment markers: both come from the deployment, so pin their shape.
    if (!/^[0-9a-f]{40}$/.test(j.sha)) return { error: 'version: sha is not 40 hex characters' };
    if (!/^[A-Za-z0-9_]+$/.test(j.deploymentId)) return { error: 'version: malformed deploymentId' };
    return { sha: j.sha, env: j.env, deploymentId: j.deploymentId, appEnv: j.appEnv, healthy: ok, ...(ok ? {} : { why: `health: HTTP ${h.status} ${h.text.slice(0, 200)}` }) };
  } catch (e) { return { error: `read ${url}: ${(e as Error).message}` }; }
}

// Marker families of a release's state on the PR into main; the watchdog posts a rollback in the same families.
export const RELEASE_STATES = ['release', 'release-unhealthy', 'prod-mismatch'];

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
  // A job skipped by its `if` (base-tests on a push run) neither passes nor blocks. 'running': a run has no conclusion yet.
  const state = (runs: J[], name: string): 'success' | 'running' | 'missing' | 'failed' => {
    const rs = runs.filter((c) => c.name === name && c.conclusion !== 'skipped');
    if (!rs.length) return 'missing';
    if (rs.some((c) => c.conclusion !== null && c.conclusion !== 'success')) return 'failed';
    return rs.some((c) => c.conclusion === null) ? 'running' : 'success';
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
      if (p.appEnv !== 'preview') return `APP_ENV is ${p.appEnv}, not preview`;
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
    // A release's state on its PR can recur (verified, rolled back, verified again): post whenever it changes.
    const sayState = async (key: string, text: string) => {
      log.push(await postIfChanged(api, o.fullName, policy, pr.number, RELEASE_STATES, key, text) ? `comment ${key} on #${pr.number}` : `skip duplicate ${key}`);
    };
    if (prod.sha !== main) { await sayState(`prod-mismatch:${prod.sha}:${main}`, `P1: production serves ${prod.sha}, main is ${main}.`); return log; }
    const why = [prod.sha !== served.sha && `production serves ${prod.sha}, the promoted deployment is ${served.sha}`, prod.env !== 'production' && `environment is ${prod.env}`, !prod.healthy && (prod.why ?? 'unhealthy')].filter(Boolean);
    if (!why.length && !await prodDeployed(served.sha)) why.push(NO_PROD);
    if (!why.length) {
      await sayState(`release:${served.deploymentId}`, `release verified: production serves ${prod.sha} (deployment ${served.deploymentId}) and is healthy.`);
      for (const i of await noteAppRecovery(api, o.fullName, policy, prod.sha)) log.push(`recovered #${i}`);
    } else await sayState(`release-unhealthy:${served.deploymentId}`, `P1: release not verified for deployment ${served.deploymentId}: ${why.join('; ')}.`);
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
    if (served.appEnv !== 'preview') why.push(`APP_ENV is ${served.appEnv}, not preview`);
    if (!served.healthy) why.push(served.why ?? 'unhealthy');
    return reportPreview(served.sha, prs, why);
  }

  if (served.env === 'production' && event.action === 'vercel.deployment.success') {
    const main = await mainSha();
    const pr = (await pullsOf(served.sha)).find((p) => p.merge_commit_sha === served.sha && p.base?.ref === 'main');
    if (!pr) return [`${served.sha} is not the merge commit of a PR into main; nothing posted`];
    const why: string[] = [];
    const wait: string[] = [];
    if (!await prodDeployed(served.sha)) why.push(NO_PROD);
    if (served.sha !== main) why.push(`superseded: main is ${main}`);
    if (served.appEnv !== 'production') why.push(`APP_ENV is ${served.appEnv}, not production`);
    if (!served.healthy) why.push(served.why ?? 'unhealthy');
    // The push run on main can finish after Vercel's build: missing or running there is pending, and the ci.yml completion re-checks it.
    const tip = policy.tipChecks;
    const checkStates = async () => {
      const [merge, head] = [await checkRuns(served.sha), await checkRuns(pr.head.sha)];
      return [...tip.map((n) => state(merge, n)), ...policy.requiredChecks.map((n) => state(head, n))];
    };
    const seen = await checkStates();
    for (const [i, n] of tip.entries()) {
      if (seen[i] === 'failed') why.push(`${n} not green on the merge commit`);
      else if (seen[i] !== 'success') wait.push(`${n} on the merge commit is still running`);
    }
    // On the head, a missing check never runs (the PR was merged before its CI): that blocks.
    for (const [i, n] of policy.requiredChecks.entries()) {
      const st = seen[tip.length + i];
      if (st === 'running') wait.push(`${n} still running on PR head ${pr.head.sha}`);
      else if (st === 'missing' && n === 'preview') { const p = await previewProblem(pr.head.sha); if (p) why.push(`preview not green on PR head ${pr.head.sha}: ${p}`); }
      else if (st !== 'success') why.push(`${n} not green on PR head ${pr.head.sha}`);
    }
    const prod = await readDeployment(productionUrl, get);
    if ('error' in prod) why.push(`cannot read production: ${prod.error}`);
    else if (prod.sha === served.sha) why.push('already live, not staged');
    const id = served.deploymentId;
    const [verdict, text] = why.length ? ['block', `do not promote: deployment ${id}, commit ${served.sha}: ${why.join('; ')}`]
      : wait.length ? ['pending', `verification pending: deployment ${id}, commit ${served.sha}: ${wait.join('; ')}`]
      : ['safe', `safe to promote: deployment ${id}, commit ${served.sha}, preview URL ${url}`];
    const key = `deploy:${id}:${verdict}`;
    // A check that finished while this run verified also started a ci completion run, which may already have posted the newer verdict.
    if (verdict === 'pending' && (await checkStates()).join() !== seen.join()) return [...log, `checks changed while verifying; skip ${key}, the ci completion run posts the verdict`];
    log.push(await postIfChanged(api, o.fullName, policy, pr.number, [`deploy:${id}`], key, text) ? `comment ${key} on #${pr.number}` : `skip duplicate ${key}`);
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

// When ci completes (workflow_run, from main): a PR head whose Preview finished before the PR opened gets its preview check,
// and main HEAD's staged verdict is evaluated again. The URL comes from Vercel's own GitHub Deployment, never from an event,
// and is then checked by verifyEvent exactly as a Vercel dispatch would be.
export async function ciCompleted(o: { api: Api; fullName: string; policy: Policy; event: J; get: Get; now: () => number }): Promise<string[]> {
  const { api, policy } = o;
  const run = o.event.workflow_run;
  const sha = String(run?.head_sha);
  if (String(run?.path).split('@')[0] !== '.github/workflows/ci.yml' || run.conclusion == null || !/^[0-9a-f]{40}$/.test(sha)) return [];
  const { vercelSender } = policy;
  if (!policy.productionUrl || !vercelSender) return [];
  const r = `/repos/${o.fullName}`;
  const vercelUrl = async (of: string, env: 'preview' | 'production') => {
    for (const d of await api.all<J>(`${r}/deployments?sha=${of}&per_page=100`)) {
      if (d.creator?.login !== vercelSender.login || d.creator?.id !== vercelSender.id || !String(d.environment).toLowerCase().startsWith(env)) continue;
      const st = (await api.get<J[]>(`${r}/deployments/${d.id}/statuses?per_page=1`))[0];
      const at = st?.state === 'success' ? origin(st.environment_url || st.target_url) : undefined;
      if (at?.startsWith('https://')) return at;
    }
  };
  const verify = (url: string, target: string) =>
    verifyEvent({ ...o, event: { action: 'vercel.deployment.success', sender: vercelSender, client_payload: { url, target } } });
  const log: string[] = [];

  const pulls = await api.all<J>(`${r}/commits/${sha}/pulls?per_page=100`);
  if (pulls.some((p) => p.state === 'open' && p.head?.sha === sha)) {
    const runs = await api.all<J>(`${r}/commits/${sha}/check-runs?per_page=100`, 'check_runs');
    if (!runs.some((c) => c.name === 'preview')) {
      // A preview that cannot be read is no release problem: logged, so the run does not fail into a P1 "verdict UNKNOWN".
      try {
        const url = await vercelUrl(sha, 'preview');
        log.push(...(url ? (await verify(url, 'preview')).map((l) => l.replace(/^error: /, 'preview error: ')) : [`${sha}: no Vercel Preview yet; its own event will post the check`]));
      } catch (e) { log.push(`preview error: ${(e as Error).message}`); }
    }
  }

  const main = (await api.get<J>(`${r}/branches/main`)).commit?.sha as string;
  const pr = (await api.all<J>(`${r}/commits/${main}/pulls?per_page=100`)).find((p) => p.merge_commit_sha === main && p.base?.ref === 'main');
  if (pr && (sha === main || sha === pr.head?.sha)) {
    // Already live (a ci re-run after promotion): the release was verified when promoted; a staged verdict would be stale.
    const live = await readDeployment(policy.productionUrl, o.get);
    if (!('error' in live) && live.sha === main) return [...log, `production already serves main ${main}; no staged verdict`];
    const url = await vercelUrl(main, 'production');
    if (url) log.push(...await verify(url, 'production'));
  }
  return log;
}

// A failed run tells ops-events the release verdict is unknown; a deployment Vercel marks as a preview is not the release.
// out is undefined when the run threw.
export function exitCode(event: J, out: string[] | undefined): 0 | 1 {
  const preview = [event.client_payload?.target, event.client_payload?.environment].includes('preview');
  return !preview && (!out || out.some((l) => l.startsWith('error:'))) ? 1 : 0;
}

if (import.meta.main) {
  const { GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY, GATE_POLICY } = process.env;
  if (!GITHUB_EVENT_PATH || !GITHUB_TOKEN || !GITHUB_REPOSITORY || !GATE_POLICY) {
    console.error('deploy-verify: GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY and GATE_POLICY are required');
    process.exit(1);
  }
  try {
    const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    const args = { api: new Api(GITHUB_TOKEN), fullName: GITHUB_REPOSITORY, policy: loadPolicy(GATE_POLICY), event, get: fetchText, now: Date.now };
    const out = event.workflow_run ? await ciCompleted(args) : await verifyEvent(args);
    for (const l of out) console.log(`deploy-verify: ${l}`);
    process.exit(exitCode(event, out));
  } catch (e) {
    console.error(`deploy-verify: ${(e as Error).message}`);
    let event: J = {};
    try { event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')); } catch { /* unreadable event: fail */ }
    process.exit(exitCode(event, undefined));
  }
}
