import { greet } from '../src/greet.js';

export function GET(_request: Request): Response {
  return new Response(greet('lab'));
}
