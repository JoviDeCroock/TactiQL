/**
 * The bench's generated app: `features` features of five modules each (a page with a query
 * and a mutation, a list item and an author component with fragments, a module of hooks,
 * and plain utility code that never touches the schema), with the compiler fixture's
 * schema and tsconfig, and one component every feature renders (`shared/Label.tsx`).
 * Shared by the bench (`compile.ts`, `dev.ts`), its profile and the scaling test, with the edits they measure and
 * how they count.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildSession, Compiler } from '../src/index.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'app');

export function generate(root: string, features: number): void {
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const name of ['react.d.ts', 'jsx.d.ts', 'runtime.d.ts'])
    copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, 'src', path)), { recursive: true });
    writeFileSync(join(root, 'src', path), text);
  };
  write(
    'shared/Label.tsx',
    `import type { User } from '../graphql';
export function Label({ user }: { user: User }) {
  return <b>{user.name}</b>;
}
`,
  );
  for (let i = 0; i < features; i++) {
    write(
      `f${i}/Author${i}.tsx`,
      `import type { User } from '../graphql';
import { Label } from '../shared/Label';
export function Author${i}({ user, large }: { user: User; large?: boolean }) {
  return <span title={user.id}><Label user={user} />{large && user.avatar({ size: 64 })}</span>;
}
`,
    );
    write(
      `f${i}/Item${i}.tsx`,
      `import type { Todo } from '../graphql';
import { Author${i} } from './Author${i}';
import { format${i} } from './util${i}';
export function Item${i}({ todo, details }: { todo: Todo; details: boolean }) {
  const { text, done } = todo;
  return (
    <li>
      {done ? 'x' : ' '} {format${i}(text)}
      {todo.author && <Author${i} user={todo.author} large={details} />}
      {details && todo.comments({ first: 3 }).map((comment) => <p key={comment.id}>{comment.body} by {comment.author.name}</p>)}
    </li>
  );
}
`,
    );
    write(
      `f${i}/use${i}.ts`,
      `import { startQuery } from '../graphql';
export function useTodo${i}(id: string) {
  const query = startQuery();
  return query.todo({ id });
}
export function useViewer${i}() {
  return startQuery().viewer;
}
`,
    );
    write(
      `f${i}/Page${i}.tsx`,
      `import { startQuery, startMutation } from '../graphql';
import { Item${i} } from './Item${i}';
import { useTodo${i}, useViewer${i} } from './use${i}';
import { clamp${i} } from './util${i}';
export function Page${i}(props: { limit: number; details: boolean; id: string }) {
  const limit = clamp${i}(props.limit);
  const query = startQuery();
  const todos = query.todos({ limit, status: 'OPEN' });
  const viewer = useViewer${i}();
  const single = useTodo${i}(props.id);
  const mutation = startMutation();
  const add = async () => {
    const todo = await mutation.addTodo({ text: 'new' });
    console.log(todo.id, todo.text);
  };
  return (
    <section>
      <h1 onClick={add}>{viewer?.name}</h1>
      {single && <Item${i} todo={single} details />}
      <ul>{todos.map((todo) => <Item${i} key={todo.id} todo={todo} details={props.details} />)}</ul>
    </section>
  );
}
`,
    );
    const helpers = Array.from(
      { length: 20 },
      (_, k) => `export function helper${i}_${k}(values: readonly number[], factor = ${k}): number[] {
  const out: number[] = [];
  for (const value of values) out.push(value * factor + ${k});
  return out.filter((v) => v % 2 === 0).map((v) => Math.round(v / 3));
}`,
    );
    write(
      `f${i}/util${i}.ts`,
      `export const format${i} = (text: string) => text.trim().slice(0, 80);
export const clamp${i} = (n: number) => Math.max(1, Math.min(100, n));
${helpers.join('\n')}
`,
    );
  }
}

/** An edit of one file of the generated app (from `src`), and what it changes. */
export interface Edit {
  readonly file: string;
  readonly from: string;
  readonly to: string;
  readonly what: string;
}

