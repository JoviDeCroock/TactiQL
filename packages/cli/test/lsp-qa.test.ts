/**
 * `tactiql lsp --stdio` against what `tactiql check` says for the same texts: the cases a QA round
 * found wrong, each driven over stdio on a copy of the todos example, on both backends.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, todos, uriOf, writeProjectFile, type Diagnostic } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-qa-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem takes the avatar's size as a prop: its callers that do not pass it (TodoList) get TACTIQL1011. */
const SIZE_PROP = ITEM.replace('function Avatar({ user }: { user: User })', 'function Avatar({ user, size }: { user: User; size: number })')
  .replace('user.avatar({ size: 24 })', 'user.avatar({ size })')
  .replace('TodoItem({ todo, onToggle }: { todo: Todo; onToggle?: (todo: Todo) => void })', 'TodoItem({ todo, onToggle, size }: { todo: Todo; onToggle?: (todo: Todo) => void; size: number })')
  .replace('<Avatar user={todo.author} />', '<Avatar user={todo.author} size={size} />');
/** A component whose field argument is a value of its module that a query elsewhere cannot import: TACTIQL1135 where that query renders it. */
const reader = (name: string) => `import type { User } from './graphql';\nconst size = Number('16');\nexport function ${name}({ user }: { user: User }) { return <img src={user.avatar({ size })} />; }\n`;
const ENTRY = "import { startQuery } from './graphql';\nimport { QAOne } from './QAOne';\nimport { QATwo } from './QATwo';\nexport function QAEntry() { const user = startQuery().viewer; return <p>{user.name}</p>; }\n";
const RENDERS = ENTRY.replace('<p>{user.name}</p>', '<><QAOne user={user} /><QATwo user={user} /></>');
const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);

describe.each(['typescript', 'tsrs'])('tactiql lsp as tactiql check on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);

  it('checks every open document when one is edited: an edit in one adds and removes diagnostics of another, without a save', { timeout: compileLimit(8) }, async () => {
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
  });

  it('publishes what an edit makes true in a closed file, and clears it when the edit is undone, without a save', { timeout: compileLimit(8) }, async () => {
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
  });

  it('publishes a duplicate fragment name that linking the edited module finds, before a save', { timeout: compileLimit(8) }, async () => {
    const root = project('duplicate');
    const list = writeProjectFile(root, 'src/qa/list.ts', "import type { Todo } from '../graphql';\nexport function Row(t: Todo) { return t.text; }\n");
    const qa = writeProjectFile(root, 'src/qa.ts', "import type { Todo } from './graphql';\nexport function list_Row(t: Todo) { return t.id; }\n");
    writeProjectFile(root, 'src/qb/list.ts', "import type { Todo } from '../graphql';\nexport function Row(t: Todo) { return t.status; }\n");
    const USES = "import { startQuery } from './graphql';\nimport { Row } from './qa/list';\nimport { list_Row } from './qa';\nexport function QAUsesBoth() {\n  const todo = startQuery().todo({ id: '1' })!;\n  return [Row(todo)];\n}\n";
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
  });
});
