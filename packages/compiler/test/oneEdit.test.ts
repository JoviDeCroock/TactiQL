// One edit of a component after a warm check of a todos-sized app, as an editor checks it
// (`update` with the edited text, then `check([file])`), as `tactiql check --watch` does
// (`BuildSession.changed`, then `check()`), and as a dev server does (`changed`, then the
// transforms it asks for). Each must give what a compiler started after the edit gives: a kept
// result that fetches less than the code reads is a bug. Four edits, one after the other: what
// the component reads changes, only text it renders changes, it starts importing a helper and
// reads through it, and the helper's body changes what it reads (the component's text stays).
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  BuildSession,
  Compiler,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  type BackendName,
  type CheckResult,
} from '../src/index.ts';

const example = realpathSync(join(import.meta.dirname, '../../../examples/todos'));
const settings = { schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true } as const;
const projects: string[] = [];
afterAll(() => {
  for (const root of projects) rmSync(root, { recursive: true, force: true });
});

/** A module of the copy that no module imports before the third edit. */
const HELPER = `import type { Todo } from './graphql';

export function label(todo: Todo): string {
  return todo.text;
}
`;

/** The edits, in order: each replaces texts of one module (from `src/`) as the edit before left it; `changes`: whether the component's operations change. */
const EDITS: readonly {
  name: string;
  module: string;
  replace: readonly (readonly [string, string])[];
  changes: boolean;
}[] = [
  {
    name: 'an argument it reads a field with dropped',
    module: 'TodoItem.tsx',
    replace: [['user.avatar({ size: 24 })', 'user.avatar']],
    changes: true,
  },
  {
    name: 'only text it renders changed',
    module: 'TodoItem.tsx',
    replace: [["' (yours)'", "' (mine)'"]],
    changes: false,
  },
  {
    name: 'a helper imported and read through',
    module: 'TodoItem.tsx',
    replace: [
      [
        "import { ViewerContext } from './viewer';",
        "import { label } from './labels';\nimport { ViewerContext } from './viewer';",
      ],
      ['<s>{todo.text}</s> : todo.text}', '<s>{label(todo)}</s> : label(todo)}'],
    ],
    // The helper's fragment is spread where the component read the field itself.
    changes: true,
  },
  {
    name: "the helper's body reading one more field",
    module: 'labels.ts',
    replace: [['return todo.text;', 'return `${todo.text} (${todo.comments({ first: 1 }).length})`;']],
    changes: true,
  },
];

/** A copy of the todos example that shares its dependencies, with the helper; the component the edits are about. */
function copy() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-one-edit-')));
  projects.push(root);
  // Not its dependencies (linked below), and not a dot directory: other tests make and remove scratch
  // projects in the example's `.tactiql` while this one copies, and a directory gone mid-copy fails the copy.
  cpSync(example, root, { recursive: true, filter: (path) => !/^(node_modules|\.)/.test(relative(example, path)) });
  symlinkSync(join(example, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(join(root, 'src', 'labels.ts'), HELPER);
  return { root, component: join(root, 'src', 'TodoItem.tsx') };
}

/** The edited module and its text after the edit. */
function edited(root: string, edit: (typeof EDITS)[number]): { file: string; text: string } {
  const file = join(root, 'src', edit.module);
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of edit.replace) {
    expect(text).toContain(from);
    text = text.replace(from, to);
  }
  return { file, text };
}

/** What a check gives, with operations by name and diagnostics as sorted text. */
function outcome(result: CheckResult) {
  const operation = ({ dependencies: _, ...rest }: CheckResult['operations'][number]) => rest;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    operations: result.operations.map(operation).sort(byName),
    fed: result.fed.map(operation).sort(byName),
    unsent: result.unsent.map((unsent) => JSON.stringify(unsent)).sort(),
    diagnostics: result.diagnostics.map((diagnostic) => JSON.stringify(diagnostic)).sort(),
    manifest: result.manifest,
  };
}

