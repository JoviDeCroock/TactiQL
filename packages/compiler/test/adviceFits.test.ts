/**
 * Advice that fits. Programs an app developer writes, each refused with a code of the published "What is refused" table or
 * one met most, and each again with the advice of its message applied as it is written. The before is reported with that
 * code and recipe (and, where the message spells the change, that text); the after has no error or warning of its own,
 * type-checks, and selects what the program reads. Both type-check as they are. The recipe test compiles each recipe's own
 * example; these are programs it does not hold: shapes of real libraries (zustand, lodash, TanStack Table, recharts, by their
 * declarations in the soundness fixtures) and messages whose advice, taken literally, did not compile, changed what the
 * program does, or was refused again.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSchema, parse, TypeInfo, visit, visitWithTypeInfo } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  generatedFiles,
  resolveConfig,
  type BackendName,
  type CheckResult,
  type Diagnostic,
} from '../src/index.ts';
import { linkRuntime, runtimeStub } from './projectRuntime.ts';
import { calls } from './advice/calls.ts';
import { functions } from './advice/functions.ts';
import { keys } from './advice/keys.ts';
import { others } from './advice/others.ts';
import { types } from './advice/types.ts';
import type { Case } from './advice/case.ts';

const SDL = `
type Query { todos(limit: Int, offset: Int, status: Status): [Todo!]! todo(id: ID!): Todo viewer: User! openCount: Int! tasks: [Task!]! }
type Todo { id: ID! text: String! status: Status! author: User! comments(first: Int): [Comment!]! }
type User { id: ID! name: String! avatar(size: Int!): String! status: String pinned: Todo }
type Comment { id: ID! body: String! author: User! }
type Task { id: ID! title: String! done: Boolean! owner: User! size(unit: String!): Int! old: String @deprecated(reason: "Use title.") }
enum Status { OPEN DONE }
type Mutation { rename(id: ID!, text: String!): Todo! archive(id: ID!): ArchiveResult! }
interface Problem { message: String! }
type Locked implements Problem { message: String! by: User! }
type Missing implements Problem { message: String! }
type Expired implements Problem { message: String! }
union ArchiveResult = Todo | Locked | Missing
`;

const CASES: Record<string, Case> = { ...types, ...calls, ...keys, ...functions, ...others };

const filesOf = (key: string, side: 'B' | 'A') => {
  const files = CASES[key]![side === 'B' ? 'before' : 'after'];
  return Object.entries(typeof files === 'string' ? { '.tsx': files } : files).map(([suffix, text]) => ({
    name: `${key}${side}${suffix}`,
    text: text.replaceAll('$', `${key}${side}`),
  }));
};

let root: string;
const project = () => {
  if (root) return root;
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-advice-')));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'schema.graphql'), SDL);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'es2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        skipLibCheck: true,
        noEmit: true,
        lib: ['es2023', 'esnext', 'dom'],
        types: [],
      },
      include: ['src'],
    }),
  );
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  // The declarations of zustand, TanStack Table and recharts the soundness fixtures hold; React's and lodash's types.
  copyFileSync(
    join(import.meta.dirname, 'fixtures', 'soundness', 'src', 'modules.d.ts'),
    join(root, 'src', 'modules.d.ts'),
  );
  for (const name of ['react', 'lodash']) {
    mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
    symlinkSync(
      join(import.meta.dirname, '..', 'node_modules', '@types', name),
      join(root, 'node_modules', '@types', name),
    );
  }
  for (const key of Object.keys(CASES))
    for (const side of ['B', 'A'] as const)
      for (const { name, text } of filesOf(key, side)) writeFileSync(join(root, 'src', name), text);
  // A type error tsc must find: the check below can fail.
  writeFileSync(join(root, 'src', 'TypeProbe.ts'), "export const probe: number = 'not a number';\n");
  for (const { path, code } of generatedFiles(
    resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts' }),
  ))
    writeFileSync(path, code);
  return root;
};
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const schema = buildSchema(SDL);
const selected = (documents: readonly string[]) => {
  const found = new Set<string>();
  for (const document of documents) {
    const info = new TypeInfo(schema);
    visit(
      parse(document),
      visitWithTypeInfo(info, {
        Field(node) {
          const parent = info.getParentType();
          if (parent) found.add(`${parent.name}.${node.name.value}`);
        },
      }),
    );
  }
  return [...found];
};
const shown = (diagnostics: readonly Diagnostic[]) =>
  diagnostics
    .filter((diagnostic) => diagnostic.severity !== 'note')
    .map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`)
    .sort();

describe.each<BackendName>(['typescript', 'tsrs'])('advice applied as written, on %s', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const compiler = await Compiler.create(
      resolveConfig({ root: project(), schema: 'schema.graphql', output: 'src/graphql.ts', backend }),
    );
    try {
      result = compiler.check();
    } finally {
      compiler.close();
    }
  }, compileLimit(3));
  const of = (key: string, side: 'B' | 'A') => {
    const names = filesOf(key, side).map(({ name }) => `/src/${name}`);
    const mine = (file: string) => names.some((name) => file.endsWith(name));
    return {
      diagnostics: result.diagnostics.filter((diagnostic) => mine(diagnostic.file)),
      operations: result.operations.filter((operation) => mine(operation.file)),
    };
  };

  it.each(Object.keys(CASES))('%s', (key) => {
    const { reported, says, omits, applied, kept, reads } = CASES[key]!;
    const before = of(key, 'B');
    expect(shown(before.diagnostics)).toEqual([...reported].sort());
    if (says)
      expect(before.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).toContain(
        says.replaceAll('$', `${key}B`),
      );
    if (omits) expect(before.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).not.toContain(omits);
    // Applied as written: the fix is in the after, with the fields the program reads where it holds <field>.
    if (says && applied) {
      const written = Object.entries(applied).reduce((text, [from, to]) => text.replaceAll(from, to), says);
      expect(written).not.toContain('<field>');
      expect(
        filesOf(key, 'A')
          .map(({ text }) => text)
          .join('\n'),
      ).toContain(written.replaceAll('$', `${key}A`));
    }
    const after = of(key, 'A');
    expect(shown(after.diagnostics), after.diagnostics.map((diagnostic) => diagnostic.message).join('\n')).toEqual(
      kept ?? [],
    );
    expect(selected(after.operations.map((operation) => operation.document))).toEqual(expect.arrayContaining(reads));
  });
});

describe("on Preact's types", () => {
  // Preact's Provider is a component: given the data, inside the function that makes its context, it is reported with the
  // same fix as the reader (K1007pc), not as code out of sight to type.
  it(
    'says to make a context made in a function at the top level of a module, at its provider too',
    async () => {
      const own = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-advice-preact-')));
      try {
        mkdirSync(join(own, 'src'));
        mkdirSync(join(own, 'node_modules'));
        symlinkSync(
          realpathSync(join(import.meta.dirname, '..', '..', 'runtime', 'node_modules', 'preact')),
          join(own, 'node_modules', 'preact'),
        );
        linkRuntime(own);
        writeFileSync(join(own, 'schema.graphql'), SDL);
        writeFileSync(
          join(own, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              strict: true,
              target: 'es2023',
              module: 'esnext',
              moduleResolution: 'bundler',
              jsx: 'react-jsx',
              jsxImportSource: 'preact',
              skipLibCheck: true,
              noEmit: true,
              lib: ['es2023', 'dom'],
              types: [],
            },
            include: ['src'],
          }),
        );
        writeFileSync(join(own, 'src', 'Row.tsx'), CASES.K1007pc!.before as string);
        const config = resolveConfig({
          root: own,
          schema: 'schema.graphql',
          output: 'src/graphql.ts',
          runtime: '@tactiql/runtime/preact',
        });
        for (const { path, code } of generatedFiles(config)) writeFileSync(path, code);
        const compiler = await Compiler.create(config);
        try {
          const { diagnostics } = compiler.check();
          expect(shown(diagnostics)).toEqual([
            'TACTIQL1001[context-at-module-level]',
            'TACTIQL1007[context-at-module-level]',
          ]);
          expect(diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1007')!.message).toBe(
            'Cannot see what reads the Todo data passed as "row": "Ctx.Provider" provides a context made with createContext() inside "makeRowContext" ' +
              '(`createContext<Todo | null>(null)`), and the compiler follows the data a context is given only where createContext() is called at the top ' +
              'level of a module and read with useContext() of it. Make the context there, `const RowContext = createContext<Todo | null>(null)`, provide ' +
              'it with <RowContext.Provider value={...}>, and read it with useContext(RowContext).',
          );
        } finally {
          compiler.close();
        }
      } finally {
        rmSync(own, { recursive: true, force: true });
      }
    },
    compileLimit(3),
  );
});

describe('the programs', () => {
  it(
    'type-check, before and after',
    () => {
      const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
      let output = '';
      try {
        execFileSync(process.execPath, [tsc, '-p', project()], { encoding: 'utf8' });
      } catch (error) {
        output = (error as { stdout: string }).stdout;
      }
      // (The generated module against the runtime's stub is not what is checked: the programs are.)
      const names = Object.keys(CASES).flatMap((key) =>
        [...filesOf(key, 'B'), ...filesOf(key, 'A')].map(({ name }) => `/src/${name}(`),
      );
      expect(output.split('\n').filter((line) => names.some((name) => line.includes(name)))).toEqual([]);
      expect(output).toContain('/src/TypeProbe.ts(1,14): error TS2322');
    },
    compileLimit(3),
  );
});
