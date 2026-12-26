/**
 * A callback or a component passed on through more functions than are followed is an error where it runs, whichever way it
 * is run: by its name, as a member, out of a copied list, as a tag. And data written between the tags of a component the
 * program chooses reaches each of the components it may be.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo: Todo! }
type Todo { id: ID! text: String! done: Boolean! }
`;
const HEAD = `import type { ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';
declare const flag: boolean;
export type Kept = [ReactNode, typeof flag];
`;
const HOPS = 10;
const functions = (first: string, type: string, given: string) => `${HEAD}
type On = ${type};
function f0(todo: Todo, on: On): any { ${first} }
${Array.from({ length: HOPS }, (_, at) => `function f${at + 1}(todo: Todo, on: On): any { return f${at}(todo, on); }`).join('\n')}
export const Page = () => <p>{f${HOPS}(startQuery().todo, ${given})}</p>;
`;
const components = (first: string, type: string, given: string) => `${HEAD}
type On = ${type};
type Props = { todo: Todo; on: On };
const plain = (t: Todo) => <i>{t.id}</i>;
const Plain = ({ t }: { t: Todo }) => <i>{t.id}</i>;
const Mine = ({ t }: { t: Todo }) => <i>{t.text}</i>;
function C0(props: Props): any { ${first} }
${Array.from({ length: HOPS }, (_, at) => `function C${at + 1}({ todo, on }: Props): any { return <C${at} todo={todo} on={on} />; }`).join('\n')}
export const Page = () => <C${HOPS} todo={startQuery().todo} on={${given}} />;
export const kept = [plain, Plain, Mine];
`;
const CALL = '(t: Todo) => any';
const READS = '(t: { text: string }) => t.text';
const FAR: Record<string, string> = {
  byName: functions('return on(todo);', CALL, READS),
  asMember: functions('const held = { on }; return held.on(todo);', CALL, READS),
  ofItems: functions('return on.map((each) => each.cell(todo));', `{ cell: ${CALL} }[]`, `[{ cell: ${READS} }]`),
  ofCopy: functions(
    'const all = [...on]; return all.map((each) => each.cell(todo));',
    `{ cell: ${CALL} }[]`,
    `[{ cell: ${READS} }]`,
  ),
  chosen: components('const show = flag ? props.on : plain; return <b>{show(props.todo)}</b>;', CALL, READS),
  asTag: components(
    'const Show = flag ? props.on : Plain; return <Show t={props.todo} />;',
    '(p: { t: Todo }) => any',
    'Mine',
  ),
};
const PARTS = `${HEAD}
function Text({ children }: { children: Todo }) { return <b>{children.text}</b>; }
function Done({ children }: { children: Todo }) { return <b>{String(children.done)}</b>; }
export function Page() { const { todo } = startQuery(); const Tag = flag ? Text : Done; return <Tag>{todo}</Tag>; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])('functions that arrive from elsewhere on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const modules: Record<string, string> = { 'parts.tsx': PARTS };
    for (const [name, text] of Object.entries(FAR)) modules[`${name}.tsx`] = text;
    result = await checkProject(SDL, modules, backend);
  }, compileLimit(6));
  const codesOf = (name: string) =>
    result.diagnostics.filter((each) => each.file.endsWith(`/${name}.tsx`)).map((each) => each.code);

  it('are an error where they run after more hops than are followed', () => {
    for (const name of Object.keys(FAR)) expect(codesOf(name), name).toContain('TACTIQL1055');
  });

  it('each get the data written between the tags of a chosen component', () => {
    expect(codesOf('parts')).toEqual([]);
    const document = result.operations.find((each) => each.file?.endsWith('/parts.tsx'))?.document;
    expect(document).toMatch(/\btext\b/);
    expect(document).toMatch(/\bdone\b/);
  });
});
