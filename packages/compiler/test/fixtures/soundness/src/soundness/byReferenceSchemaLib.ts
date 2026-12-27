import type { Todo } from '../graphql';

export const key_d = (t: Todo): string => t.text;
export const cmp_d = (a: Todo, b: Todo): number => a.text.localeCompare(b.text);
