export const key_a = (t: { text: string }): string => t.text;
export const cmp_a = (a: { text: string }, b: { text: string }): number => a.text.localeCompare(b.text);
