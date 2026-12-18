import React, {
  forwardRef,
  memo,
  type ComponentType,
  type FC,
  type ForwardRefExoticComponent,
  type ForwardRefRenderFunction,
  type PropsWithChildren,
  type RefAttributes,
} from 'react';
import { startQuery, type Todo } from '../graphql';
import DefaultRow from './componentTypesDefault';

// A component whose props are typed by React's own types, not by an annotation on its parameter: the parameter's type
// comes from `FC<P>`, `forwardRef<T, P>` and the like. Each reads `todo.text`, and each function's query selects it.
const Destructured: FC<{ todo: Todo }> = ({ todo }) => <li>{todo.text}</li>;
const Whole: FC<{ todo: Todo }> = (props) => <li>{props.todo.text}</li>;
const Function: React.FunctionComponent<{ todo: Todo }> = ({ todo }) => <li>{todo.text}</li>;
const Typed: ComponentType<{ todo: Todo }> = ({ todo }) => <li>{todo.text}</li>;
const Children: FC<PropsWithChildren<{ todo: Todo }>> = ({ todo, children }) => <li>{todo.text}{children}</li>;
const Cast = (({ todo }) => <li>{todo.text}</li>) as FC<{ todo: Todo }>;
const Satisfies = (({ todo }) => <li>{todo.text}</li>) satisfies FC<{ todo: Todo }>;
const Forwarded = forwardRef<HTMLLIElement, { todo: Todo }>(({ todo }, ref) => <li ref={ref}>{todo.text}</li>);
const ForwardedWhole = forwardRef<HTMLLIElement, { todo: Todo }>((props, ref) => <li ref={ref}>{props.todo.text}</li>);
const render: ForwardRefRenderFunction<HTMLLIElement, { todo: Todo }> = ({ todo }, ref) => <li ref={ref}>{todo.text}</li>;
const RenderFunction = forwardRef(render);
const Exotic: ForwardRefExoticComponent<{ todo: Todo } & RefAttributes<HTMLLIElement>> = forwardRef(({ todo }, ref) => <li ref={ref}>{todo.text}</li>);
const MemoFc = memo(Destructured);
const MemoForwarded = memo(forwardRef<HTMLLIElement, { todo: Todo }>(({ todo }, ref) => <li ref={ref}>{todo.text}</li>));
const MemoTyped = memo<{ todo: Todo }>(({ todo }) => <li>{todo.text}</li>);
function withBox<P extends object>(Inner: ComponentType<P>) {
  return (props: P) => <div><Inner {...props} /></div>;
}
// A higher-order component given its props by a type argument: not followed, and said (TACTIQL1018, TACTIQL1007).
const Boxed = withBox<{ todo: Todo }>(({ todo }) => <li>{todo.text}</li>);

export function FcDestructured() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Destructured todo={todo} />;
}

export function FcWhole() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Whole todo={todo} />;
}

export function FunctionComponent() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Function todo={todo} />;
}

export function ComponentTypeConst() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Typed todo={todo} />;
}

export function WithChildren() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Children todo={todo}>!</Children>;
}

export function AsFc() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Cast todo={todo} />;
}

export function SatisfiesFc() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Satisfies todo={todo} />;
}

export function ForwardRef() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Forwarded todo={todo} />;
}

export function ForwardRefWhole() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <ForwardedWhole todo={todo} />;
}

export function ForwardRefRender() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <RenderFunction todo={todo} />;
}

export function ForwardRefExotic() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Exotic todo={todo} />;
}

export function MemoOfFc() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <MemoFc todo={todo} />;
}

export function MemoOfForwardRef() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <MemoForwarded todo={todo} />;
}

export function MemoTypeArgument() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <MemoTyped todo={todo} />;
}

export function DefaultExport() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <DefaultRow todo={todo} />;
}

export function HocTypeArgument() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Boxed todo={todo} />;
}
