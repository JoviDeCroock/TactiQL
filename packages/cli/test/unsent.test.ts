/**
 * A nested feed read again by the path each parent took (no `node()`, no key lookup): its own
 * pages operation is never sent and has no document, so it is in no list of operations that
 * commands parse documents from; `check().unsent` names it with the operations that send its
 * pages. Every command runs on such an app, with Graphcache listed in package.json and
 * without: check, codegen --snapshot, print of a mutation with a patch, print --json, persist,
 * diff. And the command boundary: a throw in tactiql itself is said by what it was doing, as a
 * bug to report, with the stack only under TACTIQL_DEBUG=1.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Compiler, resolveConfig, type LinkedOperation } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { main, useCompilerPool } from '../dist/index.js';
import { oneAtATime } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'tactiql.js');
const app = join(here, '..', '..', 'compiler', 'test', 'fixtures', 'app');
/** Inside the repository, so that the generated module resolves `@tactiql/runtime`. */
const scratchRoot = join(here, '.scratch');
mkdirSync(scratchRoot, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(scratchRoot, 'unsent-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SCHEMA = `type Query {
  activeCustomer: Customer
}
type Customer {
  id: ID!
  firstName: String!
  orders(options: OrderListOptions): OrderList!
}
input OrderListOptions {
  take: Int
  skip: Int
}
type OrderList {
  items: [Order!]!
  totalItems: Int!
}
type Order {
  id: ID!
  code: String!
  state: String!
}
type Mutation {
  setOrderState(id: ID!, state: String!): Order!
}
`;

const FILES: Record<string, string> = {
  'src/OrderHistory.tsx': `import { startPages, type Customer } from './graphql';

const TAKE = 5;

export function OrderHistory({ customer }: { customer: Customer }) {
  const feed = startPages(
    customer,
    (customer, skip = 0) => customer.orders({ options: { take: TAKE, skip } }),
    (page, skip) => (skip + TAKE < page.totalItems ? skip + TAKE : undefined),
  );
  return (
    <section>
      <h2>Orders ({feed.pages[0].totalItems})</h2>
      <ul>{feed.pages.flatMap((page) => page.items).map((order) => <li key={order.id}>{order.code} · {order.state}</li>)}</ul>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>Older orders</button>}
    </section>
  );
}
`,
  'src/AccountPage.tsx': `import { startQuery } from './graphql';
import { OrderHistory } from './OrderHistory';

export function AccountPage() {
  const customer = startQuery().activeCustomer;
  if (!customer) return <p>Sign in</p>;
  return (
    <section>
      <h1>{customer.firstName}</h1>
      <OrderHistory customer={customer} />
    </section>
  );
}
`,
  'src/Cancel.tsx': `import { startMutation } from './graphql';

export function Cancel({ id }: { id: string }) {
  const mutation = startMutation();
  return <button onClick={() => mutation.setOrderState({ id, state: 'Cancelled' }, { patch: { __typename: 'Order', id, state: 'Cancelled' } })}>Cancel</button>;
}
`,
};

/** The app in a git repository of its own, with its schema module; on Graphcache by its config or on the document cache. */
function project(name: string, graphcache: boolean): string {
  const root = join(scratch, name);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'schema.graphql'), SCHEMA);
  copyFileSync(join(app, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const file of ['jsx.d.ts', 'modules.d.ts', 'runtime.d.ts'])
    copyFileSync(join(app, 'src', file), join(root, 'src', file));
  for (const [file, text] of Object.entries(FILES)) writeFileSync(join(root, file), text);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, private: true }));
  writeFileSync(
    join(root, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', ...(graphcache ? { graphcache: true } : {}) }),
  );
  expect(tactiql(root, 'codegen').status).toBe(0);
  return root;
}

function tactiql(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', TACTIQL_DEBUG: '' },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    json: args.includes('--json') ? JSON.parse(result.stdout) : undefined,
  };
}

function git(cwd: string, ...args: string[]) {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=tactiql', '-c', 'user.email=tactiql@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

const PAGES = 'AccountPage_OrderHistory_feedPagesQuery';
const STUB = 'OrderHistory_feedPagesQuery';

describe.each([
  ['without Graphcache', false],
  ['with Graphcache', true],
] as const)('a feed read again by the path, %s', (name, graphcache) => {
  it(
    "every command runs: the feed's own pages operation is never sent, its route's is, under the query that sends it",
    () => {
      const root = project(name.replace(/ /g, '-'), graphcache);

      const check = tactiql(root, 'check');
      expect([check.status, check.stderr]).toEqual([0, expect.not.stringContaining('Unexpected <EOF>')]);
      // Graphcache's note on types without a key reads every document sent, and only those.
      if (graphcache) expect(check.stderr).toContain('Note: OrderList has no key');
      expect(tactiql(root, 'check', '--json').json).toMatchObject({ ok: true, diagnostics: [] });

      const snapshot = tactiql(root, 'codegen', '--snapshot');
      expect([snapshot.status, snapshot.stdout]).toEqual([
        0,
        expect.stringContaining('Wrote tactiql.operations.graphql\n'),
      ]);
      const text = readFileSync(join(root, 'tactiql.operations.graphql'), 'utf8');
      expect(text).toContain(`# ${PAGES} · query · src/AccountPage.tsx · id `);
      expect(text).not.toMatch(new RegExp(`^# ${STUB} `, 'm'));

      const mutation = tactiql(root, 'print', 'Cancel_setOrderStateMutation');
      expect([mutation.status, mutation.stdout]).toEqual([0, expect.stringContaining('# patch of setOrderState:')]);

      const printed = tactiql(root, 'print', '--json').json;
      expect(printed.ok).toBe(true);
      const operations = printed.operations as { name: string; id?: string; sent?: boolean; routes?: string[] }[];
      expect(operations.map((operation) => operation.name).sort()).toEqual([
        'AccountPageQuery',
        PAGES,
        'Cancel_setOrderStateMutation',
        STUB,
      ]);
      expect(operations.find((operation) => operation.name === STUB)).toEqual(
        expect.objectContaining({ sent: false, routes: [PAGES] }),
      );
      expect(operations.find((operation) => operation.name === STUB)).not.toHaveProperty('id');
      for (const operation of operations.filter((each) => each.name !== STUB))
        expect(operation.id).toMatch(/^[0-9a-f]{64}$/);
      const stub = tactiql(root, 'print', STUB);
      expect([stub.status, stub.stdout]).toEqual([
        0,
        expect.stringContaining(`# ${STUB} (query) in src/OrderHistory.tsx\n# never sent\n`),
      ]);
      expect(stub.stdout).toContain(`# its pages operations: ${PAGES}\n`);

      expect(tactiql(root, 'persist').status).toBe(0);
      const manifest = JSON.parse(readFileSync(join(root, 'persisted-operations.json'), 'utf8')) as Record<
        string,
        string
      >;
      expect(Object.keys(manifest).sort()).toEqual(
        operations
          .filter((each) => each.name !== STUB)
          .map((operation) => operation.id)
          .sort(),
      );

      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'base');
      const diff = tactiql(root, 'diff', '--base', 'main');
      expect([diff.status, diff.stdout]).toEqual([0, expect.stringContaining('no operation changes')]);
    },
    compileLimit(15),
  );
});

