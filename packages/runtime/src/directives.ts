/**
 * The values of the config's operation directives (`operationDirectives`): what a client sends
 * for the directive variables the compiler wrote on each operation (`$inContext_country`). They
 * are variables like the operation's own, so they are in the request's key: a result asked with
 * other values is another result.
 */
import { createRequest, type Client, type DocumentInput, type Operation } from '@urql/core';
import { features } from './features.ts';
import type { DirectiveVariables } from './index.ts';

/** Per directive, the values of its arguments: `{ inContext: { country: 'CA', language: 'FR' } }`. */
export type DirectiveValues = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;

const valuesOf = new WeakMap<Client, DirectiveValues>();

/** The values as kept: frozen copies, so a caller changing its object later changes nothing sent. */
function frozen(values: DirectiveValues, call: string, example: string): DirectiveValues {
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    throw new Error(`tactiql: ${call} takes the values of the config's operation directives, per directive: ${example}.`);
  }
  return Object.freeze(Object.fromEntries(Object.entries(values).map(([name, each]) => [name, each && Object.freeze({ ...each })])));
}

/** `connect({ directives })`: the values the client sends, until `api.setDirectives()` says others. */
export function setDirectiveValues(client: Client, values: DirectiveValues | undefined): void {
  if (values === undefined) return;
  const given = frozen(values, 'connect({ directives })', 'connect({ url, directives: { inContext: { country: \'CA\' } } })');
  valuesOf.set(client, given);
  if (!homes.has(client)) homes.set(client, contextOfValues(given));
}

/** By client, `contextOfValues` of the values it was given at `connect`: what a normalized cache holds (see isolation.ts). */
const homes = new WeakMap<Client, string>();

/** The values a client was given at `connect` (`api.setDirectives()` does not change them), as `contextOf` writes them. */
export function homeContextOf(client: Client): string {
  return homes.get(client) ?? '';
}

/** The operation's values of the config's directives (see `contextOf`); undefined for one without such a directive. */
function directedIn(operation: Pick<Operation, 'query' | 'variables'>): string | undefined {
  const definition = operation.query.definitions.find((each) => each.kind === 'OperationDefinition');
  const directed = definition?.kind === 'OperationDefinition' && definition.directives?.some((directive) => directive.arguments?.some((argument) => argument.value.kind === 'Variable'));
  return directed ? contextOf(operation.query, operation.variables) : undefined;
}

/** Whether an operation (a teardown too: it carries the variables of what it ends) is in other values than the client's home. */
export function away(client: Client, operation: Pick<Operation, 'query' | 'variables'>): boolean {
  const context = directedIn(operation);
  return context !== undefined && context !== homeContextOf(client);
}

/** The clients TactiQL made (`connect(options)`, `mockClient()`): those whose results in other values it keeps apart (see isolation.ts). */
const madeHere = new WeakSet<Client>();

/** An exchange's variant for a client TactiQL makes (see `inTactiqlClient`). */
const IN_TACTIQL_CLIENT = Symbol.for('tactiql.inTactiqlClient');

/**
 * `exchange`, which a client TactiQL makes (`connect(options)`, `mockClient()`) takes as
 * `variant`: one the app made never has values other than its own (see `appClientRefuses`).
 */
export function inTactiqlClient<T extends object>(exchange: T, variant: T): T {
  return Object.assign(exchange, { [IN_TACTIQL_CLIENT]: variant });
}

/** The exchanges of a client TactiQL makes: each in its variant for one (see `inTactiqlClient`). */
export function forTactiqlClient<T extends object>(exchanges: readonly T[]): T[] {
  return exchanges.map((exchange) => ((exchange as Record<symbol, T | undefined>)[IN_TACTIQL_CLIENT] ?? exchange));
}

/** Notes a client TactiQL made itself (see `madeHere`). */
export function madeByTactiql(client: Client): void {
  madeHere.add(client);
}

/** The fix said by `appClientRefuses`. */
const LET_CONNECT_MAKE_IT =
  'Let connect make the client from options instead, with the app\'s own exchanges: ' +
  'connect({ url, exchanges: [/* the app\'s */], directives: { /* the values */ } }).';

/**
 * Throws for other values than the client's on a client the app made itself: TactiQL keeps the
 * results of other values apart only in a client it makes. urql's client does not say which
 * exchanges it has; a normalized cache (Graphcache) among them keeps one record per object and
 * would answer one set of values' readers with the other's data.
 */
function appClientRefuses(client: Client, call: string, values: DirectiveValues): void {
  if (madeHere.has(client) || sameDirectives(client, values)) return;
  throw new Error(
    `tactiql: ${call} gives other values of the config's operation directives than its client's, and the client is one the app made ` +
      '(connect(client) of a urql Client): TactiQL keeps results in other values apart only in a client it makes, and a normalized ' +
      `cache (Graphcache) in this one would answer the readers of one set of values with the other's data. ${LET_CONNECT_MAKE_IT}`,
  );
}

