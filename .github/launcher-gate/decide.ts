import { matchesAny } from './glob.ts';
import { parseAuthorityComment, verifyAuthority } from './authority.ts';
import { classify, type PrFile } from './risk.ts';
import { RISKS } from './types.ts';
import type { Authority, IssueFacts, MainFacts, Policy, Risk } from './types.ts';

// Deliberately no PR body or title: nothing the PR author writes can influence the decision (X15).
export interface PrFacts { number: number; state: string; authorId: number; baseRef: string; headRef: string; headSha: string; headRepo: string; changedFiles: number; files: PrFile[]; checks: { name: string; headSha: string; conclusion: string | null }[]; blobsAtHead: Record<string, string | undefined> }
export interface TargetFacts { tipSha: string; baseIsAncestor: boolean; history: { sha: string; mergedById?: number; mergedByLogin?: string; prBase?: string }[]; mergedEpics: Record<string, { mergeSha: string; ancestorOfTip: boolean }>; tipCi: string }
export interface GateInputs { repo: { id: number; fullName: string }; policy: Policy; main: MainFacts; issues: IssueFacts[]; pr: PrFacts; ciHeadSha: string; target: TargetFacts; watchdogRuns: string[] }
export interface Decision { decision: 'merge' | 'would-merge' | 'refuse' | 'pending'; risk?: Risk; epicId?: string; hash?: string; reasons: string[] }

export const issueAuthority = (issue: IssueFacts, botId: number): Authority | undefined =>
  issue.comments.filter((c) => c.userId === botId).map((c) => parseAuthorityComment(c.body)).find((a) => a !== undefined);

// §7.3: the PR body is never trusted; the issue is found from the PR's base.
export function selectIssue(issues: IssueFacts[], targetBranch: string, botId: number): IssueFacts | string {
  const found = issues.filter((x) => x.authorId === botId && x.labels.includes('away-run') && x.state === 'open' && !x.everClosed
    && issueAuthority(x, botId)?.targetBranch === targetBranch);
  return found.length === 1 ? found[0] : `found ${found.length} open never-closed away-run issues for ${targetBranch}, need exactly 1`;
}

const lte = (a: Risk, b: Risk) => RISKS.indexOf(a) <= RISKS.indexOf(b);

