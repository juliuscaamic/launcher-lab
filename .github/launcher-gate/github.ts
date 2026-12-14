import { readFileSync } from 'node:fs';
import { FLOOR_CHECKS, FLOOR_CRITICAL, FLOOR_PROTECTED, FLOOR_SIGNALS, PROTOCOL, RISKS } from './types.ts';
import type { Authority, Comment, IssueFacts, MainFacts, Policy } from './types.ts';
import { canonical, verifyAuthority } from './authority.ts';
import { issueAuthority, selectIssue, type GateInputs, type PrFacts, type TargetFacts } from './decide.ts';

const BASE = 'https://api.github.com';
// Raw GitHub JSON. A missing field reads as undefined, which every comparison in decide treats as a failure.
type J = Record<string, any>;

// GitHub's primary limit sets remaining 0 and a reset time; the secondary limit sends retry-after. Otherwise a 403 is a refusal.
function rateLimited(res: Response): { text: string; retryAt?: number } {
  if (res.status !== 403 && res.status !== 429) return { text: '' };
  const after = res.headers.get('retry-after');
  // GitHub sends seconds; anything else waits the 60 s GitHub advises.
  if (after) return { text: ` rate limited, retry after ${after} s`, retryAt: Date.now() + (Number.isFinite(Number(after)) ? Number(after) : 60) * 1000 };
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (res.headers.get('x-ratelimit-remaining') === '0' && reset > 0) return { text: ` rate limited until ${new Date(reset * 1000).toISOString()}`, retryAt: reset * 1000 };
  return res.status === 429 ? { text: ' rate limited', retryAt: Date.now() + 60_000 } : { text: '' };
}

// A refusal that lifts at retryAt (epoch ms).
export class RateLimited extends Error {
  readonly retryAt: number;
  constructor(message: string, retryAt: number) { super(message); this.retryAt = retryAt; }
}

export class Api {
  private token: string;
  private fetchFn: typeof fetch;
  constructor(token: string, fetchFn: typeof fetch = fetch) { this.token = token; this.fetchFn = fetchFn; }

