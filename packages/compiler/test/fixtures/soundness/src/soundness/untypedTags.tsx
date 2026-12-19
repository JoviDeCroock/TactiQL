import { forwardRef } from 'react';
// @ts-expect-error: a module that does not resolve, on purpose
import { Nowhere } from './untypedTagsNowhere';
import { Untyped } from 'qa-untyped-tags';
// @ts-expect-error: a name the module does not export, on purpose
import { AnyRow, NoExport } from './untypedTagsRow';
import { startQuery, type Todo } from '../graphql';

// Schema data handed to a JSX element is handed to a call of its component: `<Row todo={todo} />` says what
// `Row({ todo })` says. A tag typed any that the compiler cannot see into (an import that does not resolve, a name its
// module does not export, a package declared without types) is TACTIQL1160 as the call is, for attributes, children and
// spread props. Each was silent (selected nothing, said nothing).

export function NowhereTag() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Nowhere todo={todo} />;
}

export function NowhereChildren() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Nowhere>{todo}</Nowhere>;
}

export function NowhereSpread() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Nowhere {...todo} />;
}

export function UntypedTag() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Untyped todo={todo} />;
}

export function NoExportTag() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <NoExport todo={todo} />;
}

// A prop its component's props do not have: inside the component the data is not schema data to the type checker
// (it fails `tsc` too), so what the component reads of it is not fetched. Was silent; the call was a warning.
const Narrow = (props: { label: string }) => <i>{props.label}</i>;
function narrow(props: { label: string }) {
  return props.label;
}
// forwardRef's type arguments in the wrong order: the props are typed as the element.
// @ts-expect-error: forwardRef's type arguments in the wrong order, on purpose
const Reversed = forwardRef<{ todo: Todo }, HTMLSpanElement>(({ todo }, ref) => <span ref={ref as never}>{todo.text}</span>);

export function ExcessProp() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  // @ts-expect-error: a prop the component does not declare, on purpose
  return <Narrow label="x" todo={todo} />;
}

export function ExcessProperty() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  // @ts-expect-error: a property the parameter does not declare, on purpose
  return narrow({ label: 'x', todo });
}

export function ReversedForwardRef() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  // @ts-expect-error: the props typed as the element, on purpose
  return <Reversed todo={todo} />;
}

// Not these: a component the compiler follows though it is typed any, and one typed as it is used.
const Followed: any = ({ todo }: { todo: Todo }) => <i>{todo.text}</i>;
const Typed = ({ todo }: { todo: Todo }) => <i>{todo.done ? 'done' : 'open'}</i>;

export function FollowedAnyConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Followed todo={todo} />;
}

export function TypedTag() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Typed todo={todo} />;
}

export function AnyExportTag() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <AnyRow todo={todo} />;
}
