import { startQuery } from '../graphql';

// Writes through another name for `p` (or its first element) that the compiler follows
// with certainty: a function that returns what it closes over, an array pattern over a
// literal, a rest copy's member, `call`, a spread copy's element. Each writes `n` after
// the query starts, then reads `p.n` (or `p[0]!.n`): every one is an error. Other ways
// to share an object compile, and the development check catches them (fieldWritesCaught.ts).

type Box = { n: number };

function bump(o: Box) {
  o.n++;
}

export function Closure(p: Box) { const q = startQuery(); const get = () => p; get().n++; return q.todos({ limit: p.n }).length; }
export function ArrayPattern(p: Box) { const q = startQuery(); const [a] = [p]; a!.n++; return q.todos({ limit: p.n }).length; }
export function RestMember(p: Box) { const q = startQuery(); const { ...rest } = { a: p }; rest.a.n++; return q.todos({ limit: p.n }).length; }
export function CallMethod(p: Box) { const q = startQuery(); bump.call(undefined, p); return q.todos({ limit: p.n }).length; }
export function AliasSpread(p: Box[]) { const q = startQuery(); [...p][0]!.n++; return q.todos({ limit: p[0]!.n }).length; }
