import { startQuery } from '../graphql';

// Ordinary component code: between the start of the query and the read it writes
// properties named like the ones its arguments read, on objects made in the render or
// on other objects (DOM nodes, refs, events, drafts, accumulators, class instances,
// form state, arrays built in the render), after the read, or on a way out before it.
// Every one compiles and sends the value the source reads.

type Box = { n: number };

// The review's false rejections.

export function DOMCanvas(props: { width: number }) {
  const canvas = document.createElement('canvas');
  const q = startQuery();
  canvas.width = 120;
  return q.todos({ limit: props.width }).length;
}

export function DOMPreexisting(props: { width: number }) {
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const q = startQuery();
  canvas.width = 120;
  return q.todos({ limit: props.width }).length;
}

export function NamedRef(props: { current: number }) {
  const ref = useRef(0);
  const q = startQuery();
  ref.current = 1;
  return q.todos({ limit: props.current }).length;
}

export function SyntheticEvent(props: { value: number; input: HTMLInputElement }) {
  const q = startQuery();
  props.input.value = String(props.value);
  return q.todos({ limit: props.value }).length;
}

function createDraft<T extends object>(value: T) {
  return { ...value };
}
function finishDraft<T>(value: T) {
  return value;
}

export function ImmerDraft(props: { name: string }) {
  const draft = createDraft({ name: '' });
  const q = startQuery();
  draft.name = 'local';
  return [q.search({ text: props.name }).length, finishDraft(draft).name];
}

class Totals {
  count = 0;
  add() {
    this.count++;
  }
}

export function ClassMethod(props: { count: number }) {
  const totals = new Totals();
  const q = startQuery();
  totals.add();
  return [q.todos({ limit: props.count }).length, totals.count];
}

function makeCanvas() {
  return { width: 0 };
}

export function CanvasFactory(props: { width: number }) {
  const q = startQuery();
  const canvas = makeCanvas();
  canvas.width = 120;
  return [q.todos({ limit: props.width }).length, canvas.width];
}

export function SortedCopy(props: { items: number[] }) {
  const q = startQuery();
  const labels = [...props.items].sort();
  labels.push(2);
  return [q.todos({ limit: props.items.length }).length, labels.length];
}

function labelOf(name: string) {
  return { name };
}

export function ArrayMapNamed(props: { item: { name: string }; labels: string[] }) {
  const q = startQuery();
  const labels = props.labels.map(labelOf);
  labels[0]!.name = 'Updated';
  return [q.search({ text: props.item.name }).length, labels[0]!.name];
}

export function ArrayFromMapped(props: { item: { name: string }; labels: string[] }) {
  const q = startQuery();
  const labels = Array.from(props.labels, (name) => ({ name }));
  labels[0]!.name = 'Updated';
  return [q.search({ text: props.item.name }).length, labels[0]!.name];
}

export function AssignedNestedLiteral(props: { options: { value: number } }) {
  const q = startQuery();
  const form = Object.assign({ input: { value: 0 } }, { changed: true });
  form.input.value = 1;
  return [q.todos({ limit: props.options.value }).length, form.input.value];
}

export function UnreachableOtherBranch(props: { value: number; show: boolean }) {
  const q = startQuery();
  if (!props.show) {
    props.value++;
    return null;
  }
  return q.todos({ limit: props.value }).length;
}

export function WriteAfterRead(props: { count: number }) {
  const q = startQuery();
  const found = q.todos({ limit: props.count }).length;
  props.count++;
  return found;
}

// The review's snippets that compiled before, and still do.

export function StoreDraft(props: { name: string }) {
  const draft = { ...props };
  const q = startQuery();
  draft.name = 'local';
  return [q.search({ text: props.name }).length, draft.name];
}

export function StyleLiteral(props: { width: number }) {
  const style = { width: 0 };
  const q = startQuery();
  style.width = 120;
  return [q.todos({ limit: props.width }).length, style.width];
}

export function ActionObject(props: { value: number }) {
  const action = { value: 0 };
  const q = startQuery();
  action.value = 1;
  return [q.todos({ limit: props.value }).length, action.value];
}

class Tally {
  count = 0;
}

