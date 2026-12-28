import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import type { Ast, Sync } from '../src/checker/backend.ts';
import { TypeFacts } from '../src/checker/facts.ts';
import { Compiler, loadConfig, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

describe.each<BackendName>(['typescript', 'tsrs'])('checker requests on %s', (backend) => {
  async function check(source: string, page = 'Page.ts', more: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'tactiql-requests-'));
    let compiler: Compiler | undefined;
    try {
      mkdirSync(join(root, 'src'));
      copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
      for (const name of ['schema.graphql', 'tsconfig.json']) {
        copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
      }
      writeFileSync(join(root, 'src', page), source);
      for (const [name, text] of Object.entries(more)) writeFileSync(join(root, 'src', name), text);
      compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      const counts = countRequests(compiler);
      const result = compiler.check();
      expect(counts.size).toBeGreaterThan(0);
      return {
        result,
        requests: (...methods: string[]) => methods.reduce((sum, method) => sum + (counts.get(method) ?? 0), 0),
      };
    } finally {
      compiler?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  it(
    'checks optional callbacks together and follows the one that reads the query',
    async () => {
      const options = Array.from({ length: 60 }, (_, i) => `option${i}?: (value: string) => void;`);
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
interface Props { ${options.join(' ')} render: (todo: Todo) => string }
function display(props: Props) { return props.render(startQuery().todo({ id: 'x' })!); }
export function page() { return display({ render: (todo) => todo.text }); }`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(
        requests(
          'getTypeOfPropertyOfType',
          'getTypesOfType',
          'getSignaturesOfType',
          'getSymbolOfType',
          'getParameterType',
          'batchRequests',
        ),
      ).toBeLessThan(32);
    },
    compileLimit(1),
  );

  it(
    'checks both sides of a tuple passed to a callback together',
    async () => {
      const { result, requests } = await check(`import { startQuery } from './graphql';
const last = (row: readonly [number, { text: string }]) => row[1].text;
export function page() {
  return startQuery().todos({ limit: 2 }).map((todo, at) => [at, todo] as const).map(last).join();
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      // (19 of 145 round trips: 12 of 149 before lists asked for their symbol, items and kind in one.)
      expect(requests('getTypeOfPropertyOfType', 'batchRequests')).toBeLessThan(22);
    },
    compileLimit(1),
  );

  it(
    'checks spread props and a named object without looking up each property separately',
    async () => {
      const props = Array.from({ length: 48 }, (_, i) => `label${i}: string;`).join(' ');
      const labels = Array.from({ length: 48 }, (_, i) => `label${i}: 'title',`).join(' ');
      const { result, requests } = await check(
        `import { startQuery } from './graphql';
import { Title, label } from 'views';
export function Page() {
  const values = { ${labels} todo: startQuery().todo({ id: 'x' })! };
  return [<Title {...values} />, label(values)];
}`,
        'Page.tsx',
        {
          'views.d.ts': `declare namespace JSX { interface Element { type: unknown; props: unknown } }
declare module 'views' {
  export const Title: (props: { ${props} todo: { text: string } }) => JSX.Element;
  export function label(props: { ${props} todo: { done: boolean } }): string;
}`,
        },
      );
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(result.operations[0]!.document).toMatch(/\bdone\b/);
      expect(requests('getTypeOfPropertyOfType', 'batchRequests')).toBeLessThan(24);
    },
    compileLimit(1),
  );

  it(
    'checks an object spread into a component of the project without looking up each property separately',
    async () => {
      const props = Array.from({ length: 48 }, (_, i) => `label${i}: string;`).join(' ');
      const labels = Array.from({ length: 48 }, (_, i) => `label${i}: 'title',`).join(' ');
      const { result, requests } = await check(
        `import { startQuery } from './graphql';
function Title(props: { ${props} todo: { text: string } }): JSX.Element {
  return props.todo.text as never;
}
export function Page() {
  const values = { ${labels} todo: startQuery().todo({ id: 'x' })! };
  return <Title {...values} />;
}`,
        'Page.tsx',
        { 'jsx.d.ts': 'declare namespace JSX { interface Element { type: unknown; props: unknown } }' },
      );
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('getTypeOfPropertyOfType', 'batchRequests')).toBeLessThan(28);
    },
    compileLimit(1),
  );

  it(
    'asks for the contextual types of arguments and annotations together',
    async () => {
      const uses = Array.from({ length: 32 }, (_, i) => `const row${i}: { id: string } = todo; show(todo);`);
      const { result, requests } = await check(`import { startQuery } from './graphql';
declare function show(item: { done: boolean }): void;
export function page() {
  const todo = startQuery().todo({ id: 'x' })!;
  ${uses.join('\n  ')}
  const last: { text: string } = todo;
  return last.text;
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\bdone\b/);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      // (A batch for each of the 33 annotations asks for the members it is compared by; one by one the 65 contextual types come on top.)
      expect(requests('getContextualType', 'batchRequests')).toBeLessThan(60);
    },
    compileLimit(1),
  );

  it(
    'checks the parameters of a constructor together and follows the getter in the last slot',
    async () => {
      const options = Array.from({ length: 48 }, (_, i) => `readonly field${i}: Option`);
      const { result, requests } = await check(`import { startQuery } from './graphql';
type Option = { text: string };
const choice: Option = { text: 'ready' };
class Row {
  constructor(${options.join(', ')}, readonly load: () => unknown) {}
}
function get(): unknown { return startQuery().todo({ id: 'x' })!; }
export function page() {
  const row = new Row(${options.map(() => 'choice').join(', ')}, get);
  return (row.load() as any).text;
}`);
      expect(result.diagnostics.map((d) => d.code)).toEqual(['TACTIQL1056']);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  it(
    'follows returned object literals without enumerating each result type',
    async () => {
      const helpers = Array.from({ length: 48 }, (_, i) => `export function make${i}() { return { field${i}: 1 }; }`);
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
${helpers.join('\n')}
function wrap(todo: Todo) { return { current: todo }; }
export function page() { return wrap(startQuery().todo({ id: 'x' })!).current.text; }`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(
        requests(
          'getPropertiesOfType',
          'getIndexInfosOfType',
          'getSignaturesOfType',
          'getSymbolOfType',
          'batchRequests',
        ),
      ).toBeLessThan(40);
    },
    compileLimit(1),
  );

  it(
    'checks the members of a returned object together and follows the last one',
    async () => {
      const labels = Array.from({ length: 48 }, (_, i) => `label${i}: 'item'`);
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
function wrap(todo: Todo) { return { ${labels.join(', ')}, current: todo }; }
export function page() { return wrap(startQuery().todo({ id: 'x' })!).current.text; }`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  it(
    'checks local identity helpers together and still diagnoses indirect calls',
    async () => {
      const calls = Array.from({ length: 48 }, (_, i) => `function ping${i}(n: number) { return n; } ping${i}(1);`);
      const { result, requests } = await check(`import { startQuery } from './graphql';
${calls.join('\n')}
export function page(consumer: Function) {
  const todo = startQuery().todo({ id: 'x' })!;
  return [todo.id, consumer.call(null, todo)];
}`);
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1007']);
      expect(requests('getSignaturesOfType', 'batchRequests')).toBeLessThan(32);
      expect(requests('getSymbolAtLocation', 'getSymbolsAtLocations')).toBeLessThan(24);
    },
    compileLimit(1),
  );

  it(
    'asks what a function of another file takes once for all the modules that call it',
    async () => {
      const page = (at: number) => `import { startQuery } from './graphql';
import { show } from './show';
export function page${at}() {
  return show(startQuery().todo({ id: '${at}' })!);
}`;
      const pages = Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`Page${at}.ts`, page(at)]));
      const { result, requests } = await check('export {};', 'Empty.ts', {
        ...pages,
        'show.ts': 'export function show(todo: { text: string }) {\n  return todo.text;\n}',
      });
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(12);
      expect(requests('getTypeAtLocation', 'getSymbolAtLocation')).toBeLessThan(24);
    },
    compileLimit(1),
  );

  it(
    'checks wrapped list elements together and diagnoses the data in the last one',
    async () => {
      const items = Array.from({ length: 48 }, () => '(n!)');
      const { result, requests } = await check(`import { startQuery } from './graphql';
declare const n: number | null;
export function page(consumer: Function) {
  const todo = startQuery().todo({ id: 'x' });
  consumer([${items.join(', ')}, (todo!)]);
}`);
      expect(result.diagnostics.map(({ code, line }) => [code, line])).toEqual([['TACTIQL1007', 5]]);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  it(
    'looks for schema data in the type arguments of every member of an object together',
    async () => {
      const members = Array.from({ length: 24 }, (_, i) => `box${i}: Map<string, Set<{ label${i}: string }>>;`).join(
        ' ',
      );
      const { result, requests } = await check(
        `import { startQuery } from './graphql';
import { labels, show } from './labels';
export function page() {
  return show({ labels, todo: startQuery().todo({ id: 'x' })! });
}`,
        'Page.ts',
        {
          'labels.ts': `interface Labels { ${members} }
export declare const labels: Labels;
export function show(held: { labels: Labels; todo: { text: string } }) {
  return held.todo.text;
}`,
        },
      );
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('isArrayType', 'getTypeArguments', 'getSymbolOfType', 'batchRequests')).toBeLessThan(40);
    },
    compileLimit(1),
  );

  it(
    'checks computed reads together and selects every field the key can name',
    async () => {
      const reads = Array.from({ length: 48 }, () => 'todo[key]');
      const { result, requests } = await check(`import { startQuery } from './graphql';
export function page(key: 'text' | 'done') {
  const todo = startQuery().todo({ id: 'x' })!;
  return [${reads.join(', ')}];
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(result.operations[0]!.document).toMatch(/\bdone\b/);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  it(
    'checks a method added to an imported function without asking for its type at each call',
    async () => {
      const calls = Array.from({ length: 24 }, () => '(label as any).reset(); alias.reset();');
      const { result, requests } = await check(
        `import { startQuery } from './graphql';
import { label } from './label';
const alias = label as any;
export function page() {
  ${calls.join(' ')}
  return label(startQuery().todo({ id: 'x' })!.text);
}`,
        'Page.ts',
        {
          'label.ts': `export const label = (text: string) => text.trim();
Object.assign(label, { reset: () => undefined });`,
        },
      );
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  it(
    'searches for the uses of a function once, however many of its parameters are keys',
    async () => {
      const { result, requests } = await check(`import { startQuery } from './graphql';
type Key = 'text' | 'id' | 'done';
function read<A extends Key, B extends Key, C extends Key>(todo: { text: string; id: string; done: boolean }, a: A, b: B, c: C) {
  return [todo[a], todo[b], todo[c]];
}
export function page() {
  return read(startQuery().todo({ id: 'x' })!, 'text', 'id', 'text');
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('getSignatureUsages')).toBeLessThan(4);
    },
    compileLimit(1),
  );

  it(
    'searches for no function a call may reach where what it spreads holds nothing of the schema',
    async () => {
      const layouts = (spread: string) =>
        Array.from(
          { length: 12 },
          (_, i) => `export const layout${i} = (options: Options) => options.gap;
export const place${i} = (options: Options) => layout${i}({ ...${spread}, gap: ${i} });`,
        ).join('\n');
      const plain = await check(`import { startQuery } from './graphql';
interface Options { gap: number; nodes?: { size: number }[]; label?: () => string }
${layouts('options')}
export function page() { return startQuery().todo({ id: 'x' })!.text; }`);
      expect(plain.result.diagnostics).toEqual([]);
      expect(plain.requests('getSignatureUsages')).toBe(0);
      // Data anywhere below what is spread: the function that reads it past the type of the call is still found.
      const { result, requests } = await check(`import { startQuery } from './graphql';
const table: { run: (what: { gap?: number }) => unknown } = { run: (what: any) => what.held.item.text };
export function page() {
  const options = { held: { item: startQuery().todo({ id: 'x' })! } };
  return String(table.run({ ...options, gap: 1 }));
}`);
      expect(requests('getSignatureUsages')).toBeGreaterThan(0);
      expect(result.diagnostics.map(({ code }) => code)).toEqual(['TACTIQL1160']);
    },
    compileLimit(2),
  );

  it(
    'searches for no function a value goes to beside the data, where the place it goes to is typed as holding none',
    async () => {
      const each = (text: (i: number) => string, by = ', ') => Array.from({ length: 12 }, (_, i) => text(i)).join(by);
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
interface Size { author: { width: number } }
interface Named { id: string }
const text = (named: Named) => named.id;
function show(todo: Named, size: Size, ${each((i) => `resize${i}: (size: Size) => void`)}) {
  ${each((i) => `resize${i}(size);`, ' ')}
  return text(todo);
}
const nothing = () => undefined;
export function page(size: Size) {
  const todo: Todo = startQuery().todo({ id: 'x' })!;
  return show(todo, size, ${each(() => 'nothing')});
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(requests('getSignatureUsages')).toBeLessThan(4);
    },
    compileLimit(1),
  );

  it(
    'checks a local function for writes without asking for its type at every call',
    async () => {
      const calls = Array.from({ length: 48 }, () => 'label()');
      const { result, requests } = await check(`import { startQuery } from './graphql';
const label = () => 'item';
export function page() {
  const todo = startQuery().todo({ id: 'x' })!;
  return [${calls.join(', ')}, todo.text];
}`);
      expect(result.diagnostics).toEqual([]);
      expect(result.operations).toHaveLength(1);
      expect(result.operations[0]!.document).toMatch(/\btext\b/);
      expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
    },
    compileLimit(1),
  );

  // Recharts' tooltip, in brief: styles typed by a CSS type of many members come before `content` (an element, whose
  // props are unknown) and the `payload` whose items hold the row (`payload?: any`).
  const css = Array.from(
    { length: 40 },
    (_, i) => `prop${i}?: 'a${i}' | 'b${i}' | { length: number; unit: 'px' | 'em' };`,
  );
  const recharts = `declare namespace JSX { interface Element { type: unknown; props: unknown } interface IntrinsicElements { [name: string]: unknown } }
declare module 'recharts' {
  export interface CSSProperties { ${css.join(' ')} }
  export interface Payload<V, N> { value?: V; name?: N; color?: string; payload?: any }
  export interface TooltipProps<V, N> {
    contentStyle?: CSSProperties; itemStyle?: CSSProperties; labelStyle?: CSSProperties; wrapperStyle?: CSSProperties;
    active?: boolean; content?: JSX.Element | ((props: TooltipProps<V, N>) => unknown); payload?: readonly Payload<V, N>[]; label?: any;
  }
  export const BarChart: <T = any>(props: { data?: readonly T[]; children?: unknown }) => JSX.Element;
  export const Bar: <T = any>(props: { dataKey?: keyof T | ((row: T) => unknown) }) => JSX.Element;
  export const Tooltip: <V, N>(props: TooltipProps<V, N>) => JSX.Element;
}
`;
  const chart = (tooltip: string) => `import { Bar, BarChart, Tooltip, type TooltipProps } from 'recharts';
import { startQuery } from './graphql';
${tooltip}
export function Page() {
  return <BarChart data={startQuery().todos({ limit: 5 })}><Tooltip content={<Shown />} /><Bar dataKey="text" /></BarChart>;
}`;

  it(
    'looks for a row a component of the project handed to a chart may be given only in the props it names',
    async () => {
      // Was 487 type requests: every prop of the tooltip's type walked depth first, its styles' CSS members included, before `content`.
      const named = await check(
        chart(`function Shown({ active, payload }: TooltipProps<number, string>) {
  return active && payload ? <p>{String(payload[0]?.value)}</p> : null;
}`),
        'Page.tsx',
        { 'recharts.d.ts': recharts },
      );
      // The row reaches it through `payload`: the chart's TACTIQL1352 stands, naming it.
      expect(named.result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1352']);
      expect(named.result.diagnostics[0]!.message).toContain(
        '<Tooltip content={<Shown />}> is a component of this project the library may hand rows to',
      );
      expect(named.requests('getTypeOfSymbol')).toBeLessThan(10);
      // Naming only props that hold no row, it reads none: the chart's key is selected.
      const inert = await check(
        chart(`function Shown({ active }: TooltipProps<number, string>) {
  return active ? <p>shown</p> : null;
}`),
        'Page.tsx',
        { 'recharts.d.ts': recharts },
      );
      expect(inert.result.diagnostics).toEqual([]);
      expect(inert.result.operations[0]!.document).toMatch(/\btext\b/);
      expect(inert.requests('getTypeOfSymbol')).toBeLessThan(10);
    },
    compileLimit(1),
  );

  it(
    "asks a project generic's members for their signatures, and the signatures for their returns, in a batch each",
    async () => {
      // Was: one getSignaturesOfType per member and one getReturnTypeOfSignature per signature: for the 64 members of Box<Todo>,
      // 143 of the requests counted here.
      const members = Array.from({ length: 63 }, (_, i) => `f${i}(): ${i};`);
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
interface Box<T> { ${members.join(' ')} f63(): T }
declare function boxOf<T>(rows: readonly T[]): Box<T>;
function show(box: Box<Todo>) { return box.f63().text; }
export function page() { return show(boxOf(startQuery().todos({ limit: 1 }))); }`);
      expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1001', 'TACTIQL1001']);
      // (24 of 70 round trips: 22 of 71 before lists asked for their symbol, items and kind in one.)
      expect(requests('getSignaturesOfType', 'getReturnTypeOfSignature', 'batchRequests')).toBeLessThan(27);
    },
    compileLimit(1),
  );

  it(
    "asks a file for a binding's references once, however many calls follow it",
    async () => {
      // Was: the references to `todo` in label and keep, and to `copy`, asked again at each of the three calls, 9 requests.
      const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
function label(todo: Todo) { return todo.text; }
function keep(todo: Todo) { const copy = todo; return copy.done; }
export function a() { return label(startQuery().todo({ id: 'a' })!) + keep(startQuery().todo({ id: 'a' })!); }
export function b() { return label(startQuery().todo({ id: 'b' })!) + keep(startQuery().todo({ id: 'b' })!); }
export function c() { return label(startQuery().todo({ id: 'c' })!) + keep(startQuery().todo({ id: 'c' })!); }`);
      expect(result.diagnostics).toEqual([]);
      // (One query per call: three of them select text in label's fragment, three done in keep's.)
      expect(
        result.operations
          .map((operation) => /fragment \w+ on Todo \{[^}]*\b(text|done)\b/.exec(operation.document)?.[1])
          .sort(),
      ).toEqual(['done', 'done', 'done', 'text', 'text', 'text']);
      expect(requests('getReferencesToSymbolInFile')).toBe(3);
    },
    compileLimit(1),
  );

  it(
    "asks no more of the checker with TactiQL's runtime compiled from its source than with its declarations",
    async () => {
      // A monorepo app, or a test of TactiQL, maps @tactiql/runtime to the runtime's src through `paths`: its modules were
      // the project's, each analysed on every check (about 27,600 requests, 20 s, for two components of the app's).
      // Published by @tactiql/runtime, they are the package's code, as its declarations are for an app that installs it.
      const runtime = join(import.meta.dirname, '..', '..', 'runtime');
      const page = `import { refetch, startQuery, type Todo } from './graphql';
function titleOf(todo: Todo) { return todo.text; }
export function page(id: string) {
  const query = startQuery();
  const todo = query.todo({ id });
  void refetch(query);
  return todo ? titleOf(todo) + todo.comments({ first: 20 }).map((comment) => comment.body).join() : '';
}
`;
      const compile = async (built: 'src' | 'dist') => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-own-runtime-')));
        let compiler: Compiler | undefined;
        try {
          mkdirSync(join(root, 'src'));
          copyFileSync(join(import.meta.dirname, 'fixtures', 'app', 'schema.graphql'), join(root, 'schema.graphql'));
          const at = (name: string) => join(runtime, built, built === 'src' ? `${name}.ts` : `${name}.d.ts`);
          writeFileSync(
            join(root, 'tsconfig.json'),
            JSON.stringify({
              compilerOptions: {
                target: 'es2023',
                module: 'esnext',
                moduleResolution: 'bundler',
                strict: true,
                noEmit: true,
                skipLibCheck: true,
                types: [],
                paths: { '@tactiql/runtime': [at('index')], '@tactiql/runtime/*': [at('*')] },
              },
              include: ['src'],
            }),
          );
          writeFileSync(join(root, 'src', 'Page.ts'), page);
          compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
          compiler.writeSchemaModule();
          compiler.update({ created: [compiler.config.output] });
          const counts = countRequests(compiler);
          const result = compiler.check();
          return {
            requests: [...counts.values()].reduce((sum, count) => sum + count, 0),
            sources: compiler.sourceFiles().map((file) => relative(root, file)),
            documents: result.operations.map((operation) => operation.document),
            diagnostics: result.diagnostics.map(({ code, line, message }) => ({ code, line, message })),
          };
        } finally {
          compiler?.close();
          rmSync(root, { recursive: true, force: true });
        }
      };
      const [source, declared] = [await compile('src'), await compile('dist')];
      // Inferred from the source, the runtime's types still take a few more requests than its built declarations state (14 to
      // 38 per cent more, measured). Its dist is the build's (`pnpm build`), as for the tests that install it.
      expect(
        source.requests,
        `${source.requests} from the runtime's source, ${declared.requests} from its declarations`,
      ).toBeLessThanOrEqual(declared.requests * 1.5);
      expect(
        source.sources.filter((file) => file.startsWith('..')),
        "the runtime's modules among the sources",
      ).toEqual([]);
      expect(source.documents).toEqual(declared.documents);
      expect(source.documents[0]).toMatch(/comments\(first: 20\)/);
      expect(source.diagnostics).toEqual(declared.diagnostics);
    },
    compileLimit(2),
  );
});

describe.each<BackendName>(['typescript', 'tsrs'])('held types on %s', (backend) => {
  it(
    'are what each member of a project generic returns, or the member where it is no function, in order, from two batches',
    async () => {
      // Each shape the batches must answer as one request per member and signature did: members with no signature, overloads,
      // index signatures, optional and union members, the same type in several members, a type that holds itself, one with no
      // member, and a wide one: 3000 members in one batch each. (The transport has no limit to hit there: neither backend's
      // client asks for pages unless given maxResponseBytesPerPage, which the compiler does not give, and a batch has no
      // count limit.)
      const wide = Array.from({ length: 3000 }, (_, i) => `w${i}(): ${i % 7 ? `'w${i}'` : 'T'};`);
      const root = mkdtempSync(join(tmpdir(), 'tactiql-held-'));
      let compiler: Compiler | undefined;
      try {
        mkdirSync(join(root, 'src'));
        copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
        for (const name of ['schema.graphql', 'tsconfig.json'])
          copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
        writeFileSync(
          join(root, 'src', 'Shapes.ts'),
          `import type { Todo } from './graphql';
interface Wide<T> { ${wide.join(' ')} }
interface Mixed<T> { name: string; row: T; get(): T; maybe?: () => T; either: (() => T) | T; take(row: T): void; [index: number]: T }
interface Over<T> { pick(): T; pick(index: number): readonly T[]; pick(id: string, all: true): T[] }
interface Same<T> { a(): T; b(): T; c: () => T; d: () => T }
interface Tree<T> { value: T; children(): Tree<T>[]; parent?: Tree<T>; walk(visit: (node: Tree<T>) => void): Tree<T> }
interface Indexed<T> { [key: string]: T | (() => T) }
interface Plain<T> { first: T; count: number }
interface Bare<T> { size: number; marker?: T extends never ? never : unknown }
interface Empty<T> {}
declare const wide: Wide<Todo>;
declare const mixed: Mixed<Todo>;
declare const over: Over<Todo>;
declare const same: Same<Todo>;
declare const tree: Tree<Todo>;
declare const indexed: Indexed<Todo>;
declare const plain: Plain<Todo>;
declare const bare: Bare<Todo>;
declare const empty: Empty<Todo>;
`,
        );
        compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
        const { checker, facts } = compiler;
        const file = compiler.sourceFileOf(join(root, 'src', 'Shapes.ts'))!;
        const types = new Map<string, Sync.Type>();
        file.forEachChild((statement) => {
          const declaration = (statement as Ast.VariableStatement).declarationList?.declarations[0];
          if (declaration)
            types.set((declaration.name as Ast.Identifier).text, checker.getTypeAtLocation(declaration.name));
        });
        const { SignatureKind, TypeFlags } = compiler.backend.sync;
        const membersOf = (type: Sync.Type) => {
          const [properties, indexes] = facts.recordMembers(type);
          return [
            ...(properties.length ? facts.typesOfSymbols(properties) : []),
            ...indexes.map((info) => info.valueType),
          ].filter((member): member is Sync.Type => !!member);
        };
        // What one request per member and per signature gives (an optional method, `maybe?: () => T`, asked as what it is
        // when it is there).
        const oneByOne = (type: Sync.Type) => {
          return membersOf(type).flatMap((member) => {
            const signatures = checker.getSignaturesOfType(
              member.flags & TypeFlags.Union ? checker.getNonNullableType(member) : member,
              SignatureKind.Call,
            );
            return signatures.length
              ? signatures.map((signature) => checker.getReturnTypeOfSignature(signature))
              : [member];
          });
        };
        const held = (type: Sync.Type) =>
          (facts as unknown as { heldTypes(type: Sync.Type): readonly Sync.Type[] }).heldTypes(type);
        for (const [name, type] of types) {
          // (Its members' own types first, as heldTypes asks them: what is counted is the members' signatures and returns.)
          const [properties] = facts.recordMembers(type);
          if (properties.length) facts.typesOfSymbols(properties);
          const unions = membersOf(type).some((member) => member.flags & TypeFlags.Union);
          const counts = countRequests(compiler);
          const first = held(type);
          // Two batches at most (was a request per member and one per signature: 6000 for the wide one), and one more where a
          // member is a union (Mixed's `maybe?`, Tree's `parent?`, Indexed's value), for what it is without undefined; none for
          // no member.
          expect(
            [...counts.values()].reduce((sum, count) => sum + count, 0),
            name,
          ).toBeLessThanOrEqual(name === 'empty' ? 0 : unions ? 3 : 2);
          counts.clear();
          // Asked again: the same answer, with no request.
          expect(held(type), name).toBe(first);
          expect(counts.size, name).toBe(0);
          // (The client keeps what the checker answered: one by one after the batches, the answers are the batches' own,
          // so this compares the order and the grouping, which is what the batches could get wrong.)
          expect(
            first.map((each) => checker.typeToString(each)),
            name,
          ).toEqual(oneByOne(type).map((each) => checker.typeToString(each)));
        }
      } finally {
        compiler?.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    compileLimit(2),
  );
});

describe('type arguments', () => {
  it('are asked of a type reference only: of another type (a list intersected with more) the answer is none, with no request', () => {
    // The checker answers getTypeArguments only for a reference (an object type with ObjectFlags.Reference): asked of an
    // intersection (`ColumnDef<TFeatures, TData, any>[] & [...TColumns]` of TanStack Table 9) its process panicked, and
    // the compile stopped with a Go stack.
    const asked: number[] = [];
    const item = { id: 3 } as Sync.Type;
    const checker = { getTypeArguments: (type: Sync.Type) => (asked.push(type.id), [item]) } as unknown as Sync.Checker;
    const facts = new TypeFacts(undefined as never, undefined as never, checker, undefined as never, '');
    const intersection = { id: 1, isTypeReference: () => false } as unknown as Sync.Type;
    const list = { id: 2, isTypeReference: () => true } as unknown as Sync.Type;
    expect(facts.typeArguments(intersection)).toEqual([]);
    expect(facts.typeArguments(list)).toEqual([item]);
    expect(facts.typeArguments(list)).toEqual([item]);
    expect(asked).toEqual([2]);
  });
});

// What a whole check of the todos example asks the checker, counted exactly: the compile time a change to the analysis
// costs every app. Held within 5% either way of what is recorded here (MEASURES holds the soundness project to 1.5
// times, which let a rise of a fifth through); a change that moves a count further records the new numbers here and
// says why in its commit message. Both checkers, since the requests follow their answers; today they make the same.
const TODOS_CHECK = { roundTrips: 3244, requests: 6179 };

describe.each<BackendName>(['typescript', 'tsrs'])('a whole check of the todos example on %s', (backend) => {
  it(
    'asks the checker what is recorded, within 5% either way',
    async () => {
      const compiler = await Compiler.create({
        ...(await loadConfig(join(import.meta.dirname, '..', '..', '..', 'examples', 'todos'))),
        backend,
      });
      try {
        const roundTrips = countRequests(compiler);
        const requests = countRequests(compiler, { expandBatches: true });
        expect(compiler.check().operations.length).toBeGreaterThan(0);
        const total = (counts: ReadonlyMap<string, number>) =>
          [...counts.values()].reduce((sum, count) => sum + count, 0);
        const made = { roundTrips: total(roundTrips), requests: total(requests) };
        for (const key of ['roundTrips', 'requests'] as const) {
          const recorded = TODOS_CHECK[key];
          const message = `${key}: ${made[key]}, recorded ${recorded}: record the new number in TODOS_CHECK and say why in the commit message`;
          expect(made[key], message).toBeGreaterThanOrEqual(Math.floor(recorded * 0.95));
          expect(made[key], message).toBeLessThanOrEqual(Math.ceil(recorded * 1.05));
        }
      } finally {
        compiler.close();
      }
    },
    compileLimit(3),
  );
});