describe.each<BackendName>(['typescript', 'tsrs'])('one edit after a warm check on %s', (backend) => {
  /** A cold compiler's check of the project as it is on disk now. */
  async function cold(root: string, files?: readonly string[]) {
    const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
    try {
      return outcome(compiler.check(files));
    } finally {
      compiler.close();
    }
  }

  it(
    'checks the edited module and the component in an editor as a cold compiler does',
    async () => {
      const { root, component } = copy();
      const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
      try {
        let before = outcome(compiler.check([component]));
        for (const edit of EDITS) {
          const { file, text } = edited(root, edit);
          compiler.update({ overlay: { [file]: text } });
          // The module edited, and the component when the edit is in the helper it reads through.
          const files = [...new Set([file, component])];
          const result = outcome(compiler.check(files));
          writeFileSync(file, text);
          expect(result, edit.name).toEqual(await cold(root, files));
          // Each edit does what it is named for: the component's operations change, or stay as they were.
          const now = outcome(compiler.check([component]));
          if (edit.changes) expect([now.operations, now.fed], edit.name).not.toEqual([before.operations, before.fed]);
          else expect([now.operations, now.fed], edit.name).toEqual([before.operations, before.fed]);
          before = now;
        }
      } finally {
        compiler.close();
      }
      // A warm and a cold check per edit: 12.4 s user + sys CPU alone on typescript, 10.2 on tsrs (Dec 21).
    },
    compileLimit(13),
  );

  it(
    'checks the project after the edit under check --watch as a cold compiler does',
    async () => {
      const { root } = copy();
      const session = new BuildSession({ config: { root, backend, ...settings } });
      try {
        await session.start(root, { serve: false, production: false });
        session.compiler!.check();
        for (const edit of EDITS) {
          const { file, text } = edited(root, edit);
          writeFileSync(file, text);
          session.changed([{ file, event: 'update' }]);
          expect(outcome(session.compiler!.check()), edit.name).toEqual(await cold(root));
        }
      } finally {
        session.close();
      }
      // A session and a cold check per edit: 16.7 s user + sys CPU alone on typescript, 14.6 on tsrs (Dec 21).
    },
    compileLimit(17),
  );

  it(
    'serves every module after the edit in dev as a cold session does',
    async () => {
      const { root } = copy();
      const served = (session: BuildSession, module: string) => {
        const result = session.transform(module, readFileSync(module, 'utf8'));
        return JSON.stringify({ code: result?.code, diagnostics: result?.diagnostics });
      };
      const session = new BuildSession({ config: { root, backend, ...settings } });
      try {
        await session.start(root, { serve: true, production: false });
        const held = new Map(session.compiler!.sourceFiles().map((module) => [module, served(session, module)]));
        for (const edit of EDITS) {
          const { file, text } = edited(root, edit);
          writeFileSync(file, text);
          for (const module of [file, ...session.changed([{ file, event: 'update' }])])
            held.set(module, served(session, module));
          const fresh = new BuildSession({ config: { root, backend, ...settings } });
          try {
            await fresh.start(root, { serve: true, production: false });
            const modules = fresh.compiler!.sourceFiles();
            expect([...held.keys()].sort(), edit.name).toEqual([...modules].sort());
            for (const module of modules)
              expect(held.get(module), `${edit.name}: ${relative(root, module)}`).toBe(served(fresh, module));
          } finally {
            fresh.close();
          }
        }
      } finally {
        session.close();
      }
      // A session and a cold session per edit, every module served: 17.0 s user + sys CPU alone on typescript, 14.6 on tsrs (Dec 21).
    },
    compileLimit(17),
  );

  it(
    'reports one query written twice in the module a cold compiler does, whichever order the files came into the program',
    async () => {
      const { root } = copy();
      const twin = (name: string) =>
        [
          join(root, 'src', `${name}.ts`),
          `import { defineQuery } from './graphql';\n\nexport const ${name} = defineQuery((query) => query.todos({ limit: 3 }).length);\n`,
        ] as const;
      // Created in the order opposite to their paths: the program lists the later path first.
      const twins = [twin('twinB'), twin('twinA')];
      const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
      try {
        compiler.check();
        for (const [file, text] of twins) {
          writeFileSync(file, text);
          compiler.update({ created: [file] });
        }
        const where = (result: { diagnostics: readonly { code: string; file: string }[] }) =>
          result.diagnostics
            .filter((diagnostic) => diagnostic.code === 'TACTIQL1094')
            .map((diagnostic) => relative(root, diagnostic.file));
        const after = compiler.check();
        expect(where(after)).toEqual(['src/twinB.ts']);
        expect(outcome(after)).toEqual(await cold(root));
      } finally {
        compiler.close();
      }
      // A warm and a cold check of the project: 6.5 s user + sys CPU alone on typescript, 5.4 on tsrs (Dec 21).
    },
    compileLimit(7),
  );

  it(
    'gives what a cold compiler gives, in its order, when modules making one name come into the program in the order opposite to their paths',
    async () => {
      const { root } = copy();
      const page = (from: string, name: string, field: string) =>
        `import { startQuery } from '${from}';\n\nexport function ${name}() {\n  return startQuery().todos({ limit: 1 }).map((todo) => todo.${field});\n}\n`;
      // With src/other/list.ts, src/twin/list.ts is twin_list and makes twin_list_PageQuery, and so does src/twin.ts's
      // list_Page (TACTIQL2001): created in the order opposite to their paths.
      const created: (readonly [string, string])[] = [
        [join(root, 'src', 'twin', 'list.ts'), page('../graphql', 'Page', 'text')],
        [join(root, 'src', 'other', 'list.ts'), page('../graphql', 'Page', 'done')],
        [join(root, 'src', 'twin.ts'), page('./graphql', 'list_Page', 'id')],
      ];
      /** The check's result as it is, in its own order: the lists unsorted, the manifest and snapshot as text. */
      const raw = (compiler: Compiler, result: CheckResult) => ({
        operations: result.operations.map(
          (operation) => `${relative(root, operation.file)} ${operation.name} ${operation.id}`,
        ),
        fed: result.fed.map((operation) => operation.name),
        unsent: result.unsent.map((unsent) => JSON.stringify(unsent)),
        diagnostics: result.diagnostics.map(
          (diagnostic) =>
            `${relative(root, diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`,
        ),
        manifest: JSON.stringify(result.manifest, null, 2),
        snapshot: result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')
          ? undefined
          : renderSnapshot(snapshotOf(compiler, result.operations)),
      });
      const coldRaw = async () => {
        const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
        try {
          return raw(compiler, compiler.check());
        } finally {
          compiler.close();
        }
      };
      const compiler = await Compiler.create(resolveConfig({ root, backend, ...settings }));
      try {
        compiler.check();
        for (const directory of ['twin', 'other']) mkdirSync(join(root, 'src', directory));
        for (const [file, text] of created) {
          writeFileSync(file, text);
          compiler.update({ created: [file] });
        }
        const twins = raw(compiler, compiler.check());
        expect(
          twins.diagnostics.filter((line) => line.includes('TACTIQL2001')),
          'the error stands at the later path',
        ).toEqual([
          expect.stringMatching(
            /^src\/twin\/list\.ts:4:\d+ TACTIQL2001 Operation "twin_list_PageQuery" is also produced by src\/twin\.ts\./,
          ),
        ]);
        expect(twins).toEqual(await coldRaw());
        // Renamed apart: no error, and the snapshot too.
        const [file, text] = created[2]!;
        writeFileSync(file, text.replace('list_Page', 'other_Page'));
        compiler.update({ changed: [file] });
        const apart = raw(compiler, compiler.check());
        expect(apart.snapshot).toBeDefined();
        expect(apart).toEqual(await coldRaw());
      } finally {
        compiler.close();
      }
      // A warm check and two cold ones of the project: 10.9 s user + sys CPU alone on typescript, 9.0 on tsrs (Dec 21).
    },
    compileLimit(11),
  );
});
