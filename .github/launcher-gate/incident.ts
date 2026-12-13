import type { Api } from './github.ts';
import type { Policy } from './types.ts';

type J = Record<string, any>;

// Only this workflow's own comments and issues count: another bot or a stranger could pre-post a predictable marker.
export const GITHUB_ACTIONS_BOT = 41898282;
export const mark = (key: string) => `<!-- launcher-ops:${key} -->`;

// One comment per marker per issue.
export async function postOnce(api: Api, fullName: string, policy: Policy, issue: number, key: string, text: string): Promise<boolean> {
  const r = `/repos/${fullName}/issues/${issue}/comments`;
  const comments = await api.all<J>(`${r}?per_page=100`);
  if (comments.some((c) => c.user?.id === GITHUB_ACTIONS_BOT && String(c.body).includes(mark(key)))) return false;
  await api.post(r, { body: `${mark(key)}\n@${policy.humanLogin} ${text}` });
  return true;
}

// For a state that can recur (a verdict, a release, a rollback): post unless the newest of our comments in the same families
// already carries this exact marker. A key belongs to family f when it equals f or starts with `f:`.
// With `after`, post only once a comment of one of those families exists.
export async function postIfChanged(api: Api, fullName: string, policy: Policy, issue: number, families: string[], key: string, text: string, after?: string[]): Promise<boolean> {
  const r = `/repos/${fullName}/issues/${issue}/comments`;
  const of = (k: string, f: string) => k === f || k.startsWith(`${f}:`);
  const keys = (await api.all<J>(`${r}?per_page=100`))
    .filter((c) => c.user?.id === GITHUB_ACTIONS_BOT)
    .map((c) => /^<!-- launcher-ops:(\S+) -->/.exec(String(c.body))?.[1])
    .filter((k): k is string => !!k && families.some((f) => of(k, f)));
  if (keys.at(-1) === key || (after && !keys.some((k) => after.some((f) => of(k, f))))) return false;
  await api.post(r, { body: `${mark(key)}\n@${policy.humanLogin} ${text}` });
  return true;
}

// The newest "release verified" by this workflow for another sha: the release production last served healthy, on record.
export async function lastVerifiedRelease(api: Api, fullName: string, exceptSha?: string): Promise<string | undefined> {
  for (const c of await api.get<J[]>(`/repos/${fullName}/issues/comments?sort=created&direction=desc&per_page=100`)) {
    const sha = c.user?.id === GITHUB_ACTIONS_BOT ? /release verified: production serves ([0-9a-f]{40})/.exec(String(c.body))?.[1] : undefined;
    if (sha && sha !== exceptSha) return sha;
  }
}

// Production serves main and is healthy: say so on each open app incident. Closing it stays with the human.
export async function noteAppRecovery(api: Api, fullName: string, policy: Policy, sha: string): Promise<number[]> {
  const noted: number[] = [];
  for (const i of await api.all<J>(`/repos/${fullName}/issues?labels=incident&state=open&per_page=100`)) {
    if (i.pull_request || i.user?.id !== GITHUB_ACTIONS_BOT || !/<!-- launcher-ops:incident:app:\d+ -->/.test(String(i.body))) continue;
    if (await postOnce(api, fullName, policy, i.number, `recovered:${i.number}:${sha}`, `recovered: production serves ${sha} (main) and is healthy. Close this incident when you are satisfied.`)) noted.push(i.number);
  }
  return noted;
}

async function findIncident(api: Api, fullName: string, key: string): Promise<number | undefined> {
  const open = await api.all<J>(`/repos/${fullName}/issues?labels=incident&state=open&per_page=100`);
  return open.find((i) => !i.pull_request && i.user?.id === GITHUB_ACTIONS_BOT && String(i.body).includes(mark(key)))?.number;
}

// key is `incident:<app|job>:<awayIssue>`; one open issue per key.
export async function openIncident(api: Api, fullName: string, policy: Policy, key: string, body: string): Promise<number> {
  const found = await findIncident(api, fullName, key);
  if (found) return found;
  const [, kind, away] = key.split(':');
  const created = await api.postJson<{ number: number }>(`/repos/${fullName}/issues`, { title: `incident: ${kind} during away #${away}`, body: `${mark(key)}\n@${policy.humanLogin} ${body}`, labels: ['incident'] });
  return created.number;
}

// The only Actions writes in gate/: disable one pre-approved workflow, cancel its runs. Nothing turns a workflow back on.
export async function contain(api: Api, fullName: string, policy: Policy, workflow: string): Promise<string[]> {
  if (!/^[A-Za-z0-9._-]+\.yml$/.test(workflow) || !policy.containment.some((c) => c.workflow === workflow && c.action === 'disable')) {
    return [`refused: ${workflow} is not in policy containment`];
  }
  const r = `/repos/${fullName}/actions`;
  await api.put(`${r}/workflows/${workflow}/disable`, {});
  const log = [`disabled ${workflow}`];
  for (const run of await api.all<J>(`${r}/workflows/${workflow}/runs?status=in_progress&per_page=100`, 'workflow_runs')) {
    await api.post(`${r}/runs/${run.id}/cancel`, {});
    log.push(`cancelled run ${run.id}`);
  }
  return log;
}
