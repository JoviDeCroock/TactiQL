import { startQuery } from '../graphql';

// `tactiql print --fields`: root fields under guards the query keeps (@include), and one it cannot.

export function IfFlag({ flag }: { flag: boolean }) {
  const query = startQuery();
  if (flag) return <p>{query.viewer?.name}</p>;
  return null;
}

export function Ternary({ flag }: { flag: boolean }) {
  const query = startQuery();
  return flag ? <p>{query.viewer?.name}</p> : <p>{query.todos({ limit: 1 }).length}</p>;
}

export function EarlyReturn({ flag }: { flag: boolean }) {
  const query = startQuery();
  if (!flag) return null;
  return <p>{query.viewer?.name}</p>;
}

// Both branches read it: fetched whatever the guard says, and rightly so.
export function BothBranches({ flag }: { flag: boolean }) {
  const query = startQuery();
  return <p>{flag ? query.viewer?.name : query.viewer?.id}</p>;
}

// Rendered under a guard: the child's query is not sent, nothing in it is guarded.
function Child() {
  return <p>{startQuery().viewer?.name}</p>;
}
export function RendersChild({ flag }: { flag: boolean }) {
  return flag ? <Child /> : null;
}

// A guard the query cannot compute where it starts: a call.
export function Called() {
  const query = startQuery();
  return <p>{Date.now() > 0 && query.viewer?.name}</p>;
}


// Both branches of a guard it cannot compute read the root field: fetched either way, no guard was dropped.
export function BothCalled() {
  const query = startQuery();
  return <p>{Date.now() > 0 ? query.viewer?.name : query.viewer?.id}</p>;
}
