import type { Risk } from './types.ts';

// Ordered, first match wins. Task 6 copies these into the lab policy file.
export const LAB_RISK_RULES: { glob: string; risk: Risk }[] = [
  ...['.github/**', '.claude/**', 'CLAUDE.md', 'AGENTS.md', 'vercel.json'].map((glob) => ({ glob, risk: 'critical' as Risk })),
  ...['src/auth/**', 'db/migrations/**', 'package.json', 'package-lock.json', '**/*.lock', 'vitest.config.*', 'tsconfig*.json', 'test/fixtures/**', '**/__snapshots__/**', 'test/helpers/**', 'test/**/mocks/**', '**/__mocks__/**', 'test/smoke*', 'scripts/**'].map((glob) => ({ glob, risk: 'high' as Risk })),
  ...['api/**'].map((glob) => ({ glob, risk: 'high' as Risk })),
  ...['src/**', 'test/**', 'docs/plans/**'].map((glob) => ({ glob, risk: 'standard' as Risk })),
  ...['docs/**/*.md', '**/*.css'].map((glob) => ({ glob, risk: 'low' as Risk })),
];
