export const isValidToken = (t: string): boolean => /^[a-f0-9]{32}$/.test(t);
export const maskToken = (t: string): string => `${t.slice(0, 4)}…`;
