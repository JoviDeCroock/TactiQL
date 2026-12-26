/**
 * Sequences of edits against a fresh compiler. After each step of a sequence (one `update`, then the questions), what
 * the compiler that took every step answers equals what a compiler created on the same files answers, on both
 * backends: `check()` (each operation but the modules it depends on, which follow what a compiler was asked before;
 * the diagnostics with their related lines and fixes; the manifest; what it feeds and never sends), the operations
 * snapshot, and every call of `EDITOR_API` at the reads of every module. This is the judge of what a compiler may keep
 * across an edit (`Compiler.lastEdit`): nothing it keeps may make an answer differ from a cold one.
 *
 * The steps are the kinds of edit that reach a module other than through its own text: a declaration file, a JSON
 * import, a type-only import two files away, a barrel's re-export retargeted, a path alias into another workspace
 * package, a syntax error and its fix, two files in one update, a file created, deleted, or renamed with its importer,
 * an edit undone, the questions asked between the update and the check, and the files no module imports (the
 * tsconfig, the schema, the config), for which everything falls. A schema or config edit starts the compiler again,
 * as `BuildSession.changed` does: the compiler reads both only when it starts.
 *
 * `TACTIQL_EDIT_SEED` (a number, or `random`) also runs a seeded sequence of the edit matrix's edits over the soundness
 * fixture (`TACTIQL_EDIT_STEPS` steps, 6 by default), each compared with a cold compiler; a failure names its seed.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { buildSchema } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import {
  Compiler,
  editCost,
  EDITOR_API,
  hoverAt,
  lensesIn,
  listHintsIn,
  loadConfig,
  readsAt,
  reloadConfig,
  renderSnapshot,
  resolveConfig,
  resolveLens,
  schemaAt,
  snapshotOf,
  type BackendName,
  type CheckResult,
  type EditorCall,
  type ResolvedConfig,
} from '../src/index.ts';
import { closeMatrixParser, editsOf } from './editMatrix.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(import.meta.dirname, 'fixtures', 'app');

const roots: string[] = [];
afterAll(() => {
  closeMatrixParser();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The offsets an editor asks a module about: each name read after a dot. */
const readOffsets = (text: string) => [...text.matchAll(/\.([A-Za-z_]\w*)/g)].map((match) => match.index! + 1);

/** Each editor call, asked of one module (`EDITOR_API`): a call the list adds and this leaves out fails to compile. */
const ASK: { readonly [K in EditorCall['name']]: (compiler: Compiler, file: string, text: string) => unknown } = {
  hoverAt: (compiler, file, text) => readOffsets(text).map((offset) => hoverAt(compiler, file, offset)),
  readsAt: (compiler, file, text) => readOffsets(text).map((offset) => readsAt(compiler, file, offset)),
  schemaAt: (compiler, file, text) => readOffsets(text).map((offset) => schemaAt(compiler, file, offset)),
  listHintsIn: (compiler, file, text) => listHintsIn(compiler, file, 0, text.length),
  lensesIn: (compiler, file) => [lensesIn(compiler, file), lensesIn(compiler, file, { operations: true })],
  resolveLens: (compiler, file) =>
    (lensesIn(compiler, file) ?? []).map((lens) => resolveLens(compiler, file, lens.name)),
  editCost: (compiler, file) => [editCost(compiler, file, ''), editCost(compiler, file, '', { operations: true })],
};

/** JSON with maps and sets as entries, functions left out, and the project's root as `<root>`. */
function text(root: string, value: unknown): string {
  const json = JSON.stringify(
    value,
    (_key, each: unknown) => {
      if (each instanceof Map) return [...each];
      if (each instanceof Set) return [...each];
      if (typeof each === 'function') return undefined;
      if (typeof each === 'bigint') return String(each);
      return each;
    },
    1,
  );
  return (json ?? 'undefined').split(root).join('<root>');
}

/** What a check gives, but the modules each operation depends on (see the matrix's `checkText`). */
function checkText(root: string, result: CheckResult): string {
  const operation = ({ dependencies: _, ...rest }: CheckResult['operations'][number]) => rest;
  return text(root, {
    diagnostics: result.diagnostics,
    operations: result.operations.map(operation),
    fed: result.fed.map(operation),
    unsent: result.unsent,
    manifest: result.manifest,
  });
}

