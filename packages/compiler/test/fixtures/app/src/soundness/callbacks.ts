import { startMutation, startQuery, type Todo } from '../graphql';

// The callee calls the callback with its own data; each caller's callback reads fields of it.
function Row(props: { todo: Todo; onSelect: (todo: Todo) => void }) {
  props.onSelect(props.todo);
  return props.todo.id;
}

export function Selected() {
  const seen: unknown[] = [];
  startQuery().todos({ limit: 2 }).map((todo) => Row({ todo, onSelect: (picked) => seen.push(picked.text, picked.done) }));
  return seen;
}

// A render prop the callee is not generic in.
function Items(props: { todos: readonly Todo[]; renderItem: (todo: Todo, index: number) => string }) {
  return props.todos.map((todo, index) => props.renderItem(todo, index));
}

export function RenderProp() {
  return Items({ todos: startQuery().todos({ limit: 2 }), renderItem: (todo, index) => `${index}: ${todo.author?.name}` });
}

// Passed on through two functions before it is called.
function Leaf({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {
  onSelect(todo);
}
function Middle({ todos, ...rest }: { todos: readonly Todo[]; onSelect: (todo: Todo) => void }) {
  for (const todo of todos) Leaf({ todo, ...rest });
}
function Outer({ todos, onSelect }: { todos: readonly Todo[]; onSelect: (todo: Todo) => void }) {
  Middle({ todos, onSelect });
}

export function Chain() {
  const seen: string[] = [];
  Outer({ todos: startQuery().todos({ limit: 3 }), onSelect: (todo) => seen.push(todo.text) });
  return seen;
}

// The callee starts the query; two callers read different fields of what it passes.
function Picker(onPick: (todo: Todo) => unknown) {
  return startQuery().todos({ limit: 1 }).map((todo) => onPick(todo));
}

export function PickDone() {
  return Picker((todo) => todo.done);
}

export function PickAuthor() {
  return Picker((todo) => todo.author?.name);
}

// Handed straight to a list method, and called only when given.
function Mapped(props: { todos: readonly Todo[]; render: (todo: Todo) => string; onEach?: (todo: Todo) => void }) {
  props.todos.forEach((todo) => props.onEach?.(todo));
  return props.todos.map(props.render);
}

export function MapByReference(withEach: boolean) {
  const seen: string[] = [];
  const todos = startQuery().todos({ limit: 2 });
  const rendered = Mapped({ todos, render: (todo) => todo.text, onEach: withEach ? (todo) => seen.push(todo.author?.id ?? '') : undefined });
  return [...rendered, ...seen];
}

// What a callback returns of what it is given, read by the callee.
function Chooser(todos: readonly Todo[], pick: (todos: readonly Todo[]) => Todo | undefined) {
  return pick(todos)?.text;
}

export function Chosen() {
  return Chooser(startQuery().todos({ limit: 3 }), (all) => all.find((todo) => todo.done));
}

// A fragment function, given data of a mutation result, calls a callback with it.
function announce(todo: Todo, notify: (todo: Todo) => string) {
  return todo.id ? notify(todo) : '';
}

export async function Added() {
  const mutation = startMutation();
  const todo = await mutation.addTodo({ text: 'new' });
  return announce(todo, (added) => `${added.text} by ${added.author?.name}`);
}
