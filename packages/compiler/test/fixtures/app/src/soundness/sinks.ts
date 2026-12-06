import { startQuery } from '../graphql';

// Each function hands a todo to a place typed { text: string } and returns what that
// place holds; the caller (out of sight) reads `text`. Every such place selects it.
type Text = { text: string };

export function Annotation() {
  const v: Text = startQuery().todo({ id: '1' })!;
  return v;
}

export function Return(): Text {
  return startQuery().todo({ id: '1' })!;
}

export function ArrowBody() {
  const q = startQuery();
  const make = (): Text => q.todo({ id: '1' })!;
  return make();
}

export function Cast() {
  return startQuery().todo({ id: '1' })! as Text;
}

export function Satisfies() {
  return startQuery().todo({ id: '1' })! satisfies Text;
}

export function ObjectMember() {
  const v: { t: Text } = { t: startQuery().todo({ id: '1' })! };
  return v.t;
}

export function ShorthandMember() {
  const t = startQuery().todo({ id: '1' })!;
  const v: { t: Text } = { t };
  return v.t;
}

export function ArrayElement() {
  const v: Text[] = [startQuery().todo({ id: '1' })!];
  return v[0];
}

export function ArraySpread() {
  const v: Text[] = [...startQuery().todos({ limit: 1 })];
  return v[0];
}

export function CallArgument() {
  const list: Text[] = [];
  list.push(startQuery().todo({ id: '1' })!);
  return list[0];
}

export function NewArgument() {
  const todo = startQuery().todo({ id: '1' })!;
  return new Set<Text>([todo]).values().next().value;
}

export function Assignment() {
  let v: Text | undefined;
  v = startQuery().todo({ id: '1' })!;
  return v;
}

export function ParameterDefault() {
  const todo = startQuery().todo({ id: '1' })!;
  const read = (v: Text = todo) => v;
  return read();
}

export function BindingDefault() {
  const todo = startQuery().todo({ id: '1' })!;
  const { v = todo }: { v?: Text } = {};
  return v;
}

export function Yield() {
  const todo = startQuery().todo({ id: '1' })!;
  function* items(): Generator<Text> {
    yield todo;
  }
  return items().next().value;
}

export async function Await() {
  const todo = startQuery().todo({ id: '1' })!;
  const v: Text = await todo;
  return v;
}

export function Union() {
  const v: { kind: 'todo'; t: Text } | { kind: 'none' } = { kind: 'todo', t: startQuery().todo({ id: '1' })! };
  return v.kind === 'todo' ? v.t : undefined;
}

export function IndexSignature() {
  const v: Record<string, Text> = { item: startQuery().todo({ id: '1' })! };
  return v.item;
}

// Each field a key can name is selected.
export function Computed(key: 'text' | 'done' = 'text') {
  const v: { text: string; done: boolean } = startQuery().todo({ id: '1' })!;
  return { text: v[key] };
}

export function ComputedSpread(key: 'text' | 'done' = 'text') {
  return { text: { ...startQuery().todo({ id: '1' })! }[key] };
}

// Members read by key, on values not typed as schema data.
export function Bracket() {
  const v = { t: startQuery().todo({ id: '1' })! };
  return { text: v['t'].text };
}

// A template span reads the value as a string: it is not handed on, so it selects nothing.
export function TemplateSpan() {
  const todo = startQuery().todo({ id: '1' })!;
  return `${todo.id}`;
}

export function NumericIndex() {
  const v = { 1: startQuery().todo({ id: '1' })! };
  const x: Record<number, Text> = v;
  return x[1];
}

export function PatternIndex() {
  const v = { 'item-1': startQuery().todo({ id: '1' })! };
  const x: { [key: `item-${number}`]: Text } = v;
  return x['item-1'];
}
