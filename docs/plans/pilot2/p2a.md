# Plan: shout (S4 pilot 2, epic p2a)

## Task 1: shout
- In `src/greet.ts`, add this line below the existing exports and leave them unchanged:
  ```ts
  export const shout = (s: string): string => `${s.toUpperCase()}!`;
  ```
- In `test/greet.test.ts`, import `shout` alongside the existing imports and add `test('shout', () => assert.equal(shout('hi'), 'HI!'));`
- Run `npm test` and confirm all tests pass.
- Change no other file.
- Commit: `feat: add shout`.

After the task, print the completion marker line as instructed in your prompt.
