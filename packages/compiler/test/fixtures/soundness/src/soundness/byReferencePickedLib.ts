import type { Todo } from '../graphql';

export const key_c = (t: Pick<Todo, 'text'>): string => t.text;
export const cmp_c = (a: Pick<Todo, 'text'>, b: Pick<Todo, 'text'>): number => a.text.localeCompare(b.text);
