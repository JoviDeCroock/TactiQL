// What the messages of insteadErrors.tsx say to write: each is followed.
import { useCallback, useState } from 'react';
import { startQuery, type Todo, type User } from '../graphql';

function IfCard({ todo }: { todo: Todo }) { const who = (of: Todo) => of.author; return <p>{who(todo)?.name}</p>; }
function IfKept({ todo }: { todo: Todo }) { const whose = useCallback((item: Todo) => item.author, []); return <p>{whose(todo)?.name}</p>; }
export function IfCards() { return <>{startQuery().todos({ limit: 2 }).map((todo) => <><IfCard todo={todo} /><IfKept todo={todo} /></>)}</>; }

function ifPaginate<T>(data: readonly T[], page: number) { return data.slice(page, page + 1); }
function useIfPage() { const [page] = useState(1); return page; }
export function IfPaged() { const page = useIfPage(); return <ul>{ifPaginate(startQuery().todos({ limit: 3 }), page).map((t) => <li>{t.text}</li>)}</ul>; }

async function ifSubmit<D, E>(onSubmit: (data: D) => Promise<E[]>, data: D): Promise<E[]> { return await onSubmit(data); }
export async function IfForm() {
  const todo = startQuery().todo({ id: '1' })!;
  return (await ifSubmit(async (text: string) => [todo], 'x')).map((t) => t.text);
}

function ifFirst(g: readonly Todo[]) { return g.map((t) => t.text); }
export function IfRecord() { return <ul>{ifFirst(Object.values({ all: startQuery().todos({ limit: 5 })[0]! }))}</ul>; }

function ifAuthors(todos: readonly Todo[]) { return todos.flatMap((t) => t.comments()).reduce((all, c) => [...all, c.author], [] as User[]); }
export function IfAuthors() { return <ul>{ifAuthors(startQuery().todos({ limit: 1 })).map((u) => <li>{u.name}</li>)}</ul>; }

// A list carried through a reduce in a reduce, which was refused before.
function ifNested(todos: readonly Todo[]) { return todos.reduce((all, t) => t.comments().reduce((all, c) => [...all, c.author], all) ?? all, [] as User[]); }
export function IfNested() { return <ul>{ifNested(startQuery().todos({ limit: 1 })).map((u) => <li>{u.name}</li>)}</ul>; }

const ifCells = { text: (todo: Todo) => todo.text, author: (todo: Todo) => todo.author?.name ?? '' };
export function IfCells() { return <ul>{startQuery().todos({ limit: 2 }).map((todo) => <li>{Object.keys(ifCells).map((key) => ifCells[key as keyof typeof ifCells](todo)).join()}</li>)}</ul>; }