export function ClassLocal(props: { count: number }) {
  const totals = new Tally();
  const q = startQuery();
  totals.count += 2;
  return [q.todos({ limit: props.count }).length, totals.count];
}

export function InlineChildCallback(props: { value: number }) {
  const q = startQuery();
  const change = () => {
    props.value = 1;
  };
  return [q.todos({ limit: props.value }).length, typeof change];
}

export function LocalAccumulator(props: { count: number }) {
  const totals = { count: 0 };
  const q = startQuery();
  totals.count += 2;
  return [q.todos({ limit: props.count }).length, totals.count];
}

export function LocalConcat(props: { items: number[] }) {
  const q = startQuery();
  const labels = props.items.concat([1]);
  labels.push(2);
  return [q.todos({ limit: props.items.length }).length, labels.length];
}

export function MapLocal(props: { size: number }) {
  const selected = new Map<string, number>();
  const q = startQuery();
  selected.set('todo-1', 1);
  return [q.todos({ limit: props.size }).length, selected.size];
}

export function SetLocal(props: { size: number }) {
  const selected = new Set<number>();
  const q = startQuery();
  selected.add(1);
  return [q.todos({ limit: props.size }).length, selected.size];
}

// More of the same kind.

export function CanvasContext(props: { width: number; height: number; canvas: { width: number; height: number } }) {
  const q = startQuery();
  props.canvas.width = props.width * 2;
  props.canvas.height = props.height * 2;
  return q.todos({ limit: props.width }).length;
}

export function RefHoldsObject(props: { value: number }) {
  const latest = useRef({ value: 0 });
  const q = startQuery();
  latest.current.value = props.value;
  return [q.todos({ limit: props.value }).length, latest.current.value];
}

export function FocusRef(props: { current: number; input: { focus(): void } | null }) {
  const input = useRef<{ focus(): void } | null>(null);
  const q = startQuery();
  input.current = props.input;
  return q.todos({ limit: props.current }).length;
}

export function LocalEvent(props: { detail: number }) {
  const event = { type: 'select', detail: 0, defaultPrevented: false };
  const q = startQuery();
  event.detail = props.detail + 1;
  event.defaultPrevented = true;
  return [q.todos({ limit: props.detail }).length, event.detail];
}

export function FormValues(props: { name: string; limit: number }) {
  const values: Record<string, string | number> = {};
  const q = startQuery();
  values.name = props.name.trim();
  values.limit = props.limit;
  return [q.todos({ limit: props.limit }).length, values.limit];
}

export function FormErrors(props: { values: { name: string }; limit: number }) {
  const errors = { name: '', limit: '' };
  const q = startQuery();
  if (!props.values.name) errors.name = 'required';
  errors.limit = props.limit > 10 ? 'too many' : '';
  return [q.todos({ limit: props.limit }).length, errors.name];
}

export function LoopAccumulator(props: { items: { count: number }[]; count: number }) {
  const total = { count: 0 };
  const q = startQuery();
  for (const item of props.items) total.count += item.count;
  return [q.todos({ limit: props.count }).length, total.count];
}

export function SlicedThenTruncated(props: { items: number[] }) {
  const q = startQuery();
  const shown = props.items.slice();
  shown.sort();
  shown.length = 1;
  return [q.todos({ limit: props.items.length }).length, shown.length];
}

export function GroupsBuilt(props: { todos: { done: boolean }[]; limit: number }) {
  const groups: Record<string, { limit: number }[]> = {};
  const q = startQuery();
  for (const todo of props.todos) (groups[String(todo.done)] ??= []).push({ limit: 1 });
  groups.true![0]!.limit = 2;
  return [q.todos({ limit: props.limit }).length, groups.true![0]!.limit];
}

class Sized {
  stored = 0;
  set size(value: number) {
    this.stored = value;
  }
  get size() {
    return this.stored;
  }
}

export function InstanceSetter(props: { size: number }) {
  const box = new Sized();
  const q = startQuery();
  box.size = props.size + 1;
  return [q.todos({ limit: props.size }).length, box.size];
}

