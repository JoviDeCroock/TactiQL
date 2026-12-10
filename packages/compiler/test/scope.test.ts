/**
 * Questions about one part of the project (scope.ts) have the whole project's answers.
 * Each is asked of a compiler that answers it by the modules that can reach what it is
 * about, and of one that analyses the whole project first (`answerFromProject`), and the
 * two answers are compared:
 * - every operation name of the fixtures app and of the examples, whole and in parts: the
 *   module of every operation whose name contains it is one the text pass keeps, so the
 *   operations found by name are those of the whole project (and some, in full);
 * - every module of the fixtures app with fragments: the operations that include them;
 * - every function a fragment belongs to: the modules that can name it;
 * - every read of the modules whose lines the `why` tests of the CLI and the compiler ask about.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answerFromProject,
  Compiler,
  loadConfig,
  mayNameOperation,
  modulesNamingFunction,
  operationsIncluding,
  operationsNamed,
  questionScope,
  resetQuestionScope,
  resolveConfig,
  whyFile,
  type BackendName,
  type LinkedOperation,
  type ResolvedConfig,
} from '../src/index.ts';
import { computesNames } from '../src/scope.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const examples = join(here, '..', '..', '..', 'examples');

/** The texts a name is looked up by: itself, and parts of it that start or end inside a piece. */
const partsOf = (name: string) => [...new Set([name.slice(1), name.slice(0, -1), name.slice(2, -3), name.slice(Math.floor(name.length / 2))])].filter((part) => part.length > 2);

/** The modules of operations whose name contains a text (is it, with `exact`) that the text pass would not analyse. */
function missedByName(compiler: Compiler, operations: readonly LinkedOperation[]): string[] {
  const missed: string[] = [];
  const kept = new Map<string, boolean>();
  const keeps = (file: string, text: string, exact: boolean) => {
    const key = `${file}\0${text}\0${exact}`;
    if (!kept.has(key)) kept.set(key, mayNameOperation(compiler, file, [text], exact));
    return kept.get(key)!;
  };
  for (const operation of operations) {
    const lookups = [{ text: operation.name, exact: true }, { text: operation.name, exact: false }, ...partsOf(operation.name).map((text) => ({ text, exact: false }))];
    for (const { text, exact } of lookups) {
      for (const other of operations) {
        if (exact ? other.name !== text : !other.name.includes(text)) continue;
        if (!keeps(other.file, text, exact)) missed.push(`${exact ? '=' : '~'}${text}: ${other.name} in ${other.file}`);
      }
    }
  }
  return [...new Set(missed)];
}

const describeOperations = (operations: readonly LinkedOperation[]) => operations.map((operation) => `${operation.name} ${operation.file}\n${operation.document}`);

/**
 * For every module of the project with fragments, the operations that include them found by
 * walking up from it (`compiler`, asked nothing before) against the whole project's (`whole`,
 * `all`): the modules compared, those that differ, and those answered from the whole project.
 */
function includesByWalking(whole: Compiler, all: readonly LinkedOperation[], compiler: Compiler, root: string) {
  let modules = 0;
  const differ: string[] = [];
  const fromProject: string[] = [];
  for (const file of whole.sourceFiles()) {
    const analysis = whole.analyze(file);
    if (!analysis || analysis.file !== file || !analysis.fragments.size) continue;
    modules++;
    const includes = (operation: LinkedOperation) => operation.fragments.some((fragment) => fragment.file === file);
    resetQuestionScope(compiler);
    const fragments = [...compiler.analyze(file)!.fragments.values()];
    const found = operationsIncluding(compiler, fragments).filter(includes).map((operation) => operation.name);
    const expected = all.filter(includes).map((operation) => operation.name);
    if (JSON.stringify(found) !== JSON.stringify(expected)) differ.push(`${file}: ${found.join(', ')} instead of ${expected.join(', ')}`);
    if (questionScope(compiler) === 'project') fromProject.push(file.slice(root.length + 1));
  }
  return { modules, differ, fromProject };
}

/** The function of every fragment of the project that the modules whose text can name it (`compiler`) leave out. */
function functionsMissed(whole: Compiler, compiler: Compiler): string[] {
  const missed: string[] = [];
  for (const file of whole.sourceFiles()) {
    const analysis = whole.analyze(file);
    if (!analysis || analysis.file !== file) continue;
    for (const fragment of analysis.fragments.values()) {
      const name = analysis.ownerOf(fragment).function;
      if (name && !modulesNamingFunction(compiler, name).includes(file)) missed.push(`${name} in ${file}`);
    }
  }
  return missed;
}

