import { startQuery, type Todo } from '../graphql';

// Each component hands its own picker a function; the picker calls it with a todo of its own query, read (`author.name`) where it is put.
function FipPick2({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '2' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick6({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '6' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick7({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '7' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick10({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '10' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick3({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '3' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick4({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '4' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick5({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '5' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick8({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '8' }); return <b onClick={() => todo && onPick(todo)} />; }
function FipPick9({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '9' }); return <b onClick={() => todo && onPick(todo)} />; }
function fipAdd<T>(list: T[], item: T) { list.push(item); }
function fipAddTodo(list: Todo[], todo: Todo) { list.push(todo); }
function fipAddMade(list: Todo[], todo: Todo) { list.push(todo); }
function FipPick11({ onPick }: { onPick: (todo: Todo) => void }) { const todo = startQuery().todo({ id: '11' }); return <b onClick={() => todo && onPick(todo)} />; }

// Followed: a list in an object made here, filled under another name, or with `fill`.
export function FipMemberAlias() {
  const holder = { list: [...startQuery().todos({ limit: 2 })] };
  return <><FipPick2 onPick={(todo) => { const l = holder.list; l.push(todo); }} />{holder.list.map((todo) => todo.author?.name)}</>;
}
export function FipFill() {
  const holder = { list: [...startQuery().todos({ limit: 6 })] };
  return <><FipPick6 onPick={(todo) => holder.list.fill(todo)} />{holder.list.map((todo) => todo.author?.name)}</>;
}
export function FipFillList() {
  const list = [...startQuery().todos({ limit: 7 })];
  return <><FipPick7 onPick={(todo) => list.fill(todo, 0, 1)} />{list.map((todo) => todo.author?.name)}</>;
}
export function FipGenericLocal() {
  const list = [...startQuery().todos({ limit: 8 })];
  return <><FipPick8 onPick={(todo) => fipAdd(list, todo)} />{list.map((todo) => todo.author?.name)}</>;
}
export function FipTypedLocal() {
  const list = [...startQuery().todos({ limit: 11 })];
  return <><FipPick11 onPick={(todo) => fipAddMade(list, todo)} />{list.map((todo) => todo.author?.name)}</>;
}

// Refused: data put into an object made elsewhere, or by Object.assign.
export function FipAssigned() {
  const holder = { picked: startQuery().todos({ limit: 10 })[0] };
  return <><FipPick10 onPick={(todo) => Object.assign(holder, { picked: todo })} />{holder.picked?.author?.name}</>;
}
function FipList({ items }: { items: Todo[] }) {
  return <><FipPick3 onPick={(todo) => items.push(todo)} />{items.map((todo) => todo.author?.name)}</>;
}
function FipListOf(props: { items: Todo[] }) {
  return <><FipPick4 onPick={(todo) => props.items.unshift(todo)} />{props.items.map((todo) => todo.author?.name)}</>;
}
function FipGeneric({ items }: { items: Todo[] }) {
  return <><FipPick5 onPick={(todo) => fipAdd(items, todo)} />{items.map((todo) => todo.author?.name)}</>;
}
function FipTyped({ items }: { items: Todo[] }) {
  return <><FipPick9 onPick={(todo) => fipAddTodo(items, todo)} />{items.map((todo) => todo.author?.name)}</>;
}
export function FipParent() {
  const todos = [...startQuery().todos({ limit: 3 })];
  return <><FipList items={todos} /><FipListOf items={[...todos]} /><FipGeneric items={[...todos]} /><FipTyped items={[...todos]} /></>;
}

// Accepted: what is put in holds no data (ids, strings), into a list or a prop.
function FipLabels({ labels }: { labels: string[] }) {
  return <button onClick={() => labels.push('more')}>{labels.join(', ')}</button>;
}
export function FipIds() {
  const todos = startQuery().todos({ limit: 5 });
  const ids: string[] = [];
  const holder = { ids: [] as string[] };
  for (const todo of todos) {
    ids.push(todo.id);
    holder.ids.push(todo.text);
  }
  return <><FipLabels labels={ids} />{holder.ids.join(', ')}</>;
}
