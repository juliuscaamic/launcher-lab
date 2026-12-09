import { createHash } from 'node:crypto';
import { RISKS } from './types.ts';
import type { Authority, Comment, IssueFacts, MainFacts, Policy, Verified } from './types.ts';

const MARKER = '<!-- launcher-authority v1 -->';
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export const authorityHash = (a: Authority): string => createHash('sha256').update(canonical(a)).digest('hex');

export const approvalLine = (a: Authority): string => `approve-away ${a.awayId} sha256:${authorityHash(a)}`;

export function renderAuthorityComment(a: Authority): string {
  const shown = [a.awayId, a.targetBranch, a.manifestPath, ...a.epics.flatMap((e) => [e.id, e.planPath, ...e.scope, ...e.protectedAllow])];
  if (shown.some((s) => /[\r\n`]/.test(s))) throw new Error('authority field contains a newline, carriage return or backtick');
  if (!ISO.test(a.expiresAt)) throw new Error(`authority expiresAt is not ISO-8601 UTC: ${a.expiresAt}`);
  return [
    MARKER,
    `Away run \`${a.awayId}\` asks for merge authority on \`${a.targetBranch}\`.`,
    `Expires: ${a.expiresAt} (UTC)`,
    `Max auto-merge risk: ${a.maxAutoRisk}`,
    `Manifest: ${a.manifestPath}`,
    'Epics:',
    ...a.epics.map((e) => `- ${e.id} (risk ${e.risk}): ${e.scope.join(', ')}`),
    '',
    '```json',
    canonical(a),
    '```',
  ].join('\n');
}

const isStrs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isRisk = (v: unknown) => RISKS.includes(v as never);

function isAuthority(x: unknown): x is Authority {
  const a = x as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || a.v !== 1 || !ISO.test(String(a.expiresAt)) || !isRisk(a.maxAutoRisk) || !Array.isArray(a.epics)) return false;
  for (const k of ['repoId', 'issue', 'launcherAppId']) if (typeof a[k] !== 'number') return false;
  for (const k of ['repo', 'awayId', 'seqId', 'targetBranch', 'targetBaseSha', 'policySha', 'expiresAt', 'manifestPath', 'manifestBlob']) {
    if (typeof a[k] !== 'string') return false;
  }
  return a.epics.every((e: Record<string, unknown> | null) =>
    e && typeof e.id === 'string' && typeof e.planPath === 'string' && typeof e.planBlob === 'string'
    && isStrs(e.dependsOn) && isStrs(e.scope) && isStrs(e.protectedAllow) && isRisk(e.risk));
}

export function parseAuthorityComment(body: string): Authority | undefined {
  if (!body.startsWith(MARKER)) return undefined;
  const m = /\n```json\n(.*?)\n```/s.exec(body);
  if (!m) return undefined;
  try {
    const a: unknown = JSON.parse(m[1]);
    return isAuthority(a) ? a : undefined;
  } catch {
    return undefined;
  }
}

export function lastSeen(body: string): number | undefined {
  const m = /^Last seen: (\S+)/m.exec(body);
  const t = m && ISO.test(m[1]) ? Date.parse(m[1]) : NaN;
  return Number.isNaN(t) ? undefined : t;
}

const unedited = (c: Comment) => c.lastEditedAt === null && c.updatedAt === c.createdAt;

// Every time comparison is written so that an unparseable date (NaN) fails closed.
export function verifyAuthority(issue: IssueFacts, policy: Policy, main: MainFacts, repo: { id: number; fullName: string }, now: number): Verified {
  const fail = (reason: string): Verified => ({ ok: false, reason });
  const bot = policy.launcherBotId;

  if (issue.authorId !== bot) return fail('1: issue not authored by the launcher bot');
  if (!issue.labels.includes('away-run')) return fail('1: issue lacks label away-run');
  if (issue.state !== 'open' || issue.everClosed) return fail('1: issue is or was closed');

  const auths = issue.comments.filter((c) => c.userId === bot && c.body.startsWith(MARKER));
  if (auths.length !== 1) return fail(`2: expected one authority comment, found ${auths.length}`);
  const ac = auths[0];
  if (!unedited(ac)) return fail('2: authority comment edited');
  const a = parseAuthorityComment(ac.body);
  if (!a) return fail('2: authority comment does not parse');
  let rendered: string | undefined;
  try { rendered = renderAuthorityComment(a); } catch { /* unrenderable field: fails below */ }
  if (ac.body !== rendered) return fail('2: authority comment is not the exact rendering of its JSON');
  if (a.repoId !== repo.id || a.repo !== repo.fullName || a.issue !== issue.number) return fail('2: authority is for another repository or issue');
  if (a.launcherAppId !== policy.launcherAppId) return fail('2: authority names another launcher app');
  if (!a.awayId.startsWith(`${a.seqId}-w`) || !/^\d+$/.test(a.awayId.slice(a.seqId.length + 2)) || a.targetBranch !== `integ/${a.seqId}`) {
    return fail('2: authority awayId or targetBranch does not match its seqId');
  }
  const hash = authorityHash(a);

  const approvals = issue.comments.filter((c) => c.body.trimStart().startsWith('approve-away'));
  if (approvals.some((c) => c.userId === bot)) return fail('3: approval ambiguous: approve-away by the launcher bot');
  const human = approvals.filter((c) => c.userId === policy.humanId);
  if (human.length === 0) return fail('3: no approval by the human');
  if (human.length > 1) return fail(`3: approval ambiguous: ${human.length} human approvals`);
  const ap = human[0];
  if (ap.userType !== 'User') return fail('3: approval author is not a User');
  if (!unedited(ap)) return fail('3: approval edited');
  const at = Date.parse(ap.createdAt);
  const expires = Date.parse(a.expiresAt);
  if (!(at > Date.parse(ac.createdAt))) return fail('3: approval predates the authority comment');
  if (!(at < expires)) return fail('3: approval posted after expiry');
  if (ap.body.trim() !== approvalLine(a)) return fail('3: approval line does not match the authority');

  if (main.policySha !== a.policySha) return fail('4: policy changed since the authority was issued');

  if (!main.baseOnMain) return fail('4b: targetBaseSha is not an ancestor of main');
  if (main.manifestBlob !== a.manifestBlob) return fail('4b: manifest blob differs from main');
  let manifest: Record<string, unknown>[];
  try {
    manifest = JSON.parse(main.manifestJson ?? '').epics;
    if (!Array.isArray(manifest)) throw new Error();
  } catch {
    return fail('4b: manifest on main does not parse');
  }
  for (const e of a.epics) {
    const m = manifest.find((x) => x?.id === e.id);
    if (!m) return fail(`4b: epic ${e.id} not in manifest`);
    const want = { plan: m.plan, scope: m.scope, protectedAllow: m.protectedAllow ?? [], risk: m.risk ?? 'high', dependsOn: m.dependsOn ?? [] };
    const got = { plan: e.planPath, scope: e.scope, protectedAllow: e.protectedAllow, risk: e.risk, dependsOn: e.dependsOn };
    if (canonical(want) !== canonical(got)) return fail(`4b: epic ${e.id} differs from manifest`);
    if (main.planBlobs[e.planPath] !== e.planBlob) return fail(`4b: plan blob for ${e.id} differs from main`);
  }

  if (!(now < expires - policy.marginSeconds * 1000)) return fail('5: authority expired');
  if (!(expires - at <= policy.maxWindowMinutes * 60_000)) return fail('5: authority window exceeds maxWindowMinutes');

  const seen = lastSeen(issue.body);
  if (seen === undefined || !(now - seen <= policy.staleAfterMinutes * 60_000)) return fail('6: launcher heartbeat stale or missing');
  if (seen > now + 120_000) return fail('6: launcher heartbeat is in the future');

  return { ok: true, authority: a, hash };
}
