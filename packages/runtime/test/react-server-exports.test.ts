/**
 * A server component imports the generated module too, and gets `@tactiql/runtime/react`'s
 * `react-server` entry: it must export every name the generated module imports from the
 * runtime, or the server's build fails ("Export … doesn't exist in target module"). The
 * Next example's generated module, a React app with server components, says which names.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as server from '../src/react-server.ts';

const generated = readFileSync(new URL('../../../examples/next/src/graphql.ts', import.meta.url), 'utf8');

it('exports every name the generated module imports from @tactiql/runtime/react, isRefreshing too, which says it runs in a client component', () => {
  // Values only (`import { … }`, `export { … }`): an `import type` is gone once compiled.
  const names = [...generated.matchAll(/^(?:import|export) \{([^}]*)\} from "@tactiql\/runtime\/react"/gm)].flatMap(
    (match) =>
      match[1]!
        .split(',')
        .map((entry) => entry.trim().split(' as ')[0]!.trim())
        .filter(Boolean),
  );
  expect(names).toEqual(
    expect.arrayContaining(['startQuery', 'isStale', 'isRefreshing', 'QueryBoundary', 'temporaryId']),
  );
  expect(names.filter((name) => !(name in server))).toEqual([]);
  expect(() => (server as unknown as { isRefreshing(target: object): boolean }).isRefreshing({})).toThrow(
    /runs in a client component/,
  );
});
