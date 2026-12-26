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
type Todo { id: ID! text: String! done: Boolean! note(locale: String): String }
`;

const APP = `import { startQuery, type Todo } from './graphql';

const noted = (todo: Pick<Todo, 'text' | 'note'>) => todo.text + todo.note({ locale: 'nl' });
export function Picked() { return <p>{startQuery().todos({}).nodes.map((todo) => noted(todo))}</p>; }

const wholeNoted = (todo: Todo) => todo.text + todo.note({ locale: 'nl' });
export function Whole() { return <p>{startQuery().todos({}).nodes.map((todo) => wholeNoted(todo))}</p>; }

function each<Node, Row>(page: { nodes: readonly Node[] } | null, row: (node: Node) => Row) { return page?.nodes.map((node) => row(node)); }
const line = (todo: Todo) => todo.text + String(todo.done);
export function Lines() { return <p>{each(startQuery().todos({ limit: 1 }), line)}</p>; }

type Props = { todo: Todo };
const withLabel = (props: Props) => ({ ...props, label: props.todo.text });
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

  it('a row function beside data a generic helper is refused: the call alone', () => {
    expect(at(lineOf('const line ='))).toEqual([]);
    expect(at(lineOf('export function Lines')).map((each) => each.code)).toEqual(['TACTIQL1007']);
  });

  it('data read of what a helper spreads the props into: read it of the props', () => {
    const said = at(lineOf('function Labelled'));
    expect(said.map((each) => `${each.code} ${each.recipe}`)).toEqual(['TACTIQL1001 read-before-the-spread']);
    expect(said[0]!.message).toContain('read "todo" of that object itself (`props.todo`)');
  });
});
