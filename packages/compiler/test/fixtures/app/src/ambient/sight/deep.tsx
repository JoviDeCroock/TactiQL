import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';
import { Locale } from '../providers/providers';
import { French, FrenchHeader } from './french';

// Inside the provider of the data, a provider of Locale further down around the reader of
// that data: TACTIQL1137 for each.

// Two components between the inner provider and the reader.
const Twice = createContext<Todo | null>(null);
function TwiceReader() {
  return <i>{useContext(Twice)?.note({ locale: useContext(Locale) })}</i>;
}
function Inner() {
  return <TwiceReader />;
}
function Outer() {
  return <Inner />;
}
export function TwoBetween() {
  const todo = startQuery().todo({ id: 't1' });
  return <Twice value={todo}><Locale value="fr"><Outer /></Locale></Twice>;
}

// The inner provider in a component of another module, around its children.
const Imported = createContext<Todo | null>(null);
function ImportedReader() {
  return <i>{useContext(Imported)?.note({ locale: useContext(Locale) })}</i>;
}
export function InOtherModule() {
  const todo = startQuery().todo({ id: 't1' });
  return <Imported value={todo}><French><ImportedReader /></French></Imported>;
}

// The reader as children of a component inside the inner provider.
const Child = createContext<Todo | null>(null);
function ChildReader() {
  return <i>{useContext(Child)?.note({ locale: useContext(Locale) })}</i>;
}
function Frame({ children }: { children: ReactNode }) {
  return <section>{children}</section>;
}
export function AsChildren() {
  const todo = startQuery().todo({ id: 't1' });
  return <Child value={todo}><Locale value="fr"><Frame><ChildReader /></Frame></Locale></Child>;
}

// The reader in a render prop, handed to a component of another module that puts a provider around it.
const Rendered = createContext<Todo | null>(null);
function RenderedReader() {
  return <i>{useContext(Rendered)?.note({ locale: useContext(Locale) })}</i>;
}
export function RenderProp() {
  const todo = startQuery().todo({ id: 't1' });
  return <Rendered value={todo}><FrenchHeader header={<RenderedReader />} /></Rendered>;
}

// The reader in a list, rendered by a component that provides around its own JSX.
const Listed = createContext<Todo | null>(null);
function ListedReader() {
  return <i>{useContext(Listed)?.note({ locale: useContext(Locale) })}</i>;
}
function List({ ids }: { ids: readonly string[] }) {
  return <Locale value="fr">{ids.map((id) => <ListedReader key={id} />)}</Locale>;
}
export function InList() {
  const todo = startQuery().todo({ id: 't1' });
  return <Listed value={todo}><List ids={['a', 'b']} /></Listed>;
}
