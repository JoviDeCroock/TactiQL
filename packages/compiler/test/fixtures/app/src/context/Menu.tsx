import { ViewerContext } from './viewer';

// Another reader of the same context, with use().
export function Menu() {
  const viewer = use(ViewerContext)?.viewer;
  return <nav>{viewer?.todos.length}</nav>;
}

// A render prop reads it too.
export function Badge() {
  return <ViewerContext.Consumer>{(session) => <span>{session?.viewer?.id}</span>}</ViewerContext.Consumer>;
}
