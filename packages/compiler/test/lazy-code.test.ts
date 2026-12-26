/**
 * The code of a lazy component loads with the query it reads (link/lazy-code.ts): the query's module starts the import of
 * each component made with `lazy()` or `dynamic()` that renders for certain once the data is there, and of no other: code that
 * may not be needed is asked for when it renders, as before. A `lazy()` of React is given an import beside the query; any other
 * call (`dynamic()` of Next.js, whose import a bundler gives a chunk of its own) has its own loader run.
 */
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { BuildSession, type BackendName } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '.scratch', `lazy-code-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SDL = `
directive @defer(label: String, if: Boolean! = true) on FRAGMENT_SPREAD | INLINE_FRAGMENT
interface Node { id: ID! }
type User implements Node { id: ID! name: String! }
type Todo implements Node { id: ID! text: String! done: Boolean! author: User }
type Query { todo(id: ID!): Todo todos: [Todo!]! node(id: ID!): Node }
`;

/** `const { todo } = startQuery()` and what a component returns. */
const page = (name: string, body: string, props = '') => `
export function ${name}({ id${props ? `, ${props.split(':')[0]}` : ''} }: { id: string${props ? `; ${props}` : ''} }) {
  const todo = startQuery().todo({ id });
  ${body}
}`;

const PAGES = `
import { Component, lazy, memo, Suspense, createContext, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { defineQuery, startQuery, Later, QueryBoundary, type Todo } from './graphql';
import { Card, Closed } from './parts/Card';
import { Panel, Shown } from './parts/Panel';

const Rare = lazy(() => import('./parts/Rare'));
const Picked = memo(lazy(() => import('./parts/Rare').then((m) => ({ default: m.Named }))));
const Browser = memo(dynamic(() => import('./parts/Rare'), { ssr: false }));
const load = async () => (await import('./parts/Rare')).Named;
const Held2 = dynamic({ loader: load });
const Theme = createContext('light');
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}
${page('Exit', 'if (!todo) return <p>none</p>;\n  return <main><h1>{todo.text}</h1><Rare todo={todo} /></main>;')}
${page('Wrapped', 'if (!todo) return null;\n  return <><Theme.Provider value="dark"><Boundary><Suspense fallback="..."><Picked todo={todo} /></Suspense></Boundary></Theme.Provider></>;')}
${page('InLater', 'if (!todo) return null;\n  return <div>{todo.done}<Later pending="..."><Rare todo={todo} /></Later></div>;')}
${page('Prop', 'if (!todo) return null;\n  return <div>{todo.done}{open && <Rare todo={todo} />}</div>;', 'open: boolean')}
${page('ThroughPanel', 'if (!todo) return null;\n  return <Panel todo={todo} />;')}
${page('InDialog', 'if (!todo) return null;\n  return <Card><Rare todo={todo} /></Card>;')}
${page('Data', 'if (!todo) return null;\n  return <div>{todo.done && <Rare todo={todo} />}</div>;')}
${page('Present', 'return <div>{todo && <Rare todo={todo} />}</div>;')}
${page('State', 'const [open, setOpen] = useState(false);\n  if (!todo) return null;\n  return <div onClick={() => setOpen(true)}>{open && <Rare todo={todo} />}</div>;')}
${page('ExitOnData', 'if (!todo || todo.done) return null;\n  return <Rare todo={todo} />;')}
${page('Held', 'if (!todo) return null;\n  const rare = <Rare todo={todo} />;\n  return <div>{todo.done ? rare : null}</div>;')}
${page('AsProp', 'if (!todo) return null;\n  return <Closed footer={<Rare todo={todo} />} />;')}
${page('Dynamic', 'if (!todo) return null;\n  return <div><Browser todo={todo} />{open && <Held2 todo={todo} />}</div>;', 'open: boolean')}
${page('DynamicElsewhere', 'if (!todo) return null;\n  return <Shown todo={todo} />;')}
${page('Prop2', 'if (!todo) return null;\n  return <div>{open && todo.done && <Rare todo={todo} />}</div>;', 'open: boolean')}
const single = defineQuery((query, { id }: { id: string }) => query.todo({ id }));
export function ReadsSingle({ id }: { id: string }) {
  const todo = startQuery(single, { id });
  if (!todo) return null;
  return todo.done ? <p>done</p> : <Rare todo={todo} />;
}
const useOne = (id: string) => startQuery().todo({ id });
export function ReadsHook({ id }: { id: string }) {
  const todo = useOne(id);
  if (!todo) return null;
  return <QueryBoundary pending="..." fallback={() => null}><Rare todo={todo} /></QueryBoundary>;
}
const useTwo = (id: string) => startQuery().todo({ id });
export function First({ id }: { id: string }) {
  const todo = useTwo(id);
  return todo ? <p>{todo.text}</p> : null;
}
export function Second({ id }: { id: string }) {
  const todo = useTwo(id);
  if (!todo) return null;
  return <Rare todo={todo} />;
}
export function InList() {
  return <ul>{startQuery().todos().map((todo) => <Rare key={todo.id} todo={todo} />)}</ul>;
}
export function Narrowed({ id }: { id: string }) {
  const node = startQuery().node({ id });
  return node?.__typename === 'Todo' ? <Rare todo={node} /> : null;
}
`;

const files = (panel: string): Record<string, string> => ({
  'pages.tsx': PAGES,
  'parts/Rare.tsx': `import type { Todo } from '../graphql';
