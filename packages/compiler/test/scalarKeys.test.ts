/** What a development build tells the runtime's guard of custom scalars: the keys whose values are no schema data. */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { TransformOptions } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
scalar JSON
type Query { search: Results! events: [Event!]! }
type Results { ids: [ID!]! highlights: JSON parts: [JSON!] info: Info! }
type Info { data: JSON label: String! }
type Event { id: ID! data: Info! }
`;

const APP = `import { startQuery } from './graphql';
export function App() {
  const { ids, highlights, parts, info } = startQuery().search;
  const byId = highlights as Record<string, { score: number }> | null;
  return <p>{ids.map((id) => byId?.[id]?.score ?? 'none')}{String(parts?.[0])}{String(info.data)}</p>;
}
export function Events() {
  const { events, search } = startQuery();
  return <p>{events.map((event) => event.data.label)}{String(search.info.data)}</p>;
}
export function Plain() { return <p>{startQuery().search.info.label}</p>; }
`;

// On one backend: the keys come from the schema and the document that is sent.
describe('custom scalars in a development build', () => {
  it(
    'are named by their response keys, and no build for production names them',
    async () => {
      await checkProject(SDL, { 'App.tsx': APP }, 'typescript', (compiler, result) => {
        expect(result.diagnostics).toEqual([]);
        const file = compiler.sourceFiles().find((path) => path.endsWith('App.tsx'))!;
        const scalars = (options: TransformOptions) =>
          [...compiler.transform(file, undefined, options)!.code!.matchAll(/"?scalars"?: ?(\{[^}]*\})/g)].map((match) =>
            JSON.parse(match[1]!),
          );
        const told = [
          { data: true, highlights: true, parts: true },
          // (A key of objects too, at another place of the operation.)
          { data: false },
        ];
        expect(scalars({ verify: true })).toEqual(told);
        // A build that is not for production has the guard, also without the check of arguments.
        expect(scalars({ guard: true })).toEqual(told);
        expect(scalars({})).toEqual([]);
      });
    },
    compileLimit(6),
  );
});
