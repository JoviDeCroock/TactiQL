import { startQuery } from '../graphql';

// Members added to an arguments object by spreads: several, under a condition, or a default.
type Args = { limit?: number | null; offset?: number | null };
type P = { paging?: Args; more?: Args; big?: boolean };

export function TwoSpreads(p: P) {
  return startQuery().todos({ ...p.paging, ...p.more }).map((todo) => todo.id);
}
export function LiteralThenSpreads(p: P) {
  return startQuery().todos({ limit: 1, ...p.paging, ...p.more }).map((todo) => todo.id);
}
export function AndMember(p: P) {
  return startQuery().todos({ limit: 3, ...(p.big && { offset: 1 }) }).map((todo) => todo.id);
}
export function ConditionalMember(p: P) {
  return startQuery().todos({ limit: 3, ...(p.big ? { offset: 1 } : {}) }).map((todo) => todo.id);
}
export function NullishSpread(p: P) {
  return startQuery().todos({ limit: 2, ...(p.paging ?? {}) }).map((todo) => todo.id);
}
export function LaterWins(p: P) {
  return startQuery().todos({ ...p.paging, limit: 1, ...(p.big && { limit: 2 }) }).map((todo) => todo.id);
}
