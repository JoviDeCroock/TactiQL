/**
 * Schema data put where no object fits (a prop typed null, `todo as never`), kept in a variable the checker types by its
 * assignments, or handed beside a callback that reads nothing: each program is one module, compiled together. What a
 * program reads is in its document, or the module has the error named here; one that reads everything has none.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName, type CheckResult } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const TODO = `startQuery().todo({ id: 'x' })`;
const TODOS = `startQuery().todos({ limit: 5 })`;
const EACH = `function each<T>(items: readonly T[], item: (item: T) => any, empty?: (items: readonly T[]) => any) {
  return items.length === 0 ? (empty ? empty(items) : null) : items.map((i) => item(i));
}`;

/** Programs whose reads the compiler does not follow: the message each has. */
const REFUSED: Record<string, readonly [program: string, message: RegExp]> = {
  nullProp: [
    `function Rows({ todos }: { todos: null }) { return (todos as any).map((t: any) => t.text); }
export function Page() { return <Rows todos={${TODOS}} />; }`,
    /typed null here, a type no object has.* Type it as readonly Todo\[\]/,
  ],
  undefinedProp: [
    `function Rows({ todos }: { todos?: undefined }) { return (todos as any).map((t: any) => t.text); }
export function Page() { return <Rows todos={${TODOS}} />; }`,
    /typed undefined here, a type no object has/,
  ],
  // (What a conditional type of the project gives for a list it does not know: Saleor's RelayToFlat of a readonly list.)
  conditionalProp: [
    `type Flat<T> = T extends { edges: Array<infer E> } ? E[] : null;
function Rows({ todos }: { todos: Flat<{ edges: readonly Todo[] }> }) { return (todos as any).map((t: any) => t.text); }
export function Page() { return <Rows todos={${TODOS}} />; }`,
    /typed null here/,
  ],
  memberProp: [
    `function Rows({ data }: { data: { todos: null } }) { return (data.todos as any).map((t: any) => t.text); }
export function Page() { return <Rows data={{ todos: ${TODOS} }} />; }`,
    /typed null here/,
  ],
  literalProp: [
    `function Rows({ todos }: { todos: 'none' | null }) { return (todos as any).map((t: any) => t.text); }
export function Page() { return <Rows todos={${TODOS}} />; }`,
    /typed "none" \| null here/,
  ],
  stringArgument: [
    `function show(todo: string) { return (todo as any).text; }
export function page() { return show(${TODO}!); }`,
    /typed string here.* Type the parameter as Todo/,
  ],
  // The checker takes these: never fits every place.
  neverArgument: [
    `function show(todo: never) { return (todo as any).text; }
export function page() { return show(${TODO} as never); }`,
    /typed never here.* Remove the cast/,
  ],
  neverToOther: [
    `function show(todo: boolean | null) { return (todo as any).text; }
export function page() { return show(${TODO} as never); }`,
    /typed never here/,
  ],
  neverConst: [
    `export function page() { const todo = ${TODO} as never; return (todo as any).text; }`,
    /typed never here/,
  ],
  annotated: [
    `export function page() { const todos: null = ${TODOS}; return (todos as any)[0].text; }`,
    /typed null here.* Remove the annotation/,
  ],
  // The checker does not see the assignment in the callback: last is null after it.
  assignedInCallback: [
    `export function page() { let last: Todo | null = null; ${TODOS}.forEach((todo) => { last = todo; }); return last?.text; }`,
    /takes "last" for null here, as it does not see what another function assigns to it.* \(last as Todo \| null\)/,
  ],
  untypedInCallback: [
    `export function page() { let last = null; ${TODOS}.forEach((todo) => { last = todo; }); return last?.text; }`,
    /"todo" is schema data \(Todo\) typed any here/,
  ],
  untypedClosure: [
    `export function page() { let last; const show = () => last?.text; for (const todo of ${TODOS}) last = todo; return show(); }`,
    /typed any here/,
  ],
  anyVariable: [
    `export function page() { let last: any = null; for (const todo of ${TODOS}) last = todo; return last?.text; }`,
    /typed any here/,
  ],
  untypedList: [
    `export function page() { const rows = []; for (const todo of ${TODOS}) rows[0] = todo; const show = () => rows[0].text; return show(); }`,
    /typed any here/,
  ],
  // A callback that is given the data and may read it.
  readsArguments: [
    `${EACH}
export function page() { return each(${TODOS}, (todo) => todo.text, function () { return arguments[0][0].done; }); }`,
    /"arguments" gets schema data .*past the parameters this function names.*Name the parameter instead/,
  ],
  spreadCallbacks: [
    `${EACH}
export function page(rest: [(todo: Todo) => string, (todos: readonly Todo[]) => boolean]) { return each(${TODOS}, ...rest); }`,
    /in a spread.* Pass the arguments one by one/,
  ],
  // The type of the object lets its key be anything; the message has the form that is followed (pickedByName).
  pickedFromRecord: [
    `const cells: Record<string, (todo: Todo) => string> = { text: (todo) => todo.text, author: (todo) => todo.author.name };
export function page(column: string) { return ${TODOS}.map((todo) => cells[column]?.(todo)); }`,
    /Declare "cells" without its type, with each function's parameter typed instead, and pick cells\[column as keyof typeof cells\]/,
  ],
};

