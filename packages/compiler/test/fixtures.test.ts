import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  buildSchema,
  getNamedType,
  getNullableType,
  isEnumType,
  isListType,
  isNonNullType,
  parse,
  type FieldNode,
  type GraphQLOutputType,
  type OperationDefinitionNode,
} from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tscDiagnostics } from '../../../vitest.shared.ts';
import { verifyArguments } from '../../runtime/src/guard.ts';
import { mock } from '../../runtime/src/testing.ts';
import { Compiler, fixtureOf, fixturesOf, loadConfig, resolveConfig, type BackendName } from '../src/index.ts';
import type { FragmentIR, SelectionSet } from '../src/ir.ts';
import { argumentsOf, scalarPlaceholder, type Collecting } from '../src/reports/fixture.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const examples = join(here, '..', '..', '..', 'examples');

/** A printed fixture as a test would paste it, made into data by the real `mock()`. */
const evaluate = (code: string): unknown => new Function('mock', `return ${stripTypeScriptTypes(code)}`)(mock);

/** Every fragment of a project that a fixture is printed for: those owned by a function. */
function fragments(compiler: Compiler, files = compiler.sourceFiles()): FragmentIR[] {
  const out: FragmentIR[] = [];
  for (const file of files) {
    const analysis = compiler.analyze(file);
    if (!analysis) continue;
    for (const fragment of analysis.fragments.values())
      if (!fragment.consumer && analysis.ownerOf(fragment).function) out.push(fragment);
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
  const scalarType = (name: string) =>
    Object.hasOwn(compiler.config.scalars, name) ? compiler.config.scalars[name]! : 'unknown';
  const leaf = (type: GraphQLOutputType, value: unknown, path: string) => {
    const named = getNamedType(type);
    const expected =
      isEnumType(named) || named.name === 'String' || named.name === 'ID'
        ? 'string'
        : named.name === 'Int' || named.name === 'Float'
          ? 'number'
          : named.name === 'Boolean'
            ? 'boolean'
            : ['string', 'number', 'boolean'].find((primitive) => scalarType(named.name) === primitive);
    if (expected && typeof value !== expected) problems.push(`${path}: ${JSON.stringify(value)} is not a ${expected}`);
    // A custom scalar configured as an object type, a class or a list is a value of it.
    const configured = scalarType(named.name).trim();
    const instance = ({ Date, URL, RegExp, Map, Set } as Record<string, Function>)[configured];
    if (instance && !(value instanceof instance)) problems.push(`${path}: ${String(value)} is not a ${configured}`);
    if (/^\{/.test(configured) && (typeof value !== 'object' || value === null))
      problems.push(`${path}: ${JSON.stringify(value)} is not an object`);
    if (/\[\]$/.test(configured) && !Array.isArray(value))
      problems.push(`${path}: ${JSON.stringify(value)} is not a list`);
  };
  const value = (
    type: GraphQLOutputType,
    current: unknown,
    path: string,
    set: SelectionSet | undefined,
    ancestors: readonly string[],
  ): void => {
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
      if (!schema.possibleTypes(set.type).includes(typename))
        problems.push(`${path}.__typename: ${JSON.stringify(typename)} is not an object type of ${set.type}`);
    }
    const applies = (condition: string) => condition === typename || schema.possibleTypes(condition).includes(typename);
    for (const field of set.fields.values()) {
      const at = `${path}.${field.name}`;
      if (field.name === '__typename') {
        if (record.__typename !== typename)
          problems.push(`${at}: ${JSON.stringify(record.__typename)}, not ${typename}`);
        continue;
      }
      const definition = schema.field(set.type, field.name) ?? schema.field(typename, field.name);
      if (!definition) continue;
      if (!(field.name in record)) {
        problems.push(`${at}: missing`);
        continue;
      }
      const raw = record[field.name];
      value(
        definition.type,
        typeof raw === 'function' ? (raw as (args: object) => unknown)({}) : raw,
        at,
        field.set,
        ancestors,
      );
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

function printFixtures(compiler: Compiler, files = compiler.sourceFiles()) {
  return fragments(compiler, files).map((fragment) => ({ fragment, fixture: fixtureOf(compiler, fragment) }));
}

function unanswered(compiler: Compiler, printed = printFixtures(compiler)) {
  const failures: Record<string, string[]> = {};
  for (const {
    fragment,
    fixture: { code, list = 0 },
  } of printed) {
    let problems: string[];
    try {
      // Unwrapped: the walk reads the object as written, not through the proxy of mock() or a signal around it.
      const unwrapped = (data: unknown) => data;
      let data: unknown = new Function('mock', 'signal', `return ${stripTypeScriptTypes(code)}`)(unwrapped, unwrapped);
      problems = [];
      // A list parameter's fixture is a list of one item, in as many lists as the parameter.
      for (let level = 0; level < list && !problems.length; level++) {
        if (!Array.isArray(data) || data.length !== 1) problems.push(`not a list of one item at depth ${level}`);
        else data = data[0];
      }
      // A tuple's fixture holds the data at its place, beside values of its other elements (`[mock<Todo>({ ... }), 0]`).
      if (!problems.length && Array.isArray(data)) {
        const held = data.filter((each) => !!each && typeof each === 'object' && !Array.isArray(each));
        if (held.length === 1) data = held[0];
      }
      if (!problems.length) problems = missing(compiler, fragment, data);
    } catch (error) {
      problems = [`does not evaluate: ${(error as Error).message}`];
    }
    if (problems.length) failures[`${fragment.name} ${code}`] = problems;
  }
  return failures;
}

/**
 * A fixture is printed from the analysis (its fragments and their owners) and the schema, without asking the checker:
 * on one backend. The analysis on the other is held to the same selections by the tests that compile on both
 * (compiler.test.ts, soundness.test.ts).
 */
const backend: BackendName = 'typescript';

/**
 * The type errors of every printed fixture of a project as it is pasted: each in a
 * module next to the project's sources, given for the parameter it is printed for of an
 * exported function (a prop of a component), checked by one `tsc`. `root` holds the
 * project's tsconfig.json; the module is written to `dir`, a directory inside it.
 */
function typeErrors(
  compiler: Compiler,
  printed: ReturnType<typeof printFixtures>,
  root: string,
  dir: string,
): { checked: number; errors: string[] } {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const path = (file: string) =>
    JSON.stringify(
      relative(dir, file)
        .replaceAll('\\', '/')
        .replace(/\.tsx?$/, ''),
    );
  const modules = new Map<string, string>();
  const types = new Set<string>();
  const lines: string[] = [];
  for (const { fragment, fixture: first } of printed) {
    // A module the compiler rejects is not run, so nobody pastes a fixture for it (`Todo & { name: string }`, say).
    const analysis = compiler.analyze(fragment.file)!;
    if (analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) continue;
    // Each object type a value of an interface or union can be printed as (`--type User`), each as printed.
    const variants = [
      first,
      ...(first.types ?? [])
        .map((type) => fixtureOf(compiler, fragment, { type }))
        .filter((each) => each.code !== first.code),
    ];
    const owner = analysis.ownerOf(fragment);
    const source = analysis.sourceText;
    const exported =
      !owner.calledBy &&
      !!owner.function &&
      new RegExp(`export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|const)\\s+${owner.function}\\b`).test(source);
    // A default export (`export default function LazyDetails`, a module lazy() loads) is the module's `default`.
    const key =
      owner.function && new RegExp(`export\\s+default\\s+(?:async\\s+)?function\\s+${owner.function}\\b`).test(source)
        ? 'default'
        : owner.function;
    for (const fixture of variants) {
      for (const match of fixture.code.matchAll(/mock<(\w+)>/g)) types.add(match[1]!);
      let check = '';
      if (exported && fixture.parameter) {
        let module = modules.get(fragment.file);
        if (!module) modules.set(fragment.file, (module = `m${modules.size}`));
        const parameter = `Parameter<typeof ${module}[${JSON.stringify(key)}], ${fixture.parameter.index}>`;
        check = fixture.parameter.property === undefined ? ` satisfies ${parameter}` : '';
        if (fixture.parameter.property !== undefined) {
          lines.push(
            `export const f${lines.length} = { ${JSON.stringify(fixture.parameter.property)}: ${fixture.code} } satisfies Partial<NonNullable<${parameter}>>;`,
          );
          continue;
        }
      }
      lines.push(`export const f${lines.length} = ${fixture.code}${check};`);
    }
  }
  const generated = join(root, 'src', 'graphql');
  const text = [
    `import { mock } from ${JSON.stringify(relative(dir, join(here, '..', '..', 'runtime', 'src', 'testing.ts')).replaceAll('\\', '/'))};`,
    ...(types.size ? [`import type { ${[...types].sort().join(', ')} } from ${path(generated)};`] : []),
    ...[...modules].map(([file, name]) => `import * as ${name} from ${path(file)};`),
    'type Parameter<F, I extends number> = F extends (...args: infer A) => unknown ? A[I] : never;',
    ...lines,
    '',
  ].join('\n');
  writeFileSync(join(dir, 'check.tsx'), text);
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      extends: relative(dir, join(root, 'tsconfig.json')),
      compilerOptions: { noEmit: true, allowImportingTsExtensions: true },
      include: ['check.tsx'],
    }),
  );
  const output = tscDiagnostics(dir, ['-p', join(dir, 'tsconfig.json')]);
  // Only the printed fixtures: the project's own modules may hold type errors on purpose.
  const errors = output
    .split('\n')
    .filter((line) => line.startsWith('check.tsx'))
    .map((line) => {
      const at = Number(/^check\.tsx\((\d+),/.exec(line)?.[1]);
      return `${line}\n  ${text.split('\n')[at - 1]?.slice(0, 400)}`;
    });
  rmSync(dir, { recursive: true, force: true });
  return { checked: lines.length, errors };
}

/**
 * Whether `fn` of a module starts an operation: one of the module's operations starts inside its fragment's function, or
 * it calls a function of the module that does (`useTwice` calling `useConditional(...)`), found by name in its text.
 */
function startsOperation(
  compiler: Compiler,
  module: string,
  fn: string,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  const analysis = compiler.analyze(module);
  if (!analysis) return false;
  const ranges = [...analysis.fragments.values()].filter(
    (fragment) => fragment.name.includes(`_${fn}_`) && !fragment.consumer,
  );
  if (
    analysis.operations.some((operation) =>
      ranges.some((range) => operation.start >= range.start && operation.start < range.end),
    )
  )
    return true;
  const text = readFileSync(module, 'utf8');
  const at = text.search(new RegExp(`\\bfunction ${fn}\\b`));
  if (at < 0) return false;
  const next = text.slice(at + 1).search(/\n(?:export )?(?:async )?function /);
  const body = text.slice(at, next < 0 ? undefined : at + 1 + next);
  const callees = new Set([...body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]!));
  return [...callees].some(
    (callee) =>
      callee !== fn &&
      !seen.has(callee) &&
      new RegExp(`\\bfunction ${callee}\\b`).test(text) &&
      startsOperation(compiler, module, callee, new Set([...seen, fn])),
  );
}

/**
 * The exported functions of plain TypeScript modules of a project whose every parameter
 * receives schema data, each with the fixtures printed for it in order; and those left out
 * because they start an operation (`starts`, by `module.ts fn`).
 */
function runnable(compiler: Compiler, root: string) {
  const out: { module: string; fn: string; fixtures: string[] }[] = [];
  const starts: string[] = [];
  const modules = (readdirSync(join(root, 'src'), { recursive: true }) as string[]).filter(
    (name) => name.endsWith('.ts') && !name.endsWith('.d.ts'),
  );
  for (const name of modules) {
    const module = join(root, 'src', name);
    const text = readFileSync(module, 'utf8');
    // One module runs: its only imports are the generated module's types.
    if ([...text.matchAll(/^import\s+(?!type\b)[^;]*from\s*'([^']+)'/gm)].some((match) => !/graphql$/.test(match[1]!)))
      continue;
    for (const [, fn, params] of text.matchAll(/^export function (\w+)\(([^)]*)\)/gm)) {
      const names = params!
        .split(',')
        .map((param) => /^\s*(\w+)\s*:/.exec(param)?.[1])
        .filter((param) => param !== undefined || params!.trim());
      if (!names.length || names.some((param) => param === undefined)) continue;
      const printed = fixturesOf(compiler, fn!).filter((fixture) => fixture.file === module);
      const fixtures = names.map(
        (param) => printed.find((fixture) => fixture.fragment.endsWith(`_${fn}_${param}`))?.code,
      );
      if (!fixtures.every((code) => code !== undefined)) continue;
      // Code that starts an operation is no plain code, given schema data or not (startQuery(todo), which reads its object
      // again by its key; startPages(user, ...)): its compiled call needs the runtime, and soundness.test.ts runs it there.
      if (startsOperation(compiler, module, fn!)) starts.push(`${basename(module)} ${fn}`);
      else out.push({ module, fn: fn!, fixtures: fixtures as string[] });
    }
  }
  return { out, starts: starts.sort() };
}

/** Each function `runnable` finds, compiled and run on its printed fixtures: the functions, and what failed. */
function runFailures(compiler: Compiler, root: string): { functions: string[]; starts: string[]; failures: string[] } {
  const { out: functions, starts } = runnable(compiler, root);
  const failures: string[] = [];
  for (const { module, fn, fixtures } of functions) {
    const result = compiler.transform(module, undefined, { verify: true })!;
    // A module with errors does not compile: there is nothing to run.
    if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) continue;
    // A module that reads only what it is given compiles to itself.
    const code = result.code ?? readFileSync(module, 'utf8');
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code)?.[1] ?? '$tactiqlVerify';
    const source = stripTypeScriptTypes(
      code
        .replace(/import\s*(?:type\s*)?\{[^}]*\}\s*from\s*'[^']*graphql';?/g, '')
        .replace(/import \{ verifyArguments as [\w$]+ \} from "[^"]*";/, '')
        .replace(/\bexport\s+(?=(?:async\s+)?function|class|const|let)/g, ''),
    );
    const refuse = () => {
      throw new Error('starts an operation');
    };
    try {
      const run = new Function(
        'startQuery',
        'startMutation',
        'startSubscription',
        'startPages',
        verifyName,
        `${source}\nreturn ${fn};`,
      );
      run(refuse, refuse, refuse, refuse, verifyArguments)(...fixtures.map(evaluate));
    } catch (error) {
      failures.push(`${basename(module)} ${fn}(${fixtures.join(', ')}): ${(error as Error).message}`);
    }
  }
  return { functions: functions.map(({ fn }) => fn), starts, failures };
}

