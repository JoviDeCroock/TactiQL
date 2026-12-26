/**
 * `tactiql lsp --stdio` against what `tactiql check` says for the same texts: the cases a QA round
 * found wrong, each driven over stdio on a copy of the todos example, on the backends `backendOf` names.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { runner } from '../src/runner.ts';
import {
  applyEdits,
  copyExample,
  copyTodos,
  LspClient,
  positionAt,
  textAt,
  todos,
  uriOf,
  writeProjectFile,
  type Diagnostic,
} from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-qa-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem takes the avatar's size as a prop: its callers that do not pass it (TodoList) get TACTIQL1011. */
const SIZE_PROP = ITEM.replace(
  'function Avatar({ user }: { user: User })',
  'function Avatar({ user, size }: { user: User; size: number })',
)
  .replace('user.avatar({ size: 24 })', 'user.avatar({ size })')
  .replace(
    'TodoItem({ todo, onToggle }: { todo: Todo; onToggle?: (todo: Todo) => void })',
    'TodoItem({ todo, onToggle, size }: { todo: Todo; onToggle?: (todo: Todo) => void; size: number })',
  )
  .replace('<Avatar user={todo.author} />', '<Avatar user={todo.author} size={size} />');
/** A component whose field argument is a value of its module that a query elsewhere cannot import: TACTIQL1135 where that query renders it. */
const reader = (name: string) =>
  `import type { User } from './graphql';\nconst size = Number('16');\nexport function ${name}({ user }: { user: User }) { return <img src={user.avatar({ size })} />; }\n`;
const ENTRY =
  "import { startQuery } from './graphql';\nimport { QAOne } from './QAOne';\nimport { QATwo } from './QATwo';\nexport function QAEntry() { const user = startQuery().viewer; return <p>{user.name}</p>; }\n";
const RENDERS = ENTRY.replace('<p>{user.name}</p>', '<><QAOne user={user} /><QATwo user={user} /></>');
/** A fragment argument TodoItem's own caller does not pass: TACTIQL1011 at the caller, related to Avatar's definition, found only linking. */
const SIZED = ITEM.replace(
  'function Avatar({ user }: { user: User })',
  'function Avatar({ user, size }: { user: User; size: number })',
).replace('user.avatar({ size: 24 })', 'user.avatar({ size })');
/** TodoItem reading `avatar` without calling it: TACTIQL1002. */
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');
/** TodoItem casting the user to `any` before the call: TACTIQL1160. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
/** A client made in a module of its own, used by a server component: TACTIQL1186, whose fix edits the component too. */
const CONNECT = "import { connect } from './graphql';\nexport const qaApi = connect({ url: 'http://127.0.0.1:9' });\n";
const PAGE =
  "import { qaApi } from '../../qa1186';\nimport { todoById } from '../../queries';\nexport default async function Page() { return <p>{(await qaApi.fetch(todoById, '1'))?.text}</p>; }\n";
type Edit = {
  documentChanges: {
    textDocument: { uri: string; version: number | null };
    edits: { range: Diagnostic['range']; newText: string }[];
  }[];
};
type Action = {
  title: string;
  diagnostics: Diagnostic[];
  edit?: Edit;
  command?: { title: string; command: string; arguments: unknown[] };
};
const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);
/** What a published diagnostic and its related locations in the same document cover of a text. */
const covers = (text: string, diagnostic: Diagnostic, uri: string) => [
  textAt(text, diagnostic.range),
  ...(diagnostic.relatedInformation ?? [])
    .filter((each) => each.location.uri === uri)
    .map((each) => textAt(text, each.location.range)),
];

