/**
 * The refetch rule against a plain oracle. Random help desk states before and after a
 * mutation, a random query and a random mutation selection over tickets, members and their
 * managers (the lists from the compiler, as its artifacts carry them): wherever the rule leaves
 * the query alone, what the patch shows is what a request would bring (the query's selection
 * over the server's new state). Wherever it asks, the view shows no object without a field the
 * query selects there in the meantime. A fixed seed, so a failure is a case to replay.
 *
 * A mutation may change the ticket it returns even when it carries only the ticket's ID.
 * Members it references through key-only links (`assignee { id }`) or omits keep their values.
 */
import { Client } from '@urql/core';
import { expect, it } from 'vitest';
import { compactPlaces, queryPlaces } from '../../compiler/src/link/query-places.ts';
import { nullableShapes } from '../../compiler/src/analysis/nullable-shapes.ts';
import { SchemaModel } from '../../compiler/src/schema/schema.ts';
import type { OperationArtifact } from '../src/index.ts';
import { verdictFor } from '../src/optimistic.ts';
import { installMutations } from '../src/mutations.ts';
import { patch, start, watch } from '../src/views.ts';

installMutations();

const schema = SchemaModel.fromSDL(`
  type Query { ticket(id: ID!): Ticket }
  type Ticket { id: ID! status: String! assignee: Member }
  type Member { id: ID! name: String! manager: Member }
  type Mutation { update: Ticket! }
`);
const keyFields = (type: string) => (type === 'Ticket' || type === 'Member' ? ['id'] : []);

/** A selection: per field, `true` for a scalar or the selection below an object. */
interface Selection {
  readonly [field: string]: true | Selection;
}
interface State {
  status: string;
  assignee: string | null;
  members: Record<string, { name: string; manager: string | null }>;
}

/** A small generator with a fixed seed (mulberry32). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
}

const MEMBERS = ['m1', 'm2', 'm3', 'm4'];
const NAMES = ['Ada', 'Grace', 'Pat', 'Lin'];

function state(rng: ReturnType<typeof random>): State {
  const members: State['members'] = {};
  for (const id of MEMBERS)
    members[id] = { name: rng.pick(NAMES), manager: rng.chance(0.5) ? rng.pick(MEMBERS) : null };
  return { status: rng.pick(['OPEN', 'CLOSED']), assignee: rng.chance(0.8) ? rng.pick(MEMBERS) : null, members };
}

/** The state after a mutation: some of it changed. */
function changed(rng: ReturnType<typeof random>, before: State): State {
  const after: State = structuredClone(before);
  if (rng.chance(0.4)) after.status = rng.pick(['OPEN', 'CLOSED', 'PENDING']);
  if (rng.chance(0.5)) after.assignee = rng.chance(0.85) ? rng.pick(MEMBERS) : null;
  for (const id of MEMBERS) {
    if (rng.chance(0.2)) after.members[id]!.name = rng.pick(NAMES);
    if (rng.chance(0.25)) after.members[id]!.manager = rng.chance(0.6) ? rng.pick(MEMBERS) : null;
  }
  return after;
}

/** The members a result carries with a field besides their key: the only ones a mutation may change. */
function carried(selection: Selection, current: State): Set<string> {
  const out = new Set<string>();
  const visit = (id: string | null, below: Selection) => {
    if (!id) return;
    if (Object.keys(below).length) out.add(id);
    if (below.manager && below.manager !== true) visit(current.members[id]!.manager, below.manager);
  };
  if (selection.assignee && selection.assignee !== true) visit(current.assignee, selection.assignee);
  return out;
}

function memberSelection(rng: ReturnType<typeof random>, depth: number): Selection {
  const out: Record<string, true | Selection> = {};
  if (rng.chance(0.75)) out.name = true;
  if (depth < 3 && rng.chance(0.6)) out.manager = memberSelection(rng, depth + 1);
  return out;
}
function ticketSelection(rng: ReturnType<typeof random>): Selection {
  const out: Record<string, true | Selection> = {};
  if (rng.chance(0.7)) out.status = true;
  if (rng.chance(0.85)) out.assignee = memberSelection(rng, 1);
  return out;
}

const text = (selection: Selection): string =>
  `{ __typename id ${Object.entries(selection)
    .map(([field, below]) => (below === true ? field : `${field} ${text(below)}`))
    .join(' ')} }`;

