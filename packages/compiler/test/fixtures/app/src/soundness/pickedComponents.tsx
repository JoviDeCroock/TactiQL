import { startQuery, type Todo } from '../graphql';
import { forwardRef, useMemo } from './hooks';
import { DoneWidget, pickWidget, TextWidget, widgets } from './pickedWidgets';

// A JSX element is a call of what its tag may be: each picks `DoneWidget` or `TextWidget` at run
// time, and what both read is selected (`done` and `text`), as for `widgets[kind]({ todo })`.
type Kind = 'text' | 'done';

export function FromMap({ kind }: { kind: Kind }) {
  const Widget = widgets[kind];
  return startQuery().todos({ limit: 1 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromCondition({ done }: { done: boolean }) {
  const Widget = done ? DoneWidget : TextWidget;
  return startQuery().todos({ limit: 2 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromFunction({ kind }: { kind: Kind }) {
  const Widget = pickWidget(kind);
  return startQuery().todos({ limit: 3 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromLet({ kind }: { kind: Kind }) {
  let Widget = TextWidget;
  if (kind === 'done') Widget = DoneWidget;
  return startQuery().todos({ limit: 4 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromSwitch({ kind }: { kind: Kind }) {
  let Widget;
  switch (kind) {
    case 'done':
      Widget = DoneWidget;
      break;
    default:
      Widget = TextWidget;
  }
  return startQuery().todos({ limit: 5 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromList({ kind }: { kind: Kind }) {
  const list = [TextWidget, DoneWidget];
  const Widget = list[kind === 'done' ? 1 : 0]!;
  return startQuery().todos({ limit: 6 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromLocalMap({ kind }: { kind: Kind }) {
  const local = { text: TextWidget, done: DoneWidget };
  const Widget = local[kind];
  return startQuery().todos({ limit: 7 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromFallback({ kind }: { kind: Kind }) {
  const Widget = (kind === 'done' && DoneWidget) || TextWidget;
  return startQuery().todos({ limit: 8 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromMemo({ kind }: { kind: Kind }) {
  const Widget = useMemo(() => widgets[kind], [kind]);
  return startQuery().todos({ limit: 9 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}

export function FromSpread({ kind }: { kind: Kind }) {
  const Widget = widgets[kind];
  return startQuery().todos({ limit: 10 }).map((todo) => <Widget key={todo.id} {...{ todo }} />);
}

function Slot({ todo, Item }: { todo: Todo; Item: (props: { todo: Todo }) => JSX.Element }) {
  return <Item todo={todo} />;
}
export function AsProp({ kind }: { kind: Kind }) {
  return startQuery().todos({ limit: 11 }).map((todo) => <Slot key={todo.id} todo={todo} Item={kind === 'done' ? DoneWidget : TextWidget} />);
}

// What memo() and forwardRef() make renders the component they are given.
const MemoDone = memo(DoneWidget);
const RefDone = forwardRef((props: { todo: Todo }, ref: unknown) => <i>{String(props.todo.done)}</i>);
export function FromWrappers({ kind }: { kind: 'text' | 'memo' | 'ref' }) {
  const Widget = kind === 'memo' ? MemoDone : kind === 'ref' ? RefDone : TextWidget;
  return startQuery().todos({ limit: 12 }).map((todo) => <Widget key={todo.id} todo={todo} />);
}
