/**
 * Printed fixtures (`nogql print --fixture`, `fixturesOf`): the object printed for a
 * component renders it with the development guard on, every time.
 *
 * Two properties, over every fragment of the test fixtures app and of the examples:
 * - the printed `mock()` answers every field the fragment and the fragments it spreads
 *   select, at every path, as a value of the field's type (a concrete `__typename` for an
 *   interface or union, a value of the configured type for a custom scalar);
 * - a function of plain TypeScript whose parameters all receive schema data, compiled with
 *   the argument check on, runs on the fixtures printed for it without throwing: every
 *   field it reads is in the fixture.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getNamedType, getNullableType, isEnumType, isListType, isNonNullType, type GraphQLOutputType } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyArguments } from '../../runtime/src/guard.ts';
import { mock } from '../../runtime/src/testing.ts';
import { Compiler, fixtureCode, fixturesOf, loadConfig, resolveConfig, type BackendName } from '../src/index.ts';
import type { FragmentIR, SelectionSet } from '../src/ir.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const examples = join(here, '..', '..', '..', 'examples');

/** A printed fixture as a test would paste it, made into data by the real `mock()`. */
const evaluate = (code: string): unknown => new Function('mock', `return ${stripTypeScriptTypes(code)}`)(mock);

/** Every fragment of a project that a fixture is printed for: those owned by a function. */
function fragments(compiler: Compiler): FragmentIR[] {
  const out: FragmentIR[] = [];
  for (const file of compiler.sourceFiles()) {
    const analysis = compiler.analyze(file);
    if (!analysis) continue;
    for (const fragment of analysis.fragments.values()) if (!fragment.consumer && analysis.ownerOf(fragment).function) out.push(fragment);
  }
  return out;
}

/**
 * What the fixture lacks of what the fragment selects, as `path: problem`. Walks the
 * selection as a GraphQL executor would: inline fragments and spreads by the typename
 * of the value, fields with arguments answered by calling the fixture's function.
 */
function missing(compiler: Compiler, fragment: FragmentIR, data: unknown): string[] {
  const { schema } = compiler;
  const problems: string[] = [];
  const scalarType = (name: string) => (Object.hasOwn(compiler.config.scalars, name) ? compiler.config.scalars[name]! : 'unknown');
  const leaf = (type: GraphQLOutputType, value: unknown, path: string) => {
    const named = getNamedType(type);
    const expected = isEnumType(named) || named.name === 'String' || named.name === 'ID'
      ? 'string'
      : named.name === 'Int' || named.name === 'Float'
        ? 'number'
        : named.name === 'Boolean'
          ? 'boolean'
          : ['string', 'number', 'boolean'].find((primitive) => scalarType(named.name) === primitive);
    if (expected && typeof value !== expected) problems.push(`${path}: ${JSON.stringify(value)} is not a ${expected}`);
  };
  const value = (type: GraphQLOutputType, current: unknown, path: string, set: SelectionSet | undefined, ancestors: readonly string[]): void => {
    if (current === null || current === undefined) {
      if (isNonNullType(type)) problems.push(`${path}: null at a non-null position`);
      return;
    }
    const inner = getNullableType(type);
    if (isListType(inner)) {
      if (!Array.isArray(current)) problems.push(`${path}: not a list`);
      else current.forEach((item, index) => value(inner.ofType, item, `${path}.${index}`, set, ancestors));
      return;
    }
    if (set) object(set, current, path, ancestors);
    else leaf(type, current, path);
  };
  const object = (set: SelectionSet, current: unknown, path: string, ancestors: readonly string[]) => {
    if (typeof current !== 'object' || current === null) return void problems.push(`${path}: not an object`);
    const record = current as Record<string, unknown>;
    let typename = set.type;
    if (schema.isAbstract(set.type)) {
      typename = record.__typename as string;
      if (!schema.possibleTypes(set.type).includes(typename)) problems.push(`${path}.__typename: ${JSON.stringify(typename)} is not an object type of ${set.type}`);
    }
    const applies = (condition: string) => condition === typename || schema.possibleTypes(condition).includes(typename);
    for (const field of set.fields.values()) {
      const at = `${path}.${field.name}`;
      if (field.name === '__typename') {
        if (record.__typename !== typename) problems.push(`${at}: ${JSON.stringify(record.__typename)}, not ${typename}`);
        continue;
      }
      const definition = schema.field(set.type, field.name) ?? schema.field(typename, field.name);
      if (!definition) continue;
      if (!(field.name in record)) {
        problems.push(`${at}: missing`);
        continue;
      }
      const raw = record[field.name];
      value(definition.type, typeof raw === 'function' ? (raw as (args: object) => unknown)({}) : raw, at, field.set, ancestors);
    }
    for (const [condition, inline] of set.inline) if (applies(condition)) object(inline, current, path, ancestors);
    for (const spread of set.spreads.values()) {
      if (ancestors.includes(spread.name)) continue;
      const child = compiler.analyze(spread.file)?.fragments.get(spread.name);
      if (child && applies(child.on)) object(child.set, current, path, [...ancestors, spread.name]);
    }
  };
  object(fragment.set, data, fragment.on, [fragment.name]);
  return problems;
}

