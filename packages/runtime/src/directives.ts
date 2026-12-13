/**
 * The values of the config's operation directives (`operationDirectives`): what a client sends
 * for the directive variables the compiler wrote on each operation (`$inContext_country`). They
 * are variables like the operation's own, so they are in the request's key: a result asked with
 * other values is another result.
 */
import type { Client } from '@urql/core';
import type { DirectiveVariables } from './index.ts';

/** Per directive, the values of its arguments: `{ inContext: { country: 'CA', language: 'FR' } }`. */
export type DirectiveValues = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;

const valuesOf = new WeakMap<Client, DirectiveValues>();

/** `connect({ directives })`: the values the client sends, fixed from then on. */
export function setDirectiveValues(client: Client, values: DirectiveValues | undefined): void {
  if (values === undefined) return;
  if (typeof values !== 'object' || values === null || Array.isArray(values)) {
    throw new Error(
      'tactiql: connect({ directives }) takes the values of the config\'s operation directives, per directive: ' +
        'connect({ url, directives: { inContext: { country: \'CA\' } } }).',
    );
  }
  valuesOf.set(client, Object.freeze(Object.fromEntries(Object.entries(values).map(([name, each]) => [name, each && Object.freeze({ ...each })]))));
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

/** A copy of values that holds nothing else than plain data, as `<Hydrate directives>` sends them to the browser. */
export function copyDirectives(values: DirectiveValues): DirectiveValues {
  return JSON.parse(JSON.stringify(values)) as DirectiveValues;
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

/** `withDirectives` with the values of the client. */
export function sentWith(client: Client, operation: { readonly directives?: DirectiveVariables | undefined }, variables: Record<string, unknown>): Record<string, unknown> {
  if (operation.directives) {
    let names = namedBy.get(client);
    if (!names) namedBy.set(client, (names = new Set()));
    for (const [directive] of Object.values(operation.directives)) names.add(directive);
  }
  return withDirectives(variables, operation, valuesOf.get(client));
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
