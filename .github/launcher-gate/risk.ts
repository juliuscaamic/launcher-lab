import { matchesAny } from './glob.ts';
import { RISKS, type Policy, type Risk } from './types.ts';

export interface PrFile { path: string; previousPath?: string; status: 'added' | 'modified' | 'removed' | 'renamed' | string; patch?: string; binary: boolean }

export const maxRisk = (...r: Risk[]): Risk => r.reduce((a, b) => (RISKS.indexOf(b) > RISKS.indexOf(a) ? b : a), 'low' as Risk);

const isTest = (p: string) => matchesAny(p, ['test/**', '**/*.test.*', '**/*.spec.*'], 'i');
export const isVerification = (p: string) => matchesAny(p, ['test/**', '**/*.test.*', '**/*.spec.*', '**/__mocks__/**', 'scripts/**'], 'i');

export function classify(files: PrFile[], changedFiles: number, policy: Policy, declared: Risk): { risk: Risk; complete: boolean; reasons: string[] } {
  const reasons: string[] = [];
  let risk: Risk = RISKS.includes(declared) ? declared : 'high';
  const bump = (path: string, r: Risk, why: string) => {
    risk = maxRisk(risk, r);
    if (r === 'high' || r === 'critical') reasons.push(`${path}: ${r} (${why})`);
  };
  const byPath = (path: string) => {
    const rule = policy.riskRules.find((x) => matchesAny(path, [x.glob], 'i'));
    if (rule) bump(path, rule.risk, `rule ${rule.glob}`);
    else bump(path, 'high', 'unclassified');
  };
  for (const file of files) {
    byPath(file.path);
    if (file.previousPath) byPath(file.previousPath);
    const paths = [file.path, file.previousPath ?? file.path];
    if ((file.status === 'removed' || file.status === 'renamed') && paths.some(isTest)) bump(file.path, 'high', `${file.status} test file`);
    if (file.binary) bump(file.path, 'high', 'binary');
    else if (file.status !== 'removed' && file.patch === undefined) bump(file.path, 'high', 'no patch');
    if (file.patch !== undefined && file.status !== 'removed' && isVerification(file.path) && file.patch.split('\n').some((l) => l.startsWith('-'))) bump(file.path, 'high', 'existing test lines changed');
    if (file.patch !== undefined && isTest(file.path)) {
      const added = file.patch.split('\n').filter((l) => l.startsWith('+'));
      const sig = policy.contentSignals.find((s) => added.some((l) => new RegExp(s).test(l)));
      if (sig) bump(file.path, 'high', `content signal ${sig}`);
    }
  }
  const complete = files.length === changedFiles && changedFiles <= policy.maxFiles;
  if (files.length !== changedFiles) reasons.push(`incomplete: ${files.length} of ${changedFiles} files listed`);
  else if (!complete) reasons.push(`incomplete: ${changedFiles} files exceeds max ${policy.maxFiles}`);
  return { risk, complete, reasons };
}
