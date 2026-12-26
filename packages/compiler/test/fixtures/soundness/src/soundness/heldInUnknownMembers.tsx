import { startQuery } from '../graphql'; import { useState } from 'react';

// Data in a member typed `unknown`, which forgets its fields: said where it is put in, when something takes it out.

type Visit = { path: string; carried?: unknown };
const carriedText = (visit: Visit) => (visit.carried as { text?: string } | undefined)?.text;

export function KeptInVisit() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const [visit, setVisit] = useState<Visit>({ path: '/' });
  return <button onClick={() => setVisit({ path: `/${todo.done}`, carried: todo })}>{carriedText(visit)}</button>;
}

class WideCrate {
  constructor(readonly packed: unknown) {}
  label() {
    return '';
  }
}
class NarrowCrate {
  readonly width = 1;
  constructor(readonly packed: unknown) {}
  label() {
    return (this.packed as { text?: string }).text;
  }
}

/** Either class may be made: both keep it. */
export function PackedInCrate({ wide }: { wide: boolean }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const Crate = wide ? WideCrate : NarrowCrate;
  return <p title={String(todo.done)}>{new Crate(todo).label()}</p>;
}

type Parcel = { path: string; sealed?: unknown };

/** Nothing takes this one out: only whether it is there is asked. */
export function SealedInParcel() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const parcel: Parcel = { path: `/${todo.done}`, sealed: todo };
  return <p>{parcel.sealed ? 'sealed' : 'open'}</p>;
}