describe.each<BackendName>(['typescript', 'tsrs'])('questions about one part of the project, on %s', (backend) => {
  const config = resolveConfig({ root: app, schema: 'schema.graphql', backend });
  let whole: Compiler;
  let all: readonly LinkedOperation[];
  const scoped: Compiler[] = [];
  /** A compiler that has answered nothing yet. */
  const fresh = async (from: ResolvedConfig = config) => {
    const compiler = await Compiler.create(from);
    scoped.push(compiler);
    return compiler;
  };

  beforeAll(async () => {
    whole = await Compiler.create(config);
    answerFromProject(whole);
    all = whole.check().operations;
  });
  afterAll(() => {
    whole.close();
    for (const compiler of scoped) compiler.close();
  });

  it('find every operation of a name, or containing it, among the modules whose text can make it', async () => {
    expect(all.length).toBeGreaterThan(1000);
    const compiler = await fresh();
    expect(missedByName(compiler, all)).toEqual([]);
    // In full, for names of each kind: a feed's binding, a mutation, a subscription, a definition, an ordinal, a method.
    const first = (test: (operation: LinkedOperation) => boolean) => all.find(test)!.name;
    const names = [
      'conditions_ConditionalQuery', 'policy_Feed_feedPagesQuery', 'PageNoReadPagesQuery', 'tionalQu',
      first((operation) => operation.kind === 'mutation'), first((operation) => operation.kind === 'subscription'), first((operation) => /Query\d+$/.test(operation.name)),
    ];
    for (const name of names) {
      resetQuestionScope(compiler);
      const expected = all.filter((operation) => operation.name.includes(name));
      expect(expected.length, name).toBeGreaterThan(0);
      expect(describeOperations(operationsNamed(compiler, [name]) ?? []), name).toEqual(describeOperations(expected));
      expect(questionScope(compiler)).toBe('callers');
    }
    expect(operationsNamed(compiler, ['NoSuchOperationAnywhere'])).toBeUndefined();
  });

  it('find the operations that include the fragments of each module by walking up from it', async () => {
    const { modules, differ, fromProject } = includesByWalking(whole, all, await fresh(), app);
    expect(modules).toBeGreaterThan(150);
    expect(differ).toEqual([]);
    // A module declaring globals is seen without an import: the walk cannot be complete.
    expect(fromProject).toEqual(['src/soundness/declaredGlobalImpl.ts']);
  });

  it('look for the function of a fragment in the modules whose text can name it', async () => {
    expect(functionsMissed(whole, await fresh())).toEqual([]);
  });

  it.each([
    'TodoItem.tsx', 'conditions.tsx', 'ArgItem.tsx', 'ArgBoth.tsx', 'callbacks/List.tsx', 'context/Header.tsx', 'errors.ts', 'variables.ts', 'sinks.tsx',
    'soundness/lossErrors.ts', 'soundness/pagesHooksSource.ts', 'cascade/hops.ts', 'whyDestructured.tsx', 'ambient/guards/guards.tsx',
    'computed/computed.tsx', 'ambient/Note.tsx', 'pages/Feed.tsx', 'pages/nested.tsx', 'definitions/TodoPage.tsx',
  ])('say why of every read of src/%s as the whole project does', async (name) => {
    const compiler = await fresh();
    const file = join(app, 'src', name);
    const expected = whyFile(whole, file);
    expect(expected?.length).toBeGreaterThan(0);
    expect(JSON.stringify(whyFile(compiler, file))).toBe(JSON.stringify(expected));
  });

  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('nogql.config.ts')))(
    'find every operation of the %s example by its name',
    async (example) => {
      const exampleConfig = { ...(await loadConfig(join(examples, example))), backend };
      const project = await Compiler.create(exampleConfig);
      try {
        const operations = project.check().operations;
        expect(operations.length).toBeGreaterThan(0);
        expect(missedByName(project, operations)).toEqual([]);
      } finally {
        project.close();
      }
    },
  );
});

