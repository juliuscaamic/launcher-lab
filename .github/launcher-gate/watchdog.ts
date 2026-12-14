import { readFileSync } from 'node:fs';
import { Api, loadPolicy } from './github.ts';
import { approvalLine, parseAuthorityComment } from './authority.ts';
import { deadman } from './deadman.ts';
import { RELEASE_STATES, fetchText, readDeployment } from './deploy-verify.ts';
import { GITHUB_ACTIONS_BOT, contain, lastVerifiedRelease, noteAppRecovery, openIncident, postIfChanged, postOnce } from './incident.ts';
import type { Authority, Policy } from './types.ts';

type J = Record<string, any>;
type Get = (u: string) => Promise<{ status: number; text: string }>;
export type WatchState = { healthFails: number; lastGood?: string };

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

// The first authority comment by the launcher bot, as the approval line is derived from it.
export async function authorityOf(api: Api, fullName: string, policy: Policy, issue: number): Promise<Authority | undefined> {
  for (const c of await api.all<J>(`/repos/${fullName}/issues/${issue}/comments?per_page=100`)) {
    const a = c.user?.id === policy.launcherBotId ? parseAuthorityComment(String(c.body)) : undefined;
    if (a) return a;
  }
}

export async function watchStart(o: { api: Api; fullName: string; policy: Policy; event: J }): Promise<{ issue: number; expiresAt: number; windowStart: number } | undefined> {
  const { policy, event } = o;
  const { comment, issue } = event;
  if (comment?.user?.id !== policy.humanId || !issue || issue.pull_request) return undefined;
  if (issue.state !== 'open' || issue.user?.id !== policy.launcherBotId || !issue.labels?.some((l: J) => l.name === 'away-run')) return undefined;
  if (comment.updated_at !== comment.created_at) return undefined;
  const a = await authorityOf(o.api, o.fullName, policy, issue.number);
  if (!a || String(comment.body).trim() !== approvalLine(a)) return undefined;
  return { issue: issue.number, expiresAt: Date.parse(a.expiresAt), windowStart: Date.parse(comment.created_at) };
}