/** By client, what `api.setDirectives()` tells: the call sites, feeds, live queries and watches it asks again. */
const listeners = new WeakMap<Client, Set<() => void>>();

/** By client, how many times `api.setDirectives()` changed its values. */
const changes = new WeakMap<Client, number>();

/** How many times `api.setDirectives()` changed the client's values: what a render saw, for `onDirectivesChange`. */
export function directivesSeen(client: Client): number {
  return changes.get(client) ?? 0;
}

/**
 * Calls `listener` whenever `api.setDirectives()` changes the client's values; the function
 * returned stops it. Given `seen` (`directivesSeen` at the render that subscribes), a change
 * made since then calls it at once: an effect runs after its commit, and a change made in
 * between would otherwise go unheard.
 */
export function onDirectivesChange(client: Client, listener: () => void, seen?: number): () => void {
  let set = listeners.get(client);
  if (!set) listeners.set(client, (set = new Set()));
  set.add(listener);
  if (seen !== undefined && seen !== directivesSeen(client)) listener();
  return () => void set.delete(listener);
}

/**
 * `api.setDirectives(values)`: the values the client sends from now on, in place of all it had.
 * Every query, feed, live query and watch of the client that shows a result asks again with
 * them (`directives` in the request log); a mutation or subscription sent later is sent with
 * them. What was asked before keeps the values it was sent with: a feed's later pages, a
 * `<Later>`'s retry. Equal values change nothing.
 */
export function changeDirectives(client: Client, values: DirectiveValues): void {
  const next = frozen(values, 'api.setDirectives()', 'api.setDirectives({ inContext: { country: \'CA\' } })');
  if (sameDirectives(client, next)) return;
  appClientRefuses(client, 'api.setDirectives()', next);
  valuesOf.set(client, next);
  changes.set(client, directivesSeen(client) + 1);
  for (const listener of [...(listeners.get(client) ?? [])]) listener();
}

/**
 * A call's own values, its `directives` option. Not in the runtime's option types: the generated
 * module adds it, typed from the config's operation directives, where the config names some.
 */
export function callDirectives(options: unknown): DirectiveValues | undefined {
  return (options as { readonly directives?: DirectiveValues } | null | undefined)?.directives;
}

/**
 * The values sent for one call: the client's, and in place of each, the argument the call's
 * `directives` option gives (`startQuery({ directives: { inContext: { country: 'US' } } })`).
 * An argument the option leaves undefined is the client's.
 */
export function valuesFor(client: Client, override: DirectiveValues | undefined): DirectiveValues | undefined {
  const own = valuesOf.get(client);
  if (!override) return own;
  const merged: Record<string, Readonly<Record<string, unknown>> | undefined> = { ...own };
  for (const [directive, each] of Object.entries(override)) {
    if (!each) continue;
    const given = Object.fromEntries(Object.entries(each).filter(([, value]) => value !== undefined));
    merged[directive] = { ...own?.[directive], ...given };
  }
  return merged;
}

/** The values a client sends (`connect({ directives })`), if any. */
export function directiveValuesOf(client: Client): DirectiveValues | undefined {
  return valuesOf.get(client);
}

/**
 * The variables to send for an operation: its own, and each of its directive variables with the
 * value given for that directive's argument. A value not given is not sent (the argument is
 * absent, as GraphQL has it for a variable without a value). The same object when there is
 * nothing to add.
 */
export function withDirectives(
  variables: Record<string, unknown>,
  operation: { readonly directives?: DirectiveVariables | undefined },
  values: DirectiveValues | undefined,
): Record<string, unknown> {
  const named = operation.directives;
  if (!named || !values) return variables;
  let sent = variables;
  for (const [name, [directive, argument]] of Object.entries(named)) {
    const value = values[directive]?.[argument];
    if (value === undefined) continue;
    if (sent === variables) sent = { ...variables };
    sent[name] = value;
  }
  return sent;
}

/**
 * Values written one way whatever the order they were given in: directives and their arguments
 * sorted, an argument without a value (and a directive left with none) left out. Equal values
 * are the same text (the browser's client of `<Hydrate directives>` is found by it).
 */
export function canonicalDirectives(values: DirectiveValues): DirectiveValues {
  const directives = Object.keys(values).sort().flatMap((directive) => {
    const each = values[directive] ?? {};
    const given = Object.keys(each).sort().filter((argument) => each[argument] !== undefined);
    return given.length ? [[directive, Object.fromEntries(given.map((argument) => [argument, each[argument]]))] as const] : [];
  });
  return Object.fromEntries(directives);
}