export default function Rare({ todo }: { todo: Todo }) { return <i>{todo.text}</i>; }
export function Named({ todo }: { todo: Todo }) { return <b>{todo.text}</b>; }`,
  'parts/Card.tsx': `import type { ReactNode } from 'react';
export function Card({ children }: { children: ReactNode }) { return Math.random() > 2 ? <div>{children}</div> : null; }
export function Closed(props: { footer: ReactNode }) { return null; }`,
  '../node_modules/next/package.json': '{ "name": "next", "types": "index.d.ts" }',
  '../node_modules/next/dynamic.d.ts': `import type { ComponentType } from 'react';
export default function dynamic<P>(loader: (() => Promise<ComponentType<P> | { default: ComponentType<P> }>) | { loader: () => Promise<ComponentType<P>> }, options?: { ssr?: boolean }): ComponentType<P>;`,
  'parts/Panel.tsx': `import { lazy } from 'react';
import dynamic from 'next/dynamic';
import type { Todo } from '../graphql';
const Deep = lazy(() => import('./Rare'));
const Next = dynamic(() => import('./Rare'));
export function Shown({ todo }: { todo: Todo }) { return <Next todo={todo} />; }
export function Panel({ todo }: { todo: Todo }) { return <section>{todo.text}{todo.done}${panel}</section>; }`,
});

/** What the module starts with each query: `parts/Rare` always, or with the variables it needs. */
function loadsIn(code: string): Record<string, string> {
  const install = /import \{ installLazyCode as (\$\w+) \} from "@tactiql\/runtime\/lazy-code";/.exec(code)?.[1];
  if (!install) return {};
  return Object.fromEntries(
    code
      .split(`${install}($tactiql_`)
      .slice(1)
      .map((call) => {
        const [, name, codes] = /^pages_(\w+?)(?:Query)?, (\[.*?\])\);/.exec(call)!;
        return [name!, codes!];
      }),
  );
}

describe.each<BackendName>(['typescript', 'tsrs'])('the code of lazy components on %s', (backend) => {
  it(
    'loads with the query where the component renders for certain, and follows an edit of the module that renders it',
    async () => {
      const root = join(scratch, backend);
      let tick = Date.now() / 1000 + 10;
      const write = (all: Record<string, string>) => {
        for (const [file, text] of Object.entries(all)) {
          const path = join(root, 'src', file);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, text);
          utimesSync(path, tick, tick++);
        }
      };
      const written = files('<Deep todo={todo} />');
      write(written);
      writeFileSync(join(root, 'package.json'), '{ "name": "lazy-code" }');
      writeFileSync(join(root, 'schema.graphql'), SDL);
      writeFileSync(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'es2023',
            lib: ['es2023', 'dom'],
            module: 'esnext',
            moduleResolution: 'bundler',
            jsx: 'react-jsx',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: [],
            paths: {
              '@tactiql/runtime/*': [join(here, '../../runtime/dist/*.d.ts')],
              '@tactiql/runtime': [join(here, '../../runtime/dist/index.d.ts')],
            },
          },
          include: ['src'],
        }),
      );
      const session = new BuildSession({ config: { schema: 'schema.graphql', backend } });
      await session.start(root, { serve: false, production: true });
      try {
        const loads = () => {
          const result = session.transform(join(root, 'src/pages.tsx'), PAGES)!;
          expect(result.errors).toEqual([]);
          return loadsIn(result.code!);
        };
        const always = '[[() => import("./parts/Rare")]]';
        const certain = {
          Exit: always,
          Wrapped: always,
          InLater: always,
          Prop: '[[() => import("./parts/Rare"), ["open"]]]',
          ThroughPanel: always,
          useOne: always,
          Dynamic: '[[() => $tactiqlLoader?.()], [() => $tactiqlLoader1?.(), ["open"]]]',
        };
        expect(loads()).toEqual(certain);
        const { code } = session.transform(join(root, 'src/pages.tsx'), PAGES)!;
        expect(code).toContain('let $tactiqlLoader, $tactiqlLoader1;');
        expect(code).toContain(
          "const Browser = memo(dynamic($tactiqlLoader = () => import('./parts/Rare'), { ssr: false }));",
        );
        expect(code).toContain("const load = $tactiqlLoader1 = async () => (await import('./parts/Rare')).Named;");

        // The document stays the same: only whether the component renders changes, in another module.
        write({ 'parts/Panel.tsx': files('{todo.done && <Deep todo={todo} />}')['parts/Panel.tsx']! });
        expect(session.rebuild()).toContain(join(root, 'src/pages.tsx'));
        const { ThroughPanel: _, ...others } = certain;
        expect(loads()).toEqual(others);
      } finally {
        session.close();
      }
    },
    compileLimit(6),
  );
});
