import { createContext, useContext, type ReactNode } from 'react';
import { startQuery, type Todo } from '../../graphql';
import { Locale } from '../providers/providers';
import { French } from './french';

// deep.tsx with the advice applied: Locale provided above the component that starts the
// query, and providers further down that are around something else than the reader.
const Above = createContext<Todo | null>(null);
function AboveReader() {
  return <i>{useContext(Above)?.note({ locale: useContext(Locale) })}</i>;
}
function Outer() {
  return <AboveReader />;
}
export function TwoBetween() {
  return <Locale value="fr"><Starter /></Locale>;
}
function Starter() {
  const todo = startQuery().todo({ id: 't1' });
  return <Above value={todo}><Outer /></Above>;
}

const Beside = createContext<Todo | null>(null);
function BesideReader() {
  return <i>{useContext(Beside)?.note({ locale: useContext(Locale) })}</i>;
}
function Frame({ children }: { children: ReactNode }) {
  return <section><Locale value="de"><b>title</b></Locale>{children}</section>;
}
export function Siblings() {
  const todo = startQuery().todo({ id: 't1' });
  return <Beside value={todo}><French><b>bonjour</b></French><Frame><BesideReader /></Frame></Beside>;
}