/** The modules an editor asks about: every script of the project but declaration files and the generated module. */
function modulesOf(root: string, config: ResolvedConfig): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (
        /\.[cm]?[jt]sx?$/.test(entry.name) &&
        !/\.d\.[cm]?ts$/.test(entry.name) &&
        path !== config.output &&
        !/tactiql\.config/.test(entry.name)
      )
        out.push(path);
    }
  };
  walk(root);
  return out.sort();
}

/**
 * Everything the compiler answers, by question. `editorFirst`: the editor calls before the check, as an editor asks
 * while the last check's result is still read.
 */
function answers(
  compiler: Compiler,
  root: string,
  modules: readonly string[],
  editorFirst = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  const editor = () => {
    for (const file of modules) {
      const source = readFileSync(file, 'utf8');
      for (const call of EDITOR_API)
        out[`${call.name} ${relative(root, file)}`] = text(root, ASK[call.name](compiler, file, source));
    }
  };
  if (editorFirst) editor();
  const result = compiler.check();
  out.check = checkText(root, result);
  out.snapshot = renderSnapshot(snapshotOf(compiler, result.operations)).split(root).join('<root>');
  if (!editorFirst) editor();
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** One step: the files it writes (null deletes), in one update. */
interface Step {
  readonly name: string;
  readonly writes: Readonly<Record<string, string | null>>;
  /** The editor's calls come before the check. */
  readonly editorFirst?: boolean;
  /** Why everything falls, when it must (`EditEffect.everything`), and whether the compiler starts again after. */
  readonly everything?: RegExp;
  /** A file it deletes is reported as changed, as a watcher may. */
  readonly deletedAsChanged?: boolean;
  readonly restart?: boolean;
  /** It changes its file only after the last token (`EditEffect.inert`): only the file's own frames fall by it. */
  readonly atEnd?: boolean;
}

const todoType = "import type { Todo } from './graphql';\n";

/** The project: the fixture app's schema, a config, a tsconfig with a path alias into a second workspace package. */
const PROJECT: Readonly<Record<string, string>> = {
  'tactiql.config.ts': "export default { schema: 'schema.graphql' };\n",
  'tsconfig.json':
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          skipLibCheck: true,
          types: [],
          resolveJsonModule: true,
          paths: { '@shared/*': ['./packages/shared/src/*'] },
        },
        include: ['src', 'packages/shared/src'],
      },
      null,
      2,
    ) + '\n',
  // A helper read through, and its importer.
  'src/labels.ts': `${todoType}\nexport function label(todo: Todo) {\n  return todo.text;\n}\n`,
  'src/List.ts':
    "import { startQuery } from './graphql';\nimport { label } from './labels';\n\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => label(todo));\n}\n",
  // QA16 #9: a key union two imports away, through a declaration file and a type-only import.
  'src/Keys.ts': "export type TextKey = 'text';\nexport interface Selection {\n  key: 'text';\n}\n",
  'src/external.d.ts':
    "import type { Todo } from './graphql';\nimport type { Selection, TextKey } from './Keys';\n\n" +
    "export declare function show(todo: Pick<Todo, TextKey>): string;\nexport declare function pick(todo: Pick<Todo, Selection['key']>): string;\n",
  'src/Consumer.ts':
    "import { startQuery } from './graphql';\nimport { pick, show } from './external';\n\n" +
    "export function AliasUse() {\n  return show(startQuery().todo({ id: '1' })!);\n}\n\nexport function InterfaceUse() {\n  return pick(startQuery().todo({ id: '2' })!);\n}\n",
  // QA16 #10: a component rendered through a barrel.
  'src/Row.tsx': `${todoType}\nexport function Row({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n`,
  'src/AltRow.tsx': `${todoType}\nexport function Row({ todo }: { todo: Todo }) {\n  return <p>{todo.tags.length}</p>;\n}\n`,
  'src/barrel.ts': "export { Row } from './Row';\n",
  'src/App.tsx':
    "import { startQuery } from './graphql';\nimport { Row } from './barrel';\n\n" +
    'export function App() {\n  return <div>{startQuery().todos({ limit: 3 }).map((todo) => <Row key={todo.id} todo={todo} />)}</div>;\n}\n',
  // A JSON import whose value is an argument.
  'src/limits.json': '{ "first": 2 }\n',
  'src/Limited.ts':
    "import { startQuery } from './graphql';\nimport limits from './limits.json';\n\n" +
    'export function Limited() {\n  return startQuery().todos({ limit: 5 }).map((todo) => todo.comments({ first: limits.first }).length);\n}\n',
  // A helper in another workspace package, imported through a path alias.
  'packages/shared/src/fields.ts':
    "import type { Todo } from '../../../src/graphql';\n\nexport function summary(todo: Todo) {\n  return todo.done;\n}\n",
  'src/Shared.ts':
    "import { startQuery } from './graphql';\nimport { summary } from '@shared/fields';\n\nexport function Shared() {\n  return startQuery().todos({ limit: 4 }).map((todo) => summary(todo));\n}\n",
  // Outside the tsconfig's `include`: in the program only while a module imports it.
  'extra/helper.ts': 'export function shout(text: string) {\n  return text.toUpperCase();\n}\n',
};

