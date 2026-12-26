/**
 * An editor's inlay hints (`listHintsIn`): after a read of a list inside a list, for how many objects at most it is
 * fetched (`×250`, the snapshot's `at most`), `×unbounded`, or a variable's (`×$limit×5`); of several operations, the
 * worst, listed first in the tooltip.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  Compiler,
  lensesIn,
  listHintsIn,
  parseSnapshot,
  renderSnapshot,
  resolveConfig,
  snapshotOf,
  writeSchemaModule,
  type BackendName,
} from '../src/index.ts';
import { countRequests } from '../bench/app.ts';
import { runtimeStub } from './projectRuntime.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'app');
const scratch = join(here, '.scratch');

const FILES: Record<string, string> = {
  'Fifty.tsx': `import { startQuery } from './graphql';

export function Fifty() {
  return (
    <ul>
      {startQuery().todos({ limit: 50 }).map((todo) => (
        <li key={todo.id}>{todo.text} {todo.tags.join(', ')} {todo.comments({ first: 5 }).map((comment) => comment.body).join(', ')}</li>
      ))}
    </ul>
  );
}
`,
  'Some.tsx': `import { startQuery } from './graphql';

export function Some({ limit }: { limit: number }) {
  return <ul>{startQuery().todos({ limit }).map((todo) => <li key={todo.id}>{todo.comments({ first: 5 }).length}</li>)}</ul>;
}
`,
  'Row.tsx': `import type { Todo } from './graphql';

export function Row({ todo }: { todo: Todo }) {
  return <li>{todo.comments({ first: 5 }).map((comment) => comment.body).join(', ')}</li>;
}
`,
  'List.tsx': `import { startQuery } from './graphql';
import { Row } from './Row';

export function List() {
  return <ul>{startQuery().todos({ limit: 50 }).map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`,
  // After ListQuery by name: the tooltip lists it first because it is the worst.
  'Wide.tsx': `import { startQuery } from './graphql';
import { Row } from './Row';

export function Wide() {
  return <ul>{startQuery().todos().map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;
}
`,
};

// One backend: a hint prints the bound the operations snapshot notes on a read's list; the analysis that finds the
// read is compared on both backends by compiler.test.ts and reads.test.ts.
describe.each<BackendName>(['typescript'])('list hints on %s', (backend) => {
  let root: string;
  let compiler: Compiler;
  const file = (name: string) => join(root, 'src', name);
  const hints = (name: string) =>
    listHintsIn(compiler, file(name), 0, FILES[name]!.length).map((hint) => ({
      read: FILES[name]!.slice(hint.start, hint.end),
      label: hint.label,
      tooltip: hint.tooltip,
      at: hint.at === hint.end,
    }));
  beforeAll(async () => {
    mkdirSync(scratch, { recursive: true });
    root = realpathSync(mkdtempSync(join(scratch, 'hints-')));
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
    mkdirSync(join(root, 'src'));
    for (const name of ['jsx.d.ts', 'modules.d.ts', 'react.d.ts'])
      copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    const config = resolveConfig({ root, schema: 'schema.graphql', backend });
    writeSchemaModule(config);
    compiler = await Compiler.create(config);
  }, compileLimit(2));
  afterAll(() => {
    compiler?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // First, while the compiler holds no whole check.
  it('asked for what is known, never checks or links: hints from operations the module starts, linked already, and hints made before; pending otherwise', () => {
    const known = (name: string) =>
      listHintsIn(compiler, file(name), 0, FILES[name]!.length, { operations: 'known' }).map((hint) =>
        hint.pending
          ? { read: FILES[name]!.slice(hint.start, hint.end), pending: true }
          : { read: FILES[name]!.slice(hint.start, hint.end), label: hint.label },
      );
    for (const name of ['Row.tsx', 'Fifty.tsx']) compiler.analyze(file(name));
    const requests = countRequests(compiler);
    const links = (compiler as unknown as { links: Map<unknown, unknown> }).links;
    const made = { checks: 0, links: 0 };
    const { check } = compiler;
    const set = links.set;
    compiler.check = () => {
      throw new Error('a hint asked for what is known checked the project');
    };
    links.set = (...args) => (made.links++, set.apply(links, args));
    const counted = () => ({ ...made, requests: [...requests.values()].reduce((sum, count) => sum + count, 0) });
    try {
      // A fragment's module: which operations spread it takes the modules above it.
      expect(known('Row.tsx')).toEqual([{ read: 'todo.comments({ first: 5 })', pending: true }]);
      // The module's own request, not linked yet: every list of objects pending; nothing asked of the checker or linked.
      expect(known('Fifty.tsx')).toEqual([
        { read: 'startQuery().todos({ limit: 50 })', pending: true },
        { read: 'todo.comments({ first: 5 })', pending: true },
      ]);
      expect(counted()).toEqual({ checks: 0, links: 0, requests: 0 });
    } finally {
      compiler.check = check;
      links.set = set;
    }
    // Linked (as its lens does when the module opens), the module's own request answers, the list under none without a hint.
    lensesIn(compiler, file('Fifty.tsx'));
    expect(known('Fifty.tsx')).toEqual([{ read: 'todo.comments({ first: 5 })', label: '×250' }]);
    // A hint made in full before, kept for the snapshot.
    expect(hints('Row.tsx')).toHaveLength(1);
    expect(known('Row.tsx')).toEqual([{ read: 'todo.comments({ first: 5 })', label: '×unbounded' }]);
    expect(compiler.checkedWhole()).toBeUndefined();
  });

  it('puts after a list read inside a list the most objects it is fetched for, as the snapshot notes it', () => {
    // The list of comments only: not the todos (under no list), a field of a comment, the tags (scalars), the text.
    expect(hints('Fifty.tsx')).toEqual([
      {
        read: 'todo.comments({ first: 5 })',
        label: '×250',
        tooltip: 'FiftyQuery: up to 50 todos · up to 5 comments each · at most 250',
        at: true,
      },
    ]);
    const snapshot = parseSnapshot(renderSnapshot(snapshotOf(compiler, compiler.check().operations)));
    const comments = snapshot.operations
      .find((operation) => operation.name === 'FiftyQuery')!
      .fields.find((field) => field.text === 'comments(first: 5)')!;
    expect(comments.notes).toContain('at most 250');
    expect([...compiler.textReads().unattributed.keys()]).toEqual([]);
  });

  it('says a variable limit with one sign, and of two operations the worst, first in the tooltip', () => {
    expect(hints('Some.tsx')).toEqual([
      {
        read: 'todo.comments({ first: 5 })',
        label: '×$limit×5',
        tooltip: 'SomeQuery: up to $limit todos · up to 5 comments each',
        at: true,
      },
    ]);
    expect(hints('Row.tsx')).toEqual([
      {
        read: 'todo.comments({ first: 5 })',
        label: '×unbounded',
        tooltip:
          'WideQuery: unbounded todos · up to 5 comments each\nListQuery: up to 50 todos · up to 5 comments each · at most 250',
        at: true,
      },
    ]);
  });
});
