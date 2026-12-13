import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import type { Sync } from '../src/backend.ts';
import { TypeFacts } from '../src/facts.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

describe.each<BackendName>(['typescript', 'tsrs'])('checker requests on %s', (backend) => {
  async function check(source: string) {
    const root = mkdtempSync(join(tmpdir(), 'tactiql-requests-'));
    let compiler: Compiler | undefined;
    try {
      mkdirSync(join(root, 'src'));
      copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
      for (const name of ['schema.graphql', 'tsconfig.json']) {
        copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
      }
      writeFileSync(join(root, 'src', 'Page.ts'), source);
      compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      const counts = countRequests(compiler);
      const result = compiler.check();
      expect(counts.size).toBeGreaterThan(0);
      return { result, requests: (...methods: string[]) => methods.reduce((sum, method) => sum + (counts.get(method) ?? 0), 0) };
    } finally {
      compiler?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('checks optional callbacks together and follows the one that reads the query', async () => {
    const options = Array.from({ length: 60 }, (_, i) => `option${i}?: (value: string) => void;`);
    const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
interface Props { ${options.join(' ')} render: (todo: Todo) => string }
function display(props: Props) { return props.render(startQuery().todo({ id: 'x' })!); }
export function page() { return display({ render: (todo) => todo.text }); }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]!.document).toMatch(/\btext\b/);
    expect(requests('getTypeOfPropertyOfType', 'getTypesOfType', 'getSignaturesOfType', 'getSymbolOfType', 'getParameterType', 'batchRequests')).toBeLessThan(32);
  }, compileLimit(1));

  it('follows returned object literals without enumerating each result type', async () => {
    const helpers = Array.from({ length: 48 }, (_, i) => `export function make${i}() { return { field${i}: 1 }; }`);
    const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
${helpers.join('\n')}
function wrap(todo: Todo) { return { current: todo }; }
export function page() { return wrap(startQuery().todo({ id: 'x' })!).current.text; }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]!.document).toMatch(/\btext\b/);
    expect(requests('getPropertiesOfType', 'getIndexInfosOfType', 'getSignaturesOfType', 'getSymbolOfType', 'batchRequests')).toBeLessThan(40);
  }, compileLimit(1));

  it('checks the members of a returned object together and follows the last one', async () => {
    const labels = Array.from({ length: 48 }, (_, i) => `label${i}: 'item'`);
    const { result, requests } = await check(`import { startQuery, type Todo } from './graphql';
function wrap(todo: Todo) { return { ${labels.join(', ')}, current: todo }; }
export function page() { return wrap(startQuery().todo({ id: 'x' })!).current.text; }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.operations).toHaveLength(1);
    expect(result.operations[0]!.document).toMatch(/\btext\b/);
    expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
  }, compileLimit(1));

  it('checks local identity helpers together and still diagnoses indirect calls', async () => {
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
  }, compileLimit(1));

  it('checks wrapped list elements together and diagnoses the data in the last one', async () => {
    const items = Array.from({ length: 48 }, () => '(n!)');
    const { result, requests } = await check(`import { startQuery } from './graphql';
declare const n: number | null;
export function page(consumer: Function) {
  const todo = startQuery().todo({ id: 'x' });
  consumer([${items.join(', ')}, (todo!)]);
}`);
    expect(result.diagnostics.map(({ code, line }) => [code, line])).toEqual([['TACTIQL1007', 5]]);
    expect(requests('getTypeAtLocation', 'getTypeAtLocations')).toBeLessThan(16);
  }, compileLimit(1));

  it('checks computed reads together and selects every field the key can name', async () => {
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
  }, compileLimit(1));

  it('checks a local function for writes without asking for its type at every call', async () => {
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
  }, compileLimit(1));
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