// One pass of spec 7.1 steps 1-4. ['done'] means the window is over.
export async function tick(o: { api: Api; fullName: string; policy: Policy; issue: number; windowStart: number; state: WatchState; get: Get; now: number }): Promise<string[]> {
  const { api, fullName, policy, issue: n, state, get, now } = o;
  const r = `/repos/${fullName}`;
  const iso = (t: number) => new Date(t).toISOString();
  const say = (issue: number, key: string, text: string) => postOnce(api, fullName, policy, issue, key, text);

  const away = await api.get<J>(`${r}/issues/${n}`);
  const auth = await authorityOf(api, fullName, policy, n);
  if (!auth) throw new Error(`no authority comment on #${n}`);
  if (away.state !== 'open' || !(now < Date.parse(auth.expiresAt))) return ['done'];
  const log: string[] = [];

  // 1. Launcher heartbeat.
  const stale = await deadman(api, fullName, policy, now);
  if (stale.length) log.push(`launcher heartbeat stale: ${stale.join(', ')}`);

  // 2-3. App health and release state.
  const { productionUrl } = policy;
  if (!productionUrl) {
    if (await say(n, `no-app-monitor:${n}`, 'app monitoring is not configured; app health is UNKNOWN.')) log.push('no-app-monitor');
  } else {
    const s = await readDeployment(productionUrl, get);
    const bad = 'error' in s || !s.healthy;
    state.healthFails = bad ? state.healthFails + 1 : 0;
    const detail = 'error' in s ? s.error : s.healthy ? 'healthy' : s.why;
    if (!bad && !('error' in s)) state.lastGood = s.sha;
    log.push(`health ${bad ? 'FAIL' : 'ok'}: ${detail}`);
    if (state.healthFails >= 2) {
      // Seen healthy in this window, else the last release verified on record (a bad release often starts the window).
      // Never the failing sha: one seen healthy earlier may be it, and with the served sha unreadable the newest verified release likely is.
      const served = 'error' in s ? undefined : s.sha;
      const seen = state.lastGood !== served ? state.lastGood : undefined;
      const verified = seen || !served ? undefined : await lastVerifiedRelease(api, fullName, served);
      const good = seen ? `${seen} (seen healthy in this window)` : verified ? `${verified} (last verified release)` : 'unknown';
      const to = served && (seen ?? verified);
      const inc = await openIncident(api, fullName, policy, `incident:app:${n}`, [
        `P1: production health failed ${state.healthFails} consecutive checks during away #${n}.`,
        `Signal: ${detail}`, `Detected: ${iso(now)}`, `Window started: ${iso(o.windowStart)}`,
        `Served SHA: ${'error' in s ? 'unreadable' : s.sha}`, `Last good SHA: ${good}`,
        `Recommended: roll back in Vercel to ${to || 'the previous production deployment'}. No automatic action was taken.`,
      ].join('\n'));
      log.push(`incident app #${inc}`);
    }
    if (!('error' in s)) {
      const main = (await api.get<J>(`${r}/commits/main`)).sha as string;
      if (s.sha !== main) {
        const text = `P1: production serves ${s.sha}, main is ${main}.`;
        if (await say(n, `prod-mismatch:${s.sha}:${main}`, text)) log.push('prod-mismatch');
        // Also on the release's PR once it was promoted (a rollback), so a later promotion of it counts as a change there.
        // Merged but not yet promoted is the normal staged state, not a rollback: nothing on the PR then.
        const pr = (await api.all<J>(`${r}/commits/${main}/pulls?per_page=100`)).find((p) => p.merge_commit_sha === main && p.base?.ref === 'main');
        if (pr && await postIfChanged(api, fullName, policy, pr.number, RELEASE_STATES, `prod-mismatch:${s.sha}:${main}`, text, ['release', 'release-unhealthy'])) log.push(`prod-mismatch on #${pr.number}`);
      } else if (!bad) {
        for (const i of await noteAppRecovery(api, fullName, policy, s.sha)) log.push(`recovered #${i}`);
      }
    }
  }

  // 4. Jobs from policy: a run in progress whose heartbeat has stopped. The beat is the latest heartbeat commit status
  // on the run's head SHA posted by github-actions[bot] (R39); statuses are listed newest first.
  for (const job of policy.jobs) {
    const name = job.workflow.replace(/\.yml$/, '');
    const runs = await api.all<J>(`${r}/actions/workflows/${job.workflow}/runs?status=in_progress&per_page=100`, 'workflow_runs');
    if (runs.length) {
      const staleRuns: J[] = [];
      let beat = NaN;
      for (const run of runs) {
        const st = (await api.all<J>(`${r}/commits/${run.head_sha}/statuses?per_page=100`)).find((x) => x.context === job.heartbeat && x.creator?.id === GITHUB_ACTIONS_BOT);
        const m = /^Last beat: (\S+)$/.exec(String(st?.description ?? ''));
        const b = m && ISO.test(m[1]) ? Date.parse(m[1]) : NaN;
        // A run that has only just started has had no chance to beat yet.
        const started = Date.parse(run.run_started_at ?? run.created_at);
        const last = Math.max(Number.isNaN(b) ? -Infinity : b, Number.isNaN(started) ? -Infinity : started);
        if (now - last > policy.jobStaleMinutes * 60_000) { if (!staleRuns.length) beat = b; staleRuns.push(run); }
      }
      if (staleRuns.length) {
        const ids = staleRuns.map((x) => x.id).join(', ');
        const did = await contain(api, fullName, policy, job.workflow);
        const contained = !did[0].startsWith('refused');
        const inc = await openIncident(api, fullName, policy, `incident:job-${name}:${n}`, [
          `P1: ${name} run ${ids} is in progress but its heartbeat is older than ${policy.jobStaleMinutes} minutes (away #${n}).`,
          `Signal: Last beat ${Number.isNaN(beat) ? 'missing or unparseable' : iso(beat)}`, `Detected: ${iso(now)}`, `Window started: ${iso(o.windowStart)}`,
          `Run SHA: ${staleRuns[0].head_sha ?? 'unknown'}`, `Action: ${did.join('; ')}`,
          contained ? `Re-enable ${job.workflow} in the Actions tab after the repair is merged.` : `Recommended: cancel the run and disable ${job.workflow}. No automatic action was taken.`,
        ].join('\n'));
        for (const run of staleRuns) {
          const key = `contained:${job.workflow}:${run.id}`;
          const text = contained ? `P0: ${job.workflow} disabled and run ${run.id} cancelled (heartbeat stopped). Incident #${inc}.` : `P0: ${name} run ${run.id} is stuck and containment is not approved in policy. Incident #${inc}.`;
          for (const target of [inc, n]) await say(target, key, text);
        }
        log.push(`job incident #${inc}: ${did.join('; ')}`);
      }
    }
  }
  return log;
}

// Returns the exit code. A transient API error skips one pass; three in a row end the watchdog (ops-events then reports it).
export async function watchLoop(step: () => Promise<string[]>, wait: (ms: number) => Promise<unknown>, failAfterFirst = false): Promise<number> {
  for (let failures = 0;;) {
    let out: string[] = [];
    try { out = await step(); failures = 0; } catch (e) {
      console.error(`watchdog: tick failed: ${(e as Error).message}`);
      if (++failures >= 3) return 1;
    }
    for (const l of out) console.log(`watchdog: ${l}`);
    if (failAfterFirst) { console.error('watchdog: WATCHDOG_TEST_FAIL set; exiting 1'); return 1; }
    if (out[0] === 'done') return 0;
    await wait(60_000);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (import.meta.main) {
  const { GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY, GATE_POLICY, WATCHDOG_TEST_FAIL } = process.env;
  if (!GITHUB_EVENT_PATH || !GITHUB_TOKEN || !GITHUB_REPOSITORY || !GATE_POLICY) {
    console.error('watchdog: GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY and GATE_POLICY are required');
    process.exit(1);
  }
  try {
    const api = new Api(GITHUB_TOKEN);
    const policy = loadPolicy(GATE_POLICY);
    const w = await watchStart({ api, fullName: GITHUB_REPOSITORY, policy, event: JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')) });
    if (!w) { console.log('watchdog: not an approval to watch; exiting'); process.exit(0); }
    const state: WatchState = { healthFails: 0 };
    process.exit(await watchLoop(
      async () => tick({ api, fullName: GITHUB_REPOSITORY, policy, issue: w.issue, windowStart: w.windowStart, state, get: fetchText, now: Date.now() }),
      sleep, WATCHDOG_TEST_FAIL === String(w.issue),
    ));
  } catch (e) { console.error(`watchdog: ${(e as Error).message}`); process.exit(1); }
}
