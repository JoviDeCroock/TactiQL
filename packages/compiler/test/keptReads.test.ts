/**
 * The index of what the project's queries read (`SharedFields`), kept across saves: a mutation with an optimistic value
 * asks it after each one, and a module is analysed again for it only when the save can change what the module reads.
 *
 * Each save is held to a session that starts on the same files: what every type is read for, and what the mutation
 * compiles to. The saves change bodies, which leaves what the files declare as it was, so that nothing but the records
 * of the index tells of them. A default nothing names is what makes each save suspect every module.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, generatedFiles, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SCHEMA = `type Query { todo(id: ID!): Todo }
type Mutation { count(id: ID!): Todo }
type Todo { id: ID! text: String! stats: Stats! rows: [Stats!]! badge(size: Int): String }
type Stats { open: Int! done: Int! late: Int! lost: Int! note(size: Int): String }
`;

const query = (id: string) => `const stats = startQuery().todo({ id: '${id}' })?.stats;`;
const MODULES: Readonly<Record<string, string>> = {
  // Three things the project's queries say more of: an object with no key, whose every field read the result selects; a
  // list of them, written whole, which has to hold each; and one value for a field that queries may read with two arguments.
  'Write.ts': `import { startMutation } from './graphql';
export function Write() { const m = startMutation(); return () => m.count({ id: '1' }, { optimistic: { id: '1', stats: { open: 1 }, rows: [{ open: 1 }], badge: 'new' } }); }
`,
  'Unnamed.ts': `import { startQuery } from './graphql';
export default function () { return startQuery().todo({ id: '9' })?.text; }
`,
  'Own.ts': `import { startQuery } from './graphql';
export function Own() { ${query('2')} return stats?.open; }
`,
  'List.ts': `import { startQuery } from './graphql';
export function List() { return startQuery().todo({ id: '6' })?.rows.map((row) => row.open); }
`,
  'Badge.ts': `import { startQuery } from './graphql';
export function Badge() { return startQuery().todo({ id: '7' })?.badge({ size: 1 }); }
`,
  // Handed to a function that lets it out of its type: what it reads is only in that function's text.
  'cast.ts': `export const describe = (what: object): string => String((what as any).open);
`,
  'relay.ts': `import { describe } from './cast';
export const relay = (what: object): string => describe(what);
`,
  'Handed.ts': `import { startQuery } from './graphql';
import { relay } from './relay';
export function Handed() { ${query('3')} return stats ? relay(stats) : ''; }
`,
  // Handed to what each caller passes, found by the function's name.
  'rows.ts': `import { startQuery, type Stats } from './graphql';
export function each(run: (stats: Stats) => number) { ${query('4')} return stats ? run(stats) : 0; }
`,
  // Data its callers read, which nothing names: a namespace's default, or a default import, is how a caller comes to.
  'hook.ts': `import { startQuery } from './graphql';
export default function useStats() { ${query('8')} return stats; }
`,
  'barrel.ts': `export { each } from './rows';
export * as own from './hook';
`,
  // The names it reads are in a type another file declares.
  'key.ts': `export type Key = 'open';
`,
  'Keyed.ts': `import { startQuery } from './graphql';
import type { Key } from './key';
export function Keyed(key: Key) { ${query('10')} return stats?.[key]; }
`,
  'Caller.ts': `import * as all from './barrel';
void all;
export function Caller(): number { return 0; }
`,
  // Handed to whatever writes the member, found by the member's name: no import leads to one.
  'port.ts': `import type { Stats } from './graphql';
export interface Port { show(stats: Stats): number }
`,
  'Shown.ts': `import { startQuery } from './graphql';
import type { Port } from './port';
export function Shown(port: Port) { ${query('5')} return stats ? port.show(stats) : 0; }
`,
  'Writer.ts': `import type { Port } from './port';
export function Writer(): number { const ports: Port[] = []; return ports.length; }
`,
  'Aside.ts': `export function Aside(): number { return 1; }
`,
};

/** Functions that take the data where no import leads to them: each `Fill…` is a module nobody imports, and writes one. */
const KEPT: Readonly<Record<string, string>> = {
  ...MODULES,
  'store.ts': `import type { Stats } from './graphql';
export interface State { act(stats: Stats): number }
export const states: State[] = [];
export const useStore = <T,>(pick: (state: State) => T): T => pick(states[0]!);
`,
  'Acts.ts': `import { startQuery } from './graphql';
import { useStore } from './store';
export function Acts() { ${query('11')} const act = useStore((state) => state.act); return stats ? act(stats) : 0; }
`,
  'FillStore.ts': `import { states } from './store';
export function fill(): void { states.push({ act: () => 0 }); }
`,
  'table.ts': `import type { Stats } from './graphql';
export const table: Record<string, (stats: Stats) => number> = {};
`,
  'Looks.ts': `import { startQuery } from './graphql';
import { table } from './table';
export function Looks(name: string) { ${query('12')} return stats ? table[name]!(stats) : 0; }
`,
  'FillTable.ts': `import { table } from './table';
export function fill(): void { table['a'] = () => 0; }
`,
};

