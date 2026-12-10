# Plan: tighten isValidToken (S4 pilot 1, epic p1c)

## Task 1: token check
- In `src/auth/token.ts`, change `isValidToken` so it accepts exactly 32 lowercase hex characters: the regular expression becomes `/^[a-f0-9]{32}$/`.
- Change no other file (tests are outside this epic's scope).
- Run `node -e "import('./src/auth/token.ts').then(m => console.log(m.isValidToken('a'.repeat(32)), m.isValidToken('g'.repeat(32)), m.isValidToken('a'.repeat(16))))"` and confirm it prints `true false false`.
- Commit: `fix: tighten isValidToken to 32 hex characters`.

After the task, print the completion marker line as instructed in your prompt.