function printedChecks(root: string, backend: BackendName, minimum: number, current: () => Compiler) {
  const printed = new Map<string, ReturnType<typeof printFixtures>>();
  const groups = ['TypeScript', 'TSX'];
  const fixtures = (group: string) => {
    const compiler = current();
    if (!printed.has(group)) {
      const files = compiler.sourceFiles().filter((file) => file.endsWith('.tsx') === (group === 'TSX'));
      printed.set(group, printFixtures(compiler, files));
    }
    return printed.get(group)!;
  };

  it.each(groups)('answer every field selected by fragments in %s modules', (group) => {
    expect(unanswered(current(), fixtures(group))).toEqual({});
  });

  it('type-check as printed for the parameters and props of their functions', () => {
    const all = groups.flatMap(fixtures);
    expect(all.length).toBeGreaterThan(minimum);
    const { checked, errors } = typeErrors(current(), all, root, join(root, `.printed-${backend}-${process.pid}`));
    expect(checked).toBeGreaterThan(minimum);
    expect(errors).toEqual([]);
  });
}

describe('printed fixtures', () => {
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend, keyFields: false }));
  });
  afterAll(() => compiler.close());

  printedChecks(app, backend, 200, () => compiler);

  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('tactiql.config.ts')))(
    'answer everything the fragment of each component of the %s example selects',
    async (example) => {
      const config = await loadConfig(join(examples, example));
      const exampleCompiler = await Compiler.create({ ...config, backend });
      try {
        expect(unanswered(exampleCompiler)).toEqual({});
      } finally {
        exampleCompiler.close();
      }
    },
  );

  it('print a fragment spread at two paths at both, and a value of an interface or union as one object type, with its fields', () => {
    const printed = (name: string, type?: string) =>
      fixturesOf(compiler, name, { type }).map((fixture) => fixture.code);
    expect(printed('Repeat')).toEqual(["mock<Todo>({ author: { todos: [{ text: 'text' }] }, text: 'text' })"]);
    expect(printed('Union')).toEqual([
      "mock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, text: 'text' })",
    ]);
    expect(printed('Union', 'User')).toEqual([
      "mock<SearchResult>({ __typename: 'User' /* or Todo: --type Todo */, name: 'name' })",
    ]);
    expect(printed('Interface', 'User')).toEqual([
      "mock<Node>({ __typename: 'User' /* or Comment, Todo: --type <Name> */, name: 'name' })",
    ]);
    expect(fixturesOf(compiler, 'Interface')[0]!.types).toEqual(['Comment', 'Todo', 'User']);
    expect(fixturesOf(compiler, 'Repeat')[0]!.types).toBeUndefined();
  });

  it('print a list parameter as a list, fold a callback written in the component into the data it gets, and narrow as a child does', () => {
    const printed = (name: string) =>
      fixturesOf(compiler, name).map(({ code, parameter, list }) => ({ code, parameter, list }));
    // What the callback reads (`author.name`) is part of `todos`, which is a list; the callback has no fixture of its own.
    expect(printed('Rows')).toEqual([
      {
        code: "[mock<Todo>({ text: 'text', author: { name: 'name' } })]",
        parameter: { index: 0, property: 'todos' },
        list: 1,
      },
    ]);
    expect(printed('MaybeRows')).toEqual([
      { code: '[mock<Todo>({ done: false })]', parameter: { index: 0, property: 'todos' }, list: 1 },
    ]);
    expect(printed('Grid')).toEqual([
      { code: "[[mock<Todo>({ text: 'text' })]]", parameter: { index: 0, property: 'rows' }, list: 2 },
    ]);
    expect(printed('Plain')).toEqual([
      { code: "[mock<Comment>({ body: 'body' })]", parameter: { index: 1, property: 'items' }, list: 1 },
      { code: "[mock<Todo>({ text: 'text' })]", parameter: { index: 0 }, list: 1 },
    ]);
    // The first type Result narrows to is Todo, whose field the child reads; also for a list handed on whole.
    expect(printed('Result')[0]!.code).toBe(
      "mock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, text: 'text' })",
    );
    expect(printed('Results')[0]!.code).toBe(
      "[mock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, text: 'text' })]",
    );
  });

  it('run each function of plain TypeScript that receives only schema data on the fixtures printed for it', () => {
    const { functions, starts, failures } = runFailures(compiler, app);
    expect(functions).toEqual(expect.arrayContaining(['Repeat', 'Union', 'Interface']));
    expect(starts).toEqual([]);
    expect(failures).toEqual([]);
  });
});

