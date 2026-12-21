import { createContext, createElement as element, useContext, useMemo, type ReactNode } from 'react';
import { startQuery, type Todo } from '../graphql';

const Row = createContext<any>(null);
const Mixed = createContext<{ first: Todo; second: any } | null>(null);
const Rows = createContext<{ items: readonly any[] } | null>(null);
const Pick = createContext<{ get: () => any } | null>(null);
const Label = createContext<{ item: Todo; caption: any; children: any } | null>(null);

function Read() {
  const name = useContext(Row)?.author?.name;
  const done = useContext(Mixed)?.second.done;
  const item = useContext(Rows)?.items[0]?.text;
  const picked = useContext(Pick)?.get().text;
  const label = useContext(Label);
  return <span>{name}{done}{item}{picked}{label?.item.text}{label?.caption}</span>;
}

export function Loose() {
  const todo = startQuery().todo({ id: '1' });
  return <Row.Provider value={todo}><Read /></Row.Provider>;
}

export function Second() {
  const todos = startQuery().todos({ limit: 2 });
  const value = { first: todos[0]!, second: todos[1]! };
  return <Mixed value={value}><Read /></Mixed>;
}

export function List() {
  const items = startQuery().todos({ limit: 1 });
  const value = useMemo(() => ({ items }), [items]);
  return <Rows.Provider value={value}><Read /></Rows.Provider>;
}

export function Callback() {
  const todo = startQuery().todo({ id: '2' })!;
  return <Pick value={{ get: () => todo }}><Read /></Pick>;
}

export function Spread() {
  const todo = startQuery().todo({ id: '3' });
  return <Row.Provider {...{ value: todo }}><Read /></Row.Provider>;
}

export function WithScalar({ children }: { children: ReactNode }) {
  const item = startQuery().todo({ id: '4' })!;
  return <Label value={{ item, caption: item.done, children }}><Read /></Label>;
}

const Alias = Row;
function ByName() {
  return <span>{useContext(Row)?.current?.text}</span>;
}
export function Indexed() {
  const current = startQuery().todo({ id: '5' })!;
  const rows: { [key: string]: Todo } = { current };
  return <Alias.Provider value={rows}><ByName /></Alias.Provider>;
}

const Pair = createContext<[Todo, any] | null>(null);
function Caption() {
  const pair = useContext(Pair);
  return <span>{pair?.[0].author?.name}{pair?.[1]}</span>;
}
export function WithPair() {
  const item = startQuery().todo({ id: '6' })!;
  return <Pair value={[item, item.text]}><Caption /></Pair>;
}

const Get = createContext<() => any>(() => null);
const { Provider: Supply } = Get;
function GetName() {
  return <i>{useContext(Get)()?.author?.name}</i>;
}
export function Aliased() {
  const todo = startQuery().todo({ id: '7' });
  return <Supply value={() => todo}><GetName /></Supply>;
}
export function Factory() {
  const todo = startQuery().todo({ id: '8' })!;
  return element(Pick.Provider, { value: { get: () => todo } }, element(Read));
}
export function Plain() {
  const todo = startQuery().todo({ id: '9' });
  return element(Get.Provider, { value: () => todo?.text }, element(GetName));
}

const Locale = createContext<{ locale: string; setLocale: (next: string) => void } | null>(null);
const { Provider: SupplyLocale } = Locale;
export function Localized({ locale, setLocale }: { locale: any; setLocale: (next: string) => void }) {
  return <SupplyLocale value={{ locale, setLocale }} />;
}

const View = createContext<{ item: { text: string } } | null>(null);
const { Provider: SupplyView } = View;
export function Hidden() {
  const item: { text: string } = startQuery().todos({ limit: 2 })[0]!;
  return <SupplyView value={{ item }}><ReadView /></SupplyView>;
}
function ReadView() {
  return <i>{(useContext(View)?.item as any).author?.name}</i>;
}
