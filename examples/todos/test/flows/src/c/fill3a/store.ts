import type { Todo, User } from '../../graphql';
export const cache: Todo[] = [];
export const byId = new Map<string, Todo>();
export const users = new Set<User>();
