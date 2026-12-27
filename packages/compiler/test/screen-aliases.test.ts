/** `print --fixture` of a screen whose hooks and components are called by another name than the one they are declared with. */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { screenFixtureOf, type BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todos(limit: Int!): [Todo!]! viewer: User }
type Todo { id: ID! text: String! }
type User { id: ID! name: String! }
`;

const MODULES = {
  'hooks.ts': `import { startQuery } from './graphql';
export const useProfile = () => startQuery().viewer;
export function useList(limit: number) { return startQuery().todos({ limit }); }
export const useSame = useProfile;
export const kept = { useProfile, useMine: useList };
// @ts-expect-error
export const useSelf: any = useSelf;
`,
  'Parts.tsx': `import { startQuery } from './graphql';
export function Name() { return <b>{startQuery().viewer?.name}</b>; }
export const Title = Name;
`,
  'screens.tsx': `import type * as React from 'react';
import { useList as useItems, useSame, useSelf, kept } from './hooks';
import * as hooks from './hooks';
import * as Parts from './Parts';
import { Title as Heading } from './Parts';
export function Mixed() { return [useSame()?.name, hooks.useList(3)[0]?.text]; }
export function Namespace() { return hooks.useProfile()?.name; }
export function Local() { const useData = hooks.useSame; return useData()?.name; }
export function Renamed() { return useItems(2).map((todo) => todo.text); }
export function Kept() { return [kept.useProfile()?.name, kept.useMine(1).map((todo) => todo.text)]; }
export function Tag() { return <Parts.Title />; }
export function RenamedTag() { return <Heading />; }
export function Self() { return useSelf(); }
function Shell({ use }: { use: () => { name: string } | null | undefined }) { return <i>{use()?.name}</i>; }
function Own({ use = hooks.useProfile }: { use?: typeof hooks.useProfile }) { return <i>{use()?.name}</i>; }
function Group({ of }: { of: { use: typeof hooks.useProfile } }) { return <Shell use={of.use} />; }
export function Handed() { return <Shell use={hooks.useProfile} />; }
export function HandedAlias() { return <Shell use={useSame} />; }
export function HandedEither({ me }: { me: boolean }) { return <Shell use={me ? useSame : () => null} />; }
export function HandedIn() { return <Group of={{ use: useSame }} />; }
export function HandedSpread() { return <Shell {...{ use: useSame }} />; }
export function HandedComponent() { return <Frame of={Parts.Name} />; }
function Frame({ of: Of }: { of: React.ComponentType }) { return <Of />; }
export function Default() { return <Own />; }
`,
};

it.each<BackendName>(['typescript', 'tsrs'])(
  'finds what each screen starts through aliases, namespaces and objects (%s)',
  async (backend) => {
    const roots: Record<string, string[]> = {};
    await checkProject(SDL, MODULES, backend, (compiler) => {
      for (const [, name] of MODULES['screens.tsx'].matchAll(/^export function (\w+)/gm)) {
        const code = screenFixtureOf(compiler, name!)?.code ?? '';
        roots[name!] = ['viewer', 'todos'].filter((field) => new RegExp(`\\b${field}\\b`).test(code));
      }
    });
    expect(roots).toEqual({
      Mixed: ['viewer', 'todos'],
      Namespace: ['viewer'],
      Local: ['viewer'],
      Renamed: ['todos'],
      Kept: ['viewer', 'todos'],
      Tag: ['viewer'],
      RenamedTag: ['viewer'],
      Self: [],
      Handed: ['viewer'],
      HandedAlias: ['viewer'],
      HandedEither: ['viewer'],
      HandedIn: ['viewer'],
      HandedSpread: ['viewer'],
      HandedComponent: ['viewer'],
      Default: ['viewer'],
    });
  },
  compileLimit(3),
);

it(
  'finds the client a module connects to through an import that ends in .js and through a path alias',
  async () => {
    const screen = (from: string, name: string) => `import { connect, defineQuery } from './graphql';
import { client } from '${from}';
const connected = connect(client);
const Viewer = defineQuery((query) => query.viewer);
export async function ${name}() { return (await connected.fetch(Viewer))?.name; }
`;
    const tsconfig = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'app', 'tsconfig.json'), 'utf8'));
    tsconfig.compilerOptions.paths = { '@/*': ['./src/*'] };
    const found: Record<string, unknown> = {};
    await checkProject(
      SDL,
      {
        '../tsconfig.json': JSON.stringify(tsconfig),
        'client.ts': `import type { Client } from './graphql';
declare function signal<T>(value: T): { value: T };
declare const made: Client;
export const client = signal(made);
`,
        'plain.ts': screen('./client', 'Plain'),
        'js.ts': screen('./client.js', 'Js'),
        'alias.ts': screen('@/client', 'Alias'),
      },
      'typescript',
      (compiler) => {
        for (const name of ['Plain', 'Js', 'Alias'])
          found[name] = screenFixtureOf(compiler, name)?.clients?.map(
            (each) => `${basename(each.declaredIn)} ${each.holds}`,
          );
      },
    );
    expect(found).toEqual({ Plain: ['client.ts signal'], Js: ['client.ts signal'], Alias: ['client.ts signal'] });
  },
  compileLimit(2),
);
