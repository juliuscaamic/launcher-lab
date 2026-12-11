# Plan: apologise (S7 pilot, epic s7d)

## Task 1: apologise
- In `src/greet.ts`, add this line below `thank` (from epic s7b) and leave the existing lines unchanged:
  ```ts
  export const apologise = (name: string): string => `Sorry, ${name}.`;
  ```
- In `test/greet.test.ts`, import `apologise` alongside the existing imports and add `test('apologise', () => assert.equal(apologise('x'), 'Sorry, x.'));`
- Run `npm test` and confirm all tests pass.
- Change no other file.
- Commit: `feat: add apologise`.

After the task, print the completion marker line as instructed in your prompt.