const labels = PROJECT['src/labels.ts']!;
const schemaText = readFileSync(join(fixture, 'schema.graphql'), 'utf8');

const STEPS: readonly Step[] = [
  {
    name: 'a comment in a helper',
    writes: { 'src/labels.ts': labels.replace('export function', '// A label.\nexport function') },
  },
  {
    name: 'the helper reads one more field',
    writes: { 'src/labels.ts': labels.replace('return todo.text;', 'return `${todo.text} ${todo.done}`;') },
  },
  { name: 'the helper undone', writes: { 'src/labels.ts': labels } },
  {
    name: 'comments at the end of a helper',
    writes: { 'src/labels.ts': `${labels}\n// The end.\n/* Of the helpers. */\n` },
    atEnd: true,
  },
  {
    name: "a declaration file's parameter type",
    writes: {
      'src/external.d.ts': PROJECT['src/external.d.ts']!.replace('Pick<Todo, TextKey>', "Pick<Todo, TextKey | 'done'>"),
    },
  },
  {
    name: 'comments at the end of a declaration file',
    writes: {
      'src/external.d.ts': `${PROJECT['src/external.d.ts']!.replace('Pick<Todo, TextKey>', "Pick<Todo, TextKey | 'done'>")}\n// Declared elsewhere.\n\n`,
    },
    atEnd: true,
  },
  {
    name: 'a type alias a type-only import names, two files away',
    writes: { 'src/Keys.ts': PROJECT['src/Keys.ts']!.replace("TextKey = 'text'", "TextKey = 'text' | 'tags'") },
  },
  {
    name: 'an interface a type-only import names',
    writes: {
      'src/Keys.ts': PROJECT['src/Keys.ts']!.replace("TextKey = 'text'", "TextKey = 'text' | 'tags'").replace(
        "  key: 'text';",
        "  key: 'text' | 'done';",
      ),
    },
  },
  { name: "a barrel's re-export retargeted", writes: { 'src/barrel.ts': "export { Row } from './AltRow';\n" } },
  { name: "a JSON import's value", writes: { 'src/limits.json': '{ "first": 7 }\n' } },
  {
    name: 'a helper in another workspace package, through a path alias',
    writes: {
      'packages/shared/src/fields.ts': PROJECT['packages/shared/src/fields.ts']!.replace(
        'return todo.done;',
        'return todo.done && todo.author?.name;',
      ),
    },
  },
  { name: 'a syntax error', writes: { 'src/labels.ts': labels.replace('return todo.text;', 'return todo.text +;') } },
  {
    name: 'the syntax error fixed',
    writes: { 'src/labels.ts': labels.replace('return todo.text;', 'return todo.note({ locale: "en" });') },
  },
  {
    name: 'two modules in one update',
    writes: { 'src/labels.ts': labels, 'src/Keys.ts': PROJECT['src/Keys.ts']! },
  },
  {
    name: 'a module created',
    writes: {
      'src/Extra.ts':
        "import { startQuery } from './graphql';\n\nexport function Extra() {\n  return startQuery().todo({ id: '9' })?.tags;\n}\n",
    },
  },
  { name: 'the module deleted', writes: { 'src/Extra.ts': null } },
  { name: 'the module created again', writes: { 'src/Extra.ts': 'export const extra = 1;\n' } },
  {
    name: 'the module deleted, reported as changed',
    writes: { 'src/Extra.ts': null },
    deletedAsChanged: true,
    everything: /src\/Extra\.ts left the program/,
  },
  {
    name: 'a file outside the program',
    writes: { 'extra/helper.ts': 'export function shout(text: string) {\n  return text.toLowerCase();\n}\n' },
    everything: /extra\/helper\.ts is no file of the program/,
  },
  {
    name: 'a module imports a file outside the include',
    writes: {
      'src/Shared.ts': PROJECT['src/Shared.ts']!.replace(
        'import { summary }',
        "import { shout } from '../extra/helper';\nimport { summary }",
      ).replace('summary(todo))', 'shout(String(summary(todo))))'),
    },
    everything: /extra\/helper\.ts joined the program/,
  },
  {
    name: 'the import dropped and the file emptied in one update',
    writes: { 'src/Shared.ts': PROJECT['src/Shared.ts']!, 'extra/helper.ts': 'export {};\n' },
    everything: /extra\/helper\.ts left the program/,
  },
  {
    name: 'a module others import renamed, with its importer',
    writes: {
      'src/labels.ts': null,
      'src/names.ts': labels,
      'src/List.ts': PROJECT['src/List.ts']!.replace("'./labels'", "'./names'"),
    },
  },
  {
    name: 'asked between the update and the check',
    writes: { 'src/names.ts': labels.replace('return todo.text;', 'return todo.author?.name;') },
    editorFirst: true,
  },
  {
    name: 'the tsconfig',
    writes: {
      'tsconfig.json': PROJECT['tsconfig.json']!.replace(
        '"strict": true',
        '"strict": true,\n    "noUnusedLocals": false',
      ),
    },
    everything: /tsconfig\.json is no file of the program/,
  },
  {
    name: 'the schema',
    writes: { 'schema.graphql': schemaText.replace('  tags: [String!]!\n', '  tags: [String!]!\n  priority: Int\n') },
    everything: /schema\.graphql is no file of the program/,
    restart: true,
  },
  {
    name: 'the config',
    writes: { 'tactiql.config.ts': "export default { schema: 'schema.graphql', persisted: true };\n" },
    everything: /tactiql\.config\.ts is no file of the program/,
    restart: true,
  },
];