/** A copy of values that holds nothing else than plain data, as `<Hydrate directives>` sends them to the browser, written one way. */
export function copyDirectives(values: DirectiveValues): DirectiveValues {
  return canonicalDirectives(JSON.parse(JSON.stringify(values)) as DirectiveValues);
}

/** A short hash of a value (FNV-1a over its JSON): tells two values apart without showing either. */
function fingerprint(value: unknown): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(value) ?? 'undefined') {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** Per `directive.argument`, the fingerprint of each value given; undefined when there is none. */
export function fingerprintsOf(values: DirectiveValues | undefined): Record<string, string> | undefined {
  if (!values) return undefined;
  const out: Record<string, string> = {};
  for (const [directive, each] of Object.entries(values)) {
    for (const [argument, value] of Object.entries(each ?? {})) if (value !== undefined) out[`${directive}.${argument}`] = fingerprint(value);
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The `directive.argument`s whose value differs between the server's (by fingerprint) and a
 * client's: given on one side only, or another value. Sorted.
 */
export function differingDirectives(server: Readonly<Record<string, string>> | undefined, client: Client): string[] {
  const own = fingerprintsOf(valuesOf.get(client)) ?? {};
  const theirs = server ?? {};
  return [...new Set([...Object.keys(own), ...Object.keys(theirs)])].filter((name) => own[name] !== theirs[name]).sort();
}

/** Whether a client sends these values (`false`: none). */
export function sameDirectives(client: Client, values: DirectiveValues | false): boolean {
  const own = fingerprintsOf(valuesOf.get(client)) ?? {};
  const given = (values && fingerprintsOf(values)) || {};
  const names = new Set([...Object.keys(own), ...Object.keys(given)]);
  return [...names].every((name) => own[name] === given[name]);
}

/** By client, the directives its operations were written with (what `<Hydrate>` without `directives` is told by). */
const namedBy = new WeakMap<Client, Set<string>>();

/** `withDirectives` with the values of the client. Every query is about to be asked, or read, here: the code its lazy components need loads with it. */
export function sentWith(
  client: Client,
  operation: { readonly name?: string; readonly directives?: DirectiveVariables | undefined },
  variables: Record<string, unknown>,
  override?: DirectiveValues,
): Record<string, unknown> {
  const sent = withDirectives(variables, operation, valuesSentBy(client, operation, override));
  features.code?.(operation, sent);
  return sent === variables ? sent : askedOwn(sent, override);
}

/**
 * The values an operation is sent with (`valuesFor`), as they are now: what a feed takes once per
 * render for all its pages (see pages.ts). Notes the directives the operation is written with.
 */
export function valuesSentBy(client: Client, operation: { readonly name?: string; readonly directives?: DirectiveVariables | undefined }, override?: DirectiveValues): DirectiveValues | undefined {
  if (operation.directives) {
    let names = namedBy.get(client);
    if (!names) namedBy.set(client, (names = new Set()));
    for (const [directive] of Object.values(operation.directives)) names.add(directive);
  }
  const values = valuesFor(client, override);
  if (operation.directives && values && ownValues(override)) appClientRefuses(client, `The directives option of a call of ${operation.name ?? 'an operation'}`, values);
  return values;
}

/**
 * Why a call site's changed variables ask again: `directives` when only the operation's
 * directive variables changed (`api.setDirectives()`), `arguments` otherwise.
 */
export function changedBy(operation: { readonly directives?: DirectiveVariables | undefined }, variables: readonly string[] | undefined): 'arguments' | 'directives' {
  const named = operation.directives;
  return named && variables?.length && variables.every((name) => name in named) ? 'directives' : 'arguments';
}

/**
 * What an operation's result was asked in: each `directive.argument` of the operation's own
 * directives (those the config writes on it) with the value its variables gave, sorted; `''`
 * when it was given none. An explicit `null` is a value: the server may answer it otherwise than
 * an argument that is not there, for which it takes its own default. Results asked in other values do not update each other: a keyed
 * object a mutation or an event returns in one country is not written into the other's.
 */
export function contextOf(query: DocumentInput | undefined, sent: unknown): string {
  const document = typeof query === 'string' ? createRequest(query, {}).query : query;
  const variables = sent as Readonly<Record<string, unknown>> | undefined;
  const operation = document?.definitions.find((each) => each.kind === 'OperationDefinition');
  const given: [string, unknown][] = [];
  for (const directive of operation?.directives ?? []) {
    for (const argument of directive.arguments ?? []) {
      const value = argument.value.kind === 'Variable' ? variables?.[argument.value.name.value] : undefined;
      if (value !== undefined) given.push([`${directive.name.value}.${argument.name.value}`, value]);
    }
  }
  return given.length ? JSON.stringify(given.sort(([a], [b]) => (a < b ? -1 : 1))) : '';
}

/**
 * `contextOf` of values themselves: a result the client did not ask for (`api.accept()` of a
 * server action's) is taken to be in the values the client sends now.
 */
export function contextOfValues(values: DirectiveValues | undefined): string {
  const given: [string, unknown][] = [];
  for (const [directive, each] of Object.entries(values ?? {})) {
    for (const [argument, value] of Object.entries(each ?? {})) if (value !== undefined) given.push([`${directive}.${argument}`, value]);
  }
  return given.length ? JSON.stringify(given.sort(([a], [b]) => (a < b ? -1 : 1))) : '';
}

/**
 * The config's operation directives a client is known to have, sorted: those it
 * was given values of, and those its operations were written with. Empty for a project
 * without them (or a client that asked nothing yet and was given none).
 */
export function directivesOfClient(client: Client): string[] {
  const names = new Set([...Object.keys(valuesOf.get(client) ?? {}), ...(namedBy.get(client) ?? [])]);
  return [...names].sort();
}

/**
 * By the variables a call sent, the values of its own `directives` option (the arguments it gave,
 * those it left undefined out): what the call keeps when `api.setDirectives()` changes the client's.
 */
const ownBy = new WeakMap<object, DirectiveValues>();

/** The arguments `override` gives (a call's `directives` option), per directive; undefined when it gives none. */
function ownValues(override: DirectiveValues | undefined): DirectiveValues | undefined {
  if (!override) return undefined;
  const given = Object.entries(override).flatMap(([directive, each]) => {
    const defined = Object.entries(each ?? {}).filter(([, value]) => value !== undefined);
    return defined.length ? [[directive, Object.freeze(Object.fromEntries(defined))] as const] : [];
  });
  return given.length ? Object.freeze(Object.fromEntries(given)) : undefined;
}

/**
 * Notes on `sent`, the variables a call sends (a new object `withDirectives` made), the call's own
 * values, for the results they bring (see `noteAskedIn`). Returns `sent`.
 */
export function askedOwn<T extends object>(sent: T, override: DirectiveValues | undefined): T {
  const own = ownValues(override);
  if (own) ownBy.set(sent, own);
  return sent;
}

/**
 * By client, by request key, the call's own values (`askedOwn`) of the queries it ran: a cache may
 * forward an operation with variables of its own (Graphcache leaves out those its document does not
 * define), and its result comes back with them. The key stays.
 */
const ownByKey = new WeakMap<Client, Map<number, DirectiveValues>>();

/** Notes the call's own values of a query the client runs, by its key (the client's first exchange calls this). */
export function noteRun(client: Client, operation: { readonly key: number; readonly variables?: unknown }): void {
  // Only what a call sent is noted: a cache asking again with variables of its own (Graphcache's) leaves the note as it is.
  const own = typeof operation.variables === 'object' && operation.variables !== null ? ownBy.get(operation.variables) : undefined;
  if (!own) return;
  const byKey = ownByKey.get(client);
  if (byKey) byKey.set(operation.key, own);
  else ownByKey.set(client, new Map([[operation.key, own]]));
}

/**
 * The values of their call's own `directives` option each object of a result was asked in, by
 * the object (the response's own, as urql hands it out): what a read under that object sends
 * when its call names none (see `valuesOfData`).
 */
const asked = new WeakMap<object, DirectiveValues>();

/** The data of results noted already. */
const noted = new WeakSet<object>();

/**
 * Notes, on each object of a query's result, the values of the call's own `directives` option its
 * request was sent with: the data carries them. Data asked in the client's values carries none: it
 * is asked again when they change, and what is read under it follows them as it does. Results are
 * not changed after they are handed out, so an object noted with the same values was walked
 * already, with all it holds.
 */
export function noteAskedIn(client: Client, operation: { readonly key: number; readonly variables?: unknown }, data: unknown): void {
  // A call site hands its result to this on every render: a result's data is noted once.
  if (typeof data !== 'object' || data === null || noted.has(data)) return;
  noted.add(data);
  const { variables } = operation;
  const values = (typeof variables === 'object' && variables !== null ? ownBy.get(variables) : undefined) ?? ownByKey.get(client)?.get(operation.key);
  if (!values) return;
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) return value.forEach(walk);
    if (asked.get(value) === values) return;
    asked.set(value, values);
    for (const key in value) walk((value as Record<string, unknown>)[key]);
  };
  walk(data);
}

/**
 * The values of its call's own `directives` option the response object `value` was asked in
 * (`noteAskedIn`), if any. A read under it (`startQuery(product)`, `startPages(product, …)`) gives
 * them as its own when its call names none: the object and what is read of it again are in the
 * same values. The caller passes the response's own object (not a guard's or an overlay's).
 */
export function valuesOfData(value: unknown): DirectiveValues | undefined {
  return typeof value === 'object' && value !== null ? asked.get(value) : undefined;
}