export const EDITS = {
  utility: {
    file: join('f0', 'util0.ts'),
    from: 'slice(0, 80)',
    to: 'slice(0, 81)',
    what: 'a utility module: no document changes',
  },
  component: {
    file: join('f0', 'Item0.tsx'),
    from: '{format0(text)}',
    to: '{format0(text)} {todo.id}',
    what: 'a leaf component reads one more field, one its query already fetches for identity',
  },
  leaf: {
    file: join('f0', 'Item0.tsx'),
    from: '{format0(text)}',
    to: "{format0(text)} {todo.note({ locale: 'en' })}",
    what: "a leaf component reads a field with arguments: its page's query changes",
  },
  sharedField: {
    file: join('f0', 'Item0.tsx'),
    from: '{format0(text)}',
    to: '{format0(text)} {todo.tags.join()}',
    what: "a leaf component reads a field no query selected: its page's query; with Graphcache every mutation result of the type too (mutationResults: 'shared')",
  },
  hook: {
    file: join('f0', 'use0.ts'),
    from: 'return startQuery().viewer;',
    to: 'return startQuery().viewer;\n  // edited',
    what: 'a module of hooks: no document changes',
  },
  widelyMarkup: {
    file: join('shared', 'Label.tsx'),
    from: '<b>{user.name}</b>',
    to: '<b className="label">{user.name}</b>',
    what: 'a component every feature renders changes its markup: no document changes',
  },
  widely: {
    file: join('shared', 'Label.tsx'),
    from: '{user.name}',
    to: '{user.name}{user.avatar({ size: 16 })}',
    what: 'a component every feature renders: every page query changes',
  },
  global: {
    file: 'jsx.d.ts',
    from: '',
    to: '\n// edited\n',
    what: 'a global declaration file: every module may change',
  },
} satisfies Record<string, Edit>;

export function applyEdit(root: string, edit: Edit): () => void {
  const path = join(root, 'src', edit.file);
  const original = readFileSync(path, 'utf8');
  if (edit.from && !original.includes(edit.from)) throw new Error(`${edit.file} does not contain ${edit.from}`);
  writeFileSync(path, edit.from ? original.replace(edit.from, edit.to) : original + edit.to);
  return () => writeFileSync(path, original);
}

/** Count round trips by default. Expand batches to check how often the compiler asks the same question. */
export function countRequests(compiler: Compiler, { expandBatches = false } = {}): Map<string, number> {
  const counts = new Map<string, number>();
  const count = (method: string) => counts.set(method, (counts.get(method) ?? 0) + 1);
  const transport = (
    compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }
  ).api?.client?.transport;
  if (!transport) return counts;
  for (const name of ['requestSync', 'requestBinarySync']) {
    const send = transport[name]!.bind(transport);
    transport[name] = (method: unknown, payload: unknown) => {
      if (expandBatches && method === 'batchRequests') {
        const batch = JSON.parse(String(payload)) as { requests: { method: string }[] };
        for (const request of batch.requests) count(request.method);
      } else count(String(method));
      return send(method, payload);
    };
  }
  return counts;
}

/** CPU seconds the checker process has used so far (`ps`), undefined when it cannot be read. */
export function checkerCpu(compiler: Compiler): number | undefined {
  const pid = (compiler as unknown as { api: { client: { transport: { child?: { pid?: number } } } } }).api?.client
    ?.transport?.child?.pid;
  if (!pid) return undefined;
  try {
    const [minutes, seconds] = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .split(':');
    return Number(minutes) * 60 + Number(seconds);
  } catch {
    return undefined;
  }
}

export interface EditCost {
  /** Checker requests, from the change to the last module compiled again. */
  readonly requests: number;
  /** CPU seconds of this process and of the checker. */
  readonly cpu: number;
  readonly checkerCpu: number | undefined;
  /** The modules the session reported (from `src`), the edited one aside. */
  readonly affected: readonly string[];
}

/**
 * An edit as a dev server that loaded the whole app sees it: the session is told, and the
 * edited module and those it reports are compiled again. Restore the original app
 * unless the caller is about to discard the session and its files.
 */
export function measureEdit(
  session: BuildSession,
  root: string,
  edit: Edit,
  counts: Map<string, number>,
  { restore = true } = {},
): EditCost {
  const compiler = session.compiler!;
  const path = join(root, 'src', edit.file);
  const sources = new Set(compiler.sourceFiles());
  const undo = applyEdit(root, edit);
  counts.clear();
  const cpuBefore = process.cpuUsage();
  const checkerBefore = checkerCpu(compiler);
  const affected = session.changed([{ file: path, event: 'update' }]);
  for (const file of [path, ...affected]) if (sources.has(file)) session.transform(file, readFileSync(file, 'utf8'));
  const used = process.cpuUsage(cpuBefore);
  const checkerAfter = checkerCpu(compiler);
  const requests = [...counts.values()].reduce((sum, count) => sum + count, 0);
  if (restore) {
    undo();
    for (const file of [path, ...session.changed([{ file: path, event: 'update' }])])
      if (sources.has(file)) session.transform(file, readFileSync(file, 'utf8'));
  }
  return {
    requests,
    cpu: (used.user + used.system) / 1e6,
    checkerCpu: checkerBefore === undefined || checkerAfter === undefined ? undefined : checkerAfter - checkerBefore,
    affected: affected.map((file) => file.slice(join(root, 'src').length + 1)).sort(),
  };
}