/** Programs the compiler follows: no error, and the fields each reads. */
const FOLLOWED: Record<string, readonly [program: string, fields: readonly string[]]> = {
  letNull: [
    `export function page() { let picked = null; for (const todo of ${TODOS}) if (todo.done) picked = todo; return picked?.text; }`,
    ['done', 'text'],
  ],
  letFirst: [
    `export function page() { let first = null; for (const todo of ${TODOS}) { if (first === null) first = todo; if (!first) first = todo; } return first?.text; }`,
    ['text'],
  ],
  letChosen: [
    `export function page(on: boolean) { let list; const query = startQuery(); if (on) list = query.todos({ limit: 5 }); else list = query.todos({ limit: 6 }); return list.map((todo) => todo.text); }`,
    ['text'],
  ],
  letReturned: [
    `function pick(todos: readonly Todo[]) { let picked = null; for (const todo of todos) if (todo.done) picked = todo; return picked; }
export function page() { return pick(${TODOS})?.text; }`,
    ['done', 'text'],
  ],
  listByIndex: [
    `export function page() { const rows = []; let i = 0; for (const todo of ${TODOS}) rows[i++] = todo; return rows.map((row) => row.text); }`,
    ['text'],
  ],
  castWhereRead: [
    `export function page() { let last: Todo | null = null; ${TODOS}.forEach((todo) => { last = todo; }); return (last as Todo | null)?.text; }`,
    ['text'],
  ],
  // What a callback for `() => void` returns is dropped.
  returnedToVoid: [
    `function each(todos: readonly Todo[], visit: (todo: Todo) => void) { todos.forEach((todo) => visit(todo)); }
export function page() { const todos = ${TODOS}; each(todos, (todo) => todo); todos.forEach((todo) => { return todo; }); return todos.map((todo) => todo.text); }`,
    ['text'],
  ],
  noCallback: [
    `${EACH}
export function page() { return each(${TODOS}, (todo) => todo.text); }`,
    ['text'],
  ],
  undefinedCallback: [
    `${EACH}
export function page() { return each(${TODOS}, (todo) => todo.text, undefined); }`,
    ['text'],
  ],
  callbackOfNothing: [
    `${EACH}
export function page() { return each(${TODOS}, (todo) => todo.text, () => 'none'); }`,
    ['text'],
  ],
  pickedByName: [
    `const cells = { text: (todo: Todo) => todo.text, author: (todo: Todo) => todo.author.name };
export function page(column: string) { return ${TODOS}.map((todo) => cells[column as keyof typeof cells]?.(todo)); }`,
    ['author', 'name', 'text'],
  ],
};

describe.each<BackendName>(['typescript', 'tsrs'])('schema data where no object fits, on %s', (backend) => {
  let root: string;
  let result: CheckResult;
  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-no-object-')));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(join(root, 'src', 'jsx.d.ts'), 'declare namespace JSX { interface Element { type: unknown } }');
    for (const [name, [program]] of [...Object.entries(REFUSED), ...Object.entries(FOLLOWED)]) {
      writeFileSync(
        join(root, 'src', `${name}.tsx`),
        `import { startQuery, type Todo } from './graphql';\n${program}\n`,
      );
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      result = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(2));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const errorsOf = (name: string) =>
    result.diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith(`/${name}.tsx`) && diagnostic.severity === 'error')
      .map((diagnostic) => diagnostic.message);

  it.each(Object.entries(REFUSED))('reports %s', (name, [, message]) => {
    expect(errorsOf(name)).toContainEqual(expect.stringMatching(message));
  });

  it.each(Object.entries(FOLLOWED))('follows %s', (name, [, fields]) => {
    expect(errorsOf(name)).toEqual([]);
    const document = result.operations
      .filter((operation) => operation.file.endsWith(`/${name}.tsx`))
      .map((operation) => operation.document)
      .join('\n');
    expect(
      fields.filter((field) => !new RegExp(`\\b${field}\\b`).test(document.replace(/^\s*query .*$/m, ''))),
    ).toEqual([]);
  });
});