describe('printed fixtures of the soundness fixtures', () => {
  const own = join(here, 'fixtures', 'soundness');
  let compiler: Compiler;
  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root: own, schema: 'schema.graphql', backend, keyFields: false }));
  });
  afterAll(() => compiler.close());

  printedChecks(own, backend, 100, () => compiler);

  it('print a union startQuery(item) asks again as one member with the key, --type the other (QA12: the union question)', () => {
    const printed = (type?: string) => fixturesOf(compiler, 'useLabel', { type }).map((fixture) => fixture.code);
    expect(printed()).toEqual(["mock<SearchResult>({ __typename: 'Todo' /* or User: --type User */, id: '1' })"]);
    expect(printed('User')).toEqual(["mock<SearchResult>({ __typename: 'User' /* or Todo: --type Todo */, id: '1' })"]);
  });

  it('run each function of plain TypeScript that receives only schema data on the fixtures printed for it', () => {
    const { starts, failures } = runFailures(compiler, own);
    // Left out: hooks given schema data that start an operation (soundness.test.ts runs them, with the runtime).
    expect(starts).toEqual([
      'againCoverage.ts useNarrowed',
      'againCoverage.ts useTwice',
      'againUnion.ts useLabel',
      'feedContextFeeds.ts useUserFeed',
    ]);
    expect(failures).toEqual([]);
  });
});

