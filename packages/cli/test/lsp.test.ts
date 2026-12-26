/**
 * `tactiql lsp --stdio`, driven over stdio as an editor drives it, on copies of the todos
 * example: the diagnostics of unsaved buffers in two stages, the rules that keep a partial stage
 * from clearing what it did not check, results of older text dropped, fixes as code actions,
 * several projects, and a project left as it was.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  applyEdits,
  bin,
  copyTodos,
  LspClient,
  positionAt,
  running,
  textAt,
  todos,
  uriOf,
  type Diagnostic,
  type Range,
} from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
const LIST = readFileSync(join(todos, 'src', 'TodoList.tsx'), 'utf8');
/** A field with a required argument read without calling it: TACTIQL1002, found by the module's own analysis. */
const UNCALLED = ITEM.replace('user.avatar({ size: 24 })', 'user.avatar');
/** Schema data cast to any: TACTIQL1160, with a fix that removes the cast. */
const CAST = ITEM.replace('user.avatar({ size: 24 })', '(user as any).avatar({ size: 24 })');
/** A fragment argument nobody passes: TACTIQL1011, found only when the queries that spread it are linked. */
const SIZED = ITEM.replace(
  'function Avatar({ user }: { user: User })',
  'function Avatar({ user, size }: { user: User; size: number })',
).replace('user.avatar({ size: 24 })', 'user.avatar({ size })');
const LIST_CAST = LIST.replace('{query.viewer.name}', '{(query.viewer as any).name}');

const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);

