import { test } from 'node:test';

// Live check C10: keeps ci running well past the Vercel build. Removed after the check.
test('slow on purpose (C10)', async () => {
  await new Promise((r) => setTimeout(r, 180_000));
});
