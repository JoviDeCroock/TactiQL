import { startQuery, type Pinned } from '../graphql';

/** Board, one of Pinned's members, cannot be asked by node(id:): TACTIQL1348 names it. */
export function PinnedTitle({ pin }: { pin: Pinned }) {
  const more = startQuery(pin);
  return <h1>{more.__typename === 'Todo' ? more.text : more.title}</h1>;
}

export function Pins() {
  return <ul>{startQuery().pinned.map((pin) => <PinnedTitle pin={pin} />)}</ul>;
}
