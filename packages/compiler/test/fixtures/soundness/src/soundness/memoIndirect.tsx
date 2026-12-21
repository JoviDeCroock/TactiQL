import { memo } from 'react';
import { startQuery, type Sample, type Todo } from '../graphql';
import { byAuthor, byDone, byIdentity, byY, sameTodo } from './memoCompare';
import { Label, WholeText } from './memoLabel';
type Props = { todo: Todo; flag: boolean };

function Text({ todo }: Props) {
  return <span>{todo.text}</span>;
}

// React calls the comparator on updates. Text alone never asks for author.
const Imported = memo(Text, byAuthor);
const choose = { compare: byAuthor };
const Member = memo(Text, choose.compare);
const Either = memo(Text, Math.random() > 0.5 ? byIdentity : byAuthor);
function local(a: Props, b: Props) {
  return a.todo.done === b.todo.done;
}
const alias = local;
const Aliased = memo(Text, alias);
declare const opaque: (a: Props, b: Props) => boolean;
const Unknown = memo(Text, opaque);
const Serialized = memo(Text, (a, b) => JSON.stringify(a) === JSON.stringify(b));

// Identity and ordinary props are safe. The inline comparator owns no fragment of its own.
export const Identity = memo(Label, byIdentity);
const SameProps = memo(Text, Object.is);
const Inline = memo(function Inline({ todo }: Props) {
  return <span>{todo.text}</span>;
}, ({ todo: a }, { todo: b }) => Object.is(a, b));
const Plain = memo(({ label }: { label: string }) => <i>{label}</i>, (a, b) => a.label === b.label);
const make = memo<typeof Text>;
const Called = make.call(null, Text, byAuthor);
const CalledInline = make.call(null, Text, (a, b) => a.todo.author?.name === b.todo.author?.name);
const CalledSafe = make.call(null, Text, (a, b) => a.todo === b.todo && a.flag === b.flag);
const WithoutComparator = make(Text, void 0);
// With Text already bound, taking the first function passed to the wrapper would
// select the comparator’s fields in place of Text's.
const withText = make.bind(null, Text);
const Bound = withText(byAuthor);
const noComparison = undefined;
const WithoutAlias = make(Text, noComparison);
const Receiver = make.call(byAuthor, Text, byIdentity);

// The data itself is spread into props. Even a scalar equality reads a field.
function Point(sample: Sample) { return <span>{sample.x}</span>; }
const Whole = memo(WholeText, byDone);
const X = memo(Point, byY);
export const Same = memo(WholeText, sameTodo);

export function List() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const sample = startQuery().samples[0]!;
  return <>
    <Whole {...todo} />
    <X {...sample} />
    <Imported todo={todo} flag />
    <Member todo={todo} flag />
    <Either todo={todo} flag />
    <Aliased todo={todo} flag />
    <Unknown todo={todo} flag />
    <Serialized todo={todo} flag />
    <Identity todo={todo} flag />
    <SameProps todo={todo} flag />
    <Inline todo={todo} flag />
    <Plain label={todo.text} />
    <Called todo={todo} flag />
    <CalledInline todo={todo} flag />
    <CalledSafe todo={todo} flag />
    <WithoutComparator todo={todo} flag />
    <Bound todo={todo} flag />
    <WithoutAlias todo={todo} flag />
    <Receiver todo={todo} flag />
  </>;
}