  private async req(method: string, path: string, body?: object): Promise<Response> {
    // Only ever talk to the API host: a next link elsewhere would carry the token away.
    const url = path.startsWith('/') ? BASE + path : path;
    if (!url.startsWith(`${BASE}/`)) throw new Error(`refusing request outside ${BASE}: ${url}`);
    const res = await this.fetchFn(url, {
      method,
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const rl = rateLimited(res);
      const message = `${method} ${url.slice(BASE.length)}: HTTP ${res.status}${rl.text}`;
      throw rl.retryAt === undefined ? new Error(message) : new RateLimited(message, rl.retryAt);
    }
    return res;
  }

  async get<T>(path: string): Promise<T> { return (await this.req('GET', path)).json() as Promise<T>; }

  // key names the array inside an object page, e.g. check_runs.
  async all<T>(path: string, key?: string): Promise<T[]> {
    const out: T[] = [];
    for (let url: string | undefined = path; url;) {
      const res: Response = await this.req('GET', url);
      const body: unknown = await res.json();
      const page = key ? (body as J)?.[key] : body;
      if (!Array.isArray(page)) throw new Error(`GET ${url}: expected a list`);
      out.push(...page);
      url = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
    }
    return out;
  }

  async graphql<T>(query: string, vars: object): Promise<T> {
    const r = await (await this.req('POST', '/graphql', { query, variables: vars })).json() as { data?: T; errors?: unknown[] };
    if (r.errors?.length || !r.data) throw new Error(`graphql: ${JSON.stringify(r.errors ?? 'no data')}`);
    return r.data;
  }

  async postJson<T>(path: string, body: object): Promise<T> { return (await this.req('POST', path, body)).json() as Promise<T>; }
  async put(path: string, body: object): Promise<number> { return (await this.req('PUT', path, body)).status; }
  async post(path: string, body: object): Promise<number> { return (await this.req('POST', path, body)).status; }
}

const isOrigin = (u: string) => { try { return u.startsWith('https://') && new URL(u).origin === u; } catch { return false; } };

export class PolicyInvalid extends Error {}

export function loadPolicy(path: string): Policy {
  let json: string;
  try { json = readFileSync(path, 'utf8'); } catch (e) { throw new PolicyInvalid(`policy invalid: ${(e as Error).message}`); }
  return parsePolicy(json);
}

export function parsePolicy(json: string): Policy {
  const bad = (why: string): never => { throw new PolicyInvalid(`policy invalid: ${why}`); };
  let p: J = {};
  try { p = JSON.parse(json); } catch (e) { bad((e as Error).message); }
  if (!p || typeof p !== 'object') bad('not an object');
  for (const k of Object.keys(p)) if (!POLICY_KEYS.includes(k)) bad(`unknown key ${k}`);
  if (!Number.isInteger(p.policyVersion)) bad('policyVersion must be an integer');
  if (p.policyVersion !== PROTOCOL) bad(`policyVersion ${p.policyVersion} not supported by this gate (protocol ${PROTOCOL})`);
  for (const k of ['humanId', 'launcherBotId', 'launcherAppId']) if (!Number.isInteger(p[k]) || p[k] <= 0) bad(`${k} must be a positive integer`);
  for (const k of ['gateLogin', 'humanLogin']) if (typeof p[k] !== 'string' || !p[k]) bad(`${k} must be a non-empty string`);
  if (p.mode !== 'shadow' && p.mode !== 'live') bad('mode must be shadow or live');
  if (!RISKS.includes(p.autoMergeMax) || RISKS.indexOf(p.autoMergeMax) > RISKS.indexOf('standard')) bad('autoMergeMax must be low or standard');
  for (const k of ['maxWindowMinutes', 'marginSeconds', 'staleAfterMinutes', 'maxFiles']) if (!(Number.isFinite(p[k]) && p[k] > 0)) bad(`${k} must be positive`);
  const strs = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  // An empty requiredChecks would make "every required check passed" vacuously true.
  if (!strs(p.requiredChecks) || !p.requiredChecks.length) bad('requiredChecks must be a non-empty string array');
  // The integ tip has only push checks: PR-only checks (preview, base-tests) never run there.
  if (p.tipChecks === undefined) p.tipChecks = ['ci'];
  else if (!strs(p.tipChecks) || !p.tipChecks.length || p.tipChecks.some((x: string) => !x)) bad('tipChecks must be a non-empty array of non-empty strings');
  for (const k of ['protectedPaths', 'contentSignals']) if (!strs(p[k])) bad(`${k} must be a string array`);
  if (!Array.isArray(p.riskRules) || !p.riskRules.every((r: J) => typeof r?.glob === 'string' && RISKS.includes(r.risk))) bad('riskRules must be {glob, risk} entries');
  if (p.jobStaleMinutes === undefined) p.jobStaleMinutes = 3;
  else if (!(Number.isFinite(p.jobStaleMinutes) && p.jobStaleMinutes > 0)) bad('jobStaleMinutes must be positive');
  if (p.containment === undefined) p.containment = [];
  else if (!Array.isArray(p.containment) || !p.containment.every((c: J) => typeof c?.workflow === 'string' && /^[A-Za-z0-9._-]+\.yml$/.test(c.workflow) && c.action === 'disable')) bad('containment must be {workflow: *.yml, action: "disable"} entries');
  if (p.jobs === undefined) p.jobs = [];
  else if (!Array.isArray(p.jobs) || !p.jobs.every((j: J) => typeof j?.workflow === 'string' && /^[A-Za-z0-9._-]+\.yml$/.test(j.workflow) && typeof j.heartbeat === 'string' && !!j.heartbeat)) bad('jobs must be {workflow: *.yml, heartbeat} entries');
  for (const c of p.containment) if (!p.jobs.some((j: J) => j.workflow === c.workflow)) bad(`containment workflow ${c.workflow} is not in jobs`);
  // Production verification needs both halves; one alone would silently verify nothing.
  if ((p.productionUrl === undefined) !== (p.vercelSender === undefined)) bad('productionUrl and vercelSender must be set together');
  if (p.productionUrl !== undefined && (typeof p.productionUrl !== 'string' || !isOrigin(p.productionUrl))) bad('productionUrl must be an https:// origin with no path or trailing slash');
  const vs = p.vercelSender;
  if (vs !== undefined && (typeof vs?.login !== 'string' || !vs.login || !Number.isInteger(vs.id) || vs.id <= 0)) bad('vercelSender must be {login, id} with a positive integer id');
  // Floors apply to every project and cannot be removed by the policy file.
  const union = (a: string[], b: string[]) => [...a, ...b.filter((x) => !a.includes(x))];
  p.requiredChecks = union(p.requiredChecks, FLOOR_CHECKS);
  p.riskRules = [...FLOOR_CRITICAL.map((glob) => ({ glob, risk: 'critical' })), ...p.riskRules];
  p.protectedPaths = union(p.protectedPaths, FLOOR_PROTECTED);
  p.contentSignals = union(p.contentSignals, FLOOR_SIGNALS);
  return p as Policy;
}

const POLICY_KEYS = ['policyVersion', 'jobs', 'humanId', 'humanLogin', 'launcherBotId', 'launcherAppId', 'gateLogin', 'mode', 'autoMergeMax', 'maxWindowMinutes', 'marginSeconds', 'staleAfterMinutes', 'maxFiles', 'requiredChecks', 'tipChecks', 'riskRules', 'protectedPaths', 'contentSignals', 'productionUrl', 'vercelSender', 'jobStaleMinutes', 'containment'];

// Path segments from unverified data: a dot segment would let URL normalisation reach another endpoint.
function seg(p: string): string {
  const parts = String(p).split('/');
  if (parts.some((s) => s === '' || s === '.' || s === '..')) throw new Error(`unsafe path ${JSON.stringify(p)}`);
  return parts.map(encodeURIComponent).join('/');
}
const q = encodeURIComponent;

// repository.issue(number) is NOT_FOUND for a pull request; issueOrPullRequest serves both (aliased so the result shape stays .issue).
const COMMENTS_GQL = 'query($o:String!,$n:String!,$i:Int!,$after:String){repository(owner:$o,name:$n){issue:issueOrPullRequest(number:$i){...on Issue{comments(first:100,after:$after){...C}}...on PullRequest{comments(first:100,after:$after){...C}}}}}'
  + ' fragment C on IssueCommentConnection{totalCount pageInfo{hasNextPage endCursor} nodes{databaseId lastEditedAt}}';

export async function issueComments(api: Api, fullName: string, number: number): Promise<Comment[]> {
  const rest = await api.all<J>(`/repos/${seg(fullName)}/issues/${number}/comments?per_page=100`);
  const [o, n] = fullName.split('/');
  const nodes: J[] = [];
  let total = 0;
  for (let after: string | null = null, more = true; more;) {
    const g: J = await api.graphql<J>(COMMENTS_GQL, { o, n, i: number, after });
    const c: J | undefined = g.repository?.issue?.comments;
    if (!c || !Array.isArray(c.nodes)) throw new Error(`issue ${number}: GraphQL comments incomplete`);
    nodes.push(...c.nodes);
    total = c.totalCount;
    more = c.pageInfo?.hasNextPage === true;
    if (more && (typeof c.pageInfo.endCursor !== 'string' || c.pageInfo.endCursor === after)) throw new Error(`issue ${number}: GraphQL comments cursor did not advance`);
    after = c.pageInfo?.endCursor ?? null;
  }
  if (!(total <= nodes.length)) throw new Error(`issue ${number}: GraphQL comments incomplete`);
  const edited = new Map<number, string | null>(nodes.map((v: J) => [v.databaseId, v.lastEditedAt]));
  return rest.map((v): Comment => {
    if (!edited.has(v.id)) throw new Error(`issue ${number}: comment ${v.id} missing from GraphQL`);
    return { id: v.id, userId: v.user?.id, userType: v.user?.type, body: v.body ?? '', createdAt: v.created_at, updatedAt: v.updated_at, lastEditedAt: edited.get(v.id)! };
  });
}

export async function latestPolicySha(api: Api, fullName: string, policyPath: string): Promise<string> {
  const pol = await api.get<J[]>(`/repos/${seg(fullName)}/commits?path=${q(policyPath)}&sha=main&per_page=1`);
  if (!pol[0]?.sha) throw new Error(`no commit on main touches ${policyPath}`);
  return pol[0].sha;
}

async function issueFacts(api: Api, r: string, fullName: string, x: J): Promise<IssueFacts> {
  const base = { number: x.number, authorId: x.user?.id, labels: (x.labels ?? []).map((l: J | string) => (typeof l === 'string' ? l : l.name)), state: x.state, body: x.body ?? '' };
  // A closed issue can never be selected or verified: skip its comments and events.
  if (x.state !== 'open') return { ...base, everClosed: true, comments: [] };
  const events = await api.all<J>(`${r}/issues/${x.number}/events?per_page=100`);
  const comments = await issueComments(api, fullName, x.number);
  return { ...base, everClosed: events.some((e) => e.event === 'closed'), comments };
}

export async function gatherInputs(api: Api, fullName: string, prNumber: number, ciHeadSha: string, policyPath: string): Promise<GateInputs> {
  const checkout = loadPolicy(policyPath);
  const r = `/repos/${seg(fullName)}`;
  const ancestor = async (from: string, to: string) =>
    ['ahead', 'identical'].includes((await api.get<J>(`${r}/compare/${q(from)}...${seg(to)}?per_page=1`)).status);
  const blob = (path: string, ref: string) => api.get<J>(`${r}/contents/${seg(path)}?ref=${q(ref)}`);
  const text = (b: J) => (b.encoding === 'base64' ? Buffer.from(b.content, 'base64').toString('utf8') : undefined);

  // I2: the policy that decides is the live one on main; a checkout from an older workflow run must equal it.
  const policySha = await latestPolicySha(api, fullName, policyPath);
  const policy = parsePolicy(text(await blob(policyPath, policySha)) ?? '');
  if (canonical(policy) !== canonical(checkout)) throw new PolicyInvalid('policy changed since this workflow run');

  const p = await api.get<J>(`${r}/pulls/${prNumber}`);
  const baseRef: string = p.base?.ref;

  const issues: IssueFacts[] = [];
  for (const x of await api.all<J>(`${r}/issues?labels=away-run&state=all&per_page=100`)) {
    if (!x.pull_request && x.user?.id === policy.launcherBotId) issues.push(await issueFacts(api, r, fullName, x));
  }
  const issue = selectIssue(issues, baseRef, policy.launcherBotId);
  const a: Authority | undefined = typeof issue === 'string' ? undefined : issueAuthority(issue, policy.launcherBotId);

  // R1: main facts are read at the authority's targetBaseSha; policySha is the live latest commit on main.
  let main: MainFacts = { policySha: '', baseOnMain: false, planBlobs: {} };
  if (a) {
    const m = await blob(a.manifestPath, a.targetBaseSha);
    main = {
      policySha,
      baseOnMain: await ancestor(a.targetBaseSha, 'main'),
      manifestBlob: m.sha,
      manifestJson: text(m),
      planBlobs: {},
    };
    for (const e of a.epics) main.planBlobs[e.planPath] = (await blob(e.planPath, a.targetBaseSha)).sha;
  }

  const headSha: string = p.head?.sha;
  const files = await api.all<J>(`${r}/pulls/${prNumber}/files?per_page=100`);
  const checksOn = (sha: string) => api.all<J>(`${r}/commits/${q(sha)}/check-runs?per_page=100`, 'check_runs');
  const blobsAtHead: Record<string, string | undefined> = {};
  if (a) for (const path of [a.manifestPath, ...a.epics.map((e) => e.planPath)]) blobsAtHead[path] = (await blob(path, headSha)).sha;
  const pr: PrFacts = {
    number: p.number, state: p.state, authorId: p.user?.id, baseRef, headRef: p.head?.ref, headSha, headRepo: p.head?.repo?.full_name ?? '',
    changedFiles: p.changed_files,
    files: files.map((x) => ({ path: x.filename, previousPath: x.previous_filename, status: x.status, patch: x.patch, binary: false })),
    checks: (await checksOn(headSha)).map((c) => ({ name: c.name, headSha: c.head_sha, conclusion: c.conclusion })),
    blobsAtHead,
  };

  const tipSha: string = (await api.get<J>(`${r}/branches/${seg(baseRef)}`)).commit?.sha;
  if (!tipSha) throw new Error(`no tip for ${baseRef}`);
  const target: TargetFacts = { tipSha, baseIsAncestor: false, history: [], mergedEpics: {}, tipCi: 'missing' };
  if (a) {
    target.baseIsAncestor = await ancestor(a.targetBaseSha, tipSha);
    // Walk first parents tip -> targetBaseSha. Only meaningful when the base is an ancestor; otherwise decide already refuses.
    for (let sha = tipSha; target.baseIsAncestor && sha !== a.targetBaseSha;) {
      if (target.history.length >= 200) throw new Error(`history of ${baseRef} exceeds 200 commits`);
      const commit = await api.get<J>(`${r}/commits/${q(sha)}`);
      const merged = (await api.all<J>(`${r}/commits/${q(sha)}/pulls?per_page=100`)).find((x) => x.merge_commit_sha === sha);
      if (merged) {
        const full = await api.get<J>(`${r}/pulls/${merged.number}`);
        target.history.push({ sha, mergedById: full.merged_by?.id, mergedByLogin: full.merged_by?.login, prBase: full.base?.ref });
      } else target.history.push({ sha });
      sha = commit.parents?.[0]?.sha;
      if (!sha) throw new Error(`first-parent walk from ${tipSha} never reached ${a.targetBaseSha}`);
    }
    const closed = await api.all<J>(`${r}/pulls?base=${q(baseRef)}&state=closed&per_page=100`);
    const prefix = `launch/${a.seqId}-`;
    for (const e of a.epics) {
      const mine = closed.filter((x) => {
        const ref: string = x.head?.ref ?? '';
        const rest = ref.startsWith(prefix) ? ref.slice(prefix.length) : undefined;
        return x.merged_at && x.merge_commit_sha && x.head?.repo?.full_name === fullName && rest !== undefined && (rest === e.id || /^a\d+-(.+)$/.exec(rest)?.[1] === e.id);
      });
      for (const x of mine) {
        target.mergedEpics[e.id] = { mergeSha: x.merge_commit_sha, ancestorOfTip: await ancestor(x.merge_commit_sha, tipSha) };
        if (target.mergedEpics[e.id].ancestorOfTip) break;
      }
    }
    const runs = await checksOn(tipSha);
    target.tipCi = 'success';
    for (const name of policy.tipChecks) {
      const rs = runs.filter((c) => c.name === name);
      const bad = rs.find((c) => c.conclusion !== 'success');
      if (!rs.length || bad) { target.tipCi = rs.length ? String(bad!.conclusion ?? 'pending') : 'missing'; break; }
    }
  }

  // The workflow file may not exist in the lab yet: 404 means no runs.
  let watchdogRuns: string[] = [];
  try { watchdogRuns = (await api.all<J>(`${r}/actions/workflows/watchdog.yml/runs?status=in_progress&event=issue_comment&per_page=100`, 'workflow_runs')).map((x) => x.display_title); }
  catch (e) { if (!/HTTP 404$/.test((e as Error).message)) throw e; }

  return { repo: { id: p.base?.repo?.id, fullName }, policy, main, issues, pr, ciHeadSha, target, watchdogRuns };
}

// §7.4 step 3 (I1): the last reads before the merge call. A reason means refuse; undefined means nothing changed.
export async function tailCheck(api: Api, fullName: string, policyPath: string, g: GateInputs, hash: string, now: () => number): Promise<string | undefined> {
  const r = `/repos/${seg(fullName)}`;
  const sel = selectIssue(g.issues, g.pr.baseRef, g.policy.launcherBotId);
  if (typeof sel === 'string') return `tail check: ${sel}`;
  const issue = await issueFacts(api, r, fullName, await api.get<J>(`${r}/issues/${sel.number}`));
  const policySha = await latestPolicySha(api, fullName, policyPath);
  const p = await api.get<J>(`${r}/pulls/${g.pr.number}`);
  if (policySha !== g.main.policySha) return `tail check: policy commit on main changed (${g.main.policySha} -> ${policySha})`;
  if (p.state !== 'open') return 'tail check: PR is not open';
  if (p.base?.ref !== g.pr.baseRef) return `tail check: PR base changed (${g.pr.baseRef} -> ${p.base?.ref})`;
  if (p.head?.sha !== g.pr.headSha) return `tail check: PR head changed (${g.pr.headSha} -> ${p.head?.sha})`;
  const v = verifyAuthority(issue, g.policy, { ...g.main, policySha }, g.repo, now());
  if (!v.ok) return `tail check: authority: ${v.reason}`;
  if (v.hash !== hash) return 'tail check: authority hash changed';
  return undefined;
}
