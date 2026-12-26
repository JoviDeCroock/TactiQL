/**
 * `tactiql lsp --stdio` publishes what `tactiql check` reports for the same texts once a stage has
 * settled: the cases of the second QA round of the language server, each driven over stdio on a
 * copy of the todos example, on the backends `backendOf` names.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { runner } from '../src/runner.ts';
import {
  applyEdits,
  bin,
  copyTodos,
  LspClient,
  textAt,
  todos,
  uriOf,
  writeProjectFile,
  type Diagnostic,
} from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-agree-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem reading `avatar` without calling it: TACTIQL1002. */
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');
/** TodoItem casting the user to `any` before the call: TACTIQL1160. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
/** A component whose field argument is a value of its module that a query elsewhere cannot import: TACTIQL1135 where that query renders it. */
const reader = (name: string) =>
  `import type { User } from './graphql';\nconst size = Number('16');\nexport function ${name}({ user }: { user: User }) { return <img src={user.avatar({ size })} />; }\n`;
const ENTRY =
  "import { startQuery } from './graphql';\nimport { QAOne } from './QAOne';\nimport { QATwo } from './QATwo';\nexport function QAEntry() { const user = startQuery().viewer; return <p>{user.name}</p>; }\n";
const RENDERS = ENTRY.replace('<p>{user.name}</p>', '<><QAOne user={user} /><QATwo user={user} /></>');
type TextEdits = { range: Diagnostic['range']; newText: string }[];
type Edit = {
  documentChanges?: { textDocument: { uri: string; version: number | null }; edits: TextEdits }[];
  changes?: Record<string, TextEdits>;
};
type Action = {
  title: string;
  edit: Required<Pick<Edit, 'documentChanges'>>;
  command?: { title: string; command: string; arguments: unknown[] };
};
const warned = (client: LspClient, from: number) =>
  client.received
    .slice(from)
    .filter((message) => message.method === 'window/showMessage')
    .map((message) => (message.params as { message: string }).message);
/** A fragment argument TodoItem's own caller does not pass: TACTIQL1011 at the caller, found only linking. */
const SIZED = ITEM.replace(
  'function Avatar({ user }: { user: User })',
  'function Avatar({ user, size }: { user: User; size: number })',
).replace('user.avatar({ size: 24 })', 'user.avatar({ size })');
const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);
const saving = (path: string) => ({ method: 'textDocument/didSave', params: { textDocument: { uri: uriOf(path) } } });
const watched = (...changes: [string, number][]) => ({
  method: 'workspace/didChangeWatchedFiles',
  params: { changes: changes.map(([path, type]) => ({ uri: uriOf(path), type })) },
});
const changing = (path: string, version: number, text: string) => ({
  method: 'textDocument/didChange',
  params: { textDocument: { uri: uriOf(path), version }, contentChanges: [{ text }] },
});

