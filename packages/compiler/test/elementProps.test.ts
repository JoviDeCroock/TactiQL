/**
 * Data that code gets back in a way its types do not say: through the props of a JSX element, which React types `any`
 * (`tab.props.todo.author.name`), or as an item of a tagged template's rest parameter. Each read is selected, or said; it
 * was neither. A key a cast types as one name, which it may not be. And the members an app adds to its types of the data, which the development guard is told are its own.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const TAB = 'function Tab({ todo }: { todo: Todo }) { return <b>{todo.text}</b>; }\n';
const LABEL = 'function Tab({ label, on }: { label: string; on?: boolean }) { return <b>{label}{on}</b>; }\n';
const page = (body: string, shown: string) =>
  `export function Page() { const first = startQuery().todo({ id: 'x' })!; const todos = startQuery().todos({ limit: 5 }); ${body} return <div>{${shown}}</div>; }`;

/** Reads of data through an element's props, and data in a tag's rest parameter, that the compiler does not follow: said. */
const REPORTED: Record<string, readonly [source: string, said: RegExp]> = {
  'each of a list of elements': [
    TAB +
      page('const tabs = todos.map((todo) => <Tab todo={todo} />);', 'tabs.map((tab) => tab.props.todo.author.name)'),
    /"tab\.props\.todo" comes from: it is read of the props of a JSX element/,
  ],
  'one element': [
    TAB + page('const tab = <Tab todo={first} />;', 'tab.props.todo.author.name'),
    /props of a JSX element/,
  ],
  'one element, taken apart': [
    TAB + page('const tab = <Tab todo={first} />; const { todo } = tab.props;', 'todo.author.name'),
    /props of a JSX element/,
  ],
  'one element, asked for a name first': [
    TAB + page('const tab = <Tab todo={first} />;', "'todo' in tab.props ? String(tab.type) : null"),
    /"'todo' in tab\.props" comes from: it is read of the props of a JSX element/,
  ],
  'an element whose props are handed on': [
    TAB + page('const tab = <Tab todo={first} />; const all = tab.props && Object.values(tab.props);', 'String(all)'),
    /"tab\.props" comes from: it is read of the props of a JSX element/,
  ],
  'an element kept in state': [
    TAB +
      page(
        'const [tab, setTab] = useState<ReactElement<any> | null>(null); const show = () => setTab(<Tab todo={first} />);',
        '[tab?.props.todo.author.name, show]',
      ),
    /props of a JSX element/,
  ],
  children: [
    `${TAB}function Bar({ children }: { children: ReactElement<any>[] }) { return <b>{children.map((each) => each.props.todo.author.name)}</b>; }\n${page('', '<Bar>{todos.map((todo) => <Tab todo={todo} />)}</Bar>')}`,
    /props of a JSX element/,
  ],
  'children of a component of another module': [
    `${TAB}${page('', '<Bar>{todos.map((todo) => <Tab todo={todo} />)}</Bar>')}`,
    /props of a JSX element/,
  ],
  'a key cast to one name': [
    `function Cell({ row, column }: { row: Todo; column: { key: string } }) { return <td>{String(row[column.key as 'text'])}</td>; }\n${page('', "<Cell row={first} column={{ key: 'done' }} />")}`,
    /the key "column\.key" is not a string literal or a union of them, and the cast to "text" does not make it that name/,
  ],
  'a key cast to one name, in a const': [
    `function Cell({ row, by }: { row: Todo; by: string }) { const key = by as keyof Pick<Todo, 'text'>; return <td>{row[key]}</td>; }\n${page('', '<Cell row={first} by="done" />')}`,
    /the key "by" is not a string literal/,
  ],
  'a key cast to one name, in a pattern': [
    `function Cell({ row, by }: { row: Todo; by: string }) { const { [by as 'text']: value } = row; return <td>{value}</td>; }\n${page('', '<Cell row={first} by="done" />')}`,
    /the key "by" is not a string literal/,
  ],
  'a tag generic in its values': [
    `function line<T extends { text: string }>(parts: TemplateStringsArray, ...values: T[]) { return values.map((value, i) => parts[i] + value.text).join(''); }\n${page('', 'line`- ${first}`')}`,
    /what "line" reads of "first": it takes it through its rest parameter "values"/,
  ],
  'a tag that casts its values': [
    `const line = <T,>(parts: TemplateStringsArray, ...values: T[]) => values.map((value, i) => parts[i] + (value as { text: string }).text).join('');\n${page('', 'line`- ${first}`')}`,
    /rest parameter "values"/,
  ],
  'a tag of any': [
    `function line(parts: TemplateStringsArray, ...values: any[]) { return values.map((value, i) => parts[i] + value.text).join(''); }\n${page('', 'line`- ${first}`')}`,
    /rest parameter "values"/,
  ],
  'a tag of schema data': [
    `function line(parts: TemplateStringsArray, ...values: Todo[]) { return values.map((value, i) => parts[i] + value.text).join(''); }\n${page('', 'line`- ${first}`')}`,
    /"values" is a rest parameter/,
  ],
  ...Object.fromEntries(
    Object.entries({
      'a parameter taken apart': '{tabs.map(({ props }) => props.todo.author.name)}',
      'a parameter taken apart, with another member': '{tabs.map(({ key, props }) => key + props.todo.author.name)}',
      'a parameter taken apart twice': '{tabs.map(({ props: { todo } }) => todo.author.name)}',
      'a parameter taken apart under another name': '{tabs.map(({ props: own }) => own.todo.author.name)}',
      'a list in a pattern': '{(([{ props }]: ReactElement<any>[]) => props.todo.author.name)(tabs)}',
      'a function of its own':
        '{(function ({ props }: ReactElement<any>) { return props.todo.author.name; })(tabs[0]!)}',
      'a key in brackets': "{tabs[0]!['props'].todo.author.name}",
      'a key in brackets, optional': "{tabs[0]?.['props']?.todo.author.name}",
      'a loop':
        '{(() => { const out: string[] = []; for (const { props } of tabs) out.push(props.todo.author.name); return out; })()}',
      'a parameter typed any': '{tabs.map((tab: any) => tab.props.todo.author.name)}',
      'a parameter typed any, taken apart': '{tabs.map(({ props }: any) => props.todo.author.name)}',
      'a const typed any': '{(() => { const tab: any = tabs[0]; return tab.props.todo.author.name; })()}',
      'a cast to any': '{(tabs[0] as any).props.todo.author.name}',
      'a list cast to any': '{(tabs as any[]).map((tab) => tab.props.todo.author.name)}',
      'a loop over a list cast to any':
        '{(() => { const out: string[] = []; for (const tab of tabs as any[]) out.push(tab.props.todo.author.name); return out; })()}',
      'the callback of a function given the list': '{Array.from(tabs, ({ props }: any) => props.todo.author.name)}',
      'an assignment': '{(() => { let props: any; ({ props } = tabs[0]!); return props.todo.author.name; })()}',
    }).map(([name, shown]): [string, readonly [string, RegExp]] => [
      `an element's props by ${name}`,
      [
        TAB + page('const tabs: ReactElement<any>[] = todos.map((todo) => <Tab todo={todo} />);', shown.slice(1, -1)),
        /props of a JSX element/,
      ],
    ]),
  ),
};
/** Right code: nothing is said, and `text` is selected. */
const CLEAN: Record<string, string> = {
  'an element given plain values':
    LABEL + page('const tabs = todos.map((todo) => <Tab label={todo.text} />);', 'tabs.map((tab) => tab.props.label)'),
  'an element given data, of which a plain prop is read': `function Tab({ todo, on }: { todo: Todo; on?: boolean }) { return <b>{todo.text}{on}</b>; }\n${page('const tabs = todos.map((todo) => <Tab todo={todo} on />);', 'tabs.filter((tab) => tab.props.on)')}`,
  'an element given data, whose props are tested and asked for a plain one': `function Tab({ todo, on }: { todo: Todo; on?: boolean }) { return <b>{todo.text}{on}</b>; }\n${page('const tab: ReactElement<any> = <Tab todo={first} on />;', "tab.props && typeof tab.props === 'object' && tab.props !== null && !!tab.props && 'on' in tab.props && String((tab.props as any).on)")}`,
  'a value typed any that is no element': `${TAB}${page("const other: any = JSON.parse('{}');", '[other.props.todo.author, <Tab todo={first} />]')}`,
  'elements typed any, for a plain prop':
    LABEL +
    page('const tabs = todos.map((todo) => <Tab label={todo.text} />);', 'tabs.map((tab: any) => tab.props.label)'),
  'an object with props of its own': `${TAB}${page('const { props } = { props: { wide: true } };', '[props.wide, <Tab todo={first} />]')}`,
  'elements taken apart for their key': `${TAB}${page('const tabs = todos.map((todo) => <Tab key={todo.id} todo={todo} />);', 'tabs.map(({ key }) => key)')}`,
  'elements taken apart for a plain prop':
    LABEL +
    page('const tabs = todos.map((todo) => <Tab label={todo.text} />);', 'tabs.map(({ props: { label } }) => label)'),
  'children given plain values': `${LABEL}function Bar({ children }: { children: ReactElement<any>[] }) { return <b>{children.map((each) => each.props.label)}</b>; }\n${page('', '<Bar>{todos.map((todo) => <Tab label={todo.text} />)}</Bar>')}`,
  'children of a component of another module, given plain values':
    LABEL + page('', '<Labels>{todos.map((todo) => <Tab label={todo.text} />)}</Labels>'),
  "a component's own props": `${TAB}function Bar(props: { todo: Todo }) { const { todo } = props; return <b>{props.todo.text}{todo.done}</b>; }\n${page('', '[<Bar todo={first} />, <Tab todo={first} />]')}`,
  'a tag that says what it reads': `function line(parts: TemplateStringsArray, ...values: { text: string }[]) { return values.map((value, i) => parts[i] + value.text).join(''); }\n${page('', 'line`- ${first}`')}`,
  'a tag with a parameter for each value': `function line(parts: TemplateStringsArray, one: { text: string }, other: { done: boolean }) { return parts[0] + one.text + other.done; }\n${page('', 'line`- ${first} ${first}`')}`,
  'a tag given plain values': `function line(parts: TemplateStringsArray, ...values: (string | number)[]) { return values.map((value, i) => parts[i] + String(value)).join(''); }\n${page('', 'line`- ${first.text}`')}`,
};
/** Keys cast to one name whose own type says which names they are: every one of those is selected. */
const KEYS: Record<string, string> = {
  'one of two names, cast to sort by': `function Rows({ rows, by }: { rows: readonly Todo[]; by: 'text' | 'done' }) { const key = by as 'text'; return <b>{[...rows].sort((a, b) => a[key].localeCompare(b[key])).map((row) => row.id)}</b>; }\n${page('', '<Rows rows={todos} by="done" />')}`,
  'what the calls of the function pass': `function cell(row: Todo, key: string) { return row[key as 'id']; }\n${page('', "[cell(first, 'text'), cell(first, 'done')]")}`,
  'a cast to several names': `function Cell({ row, by }: { row: Todo; by: string }) { return <td>{String(row[by as 'text' | 'done'])}</td>; }\n${page('', '<Cell row={first} by="done" />')}`,
};
/** Members of the app's own read of the data: what the guard is told. */
const OWN: Record<string, readonly [source: string, told: readonly string[]]> = {
  'on a schema type': [
    `function Row({ todo }: { todo: Todo & { highlight?: boolean } }) { return <b>{todo.highlight}{todo.text}</b>; }\n${page('', '<Row todo={first} />')}`,
    ['highlight'],
  ],
  'taken apart, with a default': [
    `function Row({ todo: { text, starred = false } }: { todo: Todo & { starred?: boolean } }) { return <b>{starred}{text}</b>; }\n${page('', '<Row todo={first} />')}`,
    ['starred'],
  ],
  'on a type of the fields it reads': [
    `function Row({ todo }: { todo: { text: string; edited?: string } }) { return <b>{todo.edited ?? todo.text}</b>; }\n${page('', '<Row todo={first} />')}`,
    ['edited'],
  ],
  'a name another type of the schema has': [
    `function Row({ todo }: { todo: { text: string; name?: string } }) { return <b>{todo.name}{todo.text}</b>; }\n${page('', '<Row todo={first} />')}`,
    [],
  ],
  'one its type says is there': [
    `function Row({ todo }: { todo: Todo & { chosen: boolean } }) { return <b>{todo.chosen}{todo.text}</b>; }\n${page('', '<Row todo={first as Todo & { chosen: boolean }} />')}`,
    [],
  ],
  'an option that is not data': [
    `function Row({ todo, options }: { todo: Todo; options: { wide?: boolean } }) { return <b>{options.wide}{todo.text}</b>; }\n${page('', '<Row todo={first} options={{}} />')}`,
    [],
  ],
};
const sources: Record<string, string> = {
  ...Object.fromEntries(Object.entries({ ...REPORTED, ...OWN }).map(([name, [source]]) => [name, source])),
  ...CLEAN,
  ...KEYS,
};
const fileOf = (name: string) => `case${Object.keys(sources).indexOf(name)}.tsx`;

