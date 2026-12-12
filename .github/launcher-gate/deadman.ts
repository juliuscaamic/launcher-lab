import { Api, loadPolicy } from './github.ts';
import { lastSeen } from './authority.ts';
import { GITHUB_ACTIONS_BOT } from './incident.ts';
import type { Policy } from './types.ts';

const MARKER = '<!-- launcher-deadman -->';
// ponytail: the launcher writes "Last seen" only after approval; until then allow its default approval wait (approvalTimeoutMinutes 15). A longer configured wait can still alert early.
const APPROVAL_WAIT_MS = 15 * 60_000;

// Alert only (spec 7.7): one comment per stale open away-run issue, deduplicated by MARKER.
export async function deadman(api: Api, fullName: string, policy: Policy, now: number): Promise<number[]> {
  const r = `/repos/${fullName}`;
  const alerted: number[] = [];
  for (const i of await api.all<{ number: number; body?: string; created_at?: string; pull_request?: unknown; user?: { id?: number } }>(`${r}/issues?labels=away-run&state=open&per_page=100`)) {
    if (i.pull_request || i.user?.id !== policy.launcherBotId) continue;
    const body = i.body ?? '';
    const created = Date.parse(i.created_at ?? '');
    const seen = /^Last seen: /m.test(body) ? lastSeen(body) : Number.isNaN(created) ? undefined : created + APPROVAL_WAIT_MS;
    if (seen !== undefined && now - seen <= policy.staleAfterMinutes * 60_000) continue;
    const comments = await api.all<{ body?: string; user?: { id?: number } }>(`${r}/issues/${i.number}/comments?per_page=100`);
    if (comments.some((c) => c.user?.id === GITHUB_ACTIONS_BOT && c.body?.includes(MARKER))) continue;
    await api.post(`${r}/issues/${i.number}/comments`, {
      body: `${MARKER}\n@${policy.humanLogin} the launcher heartbeat on this away run is older than ${policy.staleAfterMinutes} minutes. The launcher may be offline.`,
    });
    alerted.push(i.number);
  }
  return alerted;
}

if (import.meta.main) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GATE_POLICY } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GATE_POLICY) {
    console.error('deadman: GITHUB_TOKEN, GITHUB_REPOSITORY and GATE_POLICY are required');
    process.exit(1);
  }
  let policy: Policy;
  try { policy = loadPolicy(GATE_POLICY); } catch (e) {
    console.error(`deadman: ${(e as Error).message}; fix .github/launcher-policy.json`);
    process.exit(1);
  }
  deadman(new Api(GITHUB_TOKEN), GITHUB_REPOSITORY, policy, Date.now())
    .then((n) => console.log(`deadman: alerted ${n.length ? n.join(', ') : 'none'}`))
    .catch((e) => { console.error(`deadman: ${(e as Error).message}`); process.exit(1); });
}
