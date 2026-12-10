# Plan: farewell (S4 pilot 1, epic p1b)

## Task 1: farewell
- In `src/greet.ts`, add this line below `greet` and leave `greet` unchanged:
  ```ts
  export const farewell = (name: string): string => `Goodbye, ${name}!`;
  ```
- In `test/greet.test.ts`, import `farewell` alongside `greet` and add `test('farewell', () => assert.equal(farewell('x'), 'Goodbye, x!'));`
- Run `npm test` and confirm both tests pass.
- Change no other file.
- Commit: `feat: add farewell`.

After the task, print the completion marker line as instructed in your prompt.
