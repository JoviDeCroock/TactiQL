type Key_eFn = (t: { text: string }) => string;
export const key_e: Key_eFn = (t) => t.text;
type Cmp_eFn = (a: { text: string }, b: { text: string }) => number;
export const cmp_e: Cmp_eFn = (a, b) => a.text.localeCompare(b.text);