export function MapCache(props: { size: number }) {
  const cache = new Map<string, { size: number }>();
  cache.set('a', { size: 0 });
  const q = startQuery();
  cache.get('a')!.size = props.size + 1;
  return [q.todos({ limit: props.size }).length, cache.get('a')!.size];
}

export function ClonedDraft(props: { todo: { text: string } }) {
  const draft = structuredClone(props.todo);
  const q = startQuery();
  draft.text = 'edited';
  return [q.search({ text: props.todo.text }).length, draft.text];
}

export function JsonDraft(props: { todo: { text: string } }) {
  const draft = JSON.parse(JSON.stringify(props.todo)) as { text: string };
  const q = startQuery();
  draft.text = 'edited';
  return [q.search({ text: props.todo.text }).length, draft.text];
}

export function ClampedOptions(props: { limit: number }) {
  const options = { limit: props.limit, offset: 0 };
  const q = startQuery();
  options.limit = Math.min(options.limit, 1);
  return [q.todos({ limit: props.limit }).length, options.limit];
}

export function DestructuredIntoLocal(props: { first: number }) {
  const { first } = props;
  const local = { first };
  const q = startQuery();
  local.first++;
  return [q.todos({ limit: first }).length, local.first];
}

export function RowsBuilt(props: { items: string[] }) {
  const q = startQuery();
  const rows = props.items.map((text) => ({ text, length: text.length }));
  rows.push({ text: '', length: 0 });
  rows[0]!.length = 9;
  return [q.todos({ limit: props.items.length }).length, rows.length];
}

function reduce(state: { count: number }, action: 'increment' | 'reset') {
  const next = { ...state };
  if (action === 'increment') next.count++;
  else next.count = 0;
  return next;
}

export function Reducer(props: { count: number }) {
  const q = startQuery();
  const state = reduce({ count: props.count }, 'increment');
  return [q.todos({ limit: props.count }).length, state.count];
}

function bump(o: { count: number }) {
  o.count++;
}

export function HelperOnLocal(props: { count: number }) {
  const local = { count: props.count };
  const q = startQuery();
  bump(local);
  return [q.todos({ limit: props.count }).length, local.count];
}

export function HandlerOnLocal(props: { value: number }) {
  const state = { value: 0 };
  const onClick = () => {
    state.value++;
  };
  const q = startQuery();
  return [q.todos({ limit: props.value }).length, typeof onClick];
}

export function LoopOverCopies(props: { items: Box[]; n: number }) {
  const q = startQuery();
  for (const item of props.items.map((each) => ({ ...each }))) item.n++;
  return q.todos({ limit: props.n }).length;
}

export function EarlyExit(props: { count: number; ready: boolean }) {
  const q = startQuery();
  if (!props.ready) {
    props.count = 0;
    throw new Error('not ready');
  }
  return q.todos({ limit: props.count }).length;
}

export function AssignedCopy(props: { limit: number }) {
  const params = Object.assign({}, props);
  const q = startQuery();
  params.limit = 5;
  return [q.todos({ limit: props.limit }).length, params.limit];
}

class Cart {
  total = 0;
  add(amount: number) {
    this.total += amount;
  }
}

export function InstanceAccumulates(props: { total: number }) {
  const cart = new Cart();
  const q = startQuery();
  cart.add(props.total);
  cart.add(1);
  return [q.todos({ limit: props.total }).length, cart.total];
}

export function StyleSpread(props: { style: { width: number } }) {
  const style = { ...props.style };
  const q = startQuery();
  style.width = 10;
  return [q.todos({ limit: props.style.width }).length, style.width];
}

export function CellsBuilt(props: { length: number }) {
  const cells = Array.from({ length: props.length }, () => ({ length: 0 }));
  const q = startQuery();
  cells[0]!.length = 1;
  return [q.todos({ limit: props.length }).length, cells[0]!.length];
}

export function OtherParameter(props: { n: number }, state: Box) {
  const q = startQuery();
  state.n++;
  return [q.todos({ limit: props.n }).length, state.n];
}

export function ElementsOfCopy(props: { items: Box[] }) {
  const q = startQuery();
  const items = props.items.map((item) => ({ n: item.n }));
  items.forEach((item) => item.n++);
  return [q.todos({ limit: props.items[0]!.n }).length, items[0]!.n];
}