/** Writes a step's files; what changed, was created and was deleted, for `update`. */
function write(root: string, writes: Step['writes']) {
  const changed: string[] = [];
  const created: string[] = [];
  const deleted: string[] = [];
  for (const [name, content] of Object.entries(writes)) {
    const path = join(root, name);
    if (content === null) {
      rmSync(path);
      deleted.push(path);
      continue;
    }
    (existsSync(path) ? changed : created).push(path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return { changed, created, deleted };
}

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-sequence-')));
  roots.push(root);
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  write(root, PROJECT);
  return root;
}

describe('the editor calls an edit sequence asks', () => {
  it('asks every call of EDITOR_API', () => {
    expect(Object.keys(ASK).sort()).toEqual(EDITOR_API.map((call) => call.name).sort());
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('an edit sequence, on %s', (backend) => {
  it(
    'answers after each step as a compiler created on the same files',
    async () => {
      const root = project();
      const configFile = join(root, 'tactiql.config.ts');
      let config: ResolvedConfig = { ...(await loadConfig(root)), backend };
      let compiler = await Compiler.create(config);
      try {
        answers(compiler, root, modulesOf(root, config));
        const differences: string[] = [];
        for (const step of STEPS) {
          // The frames of the check before, which the edit makes fall or keeps.
          const frames = compiler.textReads();
          const recorded = frames.analyses.size + frames.links.size + frames.outputs.size;
          const files = write(root, step.writes);
          compiler.update(
            step.deletedAsChanged ? { changed: [...files.changed, ...files.deleted], created: files.created } : files,
          );
          const effect = compiler.lastEdit();
          expect(effect, step.name).toBeDefined();
          if (step.atEnd)
            expect(
              effect?.inert.map((file) => file.slice(root.length + 1)),
              step.name,
            ).toEqual(Object.keys(step.writes));
          if (step.everything) {
            expect(effect?.everything, step.name).toMatch(step.everything);
            expect(effect?.falls.size, step.name).toBe(recorded);
          }
          if (step.restart) {
            // As a dev server does: the schema and the config are read when the compiler starts.
            compiler.close();
            config = { ...reloadConfig(configFile), backend };
            compiler = await Compiler.create(config);
          }
          const modules = modulesOf(root, config);
          const after = answers(compiler, root, modules, step.editorFirst);
          const cold = await Compiler.create(config);
          let fresh: Record<string, string>;
          try {
            fresh = answers(cold, root, modules);
          } finally {
            cold.close();
          }
          for (const key of new Set([...Object.keys(after), ...Object.keys(fresh)])) {
            if (after[key] !== fresh[key])
              differences.push(`${step.name}: ${key}\n--- after the sequence\n${after[key]}\n--- cold\n${fresh[key]}`);
          }
        }
        expect(differences).toEqual([]);
      } finally {
        compiler.close();
      }
    },
    compileLimit(30),
  );
});

/** A seeded generator (mulberry32): the same seed makes the same sequence. */
function generator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seedSetting = process.env.TACTIQL_EDIT_SEED;

describe.skipIf(!seedSetting).each<BackendName>(['typescript', 'tsrs'])(
  'a seeded edit sequence over the soundness fixture, on %s',
  (backend) => {
    it(
      'answers after each step as a compiler created on the same files',
      async () => {
        const seed = seedSetting === 'random' ? Math.floor(Math.random() * 2 ** 31) : Number(seedSetting);
        const steps = Number(process.env.TACTIQL_EDIT_STEPS ?? 6);
        const random = generator(seed);
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-seeded-')));
        roots.push(root);
        cpSync(join(import.meta.dirname, 'fixtures', 'soundness'), root, { recursive: true });
        // The fixture types against @types/react from the compiler package: a copy without it would have React \`any\`. The
        // link goes with the copy (rmSync removes a link, not what it points at).
        symlinkSync(join(import.meta.dirname, '..', 'node_modules'), join(root, 'node_modules'), 'dir');
        const resolved = resolveConfig({ root, schema: 'schema.graphql', backend });
        const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
        const compiler = await Compiler.create(resolved);
        try {
          compiler.check();
          // What is undone later: each file's text before the sequence first wrote it.
          const original = new Map<string, string | null>();
          for (let step = 1; step <= steps; step++) {
            const modules = modulesOf(root, resolved).filter((file) => file.startsWith(join(root, 'src')));
            const undo = original.size > 0 && random() < 0.3;
            let writes: Record<string, string | null>;
            let what: string;
            if (undo) {
              const file = [...original.keys()][Math.floor(random() * original.size)]!;
              writes = { [relative(root, file)]: original.get(file)! };
              original.delete(file);
              what = `${relative(root, file)} undone`;
            } else {
              const module = modules[Math.floor(random() * modules.length)]!;
              const edits = editsOf(module, new Set(modules), schema);
              const edit = edits[Math.floor(random() * edits.length)];
              if (!edit) continue;
              writes = {};
              for (const one of edit.steps[0]!) {
                if (!original.has(one.file))
                  original.set(one.file, existsSync(one.file) ? readFileSync(one.file, 'utf8') : null);
                writes[relative(root, one.file)] = one.text;
              }
              what = `${edit.kind} in ${relative(root, module)}`;
            }
            // An undone file that the sequence created is deleted; one it deleted comes back.
            for (const [name, content] of Object.entries(writes))
              if (content === null && !existsSync(join(root, name))) delete writes[name];
            compiler.update(write(root, writes));
            const touched = Object.keys(writes)
              .map((name) => join(root, name))
              .filter((file) => existsSync(file) && /\.[cm]?[jt]sx?$/.test(file) && !/\.d\.[cm]?ts$/.test(file));
            const after = answers(compiler, root, touched);
            const cold = await Compiler.create(resolved);
            let fresh: Record<string, string>;
            try {
              fresh = answers(cold, root, touched);
            } finally {
              cold.close();
            }
            const differing = Object.keys(after).filter((key) => after[key] !== fresh[key]);
            expect(
              differing,
              `seed ${seed}, step ${step} (${what}): TACTIQL_EDIT_SEED=${seed} TACTIQL_EDIT_STEPS=${steps} runs it again`,
            ).toEqual([]);
          }
        } finally {
          compiler.close();
        }
      },
      compileLimit(MEASURES.editSequenceSeeded.cpu),
    ); // TACTIQL_EDIT_STEPS=6
  },
);