describe.each(['typescript', 'tsrs'])('tactiql lsp as tactiql check on %s, once a stage settles', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on. Both where the outcome is the checker's answer after a sequence of
   * edits: saves it did or did not read the file for, an undo at idle, a schema change, modules created
   * and renamed on disk. The others test what the server does around the compiler (the snapshot's
   * diagnostic and fix, a fix's guard, the commands it names, positions, publishing), whose answers the
   * compiler's own tests compare on both backends: one, alternating.
   */
  const backendOf = {
    savedBeforeChecked: 'both',
    savedAfterRead: 'both',
    openedAgainSaved: 'typescript',
    idleUndo: 'both',
    schemaChange: 'both',
    createdRenamed: 'both',
    snapshotWritten: 'tsrs',
    closedFixGuard: 'typescript',
    packageManager: 'tsrs',
    byteOrderMark: 'typescript',
    relatedMoves: 'tsrs',
    editOnLine: 'typescript',
    unversionedFixGuard: 'tsrs',
    openSnapshot: 'typescript',
    snapshotOnly: 'tsrs',
  } as const satisfies Record<string, BackendName | 'both'>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === 'both' || backendOf[test] === backend;

  describe('a file saved with no watched change (QA finding 8)', () => {
    it.runIf(on('savedBeforeChecked'))(
      'checks what was saved when the save comes before the change was checked',
      { timeout: compileLimit(8) },
      async () => {
        const root = project('save-first');
        const item = join(root, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          await client.covered('file', uriOf(item), mark);
          // The editor writes the file and says so, before the change was checked.
          writeFileSync(item, CAST);
          mark = client.mark;
          client.notifyAll([changing(item, 2, CAST), saving(item)]);
          await client.checked('full', mark);
          expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1160']);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('savedAfterRead'))(
      'checks what was saved after a save that the checker read the file for, not that earlier text',
      { timeout: compileLimit(10) },
      async () => {
        const root = project('save-again');
        const item = join(root, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          await client.covered('file', uriOf(item), mark);
          mark = client.mark;
          client.change(item, 2, UNCALLED);
          await client.covered('file', uriOf(item), mark);
          writeFileSync(item, UNCALLED);
          mark = client.mark;
          client.notifyAll([saving(item)]);
          await client.checked('full', mark);
          expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
          // Back to what it was, written and saved at once.
          writeFileSync(item, ITEM);
          mark = client.mark;
          client.notifyAll([changing(item, 3, ITEM), saving(item)]);
          await client.checked('full', mark);
          expect(client.last(uriOf(item), mark).diagnostics).toEqual([]);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('openedAgainSaved'))(
      'checks a document opened again and saved at once (QA finding 13)',
      { timeout: compileLimit(8) },
      async () => {
        const root = project('reopen');
        const item = join(root, 'src', 'TodoItem.tsx');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          await client.covered('file', uriOf(item), mark);
          client.notify('textDocument/didClose', { textDocument: { uri: uriOf(item) } });
          mark = client.mark;
          client.notifyAll([LspClient.opening(item, UNCALLED, 1)]);
          writeFileSync(item, UNCALLED);
          client.notifyAll([saving(item)]);
          await client.checked('full', mark);
          expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );
  });

  it.runIf(on('idleUndo'))(
    'clears at typing idle what a whole check found that the idle check finds again, after an undo (QA finding 3)',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('undo-after-save');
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
        // QAEntry's query renders both: QAOne (open) and QATwo (closed) get TACTIQL1135, again in the whole check.
        mark = client.mark;
        client.change(entry, 2, RENDERS);
        await client.covered('file', uriOf(entry), mark);
        mark = client.mark;
        client.notifyAll([saving(entry)]);
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(one), mark).diagnostics)).toEqual(['TACTIQL1135']);
        expect(codes(client.last(uriOf(two), mark).diagnostics)).toEqual(['TACTIQL1135']);
        // Undone, not saved: the idle check clears both, as tactiql check would for these texts.
        mark = client.mark;
        client.change(entry, 3, ENTRY);
        await client.covered('file', uriOf(entry), mark);
        expect(client.last(uriOf(one)).diagnostics).toEqual([]);
        expect(client.last(uriOf(two)).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('schemaChange'))(
    'checks the whole project again when the schema changes: closed modules get what the new schema makes wrong (QA findings 14 and 15 of the schema)',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('schema');
      const list = join(root, 'src', 'TodoList.tsx');
      const schema = join(root, 'schema.graphql');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        writeFileSync(schema, readFileSync(schema, 'utf8').replace('avatar(size: Int!)', 'avatar(size: String!)'));
        mark = client.mark;
        client.notifyAll([watched([schema, 2])]);
        await client.checked('full', mark);
        // TodoItem and useViewer are closed: only a whole check reaches them.
        for (const file of ['TodoList.tsx', 'TodoItem.tsx', 'useViewer.ts']) {
          expect(codes(client.last(uriOf(join(root, 'src', file)), mark).diagnostics), file).toContain('TACTIQL2003');
        }
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('createdRenamed'))(
    'checks a closed module created or renamed on disk at idle, and the whole project after (QA finding watch-closed-source-idle)',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('created');
      const item = join(root, 'src', 'TodoItem.tsx');
      const scratchFile = join(root, 'src', 'QA % Scratch.tsx');
      const renamed = join(root, 'src', 'QA % Renamed.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        writeFileSync(
          scratchFile,
          "import { startQuery } from './graphql';\nexport function QAScratch() { return startQuery().viewer.avatar; }\n",
        );
        mark = client.mark;
        client.notifyAll([watched([scratchFile, 1])]);
        await client.covered('file', uriOf(scratchFile), mark);
        expect(codes(client.last(uriOf(scratchFile), mark).diagnostics)).toEqual(['TACTIQL1002']);
        await client.checked('full', mark);
        renameSync(scratchFile, renamed);
        mark = client.mark;
        client.notifyAll([watched([scratchFile, 3], [renamed, 1])]);
        await client.covered('file', uriOf(renamed), mark);
        expect(codes(client.last(uriOf(renamed), mark).diagnostics)).toEqual(['TACTIQL1002']);
        expect(client.last(uriOf(scratchFile), mark).diagnostics).toEqual([]);
        unlinkSync(renamed);
        mark = client.mark;
        client.notifyAll([watched([renamed, 3])]);
        await client.checked('full', mark);
        expect(client.last(uriOf(renamed), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  describe('the operations snapshot', () => {
    /** A project whose snapshot is stale, its whole check done: TACTIQL1340 published for it. */
    async function stale(name: string) {
      const root = project(name);
      const item = join(root, 'src', 'TodoItem.tsx');
      const snapshot = join(root, 'tactiql.operations.graphql');
      const written = readFileSync(snapshot, 'utf8');
      writeFileSync(snapshot, `# a line of my own\n${written}`);
      const client = new LspClient(root);
      await client.initialize();
      const mark = client.mark;
      client.open(item);
      client.notifyAll([saving(item)]);
      await client.checked('full', mark);
      expect(codes(client.last(uriOf(snapshot), mark).diagnostics)).toEqual(['TACTIQL1340']);
      return { root, client, snapshot, written };
    }

    it.runIf(on('snapshotWritten'))(
      'clears its problem when the file is written as codegen writes it (QA finding snapshot-watch-clear)',
      { timeout: compileLimit(10) },
      async () => {
        const { client, snapshot, written } = await stale('snapshot-written');
        try {
          writeFileSync(snapshot, written);
          const mark = client.mark;
          client.notifyAll([watched([snapshot, 2])]);
          await client.checked('full', mark);
          expect(client.last(uriOf(snapshot), mark).diagnostics).toEqual([]);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('closedFixGuard'))(
      'does not apply a fix handed out for a closed file once the file has changed (QA finding cached-closed-edit)',
      { timeout: compileLimit(10) },
      async () => {
        const { client, snapshot, written } = await stale('snapshot-cached');
        try {
          const [diagnostic] = client.last(uriOf(snapshot)).diagnostics;
          const [action] = await client.request<Action[]>('textDocument/codeAction', {
            textDocument: { uri: uriOf(snapshot) },
            range: diagnostic!.range,
            context: { diagnostics: [diagnostic] },
          });
          // Handed out as a command: its edit is made, and its text checked, when it runs.
          expect(action!.command).toBeDefined();
          writeFileSync(snapshot, `# another line\n${readFileSync(snapshot, 'utf8')}`);
          const mark = client.mark;
          client.notifyAll([watched([snapshot, 2])]);
          expect(await client.runFix(action!.command!)).toBeUndefined();
          expect(warned(client, mark)).toHaveLength(1);
          expect(readFileSync(snapshot, 'utf8')).not.toBe(written);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );

    it.runIf(on('packageManager'))(
      'names the commands of the package manager the project has now, after its package.json changes (QA finding runner-after-package-change)',
      { timeout: compileLimit(10) },
      async () => {
        const { root, client, snapshot } = await stale('snapshot-runner');
        try {
          const before = runner(root);
          expect(client.last(uriOf(snapshot)).diagnostics[0]!.message).toContain(before);
          const manifest = join(root, 'package.json');
          writeFileSync(
            manifest,
            JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), packageManager: 'yarn@4.5.0' }),
          );
          const after = runner(root);
          expect(after).not.toBe(before);
          const mark = client.mark;
          client.notifyAll([watched([manifest, 2])]);
          await client.next(
            (message) =>
              message.method === 'textDocument/publishDiagnostics' &&
              (message.params as { uri: string }).uri === uriOf(snapshot)
                ? true
                : undefined,
            mark,
          );
          const [diagnostic] = client.last(uriOf(snapshot), mark).diagnostics;
          expect(diagnostic!.message).toContain(after);
          expect(diagnostic!.message).not.toContain(before);
        } finally {
          expect(await client.stop()).toBe(0);
        }
      },
    );
  });

  it.runIf(on('byteOrderMark'))(
    'places a diagnostic and its fix in a text that starts with a byte order mark, open as a buffer or as the file (QA finding of the BOM)',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('bom');
      const item = join(root, 'src', 'TodoItem.tsx');
      const marked = `\uFEFF${CAST}`;
      const client = new LspClient(root);
      try {
        await client.initialize();
        for (const [version, onDisk] of [
          [1, false],
          [2, true],
        ] as const) {
          if (onDisk) writeFileSync(item, marked);
          const mark = client.mark;
          if (version === 1) client.open(item, marked);
          else client.notifyAll([changing(item, 2, marked), saving(item)]);
          await client.covered('file', uriOf(item), mark);
          const [diagnostic] = client.last(uriOf(item), mark).diagnostics;
          expect(diagnostic?.code).toBe('TACTIQL1160');
          expect(textAt(marked, diagnostic!.range)).toBe('user as any');
          const actions = await client.request<Action[]>('textDocument/codeAction', {
            textDocument: { uri: uriOf(item) },
            range: diagnostic!.range,
            context: { diagnostics: [diagnostic] },
          });
          expect(actions).toHaveLength(1);
          // What tactiql check --fix makes of it: the cast removed.
          expect(applyEdits(marked, actions[0]!.edit.documentChanges[0]!.edits)).toBe(marked.replace(' as any', ''));
        }
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('relatedMoves'))(
    'moves a related location in another open document with its edits, before the stage that finds it again (QA finding cross-related-offset)',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('related-elsewhere');
      const one = writeProjectFile(root, 'src/QAOne.tsx', reader('QAOne'));
      writeProjectFile(root, 'src/QATwo.tsx', reader('QATwo'));
      const entry = writeProjectFile(root, 'src/QAEntry.tsx', ENTRY);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(one);
        client.open(entry, RENDERS);
        await client.covered('file', uriOf(one), mark);
        const [found] = client.last(uriOf(one), mark).diagnostics;
        const where = found!.relatedInformation!.find((each) => each.location.uri === uriOf(entry))!;
        const was = textAt(RENDERS, where.location.range);
        const above = `// above\n${RENDERS}`;
        mark = client.mark;
        client.change(entry, 2, above);
        await client.checked('module', mark);
        const moved = client
          .last(uriOf(one), mark)
          .diagnostics[0]!.relatedInformation!.find((each) => each.location.uri === uriOf(entry))!;
        expect(moved.location.range.start.line).toBe(where.location.range.start.line + 1);
        expect(textAt(above, moved.location.range)).toBe(was);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('editOnLine'))(
    'drops a diagnostic the idle check finds when an edit is on its line, next to its range (QA finding old-1)',
    { timeout: compileLimit(8) },
    async () => {
      const root = project('same-line');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item, SIZED);
        await client.covered('file', uriOf(item), mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1011']);
        // The argument passed, after the range of the diagnostic, on its line.
        mark = client.mark;
        client.change(
          item,
          2,
          SIZED.replace('<Avatar user={todo.author} />', '<Avatar user={todo.author} size={24} />'),
        );
        await client.checked('module', mark);
        expect(client.last(uriOf(item), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('unversionedFixGuard'))(
    'does not apply a fix handed out to an editor without versioned edits once the document has changed (QA finding legacy-cached-edit)',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('legacy');
      const item = join(root, 'src', 'TodoItem.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize({}, { workspaceEdit: { documentChanges: false } });
        let mark = client.mark;
        client.open(item, CAST);
        await client.covered('file', uriOf(item), mark);
        const ask = async () => {
          const [diagnostic] = client.last(uriOf(item)).diagnostics;
          return client.request<Action[]>('textDocument/codeAction', {
            textDocument: { uri: uriOf(item) },
            range: diagnostic!.range,
            context: { diagnostics: [diagnostic] },
          });
        };
        const [action] = await ask();
        expect(action!.command).toBeDefined();
        // A line added above: the edit made for version 1 would land a line too high.
        const above = `// above\n${CAST}`;
        mark = client.mark;
        client.change(item, 2, above);
        expect(await client.runFix(action!.command!)).toBeUndefined();
        expect(warned(client, mark)).toHaveLength(1);
        // Checked again: its fix, made now, removes the cast.
        await client.covered('file', uriOf(item), mark);
        const [again] = await ask();
        const edit = await client.runFix<Edit>(again!.command!);
        expect(applyEdits(above, edit!.changes![uriOf(item)]!)).toBe(above.replace(' as any', ''));
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
  it.runIf(on('openSnapshot'))(
    'shows a stale operations snapshot that is open in the editor on its document, and clears it once tactiql check --fix writes the file, whether the editor reloads it or not',
    { timeout: compileLimit(20) },
    async () => {
      for (const reloads of [true, false]) {
        const root = project(`snapshot-open-${reloads}`);
        const item = join(root, 'src', 'TodoItem.tsx');
        const snapshot = join(root, 'tactiql.operations.graphql');
        const written = readFileSync(snapshot, 'utf8');
        // A read taken away: the snapshot is stale once this is saved (an added one would also need every optimistic insert to give it).
        const reads = ITEM.replace('alt={user.name}', 'alt="avatar"');
        const client = new LspClient(root);
        try {
          await client.initialize();
          let mark = client.mark;
          client.open(item);
          client.notify('textDocument/didOpen', {
            textDocument: { uri: uriOf(snapshot), languageId: 'graphql', version: 1, text: written },
          });
          await client.covered('file', uriOf(item), mark);
          mark = client.mark;
          client.change(item, 2, reads);
          writeFileSync(item, reads);
          client.notifyAll([saving(item)]);
          await client.checked('full', mark);
          // On the snapshot's own URI, without a version: no project holds a .graphql document, and the problem is of the file on disk.
          const stale = client.last(uriOf(snapshot), mark);
          expect(stale.version).toBeUndefined();
          expect(codes(stale.diagnostics)).toEqual(['TACTIQL1340']);
          // Its fix is an edit of the open document, at the version the editor has.
          const [action] = await client.request<Action[]>('textDocument/codeAction', {
            textDocument: { uri: uriOf(snapshot) },
            range: stale.diagnostics[0]!.range,
            context: { diagnostics: stale.diagnostics },
          });
          expect(action!.edit.documentChanges.map((change) => change.textDocument)).toEqual([
            { uri: uriOf(snapshot), version: 1 },
          ]);
          // Where the file stops being what codegen writes, in the document's text (as check --json places it).
          const cli = JSON.parse(
            spawnSync(process.execPath, [bin, 'check', '--json'], { cwd: root, encoding: 'utf8' }).stdout,
          ) as { diagnostics: { code: string; range: { start: { line: number; column: number } } }[] };
          const [reported] = cli.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1340');
          expect(stale.diagnostics[0]!.range.start).toEqual({
            line: reported!.range.start.line - 1,
            character: reported!.range.start.column - 1,
          });
          // tactiql check --fix writes it while it is open; the editor says the file changed, and reloads the unchanged buffer or not.
          expect(spawnSync(process.execPath, [bin, 'check', '--fix'], { cwd: root, encoding: 'utf8' }).status).toBe(0);
          const fixed = readFileSync(snapshot, 'utf8');
          expect(fixed).not.toBe(written);
          mark = client.mark;
          client.notifyAll([watched([snapshot, 2]), ...(reloads ? [changing(snapshot, 2, fixed)] : [])]);
          await client.checked('full', mark);
          expect(client.last(uriOf(snapshot), mark)).toEqual({ uri: uriOf(snapshot), diagnostics: [] });
        } finally {
          expect(await client.stop()).toBe(0);
        }
      }
    },
  );

  it.runIf(on('snapshotOnly'))(
    'starts the project of a stale operations snapshot opened with none of its modules, and shows TACTIQL1340 on it as tactiql check --json does; a .graphql file that is not the snapshot stops it again',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('snapshot-alone');
      const snapshot = join(root, 'tactiql.operations.graphql');
      const stale = `# stale snapshot from editor smoke\n${readFileSync(snapshot, 'utf8')}`;
      writeFileSync(snapshot, stale);
      const cli = JSON.parse(
        spawnSync(process.execPath, [bin, 'check', '--json'], { cwd: root, encoding: 'utf8' }).stdout,
      ) as { diagnostics: { code: string; range: { start: { line: number; column: number } } }[] };
      const reported = cli.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1340');
      expect(reported).toHaveLength(1);
      const client = new LspClient(root);
      try {
        await client.initialize({ closeDelay: 0 });
        let mark = client.mark;
        client.notify('textDocument/didOpen', {
          textDocument: { uri: uriOf(snapshot), languageId: 'graphql', version: 1, text: stale },
        });
        await client.checked('full', mark);
        const shown = client.last(uriOf(snapshot), mark);
        expect(codes(shown.diagnostics)).toEqual(['TACTIQL1340']);
        expect(shown.diagnostics[0]!.range.start).toEqual({
          line: reported[0]!.range.start.line - 1,
          character: reported[0]!.range.start.column - 1,
        });
        const [action] = await client.request<Action[]>('textDocument/codeAction', {
          textDocument: { uri: uriOf(snapshot) },
          range: shown.diagnostics[0]!.range,
          context: { diagnostics: shown.diagnostics },
        });
        expect(action!.edit.documentChanges.map((change) => change.textDocument)).toEqual([
          { uri: uriOf(snapshot), version: 1 },
        ]);

        // Fixed on disk and saved: the whole check clears it.
        expect(spawnSync(process.execPath, [bin, 'check', '--fix'], { cwd: root, encoding: 'utf8' }).status).toBe(0);
        const fixed = readFileSync(snapshot, 'utf8');
        mark = client.mark;
        client.notifyAll([changing(snapshot, 2, fixed), saving(snapshot), watched([snapshot, 2])]);
        await client.checked('full', mark);
        expect(client.last(uriOf(snapshot), mark)).toEqual({ uri: uriOf(snapshot), diagnostics: [] });

        // Closed: nothing of the project is open, it stops.
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(snapshot) } });
        for (;;) {
          const status = await client.request<{ projects: unknown[] }>('tactiql/status', null);
          if (!status.projects.length) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        // The schema, opened alone: its project starts, finds it is not the snapshot, and stops with nothing published for it.
        mark = client.mark;
        const schema = join(root, 'schema.graphql');
        client.notify('textDocument/didOpen', {
          textDocument: { uri: uriOf(schema), languageId: 'graphql', version: 1, text: readFileSync(schema, 'utf8') },
        });
        for (;;) {
          const status = await client.request<{ projects: unknown[]; stopped: unknown[] }>('tactiql/status', null);
          if (!status.projects.length && status.stopped.length === 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(client.published(uriOf(schema), mark)).toEqual([]);
        expect(client.checks(mark)).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
