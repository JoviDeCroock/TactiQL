export const key_u = (t: unknown): string => (t as { text: string }).text;
export const cmp_u = (a: unknown, b: unknown): number => (a as { text: string }).text.localeCompare((b as { text: string }).text);
