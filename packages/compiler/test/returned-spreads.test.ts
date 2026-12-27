/**
 * What a helper returns with a parameter spread into it (`({ ...props, label })`, `({ ...run, status: run.runStatus })`):
 * the members of what the call passes, with the ones written after the spread in their place, as the same object written
 * where the call is.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/index.ts';
import { outcomesOf, type Program } from './small-programs.ts';

const PROPS = 'type Props = { todo: Todo; size?: number };\n';
/** A component given `first`, whose props go through a helper. */
const row = (helper: string, body: string, comes: string): Program => ({
  before: `${PROPS}${helper}\nfunction Row(props: Props) { ${body} }`,
  body: 'return <Row todo={first} />;',
  comes,
});

const PROGRAMS: Record<string, Program> = {
  'props with a member beside them': row(
    'const getProps = (props: Props) => ({ ...props, wide: true });',
    'const { todo: { text }, wide } = getProps(props); return <p title={String(wide)}>{text}</p>;',
    'first{text}',
  ),
  'what the helper reads and what the caller reads': row(
    'const getProps = (props: Props) => ({ ...props, label: props.todo.text });',
    'const given = getProps(props); return <p title={given.label}>{String(given.todo.done)}</p>;',
    'first{done text}',
  ),
  'through two helpers': row(
    'const inner = (props: Props) => ({ ...props, wide: true });\nconst getProps = (props: Props) => ({ ...inner(props), tall: true });',
    'return <p>{getProps(props).todo.author?.name}</p>;',
    'first{author{name}}',
  ),
  'an object the call writes': {
    before: `${PROPS}const getProps = (props: Props) => ({ ...props, wide: true });`,
    body: 'return <p>{getProps({ todo: first }).todo.text}</p>;',
    comes: 'first{text}',
  },
  'a member written over, with other data': {
    before: `${PROPS}const swap = (props: Props, other: Todo) => ({ ...props, todo: other });`,
    body: 'return <p>{swap({ todo: first }, query.other).todo.text}</p>;',
    comes: 'other{text}',
  },
  'a member written before the spread': {
    before: `${PROPS}const either = (props: Partial<Props>, other: Todo) => ({ todo: other, ...props });`,
    body: 'return <p>{either({ todo: first }, query.other).todo?.text}</p>;',
    comes: 'first{text} other{text}',
  },
  'the props let out of sight': row(
    'declare const send: (value: any) => void;\nconst getProps = (props: Props) => ({ ...props, wide: true });',
    'send(getProps(props)); return null;',
    'TACTIQL1352',
  ),
  'a member of the call that the helper writes over': {
    before: 'const label = (props: { todo: Todo }) => ({ ...props, other: "none" });',
    body: 'const given = { todo: first, other: query.other }; return <p title={label(given).other}>{label(given).todo.text}</p>;',
    comes: 'first{text}',
  },
  'props through one helper of two': row(
    'const getProps = (props: Props, plain: boolean) => (plain ? props : { ...props, wide: true });',
    'return <p>{getProps(props, props.size === 1).todo.text}</p>;',
    'TACTIQL1001',
  ),
  'the todo in them written as JSON': row(
    'const getProps = (props: Props) => ({ ...props, wide: true });',
    'return <p>{JSON.stringify(getProps(props).todo)}</p>;',
    'TACTIQL1351',
  ),
  // A field a copy writes itself is not the query's.
  'a field written over in a helper': {
    before: 'const shown = (todo: Todo) => ({ ...todo, text: String(todo.done) });',
    body: 'const { text, author } = shown(first); return <p title={text}>{author?.name}</p>;',
    comes: 'first{author{name} done}',
  },
  'the same in a generic helper': {
    before: 'const shown = <T extends Todo>(todo: T) => ({ ...todo, text: String(todo.done) });',
    body: 'const { text, author } = shown(first); return <p title={text}>{author?.name}</p>;',
    comes: 'first{author{name} done}',
  },
  'the field read of the data beside it': {
    before: 'const shown = (todo: Todo) => ({ ...todo, text: String(todo.done) });',
    body: 'return <p title={first.text}>{shown(first).text}</p>;',
    comes: 'first{done text}',
  },
  'a field written over in one branch': {
    before: 'const shown = (todo: Todo, plain: boolean) => (plain ? todo : { ...todo, text: String(todo.done) });',
    body: 'return <p>{shown(first, flag).text}</p>;',
    comes: 'first{done text}',
  },
  'a field written before the spread': {
    before: "const shown = (todo: Todo) => ({ text: 'none', ...todo });",
    body: 'return <p>{shown(first).text}</p>;',
    comes: 'first{text}',
  },
  'a field written over by a helper of a helper': {
    before: `const shown = (todo: Todo) => ({ ...todo, text: String(todo.done) });
const named = (todo: Todo) => ({ ...shown(todo), author: null });`,
    body: 'const { text, author } = named(first); return <p title={text}>{String(author)}</p>;',
    comes: 'first{done}',
  },
  'a field that may be written over': {
    before: 'const shown = (todo: Todo, more: { text?: string }) => ({ ...todo, ...more });',
    body: 'return <p>{shown(first, {}).text}</p>;',
    comes: 'first{text}',
  },
  'the copy written as JSON': {
    before: 'const shown = (todo: Todo) => ({ ...todo, text: String(todo.done) });',
    body: 'return <p>{JSON.stringify(shown(first))}</p>;',
    comes: 'TACTIQL1351',
  },
  'an object field written over with other data': {
    before: 'const shown = (todo: Todo, other: Todo) => ({ ...todo, author: other.author });',
    body: 'return <p>{shown(first, query.other).author?.name}</p>;',
    comes: 'other{author{name}}',
  },
};

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a parameter spread into what a helper returns, on %s',
  (backend) => {
    let outcomes: Map<string, string>;
    beforeAll(async () => {
      outcomes = await outcomesOf(PROGRAMS, backend);
    }, compileLimit(5));

    it.each(Object.entries(PROGRAMS))('%s', (name, { comes }) => {
      expect(outcomes.get(name)).toBe(comes);
    });
  },
);