/** Every file of a project but its node_modules, by a hash of its bytes and its modification time. */
function contents(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.name === 'node_modules') continue;
      if (entry.isDirectory()) walk(path);
      else
        out[path.slice(root.length)] =
          `${createHash('sha256').update(readFileSync(path)).digest('hex')} ${statSync(path).mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

describe.each(['typescript', 'tsrs'])('tactiql lsp on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  /**
   * The backend each test runs on. Both for the two stages of an edit and for changes on disk, where the
   * outcome is the checker's answer after the edit. The others test positions, fixes, related
   * locations, what each stage keeps, dropped results and the checkers' lifetime around the compiler,
   * whose answers the compiler's own tests compare on both backends: one, alternating.
   */
  const backendOf = {
    twoStages: 'both',
    positions: 'tsrs',
    codeAction: 'typescript',
    relatedOtherFile: 'tsrs',
    stagesKeep: 'typescript',
    followsDisk: 'both',
    dropsOlder: 'tsrs',
    perProject: 'typescript',
    writesNothing: 'tsrs',
    otherCase: 'typescript',
    closedDeleted: 'tsrs',
    unwatched: 'typescript',
    unparsable: 'tsrs',
  } as const satisfies Record<string, BackendName | 'both'>;
  /** Whether the test runs on this backend (`backendOf`). */
  const on = (test: keyof typeof backendOf) => backendOf[test] === 'both' || backendOf[test] === backend;

  it.runIf(on('twoStages'))(
    'publishes an unsaved buffer in two stages, an empty list once it is fixed, and leaves the file as it is',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('stages');
      const item = join(root, 'src', 'TodoItem.tsx');
      const uri = uriOf(item);
      const client = new LspClient(root);
      try {
        const { capabilities } = await client.initialize();
        expect(capabilities).toMatchObject({
          positionEncoding: 'utf-16',
          textDocumentSync: { openClose: true, change: 2 },
          codeActionProvider: { codeActionKinds: ['quickfix'] },
        });
        let mark = client.mark;
        client.open(item);
        await client.checked('file', mark);
        // The module's own stage, then the one that links it: nothing in either.
        expect(client.published(uri, mark)).toEqual([
          { uri, version: 1, diagnostics: [] },
          { uri, version: 1, diagnostics: [] },
        ]);

        mark = client.mark;
        const sent = performance.now();
        client.change(item, 2, UNCALLED);
        const module = await client.checked('module', mark);
        const latency = performance.now() - sent;
        expect(module.uris).toEqual([uri]);
        const first = client.last(uri, mark);
        expect(first.version).toBe(2);
        expect(codes(first.diagnostics)).toEqual(['TACTIQL1002']);
        expect(first.diagnostics[0]).toMatchObject({ severity: 1, source: 'tactiql' });
        expect(textAt(UNCALLED, first.diagnostics[0]!.range)).toBe('user.avatar');
        // The help is part of the message.
        expect(first.diagnostics[0]!.message).toContain('\n\n');
        const linked = await client.checked('file', mark);
        expect(client.checks(mark).map((check) => check.stage)).toEqual(['module', 'file']);
        expect(linked.uris).toEqual([uri]);
        expect(codes(client.last(uri, mark).diagnostics)).toEqual(['TACTIQL1002']);
        expect(readFileSync(item, 'utf8')).toBe(ITEM);
        console.log(
          `[lsp ${backend}] change to the module stage's publication: ${Math.round(latency)} ms (module job ${module.ms} ms, linked job ${linked.ms} ms)`,
        );

        mark = client.mark;
        client.change(item, 3, ITEM);
        await client.checked('module', mark);
        expect(client.last(uri, mark)).toEqual({ uri, version: 3, diagnostics: [] });
        await client.checked('file', mark);
        expect(client.last(uri, mark)).toEqual({ uri, version: 3, diagnostics: [] });
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('positions'))(
    'counts positions in UTF-16 against the text checked: CRLF, an emoji before the range, incremental changes, two open files',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('positions');
      const item = join(root, 'src', 'TodoItem.tsx');
      const list = join(root, 'src', 'TodoList.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(list);
        await client.checked('file', mark);
        const text =
          `// 🎉 checked as the editor has it\n${UNCALLED.replace('<img src=', '<img title="🎉🎉" src=')}`.replaceAll(
            '\n',
            '\r\n',
          );
        mark = client.mark;
        client.open(item, text);
        await client.checked('file', mark);
        const [diagnostic] = client.last(uriOf(item), mark).diagnostics;
        expect(diagnostic?.code).toBe('TACTIQL1002');
        expect(textAt(text, diagnostic!.range)).toBe('user.avatar');
        expect(diagnostic!.range.start).toEqual(positionAt(text, text.indexOf('user.avatar}')));
        // The other open document is checked with it (a change may reach it): still nothing there.
        expect(client.published(uriOf(list), mark).every((published) => !published.diagnostics.length)).toBe(true);
        expect(client.last(uriOf(list)).diagnostics).toEqual([]);

        // An incremental change at the range: the call written in.
        mark = client.mark;
        client.notify('textDocument/didChange', {
          textDocument: { uri: uriOf(item), version: 2 },
          contentChanges: [
            { range: diagnostic!.range, text: 'user.avatar({ size: 24 })' },
            { range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } }, text: '' },
          ],
        });
        await client.checked('file', mark);
        expect(
          client.published(uriOf(item), mark).map((published) => [published.version, published.diagnostics]),
        ).toEqual([
          [2, []],
          [2, []],
        ]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('codeAction'))(
    'offers a fix as a code action that edits the buffer as tactiql check --fix edits the file',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('fix');
      const item = join(root, 'src', 'TodoItem.tsx');
      const uri = uriOf(item);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.checked('file', mark);
        mark = client.mark;
        client.change(item, 2, CAST);
        await client.checked('module', mark);
        const [diagnostic] = client.last(uri, mark).diagnostics;
        expect(diagnostic?.code).toBe('TACTIQL1160');
        type Action = {
          title: string;
          kind: string;
          diagnostics: Diagnostic[];
          edit: {
            documentChanges: {
              textDocument: { uri: string; version: number };
              edits: { range: Diagnostic['range']; newText: string }[];
            }[];
          };
        };
        const actions = await client.request<Action[]>('textDocument/codeAction', {
          textDocument: { uri },
          range: diagnostic!.range,
          context: { diagnostics: [diagnostic] },
        });
        expect(actions.map((action) => [action.title, action.kind, codes(action.diagnostics)])).toEqual([
          ['Remove the cast', 'quickfix', ['TACTIQL1160']],
        ]);
        const [change] = actions[0]!.edit.documentChanges;
        expect(actions[0]!.edit.documentChanges).toHaveLength(1);
        expect(change!.textDocument).toEqual({ uri, version: 2 });
        const fixed = applyEdits(CAST, change!.edits);

        // The CLI's fix, of the same text on disk in another copy.
        const other = project('fix-cli');
        writeFileSync(join(other, 'src', 'TodoItem.tsx'), CAST);
        const cli = spawnSync(process.execPath, [bin, 'check', '--fix', 'src/TodoItem.tsx'], {
          cwd: other,
          encoding: 'utf8',
          env: { ...process.env, NO_COLOR: '1' },
        });
        expect(cli.status, cli.stderr).toBe(0);
        expect(fixed).toBe(readFileSync(join(other, 'src', 'TodoItem.tsx'), 'utf8'));
        expect(fixed).toBe(CAST.replace('(user as any)', '(user)'));

        // A range with no fix has no action; a request for another kind has none.
        expect(
          await client.request('textDocument/codeAction', {
            textDocument: { uri },
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            context: { diagnostics: [] },
          }),
        ).toEqual([]);
        expect(
          await client.request('textDocument/codeAction', {
            textDocument: { uri },
            range: diagnostic!.range,
            context: { diagnostics: [diagnostic], only: ['refactor'] },
          }),
        ).toEqual([]);

        // Once the buffer changed, the fix made for version 2 is not offered: none, or one made for version 3.
        client.change(item, 3, `\n${CAST}`);
        const later = await client.request<Action[]>('textDocument/codeAction', {
          textDocument: { uri },
          range: diagnostic!.range,
          context: { diagnostics: [diagnostic] },
        });
        expect(
          later
            .flatMap((action) => action.edit.documentChanges.map((each) => each.textDocument.version))
            .filter((version) => version !== 3),
        ).toEqual([]);

        mark = client.mark;
        client.change(item, 4, fixed);
        await client.checked('module', mark);
        expect(client.last(uri, mark)).toEqual({ uri, version: 4, diagnostics: [] });
        expect(readFileSync(item, 'utf8')).toBe(ITEM);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('relatedOtherFile'))(
    'relates a location in another file, of a buffer not on disk; closing that buffer leaves no file',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('related');
      const item = join(root, 'src', 'TodoItem.tsx');
      const helper = join(root, 'src', 'describeTodo.ts');
      const HELPER = 'export function describeTodo(todo: any) {\n  return `${todo.text}`;\n}\n';
      const CALLS = ITEM.replace(
        "import { ViewerContext } from './viewer';",
        "import { ViewerContext } from './viewer';\nimport { describeTodo } from './describeTodo';",
      ).replace(
        "{todo.author.id === viewer?.id && ' (yours)'}",
        "{todo.author.id === viewer?.id && ' (yours)'}\n      {describeTodo(todo)}",
      );
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(helper, HELPER);
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        mark = client.mark;
        client.change(item, 2, CALLS);
        await client.checked('file', mark);
        const found = client
          .last(uriOf(item), mark)
          .diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1160');
        expect(found?.relatedInformation?.map((related) => related.location.uri)).toEqual([uriOf(helper)]);
        // The annotation to change, in the buffer of the other file.
        expect(textAt(HELPER, found!.relatedInformation![0]!.location.range)).toBe('any');
        expect(found!.relatedInformation![0]!.message).toContain('"todo"');
        expect(textAt(CALLS, found!.range)).toContain('todo');

        mark = client.mark;
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(helper) } });
        await client.checked('file', mark);
        expect(existsSync(helper)).toBe(false);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('stagesKeep'))(
    'keeps what a stage does not check: a link problem through the module stage, and other files until a stage covers them',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('partial');
      const item = join(root, 'src', 'TodoItem.tsx');
      const list = join(root, 'src', 'TodoList.tsx');
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(list, LIST_CAST);
        await client.checked('file', mark);
        const listCodes = codes(client.last(uriOf(list)).diagnostics);
        expect(listCodes).toContain('TACTIQL1160');
        mark = client.mark;
        client.open(item);
        await client.checked('file', mark);
        const listAfterOpen = client.published(uriOf(list)).length;

        // The link problem: the module's own stage does not see it, the linked stage does.
        mark = client.mark;
        client.change(item, 2, SIZED);
        await client.checked('module', mark);
        expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 2, diagnostics: [] });
        await client.checked('file', mark);
        const linked = client.last(uriOf(item), mark).diagnostics;
        expect(codes(linked)).toEqual(['TACTIQL1011']);
        const at = textAt(SIZED, linked[0]!.range);

        // An edit above it: the module stage keeps it, moved with the text; the linked stage finds it again.
        const moved = `// a line above\n${SIZED}`;
        mark = client.mark;
        client.change(item, 3, moved);
        await client.checked('module', mark);
        const kept = client.last(uriOf(item), mark);
        expect(kept.version).toBe(3);
        expect(codes(kept.diagnostics)).toEqual(['TACTIQL1011']);
        expect(kept.diagnostics[0]!.range.start.line).toBe(linked[0]!.range.start.line + 1);
        expect(textAt(moved, kept.diagnostics[0]!.range)).toBe(at);
        await client.checked('file', mark);
        const again = client.last(uriOf(item), mark).diagnostics;
        expect(codes(again)).toEqual(['TACTIQL1011']);
        expect(again[0]!.data?.id).not.toBe(kept.diagnostics[0]!.data?.id);

        // Fixed on its line: the module stage cannot know, but an edit on the lines of a kept
        // diagnostic drops it; the linked stage does not find it again.
        const passed = moved.replace('<Avatar user={todo.author} />', '<Avatar user={todo.author} size={24} />');
        mark = client.mark;
        client.change(item, 4, passed);
        await client.checked('module', mark);
        expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 4, diagnostics: [] });
        await client.checked('file', mark);
        expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 4, diagnostics: [] });

        // Each linked stage checked TodoList too, which is open: its problem stayed in every publication.
        const since = client.published(uriOf(list)).slice(listAfterOpen);
        expect(since.length).toBeGreaterThan(0);
        for (const published of since) expect(codes(published.diagnostics).sort()).toEqual([...listCodes].sort());
        // A save checks the whole project: TodoList is covered, and its problem is still there.
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(item) } });
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(list), mark).diagnostics).sort()).toEqual([...listCodes].sort());
        expect(client.last(uriOf(item), mark)).toEqual({ uri: uriOf(item), version: 4, diagnostics: [] });
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('followsDisk'))(
    'follows the disk: a change under an edited buffer does not replace it, a closed buffer is the file again, files created, renamed, deleted',
    { timeout: compileLimit(20) },
    async () => {
      const root = project('disk');
      const item = join(root, 'src', 'TodoItem.tsx');
      const list = join(root, 'src', 'TodoList.tsx');
      const broken = join(root, 'src', 'Broken.tsx');
      const renamed = join(root, 'src', 'Renamed.tsx');
      const BROKEN =
        "import { startQuery } from './graphql';\n\nexport function Broken() {\n  return startQuery().viewer.avatar;\n}\n";
      const watched = (...changes: [string, number][]) =>
        client.notify('workspace/didChangeWatchedFiles', {
          changes: changes.map(([path, type]) => ({ uri: uriOf(path), type })),
        });
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(list);
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        mark = client.mark;
        client.change(item, 2, UNCALLED);
        await client.checked('module', mark);

        // Saved by another program while the buffer has edits: the buffer is what is checked.
        writeFileSync(item, CAST);
        watched([item, 2]);
        mark = client.mark;
        client.change(item, 3, `${UNCALLED}// more\n`);
        await client.covered('file', uriOf(item), mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1002']);
        // Closed: the file on disk is checked again.
        mark = client.mark;
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(item) } });
        await client.covered('file', uriOf(item), mark);
        expect(codes(client.last(uriOf(item), mark).diagnostics)).toEqual(['TACTIQL1160']);

        // A module created on disk is checked with the project at the next save.
        writeFileSync(broken, BROKEN);
        watched([broken, 1]);
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(list) } });
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(broken), mark).diagnostics)).toEqual(['TACTIQL1002']);
        // Renamed: nothing of the old name is left; the new one is checked at the next save.
        renameSync(broken, renamed);
        mark = client.mark;
        watched([broken, 3], [renamed, 1]);
        await client.next(
          (message) =>
            message.method === 'textDocument/publishDiagnostics' && client.published(uriOf(broken), mark).length
              ? true
              : undefined,
          mark,
        );
        expect(client.last(uriOf(broken), mark).diagnostics).toEqual([]);
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri: uriOf(list) } });
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(renamed), mark).diagnostics)).toEqual(['TACTIQL1002']);
        expect(client.published(uriOf(broken), mark)).toEqual([]);
        // Deleted: cleared.
        rmSync(renamed);
        mark = client.mark;
        watched([renamed, 3]);
        await client.next(
          (message) =>
            message.method === 'textDocument/publishDiagnostics' && client.published(uriOf(renamed), mark).length
              ? true
              : undefined,
          mark,
        );
        expect(client.last(uriOf(renamed), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('otherCase'))(
    'publishes a module outside `include`, which the program knows by an import that spells it in another case, under the file the editor opened: its diagnostics, the stages that cover it, the reads in it',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('other-case');
      // lib/todoitem.tsx, not in `include` (src), imported as '../lib/TodoItem': the program knows it by the import's spelling.
      const item = join(root, 'lib', 'todoitem.tsx');
      mkdirSync(join(root, 'lib'));
      writeFileSync(item, UNCALLED.replace("'./graphql'", "'../src/graphql'").replace("'./viewer'", "'../src/viewer'"));
      rmSync(join(root, 'src', 'TodoItem.tsx'));
      for (const name of ['AllTodos.tsx', 'LatestTodo.tsx', 'TodoList.tsx']) {
        const path = join(root, 'src', name);
        writeFileSync(path, readFileSync(path, 'utf8').replace("'./TodoItem'", "'../lib/TodoItem'"));
      }
      // Only where the volume ignores case: elsewhere the import names no file.
      if (!existsSync(join(root, 'lib', 'TodoItem.tsx'))) return;
      const text = readFileSync(item, 'utf8');
      const uri = uriOf(item);
      const spelled = uriOf(join(root, 'lib', 'TodoItem.tsx'));
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        expect((await client.checked('file', mark)).uris).toEqual([uri]);
        expect(codes(client.last(uri, mark).diagnostics)).toEqual(['TACTIQL1002']);
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri } });
        expect((await client.checked('full', mark)).uris).toContain(uri);
        expect(codes(client.last(uri, mark).diagnostics)).toEqual(['TACTIQL1002']);
        // The read of user.name in it, where the editor has the file.
        const read = text.indexOf('user.name');
        const found = await client.request<{ uri: string; range: Range }[] | null>('textDocument/references', {
          textDocument: { uri },
          position: positionAt(text, read + 'user.'.length),
          context: { includeDeclaration: false },
        });
        expect(found!.filter((location) => location.uri === uri).map((location) => location.range.start)).toEqual([
          positionAt(text, read),
        ]);
        // Nothing under the import's spelling.
        expect(client.published(spelled)).toEqual([]);
        expect(found!.map((location) => location.uri)).not.toContain(spelled);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('unparsable'))(
    'moves what a module had with the text while it does not parse: a syntax error typed above a diagnostic publishes it where the text has it now',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('unparsable');
      const qa = join(root, 'src', 'QA.tsx');
      const CAST =
        "import { startQuery } from './graphql';\nexport function QA() { return (startQuery().viewer as any).name; }\n";
      writeFileSync(qa, CAST);
      const BROKEN = `export const = ;\n${CAST}`;
      const uri = uriOf(qa);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(qa);
        await client.covered('file', uri, mark);
        const cast = (text: string) => ({
          start: positionAt(text, text.indexOf('startQuery().viewer as any')),
          end: positionAt(text, text.indexOf(' as any') + ' as any'.length),
        });
        expect(client.last(uri, mark).diagnostics.map(({ code, range }) => ({ code, range }))).toEqual([
          { code: 'TACTIQL1160', range: cast(CAST) },
        ]);
        // One incremental change, no save: the line typed above does not parse.
        mark = client.mark;
        client.notify('textDocument/didChange', {
          textDocument: { uri, version: 2 },
          contentChanges: [
            { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: 'export const = ;\n' },
          ],
        });
        await client.checked('file', mark);
        const last = client.last(uri, mark);
        expect(last.version).toBe(2);
        expect(last.diagnostics.map(({ code, range }) => ({ code, range }))).toEqual([
          { code: 'TACTIQL1160', range: cast(BROKEN) },
        ]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('unwatched'))(
    "reads the project's files from disk at a save: a module created, then renamed, with no watched event, is in the whole check as tactiql check has it",
    { timeout: compileLimit(16) },
    async () => {
      const root = project('unwatched');
      const list = join(root, 'src', 'TodoList.tsx');
      const created = join(root, 'src', 'Created.tsx');
      const renamed = join(root, 'src', 'Renamed.tsx');
      const CREATED =
        "import { startQuery } from './graphql';\nexport function Created() { const viewer = startQuery().viewer; return (viewer as any).name; }\n";
      const save = () => client.notify('textDocument/didSave', { textDocument: { uri: uriOf(list) } });
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(list);
        await client.covered('file', uriOf(list), mark);
        writeFileSync(created, CREATED);
        mark = client.mark;
        save();
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(created), mark).diagnostics)).toEqual(['TACTIQL1160']);
        renameSync(created, renamed);
        mark = client.mark;
        save();
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(renamed), mark).diagnostics)).toEqual(['TACTIQL1160']);
        expect(client.last(uriOf(created), mark).diagnostics).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('closedDeleted'))(
    "drops a buffer's unsaved text when it closes: a dependency edited, closed and deleted, its import removed, the importer saved, shows nothing; one deleted with no event, the same at the next whole check",
    { timeout: compileLimit(16) },
    async () => {
      const root = project('closed-deleted');
      const qa = join(root, 'src', 'QA.tsx');
      const other = join(root, 'src', 'QAOther.tsx');
      // Never opened, and deleted with no watcher event.
      const gone = join(root, 'src', 'QAGone.tsx');
      const OTHER =
        "import type { User } from './graphql';\nexport function QAOther({ viewer }: { viewer: User }) { return <>{viewer.name}</>; }\n";
      const IMPORTER =
        "import { startQuery } from './graphql';\nimport { QAOther } from './QAOther';\nexport function QA() { return <QAOther viewer={startQuery().viewer} />; }\n";
      const ALONE =
        "import { startQuery } from './graphql';\nexport function QA() { return <>{startQuery().viewer.name}</>; }\n";
      writeFileSync(other, OTHER);
      writeFileSync(
        gone,
        "import { startQuery } from './graphql';\nexport function QAGone() { return <>{(startQuery().viewer as any).name}</>; }\n",
      );
      writeFileSync(qa, IMPORTER);
      const save = (path: string) => client.notify('textDocument/didSave', { textDocument: { uri: uriOf(path) } });
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(qa);
        client.open(other);
        client.change(other, 2, OTHER.replace('{viewer.name}', '{(viewer as any).name}'));
        save(qa);
        await client.checked('full', mark);
        expect(codes(client.last(uriOf(other), mark).diagnostics)).toEqual(['TACTIQL1160']);
        expect(codes(client.last(uriOf(gone), mark).diagnostics)).toEqual(['TACTIQL1160']);

        // Closed with its edit unsaved, deleted, the import removed and the importer saved: nothing of it stays.
        mark = client.mark;
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(other) } });
        rmSync(other);
        client.notify('workspace/didChangeWatchedFiles', { changes: [{ uri: uriOf(other), type: 3 }] });
        rmSync(gone);
        client.change(qa, 2, ALONE);
        writeFileSync(qa, ALONE);
        save(qa);
        await client.checked('full', mark);
        expect(client.last(uriOf(other), mark).diagnostics).toEqual([]);
        expect(client.last(uriOf(gone), mark).diagnostics).toEqual([]);
        expect(codes(client.last(uriOf(qa), mark).diagnostics)).toEqual([]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('dropsOlder'))(
    'drops the result of a check of an older text, and publishes nothing of it',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('stale');
      const item = join(root, 'src', 'TodoItem.tsx');
      const uri = uriOf(item);
      const client = new LspClient(root);
      const held = (stage: string, from: number) =>
        client.next(
          (message) =>
            message.method === 'tactiql/held' && (message.params as { stage: string }).stage === stage
              ? (message.params as { generation: number })
              : undefined,
          from,
        );
      try {
        await client.initialize({ holdJobs: true });
        let mark = client.mark;
        client.open(item);
        await held('module', mark);
        await client.request('tactiql/release', null);
        await held('file', mark);
        await client.request('tactiql/release', null);
        await client.checked('file', mark);

        mark = client.mark;
        client.change(item, 2, UNCALLED);
        // The check of version 2 waits; version 3 comes before it runs.
        const two = await held('module', mark);
        client.change(item, 3, ITEM);
        expect(await client.request('tactiql/release', null)).toBe(1);
        const dropped = await client.next(
          (message, index) =>
            message.method === 'tactiql/checked' && (message.params as { dropped: boolean }).dropped
              ? index
              : undefined,
          mark,
        );
        expect(client.received[dropped]!.params).toMatchObject({
          stage: 'module',
          generation: two.generation,
          uris: [],
        });
        const three = await held('module', dropped);
        expect(three.generation).toBeGreaterThan(two.generation);
        await client.request('tactiql/release', null);
        await client.checked('module', mark);
        expect(client.last(uri, mark)).toEqual({ uri, version: 3, diagnostics: [] });
        await held('file', mark);
        await client.request('tactiql/release', null);
        await client.checked('file', mark);
        // Nothing of version 2 was ever published.
        expect(client.published(uri, mark).map((published) => published.version)).toEqual([3, 3]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('perProject'))(
    'runs a checker per project, stops one after its last document closes, and none is left after shutdown',
    { timeout: compileLimit(20) },
    async () => {
      const one = project('one');
      const two = project('two');
      const first = join(one, 'src', 'TodoItem.tsx');
      const second = join(two, 'src', 'TodoItem.tsx');
      const client = new LspClient(scratch);
      let left: number | undefined;
      try {
        await client.initialize({ closeDelay: 0 });
        let mark = client.mark;
        client.open(first);
        client.open(second);
        await client.covered('file', uriOf(first), mark);
        await client.covered('file', uriOf(second), mark);
        type Status = {
          projects: { configFile: string; checkerPid: number; state: string; backend: string }[];
          stopped: { configFile: string; checkerPid: number; watchdogsAtClose: number }[];
        };
        const status = await client.request<Status>('tactiql/status', null);
        expect(status.projects.map((each) => [each.configFile, each.state, each.backend])).toEqual([
          [join(one, 'tactiql.config.json'), 'ready', backend],
          [join(two, 'tactiql.config.json'), 'ready', backend],
        ]);
        const [a, b] = status.projects.map((each) => each.checkerPid);
        expect(a).not.toBe(b);
        expect(running(a!) && running(b!)).toBe(true);

        // An error in one project is published for it alone.
        mark = client.mark;
        client.change(first, 2, UNCALLED);
        await client.checked('module', mark);
        expect(codes(client.last(uriOf(first), mark).diagnostics)).toEqual(['TACTIQL1002']);
        expect(client.published(uriOf(second), mark)).toEqual([]);

        // Its last document closed: its checker stops, and what it published is cleared.
        mark = client.mark;
        client.notify('textDocument/didClose', { textDocument: { uri: uriOf(first) } });
        await client.next(
          (message) =>
            message.method === 'textDocument/publishDiagnostics' &&
            client.published(uriOf(first), mark).some((published) => !published.diagnostics.length)
              ? true
              : undefined,
          mark,
        );
        // Cleared as it begins to stop; stopped once its checker is gone (each poll one round trip).
        let after = await client.request<Status>('tactiql/status', null);
        while (!after.stopped.length) after = await client.request<Status>('tactiql/status', null);
        expect(after.projects.map((each) => each.configFile)).toEqual([join(two, 'tactiql.config.json')]);
        // Nothing kept its worker alive once it closed: no timer (QA finding 13).
        expect(after.stopped).toEqual([
          expect.objectContaining({
            configFile: join(one, 'tactiql.config.json'),
            checkerPid: a,
            watchdogsAtClose: 0,
            timersAtClose: 0,
          }),
        ]);
        expect(running(a!)).toBe(false);
        expect(running(b!)).toBe(true);
        left = b;
      } finally {
        expect(await client.stop()).toBe(0);
      }
      // Shutdown stopped the other one; the server is gone too.
      expect(running(left!)).toBe(false);
      expect(running(client.child.pid!)).toBe(false);
    },
  );

  it.runIf(on('writesNothing'))(
    'writes nothing into the project, with its schema module missing',
    { timeout: compileLimit(16) },
    async () => {
      const root = project('nowrite');
      rmSync(join(root, 'src', 'graphql.ts'));
      const before = contents(root);
      const item = join(root, 'src', 'TodoItem.tsx');
      const uri = uriOf(item);
      const client = new LspClient(root);
      try {
        await client.initialize();
        let mark = client.mark;
        client.open(item);
        await client.checked('file', mark);
        expect(client.last(uri, mark).diagnostics).toEqual([]);
        mark = client.mark;
        client.change(item, 2, CAST);
        await client.checked('file', mark);
        const [diagnostic] = client.last(uri, mark).diagnostics;
        expect(diagnostic?.code).toBe('TACTIQL1160');
        await client.request('textDocument/codeAction', {
          textDocument: { uri },
          range: diagnostic!.range,
          context: { diagnostics: [diagnostic] },
        });
        mark = client.mark;
        client.notify('textDocument/didSave', { textDocument: { uri } });
        await client.checked('full', mark);
        mark = client.mark;
        client.notify('textDocument/didClose', { textDocument: { uri } });
        await client.checked('file', mark);
      } finally {
        expect(await client.stop()).toBe(0);
      }
      expect(contents(root)).toEqual(before);
      expect(existsSync(join(root, 'src', 'graphql.ts'))).toBe(false);
      const record = join(
        todos,
        'node_modules',
        '.cache',
        'tactiql',
        `${createHash('sha256')
          .update(join(root, 'src', 'graphql.ts'))
          .digest('hex')
          .slice(0, 16)}.json`,
      );
      expect(existsSync(record)).toBe(false);
    },
  );
});