describe.each(['typescript', 'tsrs'])('tactiql lsp as tactiql check on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on. Both where the outcome is the checker's answer after an edit of
   * another module (an open document, a closed file). The others test publishing, positions, a fix's
   * guard, restarts and commands around the compiler, whose answers the compiler's own tests compare on
   * both backends: one, alternating.
   */
  const backendOf = {
    otherOpenDocument: 'both',
    closedFile: 'both',
    relatedEachEdit: 'typescript',
    changesInOrder: 'tsrs',
    dropOnEdit: 'typescript',
    diskUnderBuffer: 'tsrs',
    reopenedAsFile: 'typescript',
    twoUris: 'tsrs',
    closedFileFix: 'typescript',
    fullStage: 'tsrs',
    outsideTsconfig: 'typescript',
    commands: 'tsrs',
    duplicateFragment: 'typescript',
  } as const satisfies Record<string, BackendName | 'both'>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === 'both' || backendOf[test] === backend;

  it.runIf(on('otherOpenDocument'))(
    'checks every open document when one is edited: an edit in one adds and removes diagnostics of another, without a save',
    { timeout: compileLimit(8) },
    async () => {
      const root = project('others');
      const item = join(root, 'src', 'TodoItem.tsx');
      const list = join(root, 'src', 'TodoList.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        expect(client.last(uriOf(list), mark).diagnostics).toEqual([]);
        // TodoItem now needs a size its caller in TodoList does not pass.
        mark = client.mark;
        client.change(item, 2, SIZE_PROP);
        await client.covered('file', uriOf(list), mark);
        expect(codes(client.last(uriOf(list), mark).diagnostics)).toContain('TACTIQL1011');
        expect(client.checks(mark).map((check) => check.stage)).not.toContain('full');
        // Undone: gone again, without a save.
        mark = client.mark;
        client.change(item, 3, ITEM);
        await client.covered('file', uriOf(list), mark);
        expect(client.last(uriOf(list), mark).diagnostics).toEqual([]);
        expect(client.checks(mark).map((check) => check.stage)).not.toContain('full');
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('closedFile'))(
    'publishes what an edit makes true in a closed file, and clears it when the edit is undone, without a save',
    { timeout: compileLimit(8) },
    async () => {
      const root = project('dependents');
      const one = writeProjectFile(root, 'src/QAOne.tsx', reader('QAOne'));
      const two = writeProjectFile(root, 'src/QATwo.tsx', reader('QATwo'));
      const entry = writeProjectFile(root, 'src/QAEntry.tsx', ENTRY);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(one);
        client.open(entry);
        await client.covered('file', uriOf(entry), mark);
        await client.covered('file', uriOf(one), mark);
        // QAEntry's query now renders both: QAOne (open) and QATwo (closed) get TACTIQL1135.
        mark = client.mark;
        client.change(entry, 2, RENDERS);
        await client.covered('file', uriOf(entry), mark);
        expect(codes(client.last(uriOf(one), mark).diagnostics)).toEqual(['TACTIQL1135']);
        expect(codes(client.last(uriOf(two), mark).diagnostics)).toEqual(['TACTIQL1135']);
        expect(client.last(uriOf(two), mark).version).toBeUndefined();
        // Undone: both gone after the idle stage, no save.
        mark = client.mark;
        client.change(entry, 3, ENTRY);
        await client.covered('file', uriOf(entry), mark);
        expect(client.last(uriOf(one), mark).diagnostics).toEqual([]);
        expect(client.last(uriOf(two), mark).diagnostics).toEqual([]);
        expect(client.checks(mark).map((check) => check.stage)).not.toContain('full');
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  describe('a diagnostic kept from a stage that has not run again', () => {
    /** TodoItem open with SIZED, its linked stage done: the 1011 and what it covers. */
    async function linked(name: string) {
      const root = project(name);
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      await client.initialize();
      const mark = client.mark;
      client.open(item, SIZED);
      await client.covered('file', uriOf(item), mark);
      const [diagnostic] = client.last(uriOf(item), mark).diagnostics;
      expect(diagnostic?.code).toBe('TACTIQL1011');
      return { client, item, uri: uriOf(item), was: covers(SIZED, diagnostic!, uriOf(item)) };
    }

    it.runIf(on('relatedEachEdit'))(
      'moves its related location with each edit, not from where it was first (QA finding 15)',
      { timeout: compileLimit(8) },
      async () => {
        const { client, item, uri, was } = await linked('related');
        try {
          const four = `// above\n${SIZED}`;
          let mark = client.mark;
          client.change(item, 4, four);
          await client.checked('module', mark);
          expect(covers(four, client.last(uri, mark).diagnostics[0]!, uri)).toEqual(was);
          const five = `// newer\n${four}`;
          mark = client.mark;
          client.change(item, 5, five);
          await client.checked('module', mark);
          expect(covers(five, client.last(uri, mark).diagnostics[0]!, uri)).toEqual(was);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('changesInOrder'))(
      'moves it through each change of one notification, in order (QA finding 14)',
      { timeout: compileLimit(8) },
      async () => {
        const { client, uri, was } = await linked('changes');
        try {
          const end = positionAt(SIZED, SIZED.length);
          const mark = client.mark;
          client.notify('textDocument/didChange', {
            textDocument: { uri, version: 2 },
            contentChanges: [
              { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: '// above\n' },
              {
                range: { start: { line: end.line + 1, character: 0 }, end: { line: end.line + 1, character: 0 } },
                text: '// bottom\n',
              },
            ],
          });
          await client.checked('module', mark);
          const text = `// above\n${SIZED}// bottom\n`;
          const kept = client.last(uri, mark);
          expect(kept.version).toBe(2);
          expect(covers(text, kept.diagnostics[0]!, uri)).toEqual(was);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('dropOnEdit'))(
      'drops it at once when an edit changes the text it covers; the stage that knows it says it again if it is still true',
      { timeout: compileLimit(8) },
      async () => {
        const { client, item, uri } = await linked('touched');
        try {
          const touched = SIZED.replace('<Avatar user={todo.author} />', '<Avatar user={todo .author} />');
          const mark = client.mark;
          client.change(item, 2, touched);
          await client.checked('module', mark);
          expect(client.last(uri, mark)).toEqual({ uri, version: 2, diagnostics: [] });
          await client.covered('file', uri, mark);
          const [again] = client.last(uri, mark).diagnostics;
          expect(again?.code).toBe('TACTIQL1011');
          expect(textAt(touched, again!.range)).toBe('todo .author');
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );
  });

  describe('an open document', () => {
    it.runIf(on('diskUnderBuffer'))(
      'is what the checker reads when its file changes on disk and the editor keeps its text (QA finding 17)',
      { timeout: compileLimit(8) },
      async () => {
        const root = project('disk');
        const item = join(root, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          await client.covered('file', uriOf(item), mark);
          expect(client.last(uriOf(item), mark).diagnostics).toEqual([]);
          // Changed on disk; the editor still shows version 1 and sends no didChange.
          writeFileSync(item, `// externally inserted line\n${UNCALLED}`);
          mark = client.mark;
          client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(item), type: 2 }] });
          await client.covered('file', uriOf(item), mark);
          expect(client.published(uriOf(item), mark)).toEqual(
            client.published(uriOf(item), mark).map(() => ({ uri: uriOf(item), version: 1, diagnostics: [] })),
          );
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('reopenedAsFile'))(
      'opened again with the text of its file is checked as the file, not as the text it had (QA finding 4)',
      { timeout: compileLimit(8) },
      async () => {
        const root = project('reopen');
        const item = join(root, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item, UNCALLED);
          await client.covered('file', uriOf(item), mark);
          expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
          mark = client.mark;
          client.open(item, ITEM, 2);
          await client.covered('file', uriOf(item), mark);
          expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 2, diagnostics: [] });
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('twoUris'))(
      'under two URIs of one file: the one opened or changed last is checked; the other has its diagnostics while its text is the same (QA finding 12)',
      { timeout: compileLimit(8) },
      async () => {
        const root = project('aliases');
        const mirror = `${root}-mirror`;
        symlinkSync(root, mirror);
        const item = join(root, 'src', 'TodoItem.tsx');
        const alias = join(mirror, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          client.open(alias, UNCALLED);
          await client.covered('file', uriOf(alias), mark);
          expect(client.last(uriOf(alias), mark)).toMatchObject({ version: 1, diagnostics: [{ code: 'TACTIQL1002' }] });
          expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 1, diagnostics: [] });
          // An edit of the first: its own text is checked; the other's text differs, so it gets nothing new.
          mark = client.mark;
          client.change(item, 2, CAST);
          await client.covered('file', uriOf(item), mark);
          expect(client.last(uriOf(item), mark)).toMatchObject({ version: 2, diagnostics: [{ code: 'TACTIQL1160' }] });
          expect(client.published(uriOf(alias), mark)).toEqual([{ uri: uriOf(alias), version: 1, diagnostics: [] }]);
          // The other edited to the same text: both have the diagnostics, each under its own version.
          mark = client.mark;
          client.change(alias, 2, CAST);
          await client.covered('file', uriOf(alias), mark);
          expect(client.last(uriOf(alias), mark)).toMatchObject({ version: 2, diagnostics: [{ code: 'TACTIQL1160' }] });
          expect(client.last(uriOf(item), mark)).toMatchObject({ version: 2, diagnostics: [{ code: 'TACTIQL1160' }] });
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );
  });

  it.runIf(on('closedFileFix'))(
    'offers a fix that edits a closed file only while the file is the text the fix was made for (QA finding 7)',
    { timeout: compileLimit(16) },
    async () => {
      const root = copyExample('next', join(scratch, `${backend}-closed-fix`));
      const config = join(root, 'tactiql.config.ts');
      writeFileSync(
        config,
        readFileSync(config, 'utf8').replace(
          'serverComponents: true,',
          `serverComponents: true, snapshot: false, backend: '${backend}',`,
        ),
      );
      const connect = writeProjectFile(root, 'src/qa1186.ts', CONNECT);
      const page = writeProjectFile(root, 'src/app/qa1186/page.tsx', PAGE);
      const client = new LspClient(root);
      const pageEdits = async () => {
        const diagnostic = client.last(uriOf(connect)).diagnostics.find((each) => each.code === 'TACTIQL1186');
        expect(diagnostic).toBeDefined();
        const actions = await client.request<Action[]>('textDocument/codeAction', {
          textDocument: { uri: uriOf(connect) },
          range: diagnostic!.range,
          context: { diagnostics: [diagnostic] },
        });
        // It edits a closed file: a command, whose edit the server makes when it runs.
        expect(actions.every((action) => action.command && !action.edit)).toBe(true);
        const edits = await Promise.all(actions.map((action) => client.runFix<Edit>(action.command!)));
        return edits
          .flatMap((edit) => edit?.documentChanges ?? [])
          .filter((change) => change.textDocument.uri === uriOf(page));
      };
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(connect);
        await client.covered('file', uriOf(connect), mark);
        const [made] = await pageEdits();
        expect(made?.textDocument.version).toBeNull();
        expect(applyEdits(PAGE, made!.edits)).toContain('(await qaApi().fetch(');
        // The page changes on disk: the fix made for its old text is not offered; the one the next stage makes is.
        const moved = `// editor elsewhere inserted a line\n${PAGE}`;
        writeFileSync(page, moved);
        mark = client.mark;
        client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(page), type: 2 }] });
        expect(await pageEdits()).toEqual([]);
        await client.covered('file', uriOf(connect), mark);
        const [again] = await pageEdits();
        expect(applyEdits(moved, again!.edits)).toContain('(await qaApi().fetch(');
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('fullStage'))(
    'publishes in its full stage what tactiql check reports: a stale operations snapshot, with its fix, which writes it as codegen does, from the problems list too (QA finding 8)',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('snapshot');
      const item = join(root, 'src', 'TodoItem.tsx');
      const snapshot = join(root, 'tactiql.operations.graphql');
      const written = readFileSync(snapshot, 'utf8');
      const stale = `# a line of my own\n${written}`;
      writeFileSync(snapshot, stale);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', mark);
        const [diagnostic] = client.last(uriOf(snapshot), mark).diagnostics;
        expect(diagnostic?.code).toBe('TACTIQL1340');
        const fixes = () =>
          client.request<Action[]>('textDocument/codeAction', {
            textDocument: { uri: uriOf(snapshot) },
            range: diagnostic!.range,
            context: { diagnostics: [diagnostic] },
          });
        // Its fix from the problems list, the snapshot not open: an edit of the file as it is on disk.
        const closed = await fixes();
        expect(closed.map((action) => action.title)).toEqual(['Write tactiql.operations.graphql again']);
        const [onDisk] = (await client.runFix<Edit>(closed[0]!.command!))!.documentChanges;
        expect(onDisk!.textDocument).toEqual({ uri: uriOf(snapshot), version: null });
        expect(applyEdits(stale, onDisk!.edits)).toBe(written);
        // Made for the text the check read: none once the file is other text.
        writeFileSync(snapshot, `${stale}# and another\n`);
        expect(await fixes()).toEqual([]);
        writeFileSync(snapshot, stale);
        // Its fix, in the editor that has the snapshot open: what codegen writes.
        client.notify('textDocument/didOpen', {
          textDocument: { uri: uriOf(snapshot), languageId: 'graphql', version: 1, text: stale },
        });
        const actions = await fixes();
        expect(actions.map((action) => action.title)).toEqual(['Write tactiql.operations.graphql again']);
        const [change] = actions[0]!.edit!.documentChanges;
        expect(change!.textDocument).toEqual({ uri: uriOf(snapshot), version: 1 });
        expect(applyEdits(stale, change!.edits)).toBe(written);
        // Written: the next full stage clears it.
        writeFileSync(snapshot, written);
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', mark);
        expect(client.last(uriOf(snapshot), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('outsideTsconfig'))(
    'starts its project again when a tsconfig it extends from outside its root changes, and asks the editor to watch that file (QA finding 10)',
    { timeout: compileLimit(16) },
    async () => {
      const root = copyTodos(join(scratch, `${backend}-outside`, 'app'), backend);
      const shared = join(root, '..', 'shared-tsconfig.json');
      writeFileSync(shared, JSON.stringify({ compilerOptions: { allowJs: true } }));
      const tsconfig = join(root, 'tsconfig.json');
      writeFileSync(
        tsconfig,
        JSON.stringify({ extends: '../shared-tsconfig.json', ...JSON.parse(readFileSync(tsconfig, 'utf8')) }),
      );
      const script = writeProjectFile(
        root,
        'src/QAJavaScript.js',
        "import { startQuery } from './graphql';\nexport function QAJavaScript() { return startQuery().viewer.avatar; }\n",
      );
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize(
          {},
          { didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true } },
          { workspaceFolders: [{ uri: uriOf(root), name: 'app' }] },
        );
        let mark = client.mark;
        client.open(script);
        client.open(item);
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(script), mark).diagnostics)).toEqual(['TACTIQL1002']);
        // The editor is asked to watch it: it is outside the workspace folder.
        const watchers = client.received
          .filter((message) => message.method === 'client/registerCapability')
          .flatMap(
            (message) =>
              (message.params as { registrations: { registerOptions: { watchers: { globPattern: unknown }[] } }[] })
                .registrations,
          )
          .flatMap((registration) => registration.registerOptions.watchers.map((watcher) => watcher.globPattern));
        expect(watchers).toContainEqual({ baseUri: uriOf(join(root, '..')), pattern: 'shared-tsconfig.json' });
        writeFileSync(shared, JSON.stringify({ compilerOptions: { allowJs: false } }));
        mark = client.mark;
        client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(shared), type: 2 }] });
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', mark);
        expect(client.last(uriOf(script), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('commands'))(
    'writes the commands its messages name as the project runs them, as the CLI prints them',
    { timeout: compileLimit(8) },
    async () => {
      const root = project('commands');
      const nowhere = writeProjectFile(
        root,
        'src/QANowhere.ts',
        "import { startQuery } from './nowhere';\nexport function QANowhere() { return startQuery().viewer.name; }\n",
      );
      const client = new LspClient(root);
      try {
        await client.initialize();
        const mark = client.mark;
        client.open(nowhere);
        await client.covered('module', uriOf(nowhere), mark);
        const [diagnostic] = client.last(uriOf(nowhere), mark).diagnostics;
        expect(diagnostic?.code).toBe('TACTIQL1353');
        expect(diagnostic!.message).toContain(`(run ${runner(root)} codegen if it is not written yet)`);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('duplicateFragment'))(
    'publishes a duplicate fragment name that linking the edited module finds, before a save',
    { timeout: compileLimit(8) },
    async () => {
      const root = project('duplicate');
      const list = writeProjectFile(
        root,
        'src/qa/list.ts',
        "import type { Todo } from '../graphql';\nexport function Row(t: Todo) { return t.text; }\n",
      );
      const qa = writeProjectFile(
        root,
        'src/qa.ts',
        "import type { Todo } from './graphql';\nexport function list_Row(t: Todo) { return t.id; }\n",
      );
      writeProjectFile(
        root,
        'src/qb/list.ts',
        "import type { Todo } from '../graphql';\nexport function Row(t: Todo) { return t.status; }\n",
      );
      const USES =
        "import { startQuery } from './graphql';\nimport { Row } from './qa/list';\nimport { list_Row } from './qa';\nexport function QAUsesBoth() {\n  const todo = startQuery().todo({ id: '1' })!;\n  return [Row(todo)];\n}\n";
      const uses = writeProjectFile(root, 'src/QAUsesBoth.ts', USES);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        for (const path of [list, qa, uses]) client.open(path);
        for (const path of [list, qa, uses]) await client.covered('file', uriOf(path), mark);
        mark = client.mark;
        // qa/list.ts's Row and qa.ts's list_Row are both qa_list_Row_t, and one query now spreads both.
        client.change(uses, 2, USES.replace('[Row(todo)]', '[Row(todo), list_Row(todo)]'));
        await client.covered('file', uriOf(uses), mark);
        expect(codes(client.last(uriOf(uses), mark).diagnostics)).toEqual(['TACTIQL2001']);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
