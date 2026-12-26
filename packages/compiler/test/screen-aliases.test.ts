/** `print --fixture` of a screen whose hooks and components are called by another name than the one they are declared with. */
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
  'screens.tsx': `import { useList as useItems, useSame, useSelf, kept } from './hooks';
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
`,
};

it.each<BackendName>(['typescript', 'tsrs'])(
  'finds what each screen starts through aliases, namespaces and objects (%s)',
  async (backend) => {
    const roots: Record<string, string[]> = {};
    await checkProject(SDL, MODULES, backend, (compiler) => {
      for (const name of ['Mixed', 'Namespace', 'Local', 'Renamed', 'Kept', 'Tag', 'RenamedTag', 'Self']) {
        const code = screenFixtureOf(compiler, name)?.code ?? '';
        roots[name] = ['viewer', 'todos'].filter((field) => new RegExp(`\\b${field}\\b`).test(code));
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
    });
  },
  compileLimit(3),
);
