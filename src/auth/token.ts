export const isValidToken = (t: string): boolean => /^[a-f0-9]{32}$/.test(t);