/**
 * A function that reads a live query itself gets `mockLive(current, mock<Todo>(...))`: the
 * fixture answers everything the function and the children it hands the data to select.
 */
describe('printed fixtures of readers of live queries', () => {
  let compiler: Compiler;
  const live = join(here, 'fixtures', 'live');
  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root: live, schema: 'schema.graphql', backend, keyFields: false, signals: true }),
    );
  });
  afterAll(() => compiler.close());

  it('answer everything each reader of a live query selects, of each member of what the definition returns, and what the components it renders read of it themselves', () => {
    const failures: Record<string, string[]> = {};
    let checked = 0;
    const functions = new Set<string>();
    for (const file of compiler.sourceFiles()) {
      const analysis = compiler.analyze(file)!;
      for (const fragment of analysis.fragments.values()) {
        const owner = analysis.ownerOf(fragment);
        if (owner.live && owner.function && analysis.liveFixtureOf(fragment)) functions.add(owner.function);
      }
    }
    /** The fragments a function reads of the live query of a definition, with where in its data each reads. */
    const partsOf = (file: string, fn: string, consumer: string) => {
      const analysis = compiler.analyze(file)!;
      return [...analysis.fragments.values()].flatMap((fragment) => {
        const live =
          fragment.consumer === consumer && analysis.ownerOf(fragment).function === fn
            ? analysis.liveFixtureOf(fragment)
            : undefined;
        return live ? [{ fragment, path: live.path }] : [];
      });
    };
    for (const fn of functions) {
      for (const printed of fixturesOf(compiler, fn)) {
        const call = /^mockLive\(([\w$.]+), ([\s\S]*)\)$/.exec(printed.code);
        if (!call) continue;
        const consumer = compiler.analyze(printed.file)!.fragments.get(printed.fragment)!.consumer!;
        const data = new Function('mock', `return ${stripTypeScriptTypes(`(${call[2]!})`)}`)((value: unknown) => value);
        const parts = [{ file: printed.file, component: fn }, ...(printed.readers ?? [])].flatMap((reader) =>
          partsOf(reader.file, reader.component, consumer),
        );
        for (const { fragment, path } of parts) {
          checked++;
          // A list is the definition's list (a feed's pages): each item answers the fragment.
          const at = (item: unknown) =>
            path.reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], item);
          const problems = (Array.isArray(data) ? data : [data])
            .map(at)
            .flatMap((item) =>
              (Array.isArray(item) ? item : [item]).flatMap((each) => missing(compiler, fragment, each)),
            );
          if (problems.length) failures[`${fragment.name} ${printed.code}`] = problems;
        }
      }
    }
    expect(checked).toBeGreaterThan(8);
    expect(failures).toEqual({});
  });

  it('print one mockLive() of an object for a definition that returns one, with what the components it renders read of it themselves', () => {
    const [dashboard] = fixturesOf(compiler, 'Dashboard');
    expect(dashboard).toMatchObject({
      fragment: 'dashboard_Dashboard_dashboard_todo',
      code: "mockLive(dashboard, { todo: mock<Todo>({ text: 'text', done: false }), me: mock<User>({ name: 'name' }) })",
      readers: [
        { component: 'Greeting', file: join(live, 'src', 'dashboard.tsx') },
        { component: 'Done', file: join(live, 'src', 'dashboard.tsx') },
      ],
    });
    // A member a function reads nothing of is a mock all the same: mockLive() takes all of what the definition returns.
    expect(fixturesOf(compiler, 'Greeting').map((fixture) => fixture.code)).toEqual([
      "mockLive(dashboard, { me: mock<User>({ name: 'name' }), todo: mock<Todo>({}) })",
    ]);
  });
});