/** The selection over the server's state: what a request answers. */
function answer(selection: Selection, current: State): Record<string, unknown> {
  const member = (id: string | null, below: Selection): unknown => {
    if (!id) return null;
    const out: Record<string, unknown> = { __typename: 'Member', id };
    for (const [field, more] of Object.entries(below)) {
      out[field] =
        field === 'name' ? current.members[id]!.name : member(current.members[id]!.manager, more as Selection);
    }
    return out;
  };
  const out: Record<string, unknown> = { __typename: 'Ticket', id: 't1' };
  for (const [field, more] of Object.entries(selection))
    out[field] = field === 'status' ? current.status : member(current.assignee, more as Selection);
  return out;
}

/** The fields the result's objects patch, per type: those the mutation selects on it anywhere. */
function entities(selection: Selection) {
  const fields = { Ticket: new Set<string>(), Member: new Set<string>() };
  const visit = (type: 'Ticket' | 'Member', below: Selection) => {
    for (const [field, more] of Object.entries(below)) {
      fields[type].add(field);
      if (more !== true) visit('Member', more);
    }
  };
  visit('Ticket', selection);
  return Object.fromEntries(
    Object.entries(fields).map(([type, names]) => [type, { keys: ['id'], fields: [...names].sort() }]),
  );
}

/** Whether data has, at every object, exactly the fields the selection asks there. */
function complete(selection: Selection, data: unknown): boolean {
  if (data === null) return true;
  if (typeof data !== 'object') return false;
  const object = data as Record<string, unknown>;
  const wanted = ['__typename', 'id', ...Object.keys(selection)].sort();
  if (JSON.stringify(Object.keys(object).sort()) !== JSON.stringify(wanted)) return false;
  return Object.entries(selection).every(([field, below]) => below === true || complete(below, object[field]));
}

it('leaves a query alone only where the patch shows what a request would bring, and never shows an object in part', () => {
  const rng = random(20261209);
  let left = 0;
  let asked = 0;
  for (let run = 0; run < 400; run++) {
    const before = state(rng);
    const read = ticketSelection(rng);
    const returned = ticketSelection(rng);
    const after = changed(rng, before);
    // Members the result names by key only, or not at all, keep their values.
    const kept = carried(returned, after);
    for (const id of MEMBERS) if (!kept.has(id)) after.members[id] = structuredClone(before.members[id]!);
    const document = `query Q { ticket(id: "t1") ${text(read)} }`;
    const shapes = nullableShapes(schema, document, keyFields);
    // What a compiled query carries: its lists, and what it selects under its nullable links.
    const query = {
      typenames: ['Member', 'Ticket'],
      ...compactPlaces(queryPlaces(schema, document, keyFields)),
      ...(shapes ? { nullable: shapes } : {}),
    };
    const mutation: OperationArtifact = {
      kind: 'mutation',
      name: 'Update',
      id: `update-${run}`,
      document: `mutation Update { update ${text(returned)} }`,
      typenames: ['Member', 'Ticket'],
      entities: entities(returned),
    };
    const shown = { ticket: answer(read, before) };
    const result = { update: answer(returned, after) };
    const refetched = { ticket: answer(read, after) };
    const replay = JSON.stringify({ run, before, after, read, returned });

    const verdict = verdictFor(mutation, result, query, shown);
    const client = new Client({ url: 'http://localhost/graphql', exchanges: [] });
    const stop = watch(client, {
      typenames: query.typenames,
      places: query,
      shown: () => [[1, shown]],
      loading: () => false,
      changed: () => {},
      reexecute: () => true,
    });
    start(client, mutation, {}).confirm(result.update, result);
    const patched = JSON.parse(JSON.stringify(patch(client, 1, shown, shapes as never)));
    stop();

    expect(complete(read, patched.ticket), `the view shows an object in part: ${replay}`).toBe(true);
    if (verdict && !verdict.ask) {
      left++;
      expect(patched, `left alone (${verdict.rule}), but a request would show more: ${replay}`).toEqual(refetched);
    } else asked++;
  }
  // Both answers come up often enough for the property to say something.
  expect(left).toBeGreaterThan(40);
  expect(asked).toBeGreaterThan(40);
});
