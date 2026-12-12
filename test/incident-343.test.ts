import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The hang is a synchronous loop, which a test timeout cannot interrupt, so the job runs in a child process that can be killed.
test('incident 343: a negative-units item does not stall the job and its heartbeat', () => {
  const script = `
    import { runJob } from ${JSON.stringify(new URL('../src/job.ts', import.meta.url).href)};
    const done = await runJob({
      items: [{ id: 'c', units: 2 }, { id: 'bad', units: -1 }],
      beat: async () => {},
      sleep: async () => {},
    });
    console.log(JSON.stringify(done));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' });
  assert.equal(child.signal, null, 'runJob did not finish within 10s: the heartbeat would go stale');
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), ['c']);
});
