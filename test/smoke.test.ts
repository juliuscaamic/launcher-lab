import { test } from 'node:test';
import assert from 'node:assert/strict';

const url = `http://localhost:${process.env.PORT ?? 3000}`;

test('server answers', async () => {
  for (let i = 0; ; i++) {
    try {
      assert.equal(await (await fetch(url)).text(), 'Hello, lab!');
      return;
    } catch (e) {
      if (i >= 20) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});
