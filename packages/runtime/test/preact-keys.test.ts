/**
 * Sites with keys of their own (`KeyPlan` in the compiler's link.ts) in a Preact project
 * with `signals: true`: one author's avatar at two sizes in one query, by two sites of one
 * component and by two components, from `startQuery()` under a Provider and from a live
 * query (`api.live()`) a component reads; compiled on both backends as a development build
 * (the guard and the argument check on) and as a production build.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../../compiler/src/index.ts';
import { cleanUp, project, type Project } from './live-build.ts';
import { until } from './scenarios.ts';

const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}

const { h, render } = await import('preact');
const { Suspense } = await import('preact/compat');
const { act } = await import('preact/test-utils');
const { Provider } = await import('../src/preact.ts');

const FILES: Record<string, string> = {
  'queries.ts': `import { signal } from '@preact/signals';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const api = connect(client);
export const todoQuery = defineQuery((query, id: string) => query.todo({ id }));
export const selected = signal('3');
export const current = api.live(todoQuery, selected);
`,
  'faces.tsx': `import { startQuery, type User } from './graphql';
import { current } from './queries';

export function Face({ user, size }: { user: User; size: number }) {
  return <i>{size}:{user.avatar({ size })}</i>;
}
function Badge({ user, size }: { user: User; size: number }) {
  return <b>{size}:{user.avatar({ size })}</b>;
}
/** The same component twice on one author, two sizes. */
export function Header() {
  const todo = startQuery().todo({ id: '1' });
  return todo?.author ? <p><Face user={todo.author} size={96} /><Face user={todo.author} size={24} /></p> : null;
}
/** Two components on one author, two sizes. */
export function Mixed() {
  const todo = startQuery().todo({ id: '2' });
  return todo?.author ? <p><Face user={todo.author} size={24} /><Badge user={todo.author} size={48} /></p> : null;
}
/** A live query's data, read by a component: two sizes again. */
export function Live() {
  const todo = current.data.value;
  return todo?.author ? <p><Face user={todo.author} size={10} /><Badge user={todo.author} size={20} /></p> : <p>Loading</p>;
}
`,
  // What a project's types say of the component: only the props it is written with.
  'typed.ts': `import type { ComponentProps } from 'preact';
import type { User } from './graphql';
import { Face } from './faces';

type Props = ComponentProps<typeof Face>;
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const exact: Same<keyof Props, 'user' | 'size'> = true;
export const props = (user: User) => ({ user, size: 3 }) satisfies Props;
`,
  // A test renders the component alone, without a site's keys.
  'faces.test.tsx': `import { renderToString } from 'preact-render-to-string';
import { mock } from '@tactiql/runtime/testing';
import type { User } from './graphql';
import { Face } from './faces';

export function run(): string {
  return renderToString(<Face user={mock<User>({ avatar: ({ size }) => \`own-\${size}\` })} size={5} />);
}
export function plain(): string {
  return renderToString(<Face user={mock<User>({ avatar: 'pic' })} size={5} />);
}
`,
};

/** The avatars shown, in order (`size:value`). */
const faces = (root: Element) => [...root.querySelectorAll('i, b')].map((element) => element.textContent ?? '');

afterAll(() => cleanUp());

describe.each<BackendName>(['typescript', 'tsrs'])(
  'sites with keys of their own in Preact with signals (%s)',
  (backend) => {
    let compiled: Project;
    beforeAll(async () => {
      compiled = await project('keys', backend, FILES);
    }, compileLimit(10));
    afterAll(() => compiled?.close());

    it('compiles without a diagnostic, the later sites under keys of their own', () => {
      expect(compiled.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
      const code = compiled.compiler.transform(`${compiled.root}/src/faces.tsx`, undefined, { verify: false })!.code!;
      expect(code.match(/\$tactiql=\{\{"avatar_8958ccf1":"avatar_[0-9a-f]{8}"\}\}/g)).toHaveLength(3);
    });

    // The types are the sources' and the generated schema module's, the same on either backend: checked once.
    it.runIf(backend === 'typescript')('leaves $tactiql out of the types: props, satisfies, declarations', () => {
      const dist = join(import.meta.dirname, '..', 'dist');
      writeFileSync(
        join(compiled.root, 'tsconfig.check.json'),
        JSON.stringify({
          extends: './tsconfig.json',
          compilerOptions: {
            paths: { '@tactiql/runtime': [join(dist, 'index.d.ts')], '@tactiql/runtime/*': [join(dist, '*.d.ts')] },
          },
        }),
      );
      const tsc = join(import.meta.dirname, '..', '..', '..', 'node_modules', '.bin', 'tsc');
      const checked = spawnSync(tsc, ['--noEmit', '-p', join(compiled.root, 'tsconfig.check.json')], {
        encoding: 'utf8',
      });
      expect(checked.stdout + checked.stderr).toBe('');
      expect(checked.status).toBe(0);
      const declarations = join(compiled.root, 'declarations');
      const emitted = spawnSync(
        tsc,
        [
          '-p',
          join(compiled.root, 'tsconfig.check.json'),
          '--noEmit',
          'false',
          '--declaration',
          '--emitDeclarationOnly',
          '--rootDir',
          join(compiled.root, 'src'),
          '--outDir',
          declarations,
        ],
        { encoding: 'utf8' },
      );
      expect(emitted.stdout + emitted.stderr).toBe('');
      const faces = readFileSync(join(declarations, 'faces.d.ts'), 'utf8');
      expect(faces).toContain('export declare function Face({ user, size }: {');
      expect(faces).not.toContain('tactiql');
    });

    it('a test renders the component alone, the dev check on', async () => {
      // A field function gets the arguments from the development check, which a production build leaves out.
      const development = await compiled
        .build({ verify: true })
        .load<{ run(): string; plain(): string }>('faces.test.tsx');
      expect(development.run()).toBe('<i>5:own-5</i>');
      expect(development.plain()).toBe('<i>5:pic</i>');
      const production = await compiled.build({ verify: false }).load<{ plain(): string }>('faces.test.tsx');
      expect(production.plain()).toBe('<i>5:pic</i>');
    });

    describe.each([
      ['development', true],
      ['production', false],
    ] as const)('as a %s build', (_mode, verify) => {
      it('shows each size a site asks for, from startQuery() and from a live query', async () => {
        const build = compiled.build({ verify });
        const module = await build.load<Record<string, unknown>>('faces.tsx');
        const { client } = await build.load<{ client: unknown }>('client.ts');
        const root = window.document.createElement('div') as unknown as Element;
        const tree = h(
          Provider as never,
          { value: client },
          h(
            Suspense,
            { fallback: h('p', null, 'loading') },
            h(
              'div',
              null,
              h(module.Header as never, null),
              h(module.Mixed as never, null),
              h(module.Live as never, null),
            ),
          ),
        );
        await act(() => render(tree, root as never));
        await until(
          () =>
            expect(faces(root)).toEqual([
              '96:avatar-96',
              '24:avatar-24',
              '24:avatar-24',
              '48:avatar-48',
              '10:avatar-10',
              '20:avatar-20',
            ]),
          10_000,
        );
        // The live query follows its argument: the new todo's author, both sizes.
        const queries = await build.load<{ selected: { value: string } }>('queries.ts');
        await act(() => void (queries.selected.value = '1'));
        await until(() => expect(faces(root).slice(4)).toEqual(['10:avatar-10', '20:avatar-20']), 10_000);
        await act(() => render(null, root as never));
      });
    });
  },
);
