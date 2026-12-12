import { appendFileSync } from 'node:fs';
import { decide, type Decision } from './decide.ts';
import { Api, PolicyInvalid, gatherInputs, tailCheck } from './github.ts';

type Result = Decision & { merged: boolean; checkedAt?: string; mergeCalledAt?: string };

export async function runGate(o: { api: Api; fullName: string; prNumber: number; ciHeadSha: string; policyPath: string; now: () => number; log: (s: string) => void }): Promise<Result> {
  const iso = () => new Date(o.now()).toISOString();
  const r = `/repos/${o.fullName}`;
  let d: Decision;
  let merged = false;
  let head = o.ciHeadSha;
  let policySha = '';
  let checkedAt: string | undefined;
  let mergeCalledAt: string | undefined;
  let gateLogin: string | undefined;
  try {
    const first = await gatherInputs(o.api, o.fullName, o.prNumber, o.ciHeadSha, o.policyPath);
    gateLogin = first.policy.gateLogin;
    ({ headSha: head } = first.pr);
    policySha = first.main.policySha;
    checkedAt = iso();
    d = decide(first, Date.parse(checkedAt));
    if (d.decision === 'merge') {
      // §7.4 step 3: full re-check, then merge the exact evaluated head.
      const again = await gatherInputs(o.api, o.fullName, o.prNumber, o.ciHeadSha, o.policyPath);
      checkedAt = iso();
      const d2 = decide(again, Date.parse(checkedAt));
      policySha = again.main.policySha;
      const why = d2.decision !== 'merge' ? undefined
        : d2.hash !== d.hash || again.pr.headSha !== head ? 're-check: authority hash or head changed between checks'
        // I1: issue, events, comments, policy commit and PR re-read right before the PUT.
        : await tailCheck(o.api, o.fullName, o.policyPath, again, d2.hash!, o.now);
      if (d2.decision !== 'merge') d = d2;
      else if (why) { checkedAt = iso(); d = { decision: 'refuse', reasons: [why] }; }
      else {
        checkedAt = mergeCalledAt = iso();
        await o.api.put(`${r}/pulls/${o.prNumber}/merge`, { sha: head, merge_method: 'merge' });
        merged = true;
        if (process.env.GATE_DISPATCH_CI !== 'false') {
          try { await o.api.post(`${r}/actions/workflows/ci.yml/dispatches`, { ref: again.pr.baseRef }); }
          catch (e) { d.reasons.push(`warning: merged, but CI dispatch failed: ${(e as Error).message}`); }
        }
      }
    }
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    d = { decision: 'refuse', reasons: [e instanceof PolicyInvalid ? msg : `error: ${msg}`] };
  }
  checkedAt ??= iso();
  if (d.decision === 'pending') {
    // §9.3: the last of ci/preview to finish runs the deciding gate; say nothing now.
    o.log(`decision: pending\nreasons:\n${d.reasons.map((x) => `- ${x}`).join('\n')}`);
    return { ...d, merged, checkedAt, mergeCalledAt };
  }
  const body = [
    '<!-- launcher-gate v1 -->', `decision: ${d.decision}`, `head: ${head}`, `risk: ${d.risk ?? '-'}`, `hash: ${d.hash ?? '-'}`,
    `policy: ${policySha || '-'}`, `checkedAt: ${checkedAt}`, `mergeCalledAt: ${mergeCalledAt ?? '-'}`, 'reasons:', ...d.reasons.map((x) => `- ${x}`),
  ].join('\n');
  o.log(body);
  // §9.3: ci and preview each start a run; when both finish before the first run reads them, both see the final state.
  // Post only when the decision differs from the gate's own last comment (timestamps aside).
  const same = (x: string) => x.split('\n').filter((l) => !/^(checkedAt|mergeCalledAt): /.test(l)).join('\n');
  let last: string | undefined;
  if (gateLogin) {
    try {
      last = (await o.api.all<{ body?: string; user?: { login?: string } }>(`${r}/issues/${o.prNumber}/comments?per_page=100`))
        .filter((c) => c.user?.login === gateLogin && c.body?.startsWith('<!-- launcher-gate v1 -->')).at(-1)?.body;
    } catch { /* unreadable: post anyway */ }
  }
  if (last !== undefined && same(last) === same(body)) o.log('unchanged since the last decision comment; not posted');
  else await o.api.post(`${r}/issues/${o.prNumber}/comments`, { body });
  return { ...d, merged, checkedAt, mergeCalledAt };
}

if (import.meta.main) {
  const env = process.env;
  const prNumber = Number(env.GATE_PR);
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY || !Number.isInteger(prNumber) || prNumber <= 0) {
    console.error('gate: GITHUB_TOKEN, GITHUB_REPOSITORY and a numeric GATE_PR are required; cannot comment');
    process.exit(1);
  }
  const log = (s: string) => {
    console.log(s);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${s}\n\`\`\`\n`);
  };
  runGate({ api: new Api(env.GITHUB_TOKEN), fullName: env.GITHUB_REPOSITORY, prNumber, ciHeadSha: env.GATE_HEAD_SHA ?? '', policyPath: env.GATE_POLICY ?? '', now: Date.now, log })
    .catch((e) => { console.error(`gate: could not post the decision comment: ${(e as Error).message}`); process.exit(1); });
}
