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

/** `withDirectives` with the values of the client. */
export function sentWith(client: Client, operation: { readonly directives?: DirectiveVariables | undefined }, variables: Record<string, unknown>): Record<string, unknown> {
  return withDirectives(variables, operation, valuesOf.get(client));
}