/** The fixture of every fragment of a project, as `fragment: problems` for those that do not answer what it selects. */
function unanswered(compiler: Compiler): { checked: number; failures: Record<string, string[]> } {
  const failures: Record<string, string[]> = {};
  const all = fragments(compiler);
  for (const fragment of all) {
    const code = fixtureCode(compiler, fragment);
    let problems: string[];
    try {
      // Unwrapped: the walk reads the object as written, not through the proxy of mock() or a signal around it.
      const unwrapped = (data: unknown) => data;
      problems = missing(compiler, fragment, new Function('mock', 'signal', `return ${stripTypeScriptTypes(code)}`)(unwrapped, unwrapped));
    } catch (error) {
      problems = [`does not evaluate: ${(error as Error).message}`];
    }
    if (problems.length) failures[`${fragment.name} ${code}`] = problems;
  }
  return { checked: all.length, failures };
}

describe.each<BackendName>(['typescript', 'tsrs'])('printed fixtures on %s', (backend) => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend, keyFields: false }));
  });
  afterAll(() => compiler.close());

  it('answer everything the fragment of each function of the fixtures app selects', () => {
    const { checked, failures } = unanswered(compiler);
    expect(checked).toBeGreaterThan(200);
    expect(failures).toEqual({});
  });

  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('nogql.config.ts')))(
    'answer everything the fragment of each component of the %s example selects',
    async (example) => {
      const config = await loadConfig(join(examples, example));
      const exampleCompiler = await Compiler.create({ ...config, backend });
      try {
        const { failures } = unanswered(exampleCompiler);
        expect(failures).toEqual({});
      } finally {
        exampleCompiler.close();
      }
    },
  );

  it('print a fragment spread at two paths at both, and a value of an interface or union as one object type, with its fields', () => {
    const printed = (name: string, type?: string) => fixturesOf(compiler, name, { type }).map((fixture) => fixture.code);
    expect(printed('Repeat')).toEqual(["mock<Todo>({ author: { todos: [{ text: 'text' }] }, text: 'text' })"]);
    expect(printed('Union')).toEqual(["mock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, text: 'text' })"]);
    expect(printed('Union', 'User')).toEqual(["mock<SearchResult>({ __typename: 'User' /* or Todo: --type Todo */, name: 'name' })"]);
    expect(printed('Interface', 'User')).toEqual(["mock<Node>({ __typename: 'User' /* or Comment, Todo: --type <Name> */, name: 'name' })"]);
    expect(fixturesOf(compiler, 'Interface')[0]!.types).toEqual(['Comment', 'Todo', 'User']);
    expect(fixturesOf(compiler, 'Repeat')[0]!.types).toBeUndefined();
  });

  /**
   * The exported functions of plain TypeScript modules of the fixtures app whose every
   * parameter receives schema data, each with the fixtures printed for it in order.
   */
  const runnable = () => {
    const out: { module: string; fn: string; fixtures: string[] }[] = [];
    const modules = (readdirSync(join(app, 'src'), { recursive: true }) as string[]).filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts'));
    {
      for (const name of modules) {
        const module = join(app, 'src', name);
        const text = readFileSync(module, 'utf8');
        // One module runs: its only imports are the generated module's types.
        if ([...text.matchAll(/^import\s+(?!type\b)[^;]*from\s*'([^']+)'/gm)].some((match) => !/graphql$/.test(match[1]!))) continue;
        for (const [, fn, params] of text.matchAll(/^export function (\w+)\(([^)]*)\)/gm)) {
          const names = params!.split(',').map((param) => /^\s*(\w+)\s*:/.exec(param)?.[1]).filter((param) => param !== undefined || params!.trim());
          if (!names.length || names.some((param) => param === undefined)) continue;
          const printed = fixturesOf(compiler, fn!).filter((fixture) => fixture.file === module);
          const fixtures = names.map((param) => printed.find((fixture) => fixture.fragment.endsWith(`_${fn}_${param}`))?.code);
          if (fixtures.every((code) => code !== undefined)) out.push({ module, fn: fn!, fixtures: fixtures as string[] });
        }
      }
    }
    return out;
  };

  it('run each function of plain TypeScript that receives only schema data on the fixtures printed for it', () => {
    const functions = runnable();
    expect(functions.map(({ fn }) => fn)).toEqual(expect.arrayContaining(['Repeat', 'Union', 'Interface']));
    const failures: string[] = [];
    for (const { module, fn, fixtures } of functions) {
      const result = compiler.transform(module, undefined, { verify: true })!;
      // A module with errors does not compile: there is nothing to run.
      if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) continue;
      // A module that reads only what it is given compiles to itself.
      const code = result.code ?? readFileSync(module, 'utf8');
      const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code)?.[1] ?? '$nogqlVerify';
      const source = stripTypeScriptTypes(
        code
          .replace(/import\s*(?:type\s*)?\{[^}]*\}\s*from\s*'[^']*graphql';?/g, '')
          .replace(/import \{ verifyArguments as [\w$]+ \} from "[^"]*";/, '')
          .replace(/\bexport\s+(?=(?:async\s+)?function)/g, ''),
      );
      const refuse = () => {
        throw new Error('starts an operation');
      };
      try {
        const run = new Function('startQuery', 'startMutation', 'startSubscription', 'startPages', verifyName, `${source}\nreturn ${fn};`);
        run(refuse, refuse, refuse, refuse, verifyArguments)(...fixtures.map(evaluate));
      } catch (error) {
        failures.push(`${basename(module)} ${fn}(${fixtures.join(', ')}): ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });
});

/**
 * A function that reads a live query itself gets `mockLive(current, mock<Todo>(...))`: the
 * fixture answers everything the function and the children it hands the data to select.
 */
describe.each<BackendName>(['typescript', 'tsrs'])('printed fixtures of readers of live queries on %s', (backend) => {
  let compiler: Compiler;
  const live = join(here, 'fixtures', 'live');
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: live, schema: 'schema.graphql', backend, keyFields: false, signals: true }));
  });
  afterAll(() => compiler.close());

  it('answer everything each reader of a live query selects', () => {
    const failures: Record<string, string[]> = {};
    let checked = 0;
    for (const file of compiler.sourceFiles()) {
      const analysis = compiler.analyze(file)!;
      for (const fragment of analysis.fragments.values()) {
        const owner = analysis.ownerOf(fragment);
        if (!owner.live || !owner.function || !analysis.liveFixtureOf(fragment)) continue;
        const printed = fixturesOf(compiler, owner.function).find((fixture) => fixture.fragment === fragment.name)!;
        const call = /^mockLive\(([\w$.]+), (mock<[\s\S]*>\([\s\S]*\))\)$/.exec(printed.code);
        if (!call) {
          failures[fragment.name] = [`not a mockLive() call: ${printed.code}`];
          continue;
        }
        checked++;
        const data = new Function('mock', `return ${stripTypeScriptTypes(call[2]!)}`)((value: unknown) => value);
        // A list is the definition's list: each item answers the fragment.
        const problems = (Array.isArray(data) ? data : [data]).flatMap((item) => missing(compiler, fragment, item));
        if (problems.length) failures[`${fragment.name} ${printed.code}`] = problems;
      }
    }
    expect(checked).toBeGreaterThan(5);
    expect(failures).toEqual({});
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('printed fixtures of custom scalars on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  const scalars = { Stamp: 'string', Count: 'number', Flag: 'boolean', Big: 'bigint', When: 'Date', Json: 'unknown', Tags: 'string[]', Level: "'low' | 'high'", Opaque: 'MyType' };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'nogql-fixture-scalars-'));
    const names = Object.keys(scalars);
    writeFileSync(
      join(root, 'schema.graphql'),
      `${names.map((name) => `scalar ${name}`).join('\n')}\ntype Query { event: Event! }\n` +
        `type Event { ${names.map((name) => `${name.toLowerCase()}: ${name}!`).join(' ')} maybe: Stamp }\n`,
    );
    writeFileSync(join(root, 'tsconfig.json'), readFileSync(join(app, 'tsconfig.json'), 'utf8'));
    const src = join(root, 'src');
    mkdirSync(src);
    writeFileSync(join(src, 'runtime.d.ts'), readFileSync(join(app, 'src', 'runtime.d.ts'), 'utf8'));
    writeFileSync(
      join(src, 'EventCard.ts'),
      "import type { Event } from './graphql';\n" +
        `export function EventCard(item: Event) {\n  return [item.stamp.toUpperCase(), item.count + 1, !item.flag, item.big + 1n, item.when.getTime(), item.json, item.tags.length, item.level, item.opaque, item.maybe];\n}\n`,
    );
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, scalars }));
  });
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('print a value of the configured type, never null at a non-null position', () => {
    const [fixture] = fixturesOf(compiler, 'EventCard');
    expect(fixture!.code).toBe(
      "mock<Event>({\n  stamp: '2024-01-01T00:00:00.000Z',\n  count: 0,\n  flag: false,\n  big: 0n,\n  when: new Date(0),\n  json: {},\n  tags: [],\n" +
        "  level: 'low',\n  opaque: {} as never /* a Opaque: MyType */,\n  maybe: '2024-01-01T00:00:00.000Z',\n})",
    );
    expect(missing(compiler, fragments(compiler)[0]!, evaluate(fixture!.code))).toEqual([]);
  });
});
