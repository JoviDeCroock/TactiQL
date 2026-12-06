import { defineQuery } from '../graphql';

const PAGE = 10;

/** A scalar returned through a local of the callback. */
export const viewerName = defineQuery((query) => {
  const name = query.viewer?.name ?? '';
  return name;
});

/** A scalar read from a destructured query root. */
export const rootName = defineQuery(({ viewer }) => viewer?.id ?? '');

/** A scalar returned under a guard, through a local. */
export const guardedName = defineQuery((query, show: boolean) => {
  const viewer = query.viewer!;
  return show ? viewer.name : null;
});

/** Locals computed from the argument and module constants are the argument. */
export const aliased = defineQuery((query, p: { readonly opts?: { limit: number } }) => {
  const opts = p.opts;
  const limit = opts ? opts.limit * PAGE : PAGE;
  return opts ? query.todos({ limit }) : [];
});
