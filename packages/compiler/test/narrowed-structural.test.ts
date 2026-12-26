/**
 * A member of a union, narrowed by its `__typename` and handed to a place typed by some of its fields. The fields were
 * asked for on every type the union can be, so each run in a feed brought the logs only a backfill shows.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { feed: [Entry!]! latest: Entry }
union Entry = Run | Backfill
type Run { id: ID! assets(limit: Int): [String!]! logs: String! }
type Backfill { id: ID! assets: [String!]! logs: String! }
`;

const ROW = `import type { Backfill } from './graphql';
type Shape = { id: string; assets: readonly string[]; logs: string };
export const Row = ({ backfill }: { backfill: Shape }) => <i>{backfill.assets.length} {backfill.logs}</i>;
export const Picked = ({ backfill }: { backfill: Pick<Backfill, 'id' | 'assets' | 'logs'> }) => <i>{backfill.assets.length} {backfill.logs}</i>;
export const Rows = ({ backfills }: { backfills: readonly Shape[] }) => <>{backfills.map((each) => <Row key={each.id} backfill={each} />)}</>;
export const show = (backfill: Shape | null) => backfill && backfill.assets.length + backfill.logs;
export const Log = ({ entry }: { entry: { id: string; logs: string } }) => <i>{entry.logs}</i>;
`;

const SCREENS: Record<string, string> = {
  Ternary: `return <>{startQuery().feed.map((e) => (e.__typename === 'Backfill' ? <Row key={e.id} backfill={e} /> : <b key={e.id}>{e.id}</b>))}</>;`,
  And: `return <>{startQuery().feed.map((e) => e.__typename === 'Backfill' && <Row key={e.id} backfill={e} />)}</>;`,
  Early: `const { latest } = startQuery(); if (latest?.__typename !== 'Backfill') return null; return <Row backfill={latest} />;`,
  Pick_: `return <>{startQuery().feed.map((e) => e.__typename === 'Backfill' && <Picked key={e.id} backfill={e} />)}</>;`,
  Called: `const { latest } = startQuery(); return <i>{show(latest?.__typename === 'Backfill' ? latest : null)}</i>;`,
  Listed: `return <Rows backfills={startQuery().feed.filter((e) => e.__typename === 'Backfill')} />;`,
};

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a narrowed member at a place typed by its fields, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      const screens = Object.entries(SCREENS).map(([name, body]) => `export function ${name}() { ${body} }`);
      result = await checkProject(
        SDL,
        {
          'Row.tsx': ROW,
          'App.tsx': `import { startQuery } from './graphql';
import { Log, Picked, Row, Rows, show } from './Row';
${screens.join('\n')}
export function Either() {
  return <>{startQuery().feed.map((e) => (e.__typename === 'Backfill' ? <Log key={e.id} entry={e} /> : <Log key={e.id} entry={e} />))}</>;
}
export function All() { return <>{startQuery().feed.map((e) => <Log key={e.id} entry={e} />)}</>; }`,
        },
        backend,
      );
    }, compileLimit(6));
    /** What the operation of a screen asks on a type of the union, or undefined for nothing. */
    const on = (name: string, type: string) => {
      const operation = result.operations.find(
        (each) => each.name.replace(/_?Query$/, '') === `App_${name}`.replace(/_$/, ''),
      )!;
      return new RegExp(`\\.\\.\\. on ${type} \\{([^}]*)\\}`)
        .exec(operation.document)?.[1]!
        .trim()
        .split(/\s+/)
        .filter((field) => field !== '__typename');
    };

    it('is no error', () => {
      expect(result.diagnostics.map((each) => `${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
    });

    it.each(Object.keys(SCREENS))('%s asks for the fields of that member only', (name) => {
      expect(on(name, 'Backfill')).toEqual(['assets', 'id', 'logs']);
      expect((on(name, 'Run') ?? []).filter((field) => field !== 'id')).toEqual([]);
    });

    it.each(['Either', 'All'])('%s, where each member is handed on, asks on each', (name) => {
      expect(on(name, 'Backfill')).toEqual(['id', 'logs']);
      expect(on(name, 'Run')).toEqual(['id', 'logs']);
    });
  },
);
