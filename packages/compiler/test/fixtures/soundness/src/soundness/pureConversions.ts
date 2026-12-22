import { defineQuery, startPages, startQuery, type User } from '../graphql';

// A conversion of the language's in an argument is computed where the query starts, as it would be one line earlier
// (`const n = Number(limit)`): a global built-in that runs no code of the program on the primitives it is given, and
// a method of a value the checker types as a primitive.

export function PureNumber(limit: string) {
  return startQuery().todos({ limit: Number(limit) }).length;
}

export function PureParsed(limit: string, offset: string) {
  return startQuery().todos({ limit: parseInt(limit, 10), offset: Number.parseFloat(offset) }).length;
}

export function PureMath(a: number, b: number) {
  return startQuery().todos({ limit: Math.min(Math.floor(a), Math.max(b, 1)) }).length;
}

export function PureTrimmed(text: string) {
  return startQuery().search({ text: text.trim().toLowerCase().slice(0, 4) }).length;
}

export function PureStringOf(n: number, flag: boolean) {
  return startQuery().search({ text: String(n) + n.toString() + String(flag) }).length;
}

// Optional: `text?.trim()` is undefined where `text` is, as the code reads it.
export function PureOptional(text: string | undefined) {
  return startQuery().todos({ limit: text?.trim().length }).length;
}

// What may throw (`toFixed(digits)` with digits out of range, `encodeURIComponent` of a lone surrogate) is computed early
// only where nothing before its read may throw first: here nothing does.
export function PureThrowing(n: number, digits: number, text: string) {
  return startQuery().search({ text: n.toFixed(digits) + encodeURIComponent(text) }).length;
}

// A guard: `Boolean(show)` is computed where the query starts and becomes the `@include` variable.
export function PureGuard(show: string) {
  const q = startQuery();
  return Boolean(show) ? q.todo({ id: '1' })?.text : null;
}

// A definition computes its variables from its argument.
export const pureDefined = defineQuery((query, limit: string) => query.todos({ limit: Number(limit) }).map((todo) => todo.text));

export function PureDefinition(limit: string) {
  return startQuery(pureDefined, limit);
}

// A feed's page function: values it captures are computed when a page is requested.
export function PureFeed(size: string) {
  const feed = startPages(
    (query, after: string | null = null) => query.todoPages({ first: Number(size), after }).edges.map((edge) => edge.node),
    () => null,
  );
  return feed.pages.flat().map((todo) => todo.text);
}

// A function that receives data: an argument computed from its props by a conversion is a fragment argument, which the
// caller computes from what it passes (a literal is folded into the document).
function pureAvatarOf(user: User, size: string, label: string) {
  return [user.avatar({ size: Math.max(Number(size), 8) }), user.todoPages({ first: label.trim().length }).edges.length];
}

export function PureFragmentLiteral() {
  return startQuery().todos({ limit: 1 }).map((todo) => todo.author && pureAvatarOf(todo.author, '16', ' ab '));
}

export function PureFragmentPassed(size: string, label: string) {
  return startQuery().todos({ limit: 1 }).map((todo) => todo.author && pureAvatarOf(todo.author, size, label));
}
