import { greet } from '../src/greet.ts';

export function GET(_request: Request): Response {
  return new Response(greet('lab'));
}
