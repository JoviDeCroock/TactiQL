import { memo } from 'react';
import { startQuery, type Todo } from '../graphql';
import { byAuthor, byIdentity } from './memoCompare';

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
const Identity = memo(Text, byIdentity);
const SameProps = memo(Text, Object.is);
const Inline = memo(function Inline({ todo }: Props) {
  return <span>{todo.text}</span>;
}, ({ todo: a }, { todo: b }) => Object.is(a, b));
const Plain = memo(({ label }: { label: string }) => <i>{label}</i>, (a, b) => a.label === b.label);

export function List() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <>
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
  </>;
}
