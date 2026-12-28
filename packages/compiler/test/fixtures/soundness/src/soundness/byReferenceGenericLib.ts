export const key_b = <U extends { text: string }>(t: U): string => t.text;
export const cmp_b = <U extends { text: string }>(a: U, b: U): number => a.text.localeCompare(b.text);
