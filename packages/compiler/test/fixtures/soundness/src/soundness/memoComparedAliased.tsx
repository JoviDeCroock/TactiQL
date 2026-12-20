import { Component, memo } from 'react';
import { get } from 'lodash-es';
import { startQuery, type Todo } from '../graphql';

// memo's comparator: React calls it with the component's props, and the compiler does not add what it reads to the
// query. Each read of schema data in it is refused, whether it is written inline, with typed parameters or as a named
// function; a comparator that compares the data by identity, or other props, reads nothing and is accepted.
type Shown = { todo: Todo; flag: boolean };

const ComparedInline = memo(function ComparedInlineRow({ todo }: Shown) {
  return <output>{todo.text}</output>;
}, (before, after) => before.todo.author?.id === after.todo.author?.id);
export function ComparatorInline() {
  const todo = startQuery().todos({ limit: 61 })[0]!;
  return <ComparedInline todo={todo} flag />;
}

const ComparedTyped = memo(function ComparedTypedRow({ todo }: Shown) {
  return <output>{todo.text}</output>;
}, (before: Shown, after: Shown) => before.todo.done === after.todo.done);
export function ComparatorTyped() {
  const todo = startQuery().todos({ limit: 62 })[0]!;
  return <ComparedTyped todo={todo} flag />;
}

function sameAuthorId(before: Shown, after: Shown) {
  return before.todo.author?.id === after.todo.author?.id;
}
const ComparedNamed = memo(function ComparedNamedRow({ todo }: Shown) {
  return <output>{todo.text}</output>;
}, sameAuthorId);
export function ComparatorNamed() {
  const todo = startQuery().todos({ limit: 63 })[0]!;
  return <ComparedNamed todo={todo} flag />;
}

const ComparedSame = memo(function ComparedSameRow({ todo }: Shown) {
  return <output>{todo.text}</output>;
}, (before, after) => before.todo === after.todo && before.flag === after.flag);
export function ComparatorByIdentity() {
  const todo = startQuery().todos({ limit: 64 })[0]!;
  return <ComparedSame todo={todo} flag />;
}

// A memo component renamed by a const, given a prop typed with some of a schema type's fields that it reads out of
// sight: said where the data is passed, as for the component by its own name.
type Authored = { todo: Pick<Todo, 'text' | 'author'> };
const AliasedGetInner = memo(({ todo }: Authored) => <output>{String(get(todo, 'author.name'))}</output>);
const AliasedGet = AliasedGetInner;
export function MemoAliasGet() {
  const todo = startQuery().todos({ limit: 65 })[0]!;
  return <AliasedGet todo={todo} />;
}

type Kept = { todo: Omit<Todo, 'note'> };
const AliasedSerializedInner = memo(({ todo }: Kept) => <output>{JSON.stringify(todo)}</output>);
const AliasedSerialized = AliasedSerializedInner;
export function MemoAliasSerialized() {
  const todo = startQuery().todos({ limit: 66 })[0]!;
  return <AliasedSerialized todo={todo} />;
}

// Such a prop handed on to the renamed component by a component that takes it itself, spread or by name: said where
// that component passes it. A class component handing this.props on to a renamed component, spread or by name, whose
// prop is the schema type or one typed with some of its fields: TACTIQL1001 in the class, as for the component by its
// own name. (Each compiled with nothing said: generator seeds 45, 112, 117, 199, 344.)
function RelaySpread(props: Authored) {
  return <AliasedGet {...props} />;
}
function RelayNamed(props: Authored) {
  return <AliasedGet todo={props.todo} />;
}
export function MemoAliasRelayed() {
  const todo = startQuery().todos({ limit: 67 })[0]!;
  return <><RelaySpread todo={todo} /><RelayNamed todo={todo} /></>;
}

const AliasedReadInner = memo(({ todo }: Authored) => <output>{todo.author?.name}</output>);
const AliasedRead = AliasedReadInner;
class ClassRelayNamed extends Component<Authored> {
  render() {
    const { todo } = this.props;
    return <AliasedRead todo={todo} />;
  }
}
type Whole = { todo: Todo };
const AliasedWholeInner = memo(({ todo }: Whole) => <output>{todo.author?.name}</output>);
const AliasedWhole = AliasedWholeInner;
class ClassRelaySpread extends Component<Whole> {
  render() {
    return <AliasedWhole {...this.props} />;
  }
}
export function MemoAliasClassRelayed() {
  const todo = startQuery().todos({ limit: 68 })[0]!;
  return <><ClassRelayNamed todo={todo} /><ClassRelaySpread todo={todo} /></>;
}

// memo called by another name (`const compareWith = memo`): its comparator is memo's all the same (was nothing said,
// author not selected).
const compareWith = memo;
const ComparedRenamed = compareWith(function ComparedRenamedRow({ todo }: Shown) {
  return <output>{todo.text}</output>;
}, (before, after) => before.todo.author?.id === after.todo.author?.id);
export function ComparatorThroughName() {
  const todo = startQuery().todos({ limit: 69 })[0]!;
  return <ComparedRenamed todo={todo} flag />;
}
