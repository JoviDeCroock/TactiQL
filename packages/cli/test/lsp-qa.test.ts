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

export const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
const codes = (diagnostics: readonly Diagnostic[]) => diagnostics.map((diagnostic) => diagnostic.code);

describe.each(['typescript', 'tsrs'])('tactiql lsp as tactiql check on %s', (backend) => {
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);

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