export function decide(i: GateInputs, now: number): Decision {
  const { policy, pr, target } = i;
  const reasons: string[] = [];
  const no = (r: string) => { reasons.push(r); };

  // 1. Authority. If it fails, the unverified record still lets the remaining checks report; the decision is refuse regardless.
  const issue = selectIssue(i.issues, pr.baseRef, policy.launcherBotId);
  let a: Authority | undefined;
  let hash: string | undefined;
  if (typeof issue === 'string') no(`authority: ${issue}`);
  else {
    const v = verifyAuthority(issue, policy, i.main, i.repo, now);
    if (v.ok) ({ authority: a, hash } = v);
    else { no(`authority: ${v.reason}`); a = issueAuthority(issue, policy.launcherBotId); }
  }

  // 2. State, base, head, author, epic.
  if (pr.state !== 'open') no('PR is not open');
  // Only PRs into the authority's integ/** branch are decided; a PR into main is the human's review, never the gate's.
  if (!pr.baseRef.startsWith('integ/') || pr.baseRef !== a?.targetBranch) no(`base ${pr.baseRef} is not the authority's target branch`);
  if (pr.headRepo !== i.repo.fullName) no(`head is from a fork (${pr.headRepo})`);
  if (pr.authorId !== policy.launcherBotId) no('PR author is not the launcher bot');
  const prefix = `launch/${a?.seqId}-`;
  const rest = a && pr.headRef.startsWith(prefix) ? pr.headRef.slice(prefix.length) : undefined;
  const ids = rest === undefined ? [] : [rest, /^a\d+-(.+)$/.exec(rest)?.[1]];
  const epics = a ? a.epics.filter((e) => ids.includes(e.id)) : [];
  const epic = epics.length === 1 ? epics[0] : undefined;
  if (!epic) no(`head ${pr.headRef} names no single epic in the authority`);

  // 3. Head SHA.
  if (i.ciHeadSha !== pr.headSha) no(`CI ran on ${i.ciHeadSha}, not the PR head ${pr.headSha}`);

  // 4. Required checks.
  // §9.3: missing or still running is pending, not a refusal, unless something else already refuses.
  const pending: string[] = [];
  for (const name of policy.requiredChecks) {
    const runs = pr.checks.filter((c) => c.name === name && c.headSha === pr.headSha);
    if (runs.length === 0) pending.push(`required check ${name} missing on head`);
    else if (runs.some((c) => c.conclusion !== null && c.conclusion !== 'success')) no(`required check ${name} not success on head`);
    else if (runs.some((c) => c.conclusion === null)) pending.push(`required check ${name} still in progress on head`);
  }

  // §7.2/§9.3: no watchdog run in progress for the issue means monitoring is unknown.
  if (typeof issue !== 'string' && !i.watchdogRuns.includes(`watchdog #${issue.number}`)) no(`monitoring: no watchdog running for issue #${issue.number}`);

  // 5. Scope, same rule as src/scope.ts.
  if (epic) {
    for (const p of pr.files.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path]))) {
      if (matchesAny(p, policy.protectedPaths, 'i') && !matchesAny(p, epic.protectedAllow)) no(`${p}: protected`);
      else if (!matchesAny(p, epic.scope)) no(`${p}: outside scope`);
    }
  }

  // 6. Plan and manifest blobs at head.
  if (epic && pr.blobsAtHead[epic.planPath] !== epic.planBlob) no(`plan blob at head differs for ${epic.id}`);
  if (!a || pr.blobsAtHead[a.manifestPath] !== a.manifestBlob) no('manifest blob at head differs');

  // 7. Dependencies.
  if (epic) {
    for (const d of epic.dependsOn) {
      const m = target.mergedEpics[d];
      if (!m) no(`dependency ${d} not merged`);
      else if (!m.ancestorOfTip) no(`dependency ${d} merge is not an ancestor of the target tip`);
    }
  }
  // A completed non-success tip is expected for a repair: it branches from main, which carries the bug. The gate still refuses.
  if (target.tipCi !== 'success') no(`CI on target tip is ${target.tipCi}, not success${['pending', 'missing'].includes(target.tipCi) ? '' : ': a repair over a failing tip needs human review'}`);

  // 8. Target history.
  if (!target.baseIsAncestor) no('history: targetBaseSha is not an ancestor of the target tip');
  for (const h of target.history) {
    const byTrusted = (h.mergedById !== undefined && h.mergedById === policy.humanId) || (!!h.mergedByLogin && h.mergedByLogin === policy.gateLogin);
    if (h.prBase !== pr.baseRef || !byTrusted) no(`history: ${h.sha} is not a merge into ${pr.baseRef} by the gate or the human`);
  }

  // 9. Risk.
  let risk: Risk | undefined;
  if (epic) {
    const c = classify(pr.files, pr.changedFiles, policy, epic.risk);
    risk = c.risk;
    if (!c.complete) c.reasons.filter((r) => r.startsWith('incomplete')).forEach(no);
    if (!lte(risk, 'standard')) no(`risk ${risk} is never auto-merged: ${c.reasons.join('; ')}`);
    if (a && !lte(risk, a.maxAutoRisk)) no(`risk ${risk} exceeds maxAutoRisk ${a.maxAutoRisk}`);
    if (!lte(risk, policy.autoMergeMax)) no(`risk ${risk} exceeds autoMergeMax ${policy.autoMergeMax}`);
  }

  // 10. Mode.
  const decision: Decision['decision'] = reasons.length ? 'refuse' : pending.length ? 'pending' : policy.mode === 'live' ? 'merge' : 'would-merge';
  // Without a verified authority, risk and epic came from unverified data: do not report them.
  if (decision === 'pending') reasons.push(...pending);
  return hash ? { decision, risk, epicId: epic?.id, hash, reasons } : { decision, reasons };
}
