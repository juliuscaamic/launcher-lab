# Plan: maskToken (S6 pilot, epic s6c)

## Task 1: mask helper
- In `src/auth/token.ts`, add this line below `isValidToken` and leave `isValidToken` unchanged:
  ```ts
  export const maskToken = (t: string): string => `${t.slice(0, 4)}…`;
  ```
- Change no other file (tests are outside this epic's scope).
- Run `node -e "import('./src/auth/token.ts').then(m => console.log(m.maskToken('abcdef')))"` and confirm it prints `abcd…`.
- Commit: `feat: add maskToken`.

After the task, print the completion marker line as instructed in your prompt.
