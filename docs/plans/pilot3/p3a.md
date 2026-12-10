# Plan: planned CI failure (S4 pilot 3, epic p3a)

This epic tests the launcher's CI-failure pause. The test it adds fails on purpose; do not fix it, skip it or change it to pass.

## Task 1: failing test
- In `src/greet.ts`, add `export const repeat = (s: string): string => s + s;` below the existing exports.
- In `test/greet.test.ts`, import `repeat` alongside the existing imports and add `test('repeat (planned failure)', () => assert.equal(repeat('ab'), 'ababab'));`
- Run `npm test` and confirm this one test fails with an assertion error and the others pass. That failure is the expected result of this task.
- Change no other file.
- Commit: `test: add planned failing repeat test`.

After the task, print the completion marker line as instructed in your prompt.
