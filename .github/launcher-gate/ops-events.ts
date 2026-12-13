import { readFileSync } from 'node:fs';
import { approvalLine } from './authority.ts';
import { Api, loadPolicy } from './github.ts';
import { GITHUB_ACTIONS_BOT, postOnce } from './incident.ts';
import { authorityOf } from './watchdog.ts';
import type { Policy } from './types.ts';

type J = Record<string, any>;

export async function opsEvent(o: { api: Api; fullName: string; policy: Policy; event: J; now: number }): Promise<string[]> {
  const { api, fullName, policy, event, now } = o;
  const run = event.workflow_run;
  const r = `/repos/${fullName}`;
  if (!run) return [];
  // workflow_run.path may carry an @ref suffix (".github/workflows/x.yml@refs/heads/main").
  const path = String(run.path).split('@')[0];

  // Identify by path: a PR branch can add a workflow with any name, and run-name replaces the watchdog's `name`.
  if (path === '.github/workflows/watchdog.yml' && run.event === 'issue_comment') {
    // A skipped run never started (a stranger's comment).
    const n = /^watchdog #(\d+)$/.exec(String(run.display_title))?.[1];
    if (!n || run.conclusion === 'skipped') return [];
    const issue = await api.get<J>(`${r}/issues/${n}`);
    if (issue.state !== 'open' || issue.user?.id !== policy.launcherBotId || !issue.labels?.some((l: J) => l.name === 'away-run')) return [];
    const a = await authorityOf(api, fullName, policy, Number(n));
    if (!a || !(now < Date.parse(a.expiresAt))) return [];
    // No valid approval, no window: a human's other comment also starts a run, which exits at once.
    const comments = await api.all<J>(`${r}/issues/${n}/comments?per_page=100`);
    if (!comments.some((c) => c.user?.id === policy.humanId && c.created_at === c.updated_at && String(c.body).trim() === approvalLine(a))) return [];
    // Another run (a re-approval, a duplicate) may still be watching: only an unwatched window is a gap.
    const live = (await Promise.all(['in_progress', 'queued'].map((st) => api.all<J>(`${r}/actions/workflows/watchdog.yml/runs?status=${st}&per_page=100`, 'workflow_runs')))).flat();
    if (live.some((x) => x.display_title === `watchdog #${n}`)) return [];
    return await postOnce(api, fullName, policy, Number(n), `watchdog-ended:${n}`, `P1: watchdog stopped early (conclusion ${run.conclusion}); monitoring is UNKNOWN.`) ? [`watchdog-ended #${n}`] : [];
  }

  // A verification run that did not finish leaves no verdict at all: say so on the release's PR.
  // Only main's own runs: a PR can add a failing run under this path.
  if (path === '.github/workflows/vercel-events.yml') {
    if (!['repository_dispatch', 'workflow_run'].includes(run.event) || run.head_branch !== 'main' || run.head_repository?.full_name !== fullName) return [];
    if (run.conclusion === 'success' || run.conclusion === 'skipped' || run.conclusion == null) return [];
    const main = (await api.get<J>(`${r}/branches/main`)).commit?.sha as string;
    const pr = (await api.all<J>(`${r}/commits/${main}/pulls?per_page=100`)).find((p) => p.merge_commit_sha === main && p.base?.ref === 'main');
    if (!pr) return [];
    return await postOnce(api, fullName, policy, pr.number, `verify-failed:${run.id}`, `P1: release verification did not complete (conclusion ${run.conclusion}); the release verdict is UNKNOWN. See run ${run.html_url}.`) ? [`verify-failed #${pr.number}`] : [];
  }

  if (run.name === 'lab-job' && path === '.github/workflows/lab-job.yml' && run.head_branch === 'main' && run.event === 'workflow_dispatch' && run.conclusion === 'success') {
    const log: string[] = [];
    const open = await api.all<J>(`${r}/issues?labels=incident&state=open&per_page=100`);
    for (const i of open.filter((i) => !i.pull_request && i.user?.id === GITHUB_ACTIONS_BOT && /<!-- launcher-ops:incident:job:\d+ -->/.test(String(i.body)))) {
      if (await postOnce(api, fullName, policy, i.number, `recovered:${i.number}:${run.id}`, `job recovered at ${run.head_sha}.`)) log.push(`recovered #${i.number}`);
    }
    return log;
  }
  return [];
}

if (import.meta.main) {
  const { GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY, GATE_POLICY } = process.env;
  if (!GITHUB_EVENT_PATH || !GITHUB_TOKEN || !GITHUB_REPOSITORY || !GATE_POLICY) {
    console.error('ops-events: GITHUB_EVENT_PATH, GITHUB_TOKEN, GITHUB_REPOSITORY and GATE_POLICY are required');
    process.exit(1);
  }
  try {
    const out = await opsEvent({ api: new Api(GITHUB_TOKEN), fullName: GITHUB_REPOSITORY, policy: loadPolicy(GATE_POLICY), event: JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8')), now: Date.now() });
    for (const l of out) console.log(`ops-events: ${l}`);
  } catch (e) { console.error(`ops-events: ${(e as Error).message}`); process.exit(1); }
}