interface Opened {
  readonly root: string;
  readonly file: (name: string) => string;
  readonly session: BuildSession;
}

async function open(backend: BackendName, from?: string, modules = MODULES): Promise<Opened> {
  const root = from ?? realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-kept-')));
  const file = (name: string) => join(root, 'src', name);
  if (!from) {
    roots.push(root);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), SCHEMA);
    copyFileSync(join(import.meta.dirname, 'fixtures/app/tsconfig.json'), join(root, 'tsconfig.json'));
    copyFileSync(runtimeStub, file('runtime.d.ts'));
    for (const [name, code] of Object.entries(modules)) writeFileSync(file(name), code);
    for (const { path, code } of generatedFiles(resolveConfig({ root, schema: 'schema.graphql' })))
      writeFileSync(path, code);
  }
  const session = new BuildSession({ config: { schema: 'schema.graphql', backend }, snapshot: false });
  await session.start(root, { serve: true, production: false });
  return { root, file, session };
}

/** What the mutation compiles to, and what the project's queries read on each type. */
function answers({ session, file }: Opened) {
  const result = session.transform(file('Write.ts'), readFileSync(file('Write.ts'), 'utf8'));
  const compiler = session.compiler!;
  const types = ['Query', 'Todo', 'Stats'];
  return {
    code: result?.code,
    diagnostics: result?.diagnostics.map((diagnostic) => diagnostic.message),
    reads: Object.fromEntries(types.map((type) => [type, compiler.readsOn(type)])),
  };
}

async function cold(backend: BackendName, root: string) {
  const opened = await open(backend, root);
  try {
    return answers(opened);
  } finally {
    opened.session.close();
  }
}

/** The modules analysed since it was last asked. */
function watch({ root, session }: Opened): () => string[] {
  const compiler = session.compiler!;
  const analyze = compiler.analyze.bind(compiler);
  let analysed = new Set<string>();
  compiler.analyze = (file) => {
    analysed.add(file.slice(root.length + '/src/'.length));
    return analyze(file);
  };
  return () => {
    const out = [...analysed].sort();
    analysed = new Set();
    return out;
  };
}

type Event = 'update' | 'create' | 'delete';