describe.each<BackendName>(['typescript', 'tsrs'])('data read through types that do not say it, on %s', (backend) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-elements-')));
  let checked: ReturnType<Compiler['check']>;
  const code: Record<string, { verified: string; guarded: string; built: string }> = {};
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const name of ['schema.graphql', 'tsconfig.json'])
      copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
    writeFileSync(
      join(root, 'src', 'react.d.ts'),
      `declare module 'react' { export interface ReactElement<P = any> { type: any; props: P; key: string | null } export function useState<S>(first: S | (() => S)): [S, (next: S | ((state: S) => S)) => void]; }
declare namespace JSX { interface Element { type: any; props: any; key: string | null } interface ElementChildrenAttribute { children: {} } interface IntrinsicElements { [name: string]: any } }`,
    );
    writeFileSync(
      join(root, 'src', 'bars.tsx'),
      `import type { ReactElement } from 'react';
export function Bar({ children }: { children: ReactElement<any>[] }) { return <b>{children.map((each) => each.props.todo.author.name)}</b>; }
export function Labels({ children }: { children: ReactElement<any>[] }) { return <b>{children.map((each) => each.props.label)}</b>; }`,
    );
    for (const [name, source] of Object.entries(sources)) {
      writeFileSync(
        join(root, 'src', fileOf(name)),
        `import { useState, type ReactElement } from 'react';
import { startQuery, type Todo } from './graphql';
import { ${source.includes('function Bar') ? '' : 'Bar, '}Labels } from './bars';
${source}
`,
      );
    }
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    try {
      checked = compiler.check();
      for (const name of Object.keys(OWN)) {
        const file = join(root, 'src', fileOf(name));
        code[name] = {
          verified: compiler.transform(file, undefined, { verify: true })?.code ?? '',
          guarded: compiler.transform(file, undefined, { guard: true })?.code ?? '',
          built: compiler.transform(file)?.code ?? '',
        };
      }
    } finally {
      compiler.close();
    }
  }, compileLimit(6));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const own = (name: string) =>
    checked.diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith(`/${fileOf(name)}`))
      .map((diagnostic) => `${diagnostic.code} ${diagnostic.message}`);

  it.each(Object.keys(REPORTED).filter((name) => name !== 'children of a component of another module'))(
    'says what it does not follow: %s',
    (name) => {
      expect(own(name)).toEqual([expect.stringMatching(REPORTED[name]![1])]);
    },
  );

  it('says it in the module that reads the props, where another one makes the elements', () => {
    expect(own('children of a component of another module')).toEqual([]);
    const said = checked.diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith('/bars.tsx'))
      .map((diagnostic) => diagnostic.message);
    expect(said).toEqual([
      expect.stringMatching(/"each\.props\.todo" comes from: it is read of the props of a JSX element/),
    ]);
  });

  it.each(Object.keys(CLEAN))('says nothing of %s', (name) => {
    expect(own(name)).toEqual([]);
    expect(
      checked.operations
        .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
        .map((operation) => operation.document)
        .join(' '),
    ).toMatch(/\btext\b/);
  });

  it.each(Object.keys(KEYS))('selects every name a cast key can be: %s', (name) => {
    expect(own(name)).toEqual([]);
    const documents = checked.operations
      .filter((operation) => operation.file?.endsWith(`/${fileOf(name)}`))
      .map((operation) => operation.document)
      .join(' ');
    expect(documents).toMatch(/\btext\b/);
    expect(documents).toMatch(/\bdone\b/);
  });

  it.each(Object.entries(OWN))('tells the development guard the members of the app: %s', (name, [, told]) => {
    expect(own(name)).toEqual([]);
    for (const build of [code[name]!.verified, code[name]!.guarded]) {
      const calls = [...build.matchAll(/\$tactiqlOwnFields\(([^)]*)\)/g)].map((call) => call[1]);
      expect(calls).toEqual(told.length ? [told.map((each) => JSON.stringify(each)).join(', ')] : []);
    }
    expect(code[name]!.guarded).not.toContain('verifyArguments');
    expect(code[name]!.built).not.toContain('OwnFields');
  });
});
