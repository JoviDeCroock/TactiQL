/**
 * Compiler benchmark: generates an app of `--features` features (five modules each: a
 * page with a query and a mutation, a list item and an author component with
 * fragments, a module of hooks, and plain utility code that never touches the
 * schema) and measures a cold `check()` and an edit-and-recompile cycle, of the compiler
 * and of a build session (what the bundler plugins run: after an edit, the modules whose
 * output changes are found and compiled again).
 *
 *   node packages/compiler/bench/compile.ts [--features 100] [--runs 3] [--backend typescript|tsrs] [--json]
 *
 * Besides time, it counts the requests sent to the checker process. Each is a
 * synchronous round trip, so the count is the number to watch: it does not depend on
 * how busy the machine is.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { BuildSession, Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '100' },
    runs: { type: 'string', default: '3' },
    backend: { type: 'string', default: 'typescript' },
    json: { type: 'boolean', default: false },
  },
});
const features = Number(values.features);
const runs = Number(values.runs);
const backend = values.backend as BackendName;

const fixture = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures', 'app');

function generate(root: string): void {
  mkdirSync(join(root, 'src'), { recursive: true });
  copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
  copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
  for (const name of ['react.d.ts', 'jsx.d.ts', 'runtime.d.ts']) copyFileSync(join(fixture, 'src', name), join(root, 'src', name));
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, 'src', path)), { recursive: true });
    writeFileSync(join(root, 'src', path), text);
  };
  for (let i = 0; i < features; i++) {
    write(`f${i}/Author${i}.tsx`, `import type { User } from '../graphql';
export function Author${i}({ user, large }: { user: User; large?: boolean }) {
  return <span title={user.id}>{user.name}{large && user.avatar({ size: 64 })}</span>;
}
`);
    write(`f${i}/Item${i}.tsx`, `import type { Todo } from '../graphql';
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
`);
    write(`f${i}/use${i}.ts`, `import { startQuery } from '../graphql';
export function useTodo${i}(id: string) {
  const query = startQuery();
  return query.todo({ id });
}
export function useViewer${i}() {
  return startQuery().viewer;
}
`);
    write(`f${i}/Page${i}.tsx`, `import { startQuery, startMutation } from '../graphql';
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
`);
    const helpers = Array.from({ length: 20 }, (_, k) => `export function helper${i}_${k}(values: readonly number[], factor = ${k}): number[] {
  const out: number[] = [];
  for (const value of values) out.push(value * factor + ${k});
  return out.filter((v) => v % 2 === 0).map((v) => Math.round(v / 3));
}`);
    write(`f${i}/util${i}.ts`, `export const format${i} = (text: string) => text.trim().slice(0, 80);
export const clamp${i} = (n: number) => Math.max(1, Math.min(100, n));
${helpers.join('\n')}
`);
  }
}

/** Counts checker requests by method, through the transport every request goes through. */
function countRequests(compiler: Compiler): Map<string, number> {
  const counts = new Map<string, number>();
  const transport = (compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }).api?.client?.transport;
  if (!transport) return counts;
  for (const name of ['requestSync', 'requestBinarySync']) {
    const send = transport[name]!.bind(transport);
    transport[name] = (method: unknown, payload: unknown) => {
      counts.set(String(method), (counts.get(String(method)) ?? 0) + 1);
      return send(method, payload);
    };
  }
  return counts;
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-bench-')));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
try {
  generate(root);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend });
  const cold: number[] = [];
  const edit: number[] = [];
  let requests = new Map<string, number>();
  let operations = 0;
  for (let run = 0; run < runs; run++) {
    const compiler = await Compiler.create(config);
    try {
      const counts = countRequests(compiler);
      let start = performance.now();
      const result = compiler.check();
      cold.push(performance.now() - start);
      operations = result.operations.length;
      if (result.diagnostics.length) throw new Error(`the generated app has diagnostics: ${result.diagnostics[0]!.message}`);
      requests = new Map(counts);

      // An edit of a leaf component, as a dev server sees it: the module and the page
      // that spreads its fragment are compiled again.
      const item = join(root, 'src', 'f0', 'Item0.tsx');
      const original = readFileSync(item, 'utf8');
      writeFileSync(item, original.replace('{format0(text)}', '{format0(text)} {todo.id}'));
      start = performance.now();
      compiler.update({ changed: [item] });
      compiler.transform(item);
      compiler.transform(join(root, 'src', 'f0', 'Page0.tsx'));
      edit.push(performance.now() - start);
      writeFileSync(item, original);
    } finally {
      compiler.close();
    }
  }

  // The same edits through a build session that handed out every module, as a dev server
  // that loaded the whole app: `changed` finds the modules whose output changes, and the
  // edited module and those are compiled again. A leaf component that reads one more
  // field already fetched for identity, a new field shared by every mutation, a utility
  // module the feature imports (no document changes), and a global
  // declaration file every module sees.
  const sessionEdits: Record<string, { file: string; from: string; to: string; ms: number[]; requests: number; recompiled: number }> = {
    component: { file: join('f0', 'Item0.tsx'), from: '{format0(text)}', to: '{format0(text)} {todo.id}', ms: [], requests: 0, recompiled: 0 },
    sharedField: { file: join('f0', 'Item0.tsx'), from: '{format0(text)}', to: "{format0(text)} {todo.tags.join(',')}", ms: [], requests: 0, recompiled: 0 },
    utility: { file: join('f0', 'util0.ts'), from: 'slice(0, 80)', to: 'slice(0, 81)', ms: [], requests: 0, recompiled: 0 },
    global: { file: 'jsx.d.ts', from: '', to: '\n// edited\n', ms: [], requests: 0, recompiled: 0 },
  };
  for (let run = 0; run < runs; run++) {
    const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend } });
    await session.start(root, { serve: true, production: false });
    try {
      const sources = session.compiler!.sourceFiles();
      for (const file of sources) session.transform(file, readFileSync(file, 'utf8'));
      const counts = countRequests(session.compiler!);
      for (const edit of Object.values(sessionEdits)) {
        const path = join(root, 'src', edit.file);
        const original = readFileSync(path, 'utf8');
        writeFileSync(path, edit.from ? original.replace(edit.from, edit.to) : original + edit.to);
        counts.clear();
        const start = performance.now();
        const affected = session.changed([{ file: path, event: 'update' }]);
        for (const file of [path, ...affected]) if (sources.includes(file)) session.transform(file, readFileSync(file, 'utf8'));
        edit.ms.push(performance.now() - start);
        edit.requests = [...counts.values()].reduce((sum, count) => sum + count, 0);
        edit.recompiled = affected.length;
        writeFileSync(path, original);
        for (const file of [path, ...session.changed([{ file: path, event: 'update' }])]) {
          if (sources.includes(file)) session.transform(file, readFileSync(file, 'utf8'));
        }
      }
    } finally {
      session.close();
    }
  }

  const total = [...requests.values()].reduce((sum, count) => sum + count, 0);
  const report = {
    backend,
    modules: features * 5,
    operations,
    coldCheckMs: { min: Math.round(Math.min(...cold)), median: Math.round(median(cold)) },
    editMs: { min: Math.round(Math.min(...edit)), median: Math.round(median(edit)) },
    sessionEditMs: Object.fromEntries(Object.entries(sessionEdits).map(([name, { ms, requests, recompiled }]) =>
      [name, { min: Math.round(Math.min(...ms)), median: Math.round(median(ms)), requests, affected: recompiled }])),
    checkerRequests: total,
    requestsByMethod: Object.fromEntries([...requests].sort((a, b) => b[1] - a[1])),
  };
  if (values.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    console.log(`${report.modules} modules, ${operations} operations, ${backend}, ${runs} run(s)`);
    console.log(`cold check   min ${report.coldCheckMs.min}ms  median ${report.coldCheckMs.median}ms`);
    console.log(`edit cycle   min ${report.editMs.min}ms  median ${report.editMs.median}ms`);
    for (const [name, { min, median, requests, affected }] of Object.entries(report.sessionEditMs)) {
      console.log(`session edit of a ${name.padEnd(9)} min ${min}ms  median ${median}ms  (${requests} checker requests, ${affected} other module(s) reported)`);
    }
    console.log(`checker requests in a cold check: ${total} (${(total / report.modules).toFixed(1)} per module)`);
    for (const [method, count] of [...requests].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${method.padEnd(32)} ${count}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