// The fixtures only soundness.test.ts reads are a project of their own (fixtures/soundness), so a check of the
// app does not pay for them: the questions above whose answers are compared module by module, asked of it too.
describe.each<BackendName>(['typescript', 'tsrs'])('questions about one part of the soundness fixtures, on %s', (backend) => {
  const own = join(here, 'fixtures', 'soundness');
  const config = resolveConfig({ root: own, schema: 'schema.graphql', backend });
  let whole: Compiler;
  let all: readonly LinkedOperation[];
  const scoped: Compiler[] = [];
  const fresh = async () => {
    const compiler = await Compiler.create(config);
    scoped.push(compiler);
    return compiler;
  };

  beforeAll(async () => {
    whole = await Compiler.create(config);
    answerFromProject(whole);
    all = whole.check().operations;
  });
  afterAll(() => {
    whole.close();
    for (const compiler of scoped) compiler.close();
  });

  it('find every operation of a name, or containing it, among the modules whose text can make it', async () => {
    expect(all.length).toBeGreaterThan(1000);
    expect(missedByName(await fresh(), all)).toEqual([]);
  });

  it('find the operations that include the fragments of each module by walking up from it', async () => {
    const { modules, differ, fromProject } = includesByWalking(whole, all, await fresh(), own);
    expect(modules).toBeGreaterThan(100);
    expect(differ).toEqual([]);
    expect(fromProject).toEqual([]);
  });

  it('look for the function of a fragment in the modules whose text can name it', async () => {
    expect(functionsMissed(whole, await fresh())).toEqual([]);
  });
});

// Each case is a module of a project of its own, as the program parses it: what is decided is
// whether its syntax tree has a computed key a module of the project may name a function by.
const COUNTED = [
    '{ [key]: fn }',
    'class A { [KEY]() {} }',
    'class A { static async [names.run]() {} }',
    '{ get [key]() { return 1 } }',
    // Parentheses, an element of a list, a call, a cast, a template, a sum.
    'export const routes = {\n  [(routeName)]() {\n    return 1;\n  },\n};',
    '{ [keys[0]]: fn }',
    '{ [nameOf(route)]: fn }',
    '{ [key as string]: fn }',
    '{ [key!]: fn }',
    '{ [`${prefix}Name`]: fn }',
    "{ ['a' + suffix]: fn }",
    '{ a: 1,\n  [\n    key\n  ]: fn }',
    'class A { [key]<T>(value: T) {} }',
    'class A { [key]? = fn }',
    // After a comment, a decorator (with arguments too), on the same line.
    '{ /* c */ [key]: fn }',
    '{ a: 1, /* the cell */ [key]: fn }',
    '{ // c\n  [key]: fn }',
    'class A { @bound [key]() {} }',
    'class A { @log("x") static [key]() {} }',
];
const NOT_COUNTED = [
    "{ ['cb']: fn }",
    '{ ["cb"]() {} }',
    '{ 0x1: fn, [2]: fn }',
    'interface A { [key: string]: Todo }',
    'type A = { readonly [id: number]: Todo };',
    'const a = { list: [first], other: second };',
    'call(first, [second], third);',
  // What the text could not tell from a computed key: an array type, a list destructured, a key read out of an object.
  'const rows: { todo: Todo }[] = [];',
  'let first: unknown;\n[first] = list;',
  'const f = (query: unknown, [offset, limit] = [0, 2]) => offset;',
  'const { [key]: value } = object;',
];

describe.each<BackendName>(['typescript', 'tsrs'])('a module that may name a function by a key its text need not spell, on %s', (backend) => {
  // What the cases name, declared, so that each is a module a program holds.
  const DECLARED = 'declare const key: string, KEY: string, names: { run: string }, keys: string[], route: unknown, prefix: string, suffix: string, routeName: string;\n' +
    'declare const fn: () => void, first: unknown, second: unknown, third: unknown, list: unknown[], object: Record<string, unknown>;\n' +
    'declare function nameOf(value: unknown): string;\ndeclare function call(...values: unknown[]): void;\ndeclare function bound(...values: unknown[]): any;\ndeclare function log(text: string): any;\ntype Todo = { id: string };\n';
  /** A case written as an object (`{ [key]: fn }`) is the value of a const. */
  const moduleOf = (text: string) => DECLARED + (text.startsWith('{') ? `export const value = ${text};\n` : `${text}\n`);
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-computed-')));
  const cases = [...COUNTED, ...NOT_COUNTED];
  let compiler: Compiler;
  beforeAll(async () => {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }\n');
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, experimentalDecorators: true, types: [] }, include: ['src'] }));
    cases.forEach((text, index) => writeFileSync(join(root, 'src', `case${index}.ts`), moduleOf(text)));
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
  });
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });
  const counts = (text: string) => computesNames(compiler, compiler.sourceFileOf(join(root, 'src', `case${cases.indexOf(text)}.ts`))!);

  it.each(COUNTED)('counts %s', (text) => expect(counts(text)).toBe(true));
  it.each(NOT_COUNTED)('does not count %s', (text) => expect(counts(text)).toBe(false));
});
