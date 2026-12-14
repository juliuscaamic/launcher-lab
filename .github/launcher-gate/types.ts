export type Risk = 'low' | 'standard' | 'high' | 'critical';
export const RISKS: Risk[] = ['low', 'standard', 'high', 'critical'];
export interface EpicAuthority { id: string; planPath: string; planBlob: string; dependsOn: string[]; scope: string[]; protectedAllow: string[]; risk: Risk }
export interface Authority { v: 1; repoId: number; repo: string; issue: number; awayId: string; seqId: string; targetBranch: string; targetBaseSha: string; policySha: string; launcherAppId: number; expiresAt: string; maxAutoRisk: Risk; manifestPath: string; manifestBlob: string; epics: EpicAuthority[] }
export interface Comment { id: number; userId: number; userType: string; body: string; createdAt: string; updatedAt: string; lastEditedAt: string | null }
export interface IssueFacts { number: number; authorId: number; labels: string[]; state: 'open' | 'closed'; everClosed: boolean; body: string; comments: Comment[] }
export interface Policy { policyVersion: number; jobs: { workflow: string; heartbeat: string }[]; humanId: number; humanLogin: string; launcherBotId: number; launcherAppId: number; gateLogin: string; mode: 'shadow' | 'live'; autoMergeMax: Risk; maxWindowMinutes: number; marginSeconds: number; staleAfterMinutes: number; maxFiles: number; requiredChecks: string[]; tipChecks: string[]; riskRules: { glob: string; risk: Risk }[]; protectedPaths: string[]; contentSignals: string[]; productionUrl?: string; vercelSender?: { login: string; id: number }; jobStaleMinutes: number; containment: { workflow: string; action: 'disable' }[] }
export interface MainFacts { policySha: string; baseOnMain: boolean; manifestBlob?: string; manifestJson?: string; planBlobs: Record<string, string | undefined> }
export type Verified = { ok: true; authority: Authority; hash: string } | { ok: false; reason: string };

export const PROTOCOL = 1;
// Universal floors: parsePolicy merges these into every policy so a project cannot remove them.
export const FLOOR_CHECKS = ['base-tests', 'preview'];
export const FLOOR_CRITICAL = ['.github/**', '.claude/**', 'CLAUDE.md', 'AGENTS.md', 'vercel.json', '**/.env*'];
// Mirrors src/config.ts DEFAULT_PROTECTED_PATHS (gate/ cannot import src/; a test keeps them in step) plus the two gate paths.
export const FLOOR_PROTECTED = [
  '.github/**', '.claude/**', 'CLAUDE.md', 'AGENTS.md',
  '.husky/**', '.gitattributes', '.gitmodules',
  '**/.env*', '.npmrc', '**/.mcp.json',
  'tsconfig*.json', 'eslint.config.*', 'vitest.config.*', 'playwright.config.*', 'jest.config.*',
  '.github/launcher-policy.json', '.github/launcher-gate/**',
];
export const FLOOR_SIGNALS = ['\\.(skip|only)\\(', 'process\\.env\\.CI'];
