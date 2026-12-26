/**
 * A field a copy writes itself after the spread (`{ ...run, status: run.runStatus }`): the place it is handed to reads
 * what was written, so the data copied is not asked for that field. Beside copies where the field may be the data's.
 */
import { Kind, parse, type FieldNode, type OperationDefinitionNode, type SelectionSetNode } from 'graphql';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { run: Run! runs: [Run!]! }
type Run { id: ID! status: String! runStatus: String! note: String image(size: Int): String owner: User! starter: User! helper: User! face(size: Int): User! }
type User { id: ID! name: String! email: String! }
`;

const HEAD = `import { startQuery, type Run } from './graphql';
type Shown = { status: string; note?: string | null };
const Card = ({ run }: { run: Shown }) => <b>{run.status}{run.note}</b>;
const Cards = ({ runs }: { runs: readonly Shown[] }) => <>{runs.map((run) => <b>{run.status}{run.note}</b>)}</>;
const Picture = ({ run }: { run: { note?: string | null; image: string | null } }) => <b>{run.note}{run.image}</b>;
const Owner = ({ run }: { run: { owner: { name: string } } }) => <b>{run.owner.name}</b>;
const Record_ = ({ rows }: { rows: Record<string, { status?: string }> }) => <b>{rows.a!.status}</b>;
const Face = ({ run }: { run: { note?: string | null; face: { name: string } } }) => <b>{run.note}{run.face.name}</b>;
`;

const BY_ID = 'const byId = Object.fromEntries(startQuery().runs.map((run) => [run.id, run]));';

/** Each component's body, and what it asks of `run` or `runs`. */
const CASES: Record<string, readonly [body: string, asked: string]> = {
  After: ['const { run } = startQuery(); return <Card run={{ ...run, status: run.runStatus }} />;', 'note runStatus'],
  Shorthand: ['const { run } = startQuery(); const status = "x"; return <Card run={{ ...run, status }} />;', 'note'],
  InList: [
    'return <Cards runs={startQuery().runs.map((run) => ({ ...run, status: run.runStatus }))} />;',
    'note runStatus',
  ],
  ReadHere: [
    'const { run } = startQuery(); const shown = { ...run, status: "x" }; return <b>{shown.status}{shown.note}</b>;',
    'note',
  ],
  CopiedAgain: [
    'const { run } = startQuery(); const shown = { ...run, status: "x" }; return <Card run={{ ...shown }} />;',
    'note',
  ],
  Called: ['const { run } = startQuery(); return <Picture run={{ ...run, image: run.image() }} />;', 'image note'],
  CalledObject: [
    'const { run } = startQuery(); return <Face run={{ ...run, face: run.face() }} />;',
    'face{name} note',
  ],
  OtherObject: [
    'const { run } = startQuery(); return <Owner run={{ ...run, owner: run.starter }} />;',
    'starter{name}',
  ],
  Before: ['const { run } = startQuery(); return <Card run={{ status: "x", ...run }} />;', 'note status'],
  SpreadAgain: ['const { run } = startQuery(); return <Card run={{ ...run, status: "x", ...run }} />;', 'note status'],
  Maybe: [
    'const { run } = startQuery(); return <Card run={{ ...run, ...(run.note ? { status: "x" } : {}) }} />;',
    'note status',
  ],
  Either: [
    'const { run } = startQuery(); return <Card run={run.note ? { ...run, status: "x" } : run} />;',
    'note status',
  ],
  Both: [
    'const { run } = startQuery(); return <><Card run={{ ...run, status: "x" }} /><Card run={run} /></>;',
    'note status',
  ],
  BothAgain: [
    'const { run } = startQuery(); return <><Card run={run} /><Card run={{ ...run, status: "x" }} /></>;',
    'note status',
  ],
  InRecord: [
    `${BY_ID} const all: Record<string, Run | string> = { ...byId, status: "x" }; const one = all[startQuery().run.id]!; return typeof one === "string" ? null : <b>{one.status}</b>;`,
    'status',
  ],
  RecordOfRows: [`${BY_ID} return <Record_ rows={{ ...byId, status: { status: "x" } }} />;`, 'status'],
  BesideRecord: [
    `${BY_ID} const all: Record<string, Run> = { ...byId, extra: byId.b! }; return <b>{all.a!.note}</b>;`,
    'note',
  ],
  TwoObjects: [
    'const { run } = startQuery(); return <><Owner run={{ ...run, owner: run.starter }} /><Owner run={{ ...run, owner: run.helper }} /></>;',
    'helper{name} starter{name}',
  ],
};

/** The fields of `run` or `runs` in the order of their names, without the ones the compiler adds. */
const fieldsOf = (set?: SelectionSetNode): string =>
  (set?.selections ?? [])
    .flatMap((each) => (each.kind === Kind.FIELD && !['id', '__typename'].includes(each.name.value) ? [each] : []))
    .map((field) => field.name.value + (field.selectionSet ? `{${fieldsOf(field.selectionSet)}}` : ''))
    .sort()
    .join(' ');
const asked = (document: string) => {
  const [operation] = parse(document).definitions as OperationDefinitionNode[];
  return fieldsOf((operation!.selectionSet.selections[0] as FieldNode).selectionSet);
};

describe.each<BackendName>(['typescript', 'tsrs'])('a field written over a spread (%s)', (backend) => {
  let result: CheckResult;
  beforeAll(async () => {
    const components = Object.entries(CASES).map(([name, [body]]) => `export function ${name}() { ${body} }`);
    result = await checkProject(SDL, { 'Views.tsx': HEAD + components.join('\n') }, backend);
  }, compileLimit(8));

  it('is no error', () => {
    expect(result.diagnostics.map((each) => `${each.line} ${each.code} ${each.message}`)).toEqual([]);
  });

  it.each(Object.entries(CASES))('%s', (name, [, fields]) => {
    const operation = result.operations.find((each) => each.name === `Views_${name}Query`);
    expect(asked(operation!.document)).toBe(fields);
  });
});
