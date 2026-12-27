/**
 * Refusals whose advice told the reader to do what the code does already, or to change code that was fine: each met while a
 * screen of a Relay or Apollo app was moved.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int): TodoPage! }
type TodoPage { nodes: [Todo!]! }
type Todo { id: ID! text: String! done: Boolean! note(locale: String): String replies(first: Int): TodoPage! }
`;

const APP = `import { startQuery, type Todo } from './graphql';

const noted = (todo: Pick<Todo, 'text' | 'note'>) => todo.text + todo.note({ locale: 'nl' });
export function Picked() { return <p>{startQuery().todos({}).nodes.map((todo) => noted(todo))}</p>; }

const wholeNoted = (todo: Todo) => todo.text + todo.note({ locale: 'nl' });
export function Whole() { return <p>{startQuery().todos({}).nodes.map((todo) => wholeNoted(todo))}</p>; }

const replied = (todo: Pick<Todo, 'text' | 'replies'>) => todo.text + todo.replies({ first: 3 }).nodes.map((each) => each.text).join();
export function Replied() { return <p>{startQuery().todos({}).nodes.map((todo) => replied(todo))}</p>; }

const wholeReplied = (todo: Todo) => todo.text + todo.replies({ first: 3 }).nodes.map((each) => each.done).join();
export function WholeReplied() { return <p>{startQuery().todos({}).nodes.map((todo) => wholeReplied(todo))}</p>; }

function Rest({ todo }: { todo: Pick<Todo, 'text' | 'replies'> }) { const { text, ...rest } = todo; return <p>{text}{rest.replies({ first: 1 }).nodes.length}</p>; }
export function Rests() { return <>{startQuery().todos({}).nodes.map((todo) => <Rest key={todo.id} todo={todo} />)}</>; }

type Named = Pick<Todo, 'text'>;
const untyped = (todos: readonly Named[]) => { const extra = []; todos.forEach((todo) => { extra.push(todo); }); return extra.map((todo) => todo.text); };
export function Untyped() { return <p>{untyped(startQuery().todos({}).nodes)}</p>; }
const typed = (todos: readonly Named[]) => { const extra: Named[] = []; todos.forEach((todo) => { extra.push(todo); }); return extra.map((todo) => todo.text); };
export function Typed() { return <p>{typed(startQuery().todos({}).nodes)}</p>; }

type Props = { todo: Todo; plain?: boolean };
function withLabel(props: Props) { if (props.plain) return { ...props, label: '' }; return { ...props, label: props.todo.text }; }
function Labelled(props: Props) { const { todo, label } = withLabel(props); return <p>{label}{String(todo.done)}</p>; }
export function Labels() { return <>{startQuery().todos({ limit: 2 }).nodes.map((todo) => <Labelled key={todo.id} todo={todo} />)}</>; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('what a refusal advises, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await checkProject(SDL, { 'App.tsx': APP }, backend);
  }, compileLimit(4));
  const at = (line: number) => result.diagnostics.filter((each) => each.line === line);
  const lineOf = (text: string) => APP.slice(0, APP.indexOf(text)).split('\n').length;

  it('a Pick that names a field with arguments: the schema type, which works', () => {
    const [said] = at(lineOf('export function Picked'));
    expect(said).toMatchObject({ code: 'TACTIQL1016', recipe: 'take-the-schema-type' });
    expect(said!.message).toContain('Type it Todo, the schema type itself');
    expect(said!.message).not.toContain('Pick<Todo, ...>');
    expect([...at(lineOf('const wholeNoted')), ...at(lineOf('export function Whole'))]).toEqual([]);
  });

  it('a field with arguments called of a Pick: one error, there, for the schema type, which works', () => {
    const said = at(lineOf('const replied'));
    expect(said.map((each) => `${each.code} ${each.recipe}`)).toEqual(['TACTIQL1016 take-the-schema-type']);
    expect(said[0]!.message).toContain('Type "todo" as Todo, the schema type itself');
    expect(at(lineOf('export function Replied'))).toEqual([]);
    expect([...at(lineOf('const wholeReplied')), ...at(lineOf('export function WholeReplied'))]).toEqual([]);
    expect(result.operations.find((each) => each.name.includes('WholeReplied'))!.document).toContain(
      'replies(first: 3)',
    );
  });

  it('the same of a rest, whose type is not written: the call of the value it is taken from', () => {
    const [said] = at(lineOf('function Rest('));
    expect(said).toMatchObject({ code: 'TACTIQL1016', recipe: 'take-the-schema-type' });
    expect(said!.message).toContain('"rest" holds some of the fields of Todo');
    expect(said!.message).toContain('Call replies of the Todo it is taken from');
  });

  it('data put in a list without a type: the type of the list, which works', () => {
    const [said] = at(lineOf('export function Untyped'));
    expect(said).toMatchObject({ code: 'TACTIQL1007', recipe: 'type-the-list' });
    expect(said!.message).toMatch(/Give the list it is put in a type: const extra: Named\[\] = \[\]\./);
    expect([...at(lineOf('const typed')), ...at(lineOf('export function Typed'))]).toEqual([]);
  });

  it('data read of one of two objects a helper spreads the props into: read it of the props', () => {
    const said = at(lineOf('function Labelled'));
    expect(said.map((each) => `${each.code} ${each.recipe}`)).toEqual(['TACTIQL1001 read-before-the-spread']);
    expect(said[0]!.message).toContain('read "todo" of that object itself (`props.todo`)');
  });
});