describe.each<BackendName>(['typescript', 'tsrs'])('the index of reads after a save, on %s', (backend) => {
  const save = ({ session, file }: Opened, name: string, text: string | undefined, event: Event = 'update') => {
    if (text === undefined) unlinkSync(file(name));
    else writeFileSync(file(name), text);
    session.changed([{ file: file(name), event }]);
  };

  it(
    'analyses again only the modules whose reads the save can change',
    async () => {
      const opened = await open(backend);
      try {
        answers(opened);
        const analysed = watch(opened);
        const after = (name: string, text: string) => {
          analysed();
          save(opened, name, text);
          answers(opened);
          return analysed().filter((file) => file !== 'Write.ts' && file !== name);
        };
        // (`Write.ts` is compiled again after any save, against the modules that read the list and the field with arguments.)
        const reading = ['Badge.ts', 'List.ts'];
        expect(after('Aside.ts', MODULES['Aside.ts']!.replace('return 1', 'return 2'))).toEqual(reading);
        expect(after('Aside.ts', MODULES['Aside.ts']!.replace('return 1', 'return 3'))).toEqual(reading);
        expect(after('Unnamed.ts', MODULES['Unnamed.ts']!.replace('return', 'void 0; return'))).toEqual(reading);
        // What a module searched the project for by name, once a file names it, and what a file may be to one it imports now.
        const more = (file: string) => [...reading, file].sort();
        expect(after('Caller.ts', MODULES['Caller.ts']!.replace('return 0', 'return all.each.length'))).toEqual(
          more('rows.ts'),
        );
        expect(after('Aside.ts', `import it from './hook';\nvoid it;\n${MODULES['Aside.ts']}`)).toContain('hook.ts');
        // What a file declares can be in the type of anything: every module is asked.
        const declares = MODULES['Aside.ts']!.replace(': number { return 1', ": string { return '1'");
        expect(after('Aside.ts', `import it from './hook';\nvoid it;\n${declares}`)).toEqual(
          expect.arrayContaining(['Handed.ts', 'Own.ts', 'Shown.ts', 'rows.ts']),
        );
      } finally {
        opened.session.close();
      }
    },
    compileLimit(3),
  );

  it(
    'goes on following what the modules it keeps searched the project for',
    async () => {
      const opened = await open(backend);
      try {
        // (The index asked alone: `Write.ts` makes the searches of the others again after each save.)
        save(opened, 'Write.ts', undefined, 'delete');
        const reads = () => opened.session.compiler!.readsOn('Stats');
        const start = reads();
        const analysed = watch(opened);
        for (const count of [2, 3]) {
          save(opened, 'Aside.ts', MODULES['Aside.ts']!.replace('return 1', `return ${count}`));
          expect(reads()).toEqual(start);
        }
        analysed();
        save(opened, 'Caller.ts', MODULES['Caller.ts']!.replace('return 0', 'return all.each.length'));
        reads();
        expect(analysed()).toEqual(['Caller.ts', 'rows.ts']);
      } finally {
        opened.session.close();
      }
    },
    compileLimit(3),
  );

  it(
    'reads what a session that starts then reads, whatever way a module comes to read another field',
    async () => {
      const opened = await open(backend);
      try {
        const start = answers(opened);
        expect(start.reads['Stats']).toEqual(['open']);
        expect(start.diagnostics).toEqual([]);
        const edit = (name: string, from: string, to: string) => {
          expect(MODULES[name]).toContain(from);
          return MODULES[name]!.replace(from, to);
        };
        const cases: readonly (readonly [how: string, name: string, text: string, reads: string])[] = [
          ['its own text', 'Own.ts', edit('Own.ts', 'stats?.open', 'stats?.late'), 'late'],
          ['a list written whole', 'List.ts', edit('List.ts', 'row.open', 'row.late'), 'late'],
          [
            'its own text, with arguments',
            'Own.ts',
            edit('Own.ts', 'stats?.open', 'stats?.note({ size: 3 })'),
            'note(size: 3)',
          ],
          ['the text of what it calls', 'cast.ts', edit('cast.ts', '.open', '.done'), 'done'],
          [
            'a caller, found by name',
            'Caller.ts',
            edit('Caller.ts', 'return 0', 'return all.each((stats) => stats.lost)'),
            'lost',
          ],
          [
            'a caller, by the default of a namespace',
            'Caller.ts',
            edit('Caller.ts', 'return 0', 'return all.own.default()?.lost ?? 0'),
            'lost',
          ],
          [
            'a caller, by a default import',
            'Aside.ts',
            `import it from './hook';\n${edit('Aside.ts', 'return 1', 'return it()?.lost ?? 0')}`,
            'lost',
          ],
          ['a type it reads by', 'key.ts', edit('key.ts', "'open'", "'open' | 'done'"), 'done'],
          [
            'a caller that did not import it',
            'Aside.ts',
            `import { each } from './rows';\n${edit('Aside.ts', 'return 1', 'return each((stats) => stats.lost)')}`,
            'lost',
          ],
          [
            'an implementation, found by its member',
            'Writer.ts',
            edit('Writer.ts', 'ports: Port[] = []', 'ports: Port[] = [{ show: (stats) => stats.late }]'),
            'late',
          ],
        ];
        for (const [how, name, text, reads] of cases) {
          // (A save of another module between: what stood then has to be found out by the save after.)
          for (const between of [false, true]) {
            if (between) {
              save(opened, 'Aside.ts', `${MODULES['Aside.ts']}export const saved = ${JSON.stringify(how)}.length;\n`);
              answers(opened);
              save(opened, 'Aside.ts', MODULES['Aside.ts']!.replace('return 1', `return ${how.length}`));
              answers(opened);
            }
            save(opened, name, text);
            const now = answers(opened);
            expect(now.reads['Stats'], how).toContain(reads);
            expect(now, how).toEqual(await cold(backend, opened.root));
            save(opened, name, MODULES[name]);
            expect(answers(opened), `${how}, gone`).toEqual(start);
          }
        }
        // A module that read neither starts to: the value is checked against it too.
        const further = [
          ['Unnamed.ts', '?.text', '?.rows.map((row) => row.late)', /late/],
          ['Unnamed.ts', '?.text', '?.badge({ size: 2 })', /2 sets of arguments/],
        ] as const;
        for (const [name, from, to, said] of further) {
          save(opened, name, edit(name, from, to));
          const now = answers(opened);
          expect(now.diagnostics?.join('\n'), to).toMatch(said);
          expect(now, to).toEqual(await cold(backend, opened.root));
          save(opened, name, MODULES[name]);
          expect(answers(opened), `${to}, gone`).toEqual(start);
        }
      } finally {
        opened.session.close();
      }
    },
    compileLimit(12),
  );

  it(
    'analyses a module again after a failure dropped the record of what it was made from',
    async () => {
      const opened = await open(backend);
      try {
        const start = answers(opened);
        // (What an analysis that fails, or a check that is cancelled, does: the snapshot is taken again from nothing.)
        (opened.session.compiler as unknown as { bind(): void }).bind();
        save(opened, 'cast.ts', MODULES['cast.ts']!.replace('.open', '.done'));
        const now = answers(opened);
        expect(now.reads['Stats']).toContain('done');
        expect(now).toEqual(await cold(backend, opened.root));
        save(opened, 'cast.ts', MODULES['cast.ts']);
        expect(answers(opened)).toEqual(start);
      } finally {
        opened.session.close();
      }
    },
    compileLimit(3),
  );

  it(
    'follows modules that come and go, and a new schema',
    async () => {
      const opened = await open(backend);
      const { root, session } = opened;
      try {
        const start = answers(opened);
        const check = async (how: string) => expect(answers(opened), how).toEqual(await cold(backend, root));
        const created = [
          MODULES['Own.ts']!.replace('stats?.open', 'stats?.lost'),
          // One that makes another module read more.
          `import { each } from './rows';\nexport const more = () => each((stats) => stats.lost);\n`,
        ];
        for (const text of created) {
          save(opened, 'New.ts', text, 'create');
          expect(answers(opened).reads['Stats'], text).toContain('lost');
          await check(text);
          save(opened, 'New.ts', undefined, 'delete');
          expect(answers(opened), text).toEqual(start);
        }
        // The field every reader lists goes: each reads none now.
        writeFileSync(join(root, 'schema.graphql'), SCHEMA.replace('open: Int! ', ''));
        session.changed([{ file: join(root, 'schema.graphql'), event: 'update' }]);
        await check('a schema without the field');
        writeFileSync(join(root, 'schema.graphql'), SCHEMA);
        session.changed([{ file: join(root, 'schema.graphql'), event: 'update' }]);
        expect(answers(opened)).toEqual(start);
      } finally {
        session.close();
      }
    },
    compileLimit(5),
  );

  it(
    'follows a function kept in a store or a table that a module nobody imports writes there',
    async () => {
      const opened = await open(backend, undefined, KEPT);
      try {
        const start = answers(opened);
        expect(start.reads['Stats']).not.toContain('late');
        // (The second lets the data out of its type: that it reads `late` is only in the text of what it calls.)
        const reading = ['(stats) => stats.late', '(stats) => ((what: object): number => (what as any).late)(stats)'];
        for (const name of ['FillStore.ts', 'FillTable.ts'])
          for (const written of reading)
            for (const between of [false, true]) {
              const how = `${name}: ${written}${between ? ', after a save of another module' : ''}`;
              if (between) {
                save(opened, 'Aside.ts', MODULES['Aside.ts']!.replace('return 1', `return ${how.length}`));
                answers(opened);
              }
              save(opened, name, KEPT[name]!.replace('() => 0', written));
              const now = answers(opened);
              expect(now.reads['Stats'], how).toContain('late');
              expect(now, how).toEqual(await cold(backend, opened.root));
              save(opened, name, KEPT[name]);
              expect(answers(opened), `${how}, gone`).toEqual(start);
            }
      } finally {
        opened.session.close();
      }
    },
    compileLimit(8),
  );
});
