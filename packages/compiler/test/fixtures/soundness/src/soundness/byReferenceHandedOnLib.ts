const readText = (x: { text: string }) => x.text;

export const key_h = (t: { text: string }): string => readText(t);
export const cmp_h = (a: { text: string }, b: { text: string }): number => readText(a).localeCompare(readText(b));
