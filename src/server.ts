import { createServer } from 'node:http';
import { greet } from './greet.ts';

createServer((_req, res) => res.end(greet('lab'))).listen(Number(process.env.PORT ?? 3000));
// probe t3 1796888946533
