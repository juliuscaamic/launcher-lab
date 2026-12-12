import { greet } from '../src/greet.js';

export function GET(_request: Request): Response {
  const got = greet('lab');
  if (got !== 'Hello, lab!') return Response.json({ ok: false, why: `greet returned ${JSON.stringify(got)}` }, { status: 500 });
  return Response.json({ ok: true });
}
