/**
 * Props with an element's own beside the app's (`ComponentProps<'button'> & { todo: Todo }`): about 280 members, which
 * was more than were looked into, so the component got no fragment and each read of `todo` was an error.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const TODOS = 'startQuery().todos({ limit: 5 })';
const rows = `export function Page() { return <ul>{${TODOS}.map((todo) => <Row key={todo.id} todo={todo} className="row" />)}</ul>; }`;
/** Each reads the text of the todos the page fetches (and the author's name, `Picked`), and nothing else. */
const CASES = {
  Extends: `interface Props extends HTMLAttributes<HTMLLIElement> { todo: Todo }
function Row({ todo, ...rest }: Props) { return <li {...rest}>{todo.text}</li>; }
${rows}`,
  Intersection: `function Row(props: ComponentProps<'button'> & { todo: Todo }) { const { todo, ...rest } = props; return <button {...rest}>{todo.text}</button>; }
${rows}`,
  Picked: `function Row({ todo, ...rest }: ComponentProps<'button'> & { todo: Pick<Todo, 'text' | 'author'> }) { return <button {...rest}>{todo.text}{todo.author?.name}</button>; }
${rows}`,
  RenderCallback: `function List({ rows, cell, ...rest }: ComponentProps<'ul'> & { rows: readonly Todo[]; cell: (todo: Todo) => ReactNode }) { return <ul {...rest}>{rows.map((row) => <li key={row.id}>{cell(row)}</li>)}</ul>; }
export function Page() { return <List rows={${TODOS}} cell={(todo) => todo.text} />; }`,
  Generic: `function List<T>({ rows, cell, ...rest }: ComponentProps<'ul'> & { rows: readonly T[]; cell: (row: T) => ReactNode }) { return <ul {...rest}>{rows.map((row, at) => <li key={at}>{cell(row)}</li>)}</ul>; }
export function Page() { return <List rows={${TODOS}} cell={(todo) => todo.text} />; }`,
  PassedOn: `function Inner({ todo }: ComponentProps<'button'> & { todo: Todo }) { return <b>{todo.text}</b>; }
function Row(props: ComponentProps<'button'> & { todo: Todo }) { return <Inner {...props} />; }
${rows}`,
  SeventyOfItsOwn: `interface Props { ${Array.from({ length: 70 }, (_, at) => `option${at}?: string;`).join(' ')} className?: string; todo: Todo }
function Row({ todo, option3 }: Props) { return <li title={option3}>{todo.text}</li>; }
${rows}`,
};

describe.each<BackendName>(['typescript', 'tsrs'])("props with an element's own, on %s", (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-element-props-')));
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
    symlinkSync(join(import.meta.dirname, '..', 'node_modules', '@types', 'react'), join(root, 'node_modules', '@types', 'react'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    for (const [name, code] of Object.entries(CASES)) {
      writeFileSync(join(root, 'src', `${name}.tsx`), `import type { ComponentProps, HTMLAttributes, ReactNode } from 'react';
import { startQuery, type Todo } from './graphql';
${code}
`);
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(5));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each(Object.keys(CASES))('selects what the component reads: %s', (name) => {
    const of = <T extends { file?: string }>(all: readonly T[]) => all.filter(({ file }) => file?.endsWith(`/${name}.tsx`));
    expect(of(checked.diagnostics).map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`)).toEqual([]);
    const document = of(checked.operations).map((operation) => operation.document).join('\n');
    expect(document).toMatch(/\btext\b/);
    expect(/\bname\b/.test(document)).toBe(name === 'Picked');
    expect(document).not.toMatch(/\b(done|comments|tags)\b/);
  });
});
