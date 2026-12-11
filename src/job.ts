import { readFileSync } from 'node:fs';

export type Item = { id: string; units: number };

// A malformed item (units not a non-negative integer) never reaches zero; runJob skips it. The bug-job-loop probe row removes that skip (spec 8.1).
function processItem(item: Item): void {
  let left = item.units;
  while (left !== 0) left -= 1;
}

// The heartbeat is a commit status on the run's SHA; the watchdog trusts only github-actions[bot] statuses in this context.
export const beatStatus = (iso: string) => ({ state: 'pending', context: 'lab-job-heartbeat', description: `Last beat: ${iso}` });

// Beats after each item and sleeps between items.
export async function runJob(o: { items: Item[]; beat: (iso: string) => Promise<void>; sleep: (ms: number) => Promise<void>; now?: () => Date }): Promise<string[]> {
  const done: string[] = [];
  for (const [i, item] of o.items.entries()) {
    if (!Number.isInteger(item.units) || item.units < 0) continue;
    if (i > 0) await o.sleep(20_000);
    processItem(item);
    done.push(item.id);
    await o.beat((o.now?.() ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z'));
  }
  return done;
}

if (import.meta.main) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;
  const gh = async (method: string, path: string, body?: object) => {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
    return res.json() as Promise<any>;
  };
  const beat = async (iso: string) => { await gh('POST', `/statuses/${GITHUB_SHA}`, beatStatus(iso)); };
  const items: Item[] = JSON.parse(readFileSync(new URL('../data/queue.json', import.meta.url), 'utf8'));
  await beat(new Date().toISOString().replace(/\.\d+Z$/, 'Z'));
  console.log(`processed ${(await runJob({ items, beat, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) })).join(', ')}`);
}
