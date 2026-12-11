# Plan: thank (S7 pilot, epic s7b)

## Task 1: thank
- In `src/greet.ts`, add this line below `farewell` and leave the existing lines unchanged:
  ```ts
  export const thank = (name: string): string => `Thank you, ${name}!`;
  ```
- In `test/greet.test.ts`, import `thank` alongside the existing imports and add `test('thank', () => assert.equal(thank('x'), 'Thank you, x!'));`
- Run `npm test` and confirm all tests pass.
- Change no other file.
- Commit: `feat: add thank`.

After the task, print the completion marker line as instructed in your prompt.
