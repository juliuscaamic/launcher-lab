# Plan: welcome (S6 pilot, epic s6b)

## Task 1: welcome
- In `src/greet.ts`, add this line below `farewell` and leave the existing lines unchanged:
  ```ts
  export const welcome = (name: string): string => `Welcome, ${name}!`;
  ```
- In `test/greet.test.ts`, import `welcome` alongside `greet` and `farewell` and add `test('welcome', () => assert.equal(welcome('x'), 'Welcome, x!'));`
- Run `npm test` and confirm all three tests pass.
- Change no other file.
- Commit: `feat: add welcome`.

After the task, print the completion marker line as instructed in your prompt.
