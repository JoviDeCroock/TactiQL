import { createContext, useContext } from 'react';
import { startQuery, type Todo } from '../graphql';

// A context typed with some of Todo's fields, an object field among them: what its readers read of the value is Todo
// data, as for `createContext<Todo | null>`. Each selected only `author { name }`: the value was taken as an object of the
// app's whose `author` held data and whose `text` did not, so `row.text` was neither fetched nor said.
const Picked = createContext<(Pick<Todo, 'text' | 'author'> & { extra?: number }) | null>(null);
const Omitted = createContext<Omit<Todo, 'id' | 'done'> | null>(null);
const PartlyPicked = createContext<Partial<Pick<Todo, 'text' | 'author'>> | null>(null);
const ReadonlyPicked = createContext<Readonly<Pick<Todo, 'text' | 'author'>> | null>(null);
interface Row extends Pick<Todo, 'text' | 'author'> {
  extra?: number;
}
const Extended = createContext<Row | null>(null);
// A member of the value typed so.
const Holder = createContext<{ row: Pick<Todo, 'text' | 'author'> } | null>(null);

function PickedReader() {
  const row = useContext(Picked)!;
  return <span>{row.text}{row.author?.name}</span>;
}
function OmittedReader() {
  const row = useContext(Omitted)!;
  return <span>{row.text}{row.author?.name}</span>;
}
function PartlyPickedReader() {
  const row = useContext(PartlyPicked)!;
  return <span>{row.text}{row.author?.name}</span>;
}
function ReadonlyPickedReader() {
  const row = useContext(ReadonlyPicked)!;
  return <span>{row.text}{row.author?.name}</span>;
}
function ExtendedReader() {
  const row = useContext(Extended)!;
  return <span>{row.text}{row.author?.name}</span>;
}
function HolderReader() {
  const { row } = useContext(Holder)!;
  return <span>{row.text}{row.author?.name}</span>;
}

export function ProvidesPicked() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Picked.Provider value={todo}><PickedReader /></Picked.Provider>;
}
export function ProvidesOmitted() {
  const todo = startQuery().todos({ limit: 2 })[0]!;
  return <Omitted.Provider value={todo}><OmittedReader /></Omitted.Provider>;
}
export function ProvidesPartlyPicked() {
  const todo = startQuery().todos({ limit: 3 })[0]!;
  return <PartlyPicked.Provider value={todo}><PartlyPickedReader /></PartlyPicked.Provider>;
}
export function ProvidesReadonlyPicked() {
  const todo = startQuery().todos({ limit: 4 })[0]!;
  return <ReadonlyPicked.Provider value={todo}><ReadonlyPickedReader /></ReadonlyPicked.Provider>;
}
export function ProvidesExtended() {
  const todo = startQuery().todos({ limit: 5 })[0]!;
  return <Extended.Provider value={todo}><ExtendedReader /></Extended.Provider>;
}
export function ProvidesHolder() {
  const todo = startQuery().todos({ limit: 6 })[0]!;
  return <Holder.Provider value={{ row: todo }}><HolderReader /></Holder.Provider>;
}
