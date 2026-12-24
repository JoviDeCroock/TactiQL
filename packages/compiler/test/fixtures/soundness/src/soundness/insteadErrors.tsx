// Refusals whose message says what to write instead (insteadForms.tsx holds each of those forms).
import { useCallback, useState } from 'react';
import { startQuery, type Todo, type User } from '../graphql';

export function IeCard({ todo }: { todo: Todo }) { const who = () => todo.author; return <p>{who()?.name}</p>; }
export function IeKept({ todo }: { todo: Todo }) { const who = useCallback(() => todo.author, [todo]); return <p>{who()?.name}</p>; }

const useIePages = () => { const [page] = useState(1); const paginate = <T,>(data: readonly T[]) => data.slice(page, page + 5); return { paginate }; };
export function IePaged() { const { paginate } = useIePages(); return <ul>{paginate(startQuery().todos({ limit: 50 })).map((t) => <li>{t.text}</li>)}</ul>; }

function useIeSubmit<D, E>({ onSubmit }: { onSubmit: (data: D) => Promise<E[]> }) {
  async function handleSubmit(data: D): Promise<E[]> { return await onSubmit(data); }
  return handleSubmit;
}
export function IeForm({ todo }: { todo: Todo }) {
  const handleSubmit = useIeSubmit({ onSubmit: async (text: string) => [todo] });
  return <button onClick={async () => (await handleSubmit('x')).map((t) => t.text)}>{todo.id}</button>;
}

function ieFirst(g: Record<string, Todo>) { return Object.values(g).map((t) => t.text); }
export function IeRecord() { return <ul>{ieFirst({ all: startQuery().todos({ limit: 5 })[0]! })}</ul>; }

function ieAuthors(todos: readonly Todo[]) { return todos.reduce((all, t) => t.comments().reduce((all, c) => [...all, c.author], all) ?? all, [] as User[]); }
export function IeAuthors() { return <ul>{ieAuthors(startQuery().todos({ limit: 5 })).map((u) => <li>{u.name}</li>)}</ul>; }

const ieCells: Record<string, (todo: Todo) => string> = { text: (todo) => todo.text, author: (todo) => todo.author?.name ?? '' };
export function IeCells({ column }: { column: string }) { return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <li>{ieCells[column]?.(todo)}</li>)}</ul>; }

declare function ieMakeStyles<K extends string>(styles: () => Record<K, object>): (props?: any) => Record<K, string>;
const useIeStyles = ieMakeStyles(() => ({ card: { overflow: 'hidden' } }));
function IeRows(props: { todos: readonly Todo[] }) { const c = useIeStyles(props); return <ul className={c.card}>{props.todos.map((t) => <li>{t.text}</li>)}</ul>; }
export function IeStyled() { return <IeRows todos={startQuery().todos({ limit: 5 })} />; }
