// Own matcher: node's matchesGlob never lets * or ** match dot segments, so protected globs fail open.
// ponytail: no brace/class syntax, add if patterns ever need it.
export function globToRegExp(glob: string, flags = ''): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, `s${flags}`);
}

export const matchesAny = (path: string, globs: string[], flags?: string): boolean =>
  globs.some((g) => globToRegExp(g, flags).test(path));
