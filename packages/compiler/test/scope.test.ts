import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInterfaceType, isObjectType } from 'graphql';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  answerFromProject,
  Compiler,
  fieldReads,
  loadConfig,
  mayNameOperation,
  modulesNamingFunction,
  operationsIncluding,
  operationsNamed,
  questionScope,
  registry,
  resetQuestionScope,
  resolveConfig,
  whyFile,
  type BackendName,
  type CheckResult,
  type LinkedOperation,
} from '../src/index.ts';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { computesNames } from '../src/reports/scope.ts';
import { withinMeasure } from './measures.ts';
import { checkReasons } from './reasons.ts';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, 'fixtures', 'app');
const soundness = join(here, 'fixtures', 'soundness');
/** The app's module that declares globals: a walk up from it cannot be complete. */
const DECLARES_GLOBALS = 'src/soundness/declaredGlobalImpl.ts';
const examples = join(here, '..', '..', '..', 'examples');

/** The texts a name is looked up by: itself, and parts of it that start or end inside a piece. */
const partsOf = (name: string) =>
  [...new Set([name.slice(1), name.slice(0, -1), name.slice(2, -3), name.slice(Math.floor(name.length / 2))])].filter(
    (part) => part.length > 2,
  );

// Every exact name must keep its own module. A partial name must keep every module
// with a matching operation, including matches outside the module it came from.
function missedByName(compiler: Compiler, operations: readonly LinkedOperation[]): string[] {
  const missed: string[] = [];
  const searches = new Set(operations.flatMap(({ name }) => [name, ...partsOf(name)]));
  for (const { file, name } of operations) {
    if (!mayNameOperation(compiler, file, [name], true)) missed.push(`=${name} in ${file}`);
    for (const text of searches) {
      if (name.includes(text) && !mayNameOperation(compiler, file, [text], false))
        missed.push(`~${text}: ${name} in ${file}`);
    }
  }
  return missed;
}

const describeOperations = (operations: readonly LinkedOperation[]) =>
  operations.map((operation) => `${operation.name} ${operation.file}\n${operation.document}`);

/**
 * For every module of the project with fragments, the operations that include them found by
 * walking up from it (`compiler`, asked nothing before) against the whole project's (`whole`,
 * `all`): the modules compared, those that differ, and those answered from the whole project.
 */
