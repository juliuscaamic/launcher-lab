export type Risk = 'low' | 'standard' | 'high' | 'critical';
export const RISKS: Risk[] = ['low', 'standard', 'high', 'critical'];
export interface EpicAuthority { id: string; planPath: string; planBlob: string; dependsOn: string[]; scope: string[]; protectedAllow: string[]; risk: Risk }
export interface Authority { v: 1; repoId: number; repo: string; issue: number; awayId: string; seqId: string; targetBranch: string; targetBaseSha: string; policySha: string; launcherAppId: number; expiresAt: string; maxAutoRisk: Risk; manifestPath: string; manifestBlob: string; epics: EpicAuthority[] }
export interface Comment { id: number; userId: number; userType: string; body: string; createdAt: string; updatedAt: string; lastEditedAt: string | null }
export interface IssueFacts { number: number; authorId: number; labels: string[]; state: 'open' | 'closed'; everClosed: boolean; body: string; comments: Comment[] }
export interface Policy { humanId: number; humanLogin: string; launcherBotId: number; launcherAppId: number; gateLogin: string; mode: 'shadow' | 'live'; autoMergeMax: Risk; maxWindowMinutes: number; marginSeconds: number; staleAfterMinutes: number; maxFiles: number; requiredChecks: string[]; tipChecks: string[]; riskRules: { glob: string; risk: Risk }[]; protectedPaths: string[]; contentSignals: string[]; productionUrl?: string; vercelSender?: { login: string; id: number }; jobStaleMinutes: number; containment: { workflow: string; action: 'disable' }[] }
export interface MainFacts { policySha: string; baseOnMain: boolean; manifestBlob?: string; manifestJson?: string; planBlobs: Record<string, string | undefined> }
export type Verified = { ok: true; authority: Authority; hash: string } | { ok: false; reason: string };
