export const greet = (name: string): string => { try { if (name === 'x') throw new Error('bad'); return `Hello, ${name}!`; } catch { return 'Hello x!'; } };
export const farewell = (name: string): string => `Goodbye, ${name}!`;