function includesByWalking(whole: Compiler, all: readonly LinkedOperation[], compiler: Compiler, root: string) {
  let modules = 0;
  const differ: string[] = [];
  const fromProject: string[] = [];
  const byModule = new Map<string, string[]>();
  for (const operation of all) {
    for (const file of new Set(operation.fragments.map((fragment) => fragment.file))) {
      if (!byModule.has(file)) byModule.set(file, []);
      byModule.get(file)!.push(operation.name);
    }
  }
  for (const file of whole.sourceFiles()) {
    const analysis = whole.analyze(file);
    if (!analysis || analysis.file !== file || !analysis.fragments.size) continue;
    modules++;
    const includes = (operation: LinkedOperation) => operation.fragments.some((fragment) => fragment.file === file);
    resetQuestionScope(compiler);
    const fragments = [...compiler.analyze(file)!.fragments.values()];
    const found = operationsIncluding(compiler, fragments)
      .filter(includes)
      .map((operation) => operation.name);
    const expected = byModule.get(file) ?? [];
    if (JSON.stringify(found) !== JSON.stringify(expected))
      differ.push(`${file}: ${found.join(', ')} instead of ${expected.join(', ')}`);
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

// One backend for each project: what is tested is which modules a question is asked of, over analyses that
// compiler.test.ts and soundness.test.ts compare on both.
const PROJECTS: readonly (readonly [name: string, backend: BackendName, root: string, minModules: number])[] = [
  ['app', 'typescript', app, 150],
  ['soundness', 'tsrs', soundness, 100],
];
describe('questions about one part of the project', () => {
  describe.each(PROJECTS)('%s, on %s', (_, backend, root, minModules) => {
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    let whole: Compiler;
    let project: CheckResult;
    let scoped: Compiler | undefined;
    // Keep the full project as the reference. Each comparison starts with a cold compiler.
    const fresh = async () => (scoped = await Compiler.create(config));
    /**
     * One cold compiler for the searches by name and the walks: the searches read only the modules' text (the caller
     * index), never an analysis, so the walks after them still start from no analysis.
     */
    let cold: Compiler | undefined;
    const textAndWalks = async () => (cold ??= await Compiler.create(config));
    beforeAll(async () => {
      whole = await Compiler.create(config);
      const counted = countRequests(whole);
      answerFromProject(whole);
      project = whole.check();
      if (root === soundness) withinMeasure('scopeSoundness', counted);
    }, compileLimit(MEASURES.scopeSoundness.cpu)); // the app's is smaller
    afterEach(() => {
      scoped?.close();
      scoped = undefined;
    });
    afterAll(() => {
      cold?.close();
      whole.close();
    });

    it('chooses a recipe for every diagnostic with several causes', () => {
      const unchosen = project.diagnostics.filter(
        ({ code, recipe }) => (registry[code]?.recipes.length ?? 0) > 1 && recipe === undefined,
      );
      expect(unchosen.map(({ file, line, code }) => `${file}:${line} ${code}`)).toEqual([]);
    });

    it('retains the module of every operation for full and partial name searches', async () => {
      expect(project.operations.length).toBeGreaterThan(1000);
      expect(missedByName(await textAndWalks(), project.operations)).toEqual([]);
    });

    it(
      'finds the operations that include the fragments of each module',
      async () => {
        const { modules, differ, fromProject } = includesByWalking(
          whole,
          project.operations,
          await textAndWalks(),
          root,
        );
        expect(modules).toBeGreaterThan(minModules);
        expect(differ).toEqual([]);
        // A module declaring globals can be used without an import.
        expect(fromProject).toEqual(root === app ? [DECLARES_GLOBALS] : []);
      },
      compileLimit(MEASURES.scopeWalksSoundness.cpu),
    ); // the app's are fewer

    it('looks for each fragment in the modules that can name its function', async () => {
      expect(functionsMissed(whole, await textAndWalks())).toEqual([]);
    });

    if (root === app) {
      it(
        'says the same scope, finds the same operations and the same reads of every field once the compiler holds a whole check',
        async () => {
          // The check answers which operations include a fragment without a walk; the scope is the walk's all the same. The
          // compiler is the one the searches and walks above used, last: an editor's that walked, then checked the project.
          const compiler = await textAndWalks();
          compiler.check();
          const { differ, fromProject } = includesByWalking(whole, project.operations, compiler, root);
          expect(differ).toEqual([]);
          expect(fromProject).toEqual([DECLARES_GLOBALS]);
          // An editor's "find reads" (`readsAt`) of every field, each read with its operations, as the whole project says them.
          const types = Object.values(whole.schema.schema.getTypeMap()).filter(
            (type) => (isObjectType(type) || isInterfaceType(type)) && !type.name.startsWith('__'),
          );
          const coordinates = types.flatMap((type) =>
            Object.keys((type as { getFields(): object }).getFields()).map((field) => `${type.name}.${field}`),
          );
          const reads = (each: Compiler) =>
            coordinates.map((coordinate) => `${coordinate} ${JSON.stringify(fieldReads(each, coordinate))}`);
          const expected = reads(whole);
          expect(expected.join('\n').length).toBeGreaterThan(100_000);
          expect(reads(compiler)).toEqual(expected);
        },
        compileLimit(16),
      ); // 16 s alone, after the walks above: the check, then every field's reads of both compilers
    }

    // print --fields over the whole project, asked as the CLI asks it: of a compiler that answers from the modules each
    // question is about. (The app's, with every kind of reason, is fields.test.ts's.)
    it.skipIf(root === app)(
      'gives every field of every operation a reason, and names no null test as a guard',
      async () => {
        const compiler = await textAndWalks();
        checkReasons(compiler, compiler.check().operations);
      },
      compileLimit(MEASURES.scopeReasonsSoundness.cpu),
    );

    if (root !== app) return;

    it('returns the same documents as a full check for each kind of operation name', async () => {
      const compiler = await fresh();
      const all = project.operations;
      // In full, for names of each kind: a feed's binding, a mutation, a subscription, a definition, an ordinal, a method.
      const first = (test: (operation: LinkedOperation) => boolean) => all.find(test)!.name;
      const names = [
        'conditions_ConditionalQuery',
        'policy_Feed_feedPagesQuery',
        'PageNoReadPagesQuery',
        'tionalQu',
        first((operation) => operation.kind === 'mutation'),
        first((operation) => operation.kind === 'subscription'),
        first((operation) => /Query\d+$/.test(operation.name)),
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

    it.each([
      'TodoItem.tsx',
      'conditions.tsx',
      'ArgItem.tsx',
      'ArgBoth.tsx',
      'callbacks/List.tsx',
      'context/Header.tsx',
      'errors.ts',
      'variables.ts',
      'sinks.tsx',
      'soundness/lossErrors.ts',
      'soundness/pagesHooksSource.ts',
      'cascade/hops.ts',
      'whyDestructured.tsx',
      'ambient/guards/guards.tsx',
      'computed/computed.tsx',
      'ambient/Note.tsx',
      'pages/Feed.tsx',
      'pages/nested.tsx',
      'definitions/TodoPage.tsx',
    ])('say why of every read of src/%s as the whole project does', async (name) => {
      const compiler = await fresh();
      const file = join(app, 'src', name);
      const expected = whyFile(whole, file);
      expect(expected?.length).toBeGreaterThan(0);
      expect(JSON.stringify(whyFile(compiler, file))).toBe(JSON.stringify(expected));
    });
  });
});

// A search by name reads the modules' text (the caller index), on either backend alike: the examples on one. Their
// syntax trees, which tell a computed key, are held to both backends below.
describe('questions about one part of the project, over the examples', () => {
  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('tactiql.config.ts')))(
    'find every operation of the %s example by its name',
    async (example) => {
      const exampleConfig = { ...(await loadConfig(join(examples, example))), backend: 'typescript' as const };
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

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a module that may name a function by a key its text need not spell, on %s',
  (backend) => {
    // What the cases name, declared, so that each is a module a program holds.
    const DECLARED =
      'declare const key: string, KEY: string, names: { run: string }, keys: string[], route: unknown, prefix: string, suffix: string, routeName: string;\n' +
      'declare const fn: () => void, first: unknown, second: unknown, third: unknown, list: unknown[], object: Record<string, unknown>;\n' +
      'declare function nameOf(value: unknown): string;\ndeclare function call(...values: unknown[]): void;\ndeclare function bound(...values: unknown[]): any;\ndeclare function log(text: string): any;\ntype Todo = { id: string };\n';
    /** A case written as an object (`{ [key]: fn }`) is the value of a const. */
    const moduleOf = (text: string) =>
      DECLARED + (text.startsWith('{') ? `export const value = ${text};\n` : `${text}\n`);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-computed-')));
    const cases = [...COUNTED, ...NOT_COUNTED];
    let compiler: Compiler;
    beforeAll(async () => {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(root, 'schema.graphql'), 'type Query { hello: String }\n');
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: { strict: true, noEmit: true, experimentalDecorators: true, types: [] },
          include: ['src'],
        }),
      );
      cases.forEach((text, index) => writeFileSync(join(root, 'src', `case${index}.ts`), moduleOf(text)));
      compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
    });
    afterAll(() => {
      compiler?.close();
      rmSync(root, { recursive: true, force: true });
    });
    const counts = (text: string) =>
      computesNames(compiler, compiler.sourceFileOf(join(root, 'src', `case${cases.indexOf(text)}.ts`))!);

    it.each(COUNTED)('counts %s', (text) => expect(counts(text)).toBe(true));
    it.each(NOT_COUNTED)('does not count %s', (text) => expect(counts(text)).toBe(false));
  },
);