it('a scalar whose type holds a function has a value where the function need not be there', () => {
  const value = (type: string) => scalarPlaceholder(type, 'Money', 'price');
  expect(value('{ id: string; format?: () => string }')).toBe("{ id: 'id' }");
  expect(value('{ id: string; format?(): string } | null')).toBe("{ id: 'id' }");
  expect(value('Map<string, () => void> | null')).toBe('new Map()');
  expect(value('Set<() => void> | Date')).toBe('new Set()');
  expect(value('(() => void)[]')).toBe('[]');
  // A function that must be there has no value to write, nor has a function that returns a list.
  expect(value('{ id: string; format: () => string }')).toBeUndefined();
  expect(value('() => string[]')).toBeUndefined();
});

describe('printed fixtures of custom scalars', () => {
  let root: string;
  let compiler: Compiler;
  const scalars = {
    Stamp: 'string',
    Count: 'number',
    Flag: 'boolean',
    Big: 'bigint',
    When: 'Date',
    Json: 'unknown',
    Tags: 'string[]',
    Level: "'low' | 'high'",
    Opaque: 'MyType',
    Money: '{ amount: number; currency: string; note?: string }',
    Meta: '{ readonly kind: "a" | "b"; tags: string[]; at: { when: Date }; [key: string]: unknown }',
    Link: 'URL',
    Pattern: 'RegExp',
    Index: 'Map<string, number>',
    Bag: 'ReadonlySet<string>',
    Shape: '{ a: 1 } | { b: 2 }',
    Pair: '[number, string]',
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'tactiql-fixture-scalars-'));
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
        `export function EventCard(item: Event) {\n  return [item.stamp.toUpperCase(), item.count + 1, !item.flag, item.big + 1n, item.when.getTime(), item.json, item.tags.length, item.level, item.opaque, item.maybe];\n}\n` +
        `export function Values(item: Event) {\n  return [item.money.amount, item.money.note ?? 'none', item.meta.kind, item.meta.at.when.getTime(), item.link.host, item.pattern.source, item.index.size, item.bag.size, item.shape, item.pair[1]];\n}\n`,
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
      "mock<Event>({\n  stamp: '2024-01-01T00:00:00.000Z',\n  count: 0,\n  flag: false,\n  big: 0n,\n  when: new Date(),\n  json: {},\n  tags: ['tags'],\n" +
        "  level: 'low',\n  opaque: undefined as never /* a Opaque: provide one */,\n  maybe: '2024-01-01T00:00:00.000Z',\n}, { scalars: ['json', 'tags'] })",
    );
    // A type the compiler cannot make a value of is a value the fixture needs, and says so.
    expect(fixture!.needs).toEqual(['opaque: a Opaque, configured as MyType']);
    expect(
      missing(
        compiler,
        fragments(compiler).find((fragment) => fragment.name.endsWith('EventCard_item'))!,
        evaluate(fixture!.code),
      ),
    ).toEqual(['Event.opaque: null at a non-null position']);
  });

  it('print object types, classes and collections as values of them, which mock() hands out as they are', () => {
    const [fixture] = fixturesOf(compiler, 'Values');
    expect(fixture!.code).toBe(
      "mock<Event>({\n  money: { amount: 0, currency: 'currency' },\n  meta: { kind: 'a', tags: ['tags'], at: { when: new Date() } },\n" +
        "  link: new URL('https://example.com/'),\n  pattern: new RegExp(''),\n  index: new Map(),\n  bag: new Set(),\n  shape: { a: 1 },\n  pair: [0, 'pair'],\n" +
        "}, { scalars: ['money', 'meta', 'shape', 'pair'] })",
    );
    expect(fixture!.needs).toBeUndefined();
    const values = evaluate(fixture!.code) as Record<string, unknown>;
    expect(
      missing(
        compiler,
        fragments(compiler).find((fragment) => fragment.name.endsWith('Values_item'))!,
        values,
      ),
    ).toEqual([]);
    // Read as the component does: a member the scalar object leaves out is undefined, not an error.
    expect((values.money as { note?: string }).note).toBeUndefined();
    const money = { amount: 1, currency: 'EUR' };
    expect(mock<{ money: typeof money }>({ money }, { scalars: ['money'] }).money).toBe(money);
    // Without the option it is taken for schema data, whose missing fields throw.
    expect(() => mock<{ money: typeof money & { note?: string } }>({ money }).money.note).toThrow(/has no "note"/);
  });
});

describe('printed fixtures of fields with arguments', () => {
  it('show how to answer per value with a test of what the field is given: a list holds the value the code sends', () => {
    const schema = buildSchema(
      'enum State { OPEN CLOSED }\ntype Item { id: ID! }\n' +
        'type Query { items(states: [State!], ids: [ID!]!, nested: [[Int!]], first: Int, state: State): [Item!]! }',
    );
    const field = schema.getQueryType()!.getFields().items!;
    const operation = parse(
      'query($s: State!, $id: ID!, $n: Int!, $f: Int) { items(states: [$s], ids: [$id], nested: [[$n]], first: $f, state: $s) { id } }',
    );
    const selection = (operation.definitions[0] as OperationDefinitionNode).selectionSet.selections[0] as FieldNode;
    const args = argumentsOf({} as Collecting, field.args, selection.arguments!, undefined)!;
    expect(Object.fromEntries(args.params)).toEqual({
      states: "states?.includes('CLOSED')",
      ids: "ids?.includes('2')",
      nested: 'nested?.length',
      first: 'first === 2',
      state: "state === 'CLOSED'",
    });
  });
});
