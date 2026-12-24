import { startMutation, startPages, startQuery, useAction, type Todo, type User } from '../graphql';

// Forms of the actions, captures and grouping rounds, each with one feature of the rounds
// merged since: a callback from a registry, a hidden call between the guard and the read,
// a fragment argument computed from a prop, a value every query computes passed on as a
// child's argument, an action next to a nested feed. Each runs against the server with the
// guard and the argument check on.

interface Column {
  title: string;
  cell: (todo: Todo) => unknown;
}
const columns: Column[] = [
  { title: 'Text', cell: (todo) => todo.text },
  { title: 'Author', cell: (todo) => todo.author?.name },
];
const cells = {
  text: (todo: Todo) => todo.text,
  done: (todo: Todo) => todo.done,
};
const SIZES = { avatar: 40 as number };
type Paging = { limit: number; offset?: number };

// A registry's callbacks read the grouped todos.
export function RegistryGroup() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const key = String(todo.done);
    m.set(key, [...(m.get(key) ?? []), todo]);
  }
  return [...m.values()].flat().map((todo) => columns.map(({ cell }) => cell(todo)));
}

export function RegistryTakenOut(key: keyof typeof cells) {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const list = m.get(todo.id) ?? [];
    m.set(todo.id, list);
    list.push(todo);
  }
  return [...m.values()].flat().map((todo) => cells[key](todo));
}

export function RegistryRecord() {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (rec[String(todo.done)] ??= []).push(todo);
  return Object.values(rec).flat().map((todo) => columns.map((column) => column.cell(todo)));
}

// A hidden call between the guard and the read: the field is fetched whatever the guard was.
export function HiddenGroup(p: { on: boolean }, f: () => void) {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) (rec[todo.id] ??= []).push(todo);
  [1].forEach(f);
  return p.on ? Object.values(rec).flat().map((todo) => todo.author?.name) : null;
}

export function HiddenArguments(p: { on: boolean }, paging: Paging, f: () => void) {
  const q = startQuery();
  [1].forEach(f);
  return p.on ? q.todos({ ...paging }).map((todo) => todo.text) : null;
}

export async function HiddenAction(p: { on: boolean }, f: () => void) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : '' }, { refetch: false }));
  const second = startQuery().todos({ limit: 2 })[1]!;
  [1].forEach(f);
  return p.on ? remove(second) : null;
}

// A fragment argument computed from a prop, on the grouped todos.
function avatarOf(user: User, size: number) {
  return user.avatar({ size: size * 2 });
}

export function PropArgumentGroup(props: { size: number }) {
  const m = new Map<boolean, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const list = m.get(todo.done) ?? [];
    list.push(todo);
    m.set(todo.done, list);
  }
  return [...m.values()].flat().map((todo) => todo.author && avatarOf(todo.author, props.size));
}

export function PropArgumentRecord(props: { size: number }) {
  const rec: Record<string, Todo[]> = {};
  for (const todo of startQuery().todos({ limit: 3 })) {
    if (!rec[todo.id]) rec[todo.id] = [];
    rec[todo.id]!.push(todo);
  }
  return Object.keys(rec).map((id) => rec[id]!.map((todo) => todo.author && avatarOf(todo.author, props.size + 1)));
}

// A value every query computes, passed on as a child's argument, on the grouped todos.
function sized(todo: Todo) {
  return todo.author && avatarOf(todo.author, SIZES.avatar);
}

export function AmbientGroup() {
  const groups = Map.groupBy(startQuery().todos({ limit: 3 }), (todo) => todo.done);
  return [...groups.values()].flat().map((todo) => sized(todo));
}

export function AmbientTakenOut() {
  const m = new Map<string, Todo[]>();
  for (const todo of startQuery().todos({ limit: 3 })) {
    const list = m.get('all') ?? [];
    if (!m.has('all')) m.set('all', list);
    list.push(todo);
  }
  return (m.get('all') ?? []).map((todo) => sized(todo));
}

// An action next to a nested feed of the same hook: run is called with a node of the feed.
function useFeedAndAction(user: User) {
  const mutation = startMutation();
  const [remove] = useAction((todo: Todo) => mutation.deleteTodo({ id: todo.done ? todo.id : todo.text }, { refetch: false }));
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return { remove, feed };
}

export async function FeedAction() {
  const viewer = startQuery().viewer!;
  const { remove, feed } = useFeedAndAction(viewer);
  const nodes = feed.pages.flatMap((page) => page.edges.map((edge) => edge.node));
  return remove(nodes.at(-1)!);
}

function useFeedAction(user: User) {
  const mutation = startMutation();
  const feed = startPages(
    user,
    (user, after: string | null = null) => user.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return [feed, useAction((todo: Todo) => mutation.deleteTodo({ id: todo.author?.name ?? '' }, { refetch: false }))] as const;
}

export async function FeedActionTuple() {
  const viewer = startQuery().viewer!;
  const [feed, [remove]] = useFeedAction(viewer);
  return remove(feed.pages[0]!.edges[0]!.node);
}
