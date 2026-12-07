import { defineQuery } from '../graphql';

/** Not the field's arguments: what to write instead. */
export const extra = defineQuery((query, args: { id: string; locale: string }) => query.todo(args));
export const optionalId = defineQuery((query, args: { id?: string }) => query.todo(args));
export const loose = defineQuery((query, args: Record<string, string>) => query.todo(args as { id: string }));
