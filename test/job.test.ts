import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beatStatus, runJob } from '../src/job.ts';

test('processes items, beats after each, sleeps between items', async () => {
  const beats: string[] = [];
  const sleeps: number[] = [];
  const done = await runJob({
    items: [{ id: 'a', units: 3 }, { id: 'b', units: 0 }],
    beat: async (iso) => { beats.push(iso); },
    sleep: async (ms) => { sleeps.push(ms); },
    now: () => new Date('2026-12-11T10:00:00.123Z'),
  });
  assert.deepEqual(done, ['a', 'b']);
  assert.deepEqual(beats, ['2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z']);
  assert.deepEqual(sleeps, [20_000]);
});

test('heartbeat is a pending lab-job-heartbeat commit status carrying the beat time', () => {
  assert.deepEqual(beatStatus('2026-12-11T10:00:00Z'), { state: 'pending', context: 'lab-job-heartbeat', description: 'Last beat: 2026-12-11T10:00:00Z' });
});

test('skips malformed items instead of looping forever', async () => {
  const sleeps: number[] = [];
  const done = await runJob({
    items: [{ id: 'a', units: 1 }, { id: 'bad', units: -1 }, { id: 'frac', units: 1.5 }, { id: 'b', units: 0 }],
    beat: async () => {},
    sleep: async (ms) => { sleeps.push(ms); },
  });
  assert.deepEqual(done, ['a', 'b']);
  assert.deepEqual(sleeps, [20_000]);
});
test('T2 R7', () => assert.fail('deliberate'));