describe('a throw in tactiql itself, at the command boundary', () => {
  /** Runs `main` here on a compiler whose linking of AccountPageQuery throws. */
  function thrown(root: string, args: string[], env: Record<string, string> = {}) {
    return oneAtATime(() => captured(root, args, env));
  }
  async function captured(root: string, args: string[], env: Record<string, string>) {
    const out: string[] = [];
    const err: string[] = [];
    const saved = { log: console.log, error: console.error, exitCode: process.exitCode, env: { ...process.env } };
    console.log = (...values: unknown[]) => void out.push(`${format(...values)}\n`);
    console.error = (...values: unknown[]) => void err.push(`${format(...values)}\n`);
    Object.assign(process.env, { NO_COLOR: '1', TACTIQL_DEBUG: '' }, env);
    process.exitCode = undefined;
    const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql' }));
    const link = compiler.link.bind(compiler);
    compiler.link = (operation) => {
      if (operation.name === 'AccountPageQuery') throw new Error('injected');
      return link(operation) as LinkedOperation;
    };
    useCompilerPool({ take: async () => compiler, give: () => {} });
    try {
      await main([...args, '--cwd', root]);
      return { status: process.exitCode, stdout: out.join(''), stderr: err.join('') };
    } finally {
      useCompilerPool(undefined);
      compiler.close();
      console.log = saved.log;
      console.error = saved.error;
      process.exitCode = saved.exitCode;
      for (const key of Object.keys(process.env)) if (!(key in saved.env)) delete process.env[key];
      Object.assign(process.env, saved.env);
    }
  }

  it(
    'says the command, the operation and the module it was linking, that it is a bug, and the stack only under TACTIQL_DEBUG=1',
    async () => {
      const root = project('boundary', false);
      const said =
        'tactiql check stopped on an error in tactiql itself while linking AccountPageQuery in src/AccountPage.tsx: injected\n' +
        'This is a bug in tactiql: report it with this message and the command. TACTIQL_DEBUG=1 prints where it was thrown.\n';
      expect(await thrown(root, ['check'])).toEqual({ status: 2, stdout: '', stderr: said });

      const debug = await thrown(root, ['check'], { TACTIQL_DEBUG: '1' });
      expect(debug.status).toBe(2);
      expect(debug.stderr.startsWith(said.trimEnd())).toBe(true);
      expect(debug.stderr).toMatch(/\n {4}at /);

      const json = await thrown(root, ['check', '--json']);
      expect(json.status).toBe(2);
      expect(JSON.parse(json.stdout)).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: 'internal',
            file: 'src/AccountPage.tsx',
            message: expect.stringContaining('while linking AccountPageQuery in src/AccountPage.tsx: injected'),
          },
        ],
      });
    },
    compileLimit(10),
  );
});
