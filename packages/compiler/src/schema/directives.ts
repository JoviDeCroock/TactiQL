/**
 * Directives sent with every operation, and their variables.
 */
import { DirectiveLocation, type GraphQLDirective } from 'graphql';
import type { OperationType } from '../ir.ts';
import type { SchemaModel } from './schema.ts';
import { nearestNote } from '../shared/nearest-names.ts';
import { isRequiredInput } from './schema-defaults.ts';

/**
 * A directive of the schema the config's `operationDirectives` writes on every operation of the
 * kinds it is declared for (`@inContext(country:, language:)`), each argument it names as a
 * variable of the operation (see `directiveVariables`). An argument it does not name is never written.
 */
export interface OperationDirective {
  readonly directive: string;
  /** The operation kinds the schema declares it on. */
  readonly on: readonly OperationType[];
  readonly arguments: readonly { readonly name: string; readonly type: string }[];
}

/** A variable an operation declares for a directive's argument: `$inContext_country` for `@inContext(country:)`. */
export interface DirectiveVariable {
  readonly name: string;
  readonly directive: string;
  readonly argument: string;
  /** The argument's GraphQL type, as the variable is declared. */
  readonly type: string;
}

const KINDS: readonly [OperationType, DirectiveLocation][] = [
  ['query', DirectiveLocation.QUERY],
  ['mutation', DirectiveLocation.MUTATION],
  ['subscription', DirectiveLocation.SUBSCRIPTION],
];

const kindsOf = (directive: GraphQLDirective): OperationType[] =>
  KINDS.flatMap(([kind, location]) => (directive.locations.includes(location) ? [kind] : []));

/** `@inContext (QUERY, MUTATION), @shop (QUERY, MUTATION, SUBSCRIPTION)`: what the config can name. */
function declared(schema: SchemaModel): string {
  const found = schema.schema.getDirectives().filter((directive) => kindsOf(directive).length);
  return found.length
    ? `The schema's operation directives: ${found.map((directive) => `@${directive.name} (${kindsOf(directive).map((kind) => kind.toUpperCase()).join(', ')})`).join(', ')}.`
    : 'The schema declares no directive on QUERY, MUTATION or SUBSCRIPTION.';
}

/**
 * The config's `operationDirectives` against the schema: each a directive declared on an
 * operation kind, each argument one of its own, every required argument named. Throws a
 * `tactiql:` error that lists what the schema has.
 */
export function operationDirectivesOf(schema: SchemaModel, configured: Readonly<Record<string, readonly string[]>>): OperationDirective[] {
  return Object.entries(configured).map(([name, names]) => {
    const directive = schema.schema.getDirective(name);
    if (!directive) {
      // The nearest among those the config can name: the directives declared on an operation kind.
      const named = schema.schema.getDirectives().filter((each) => kindsOf(each).length).map((each) => each.name);
      throw new Error(`tactiql: the config's operationDirectives names @${name}, which the schema does not declare${nearestNote(name, named)}. ${declared(schema)}`);
    }
    const on = kindsOf(directive);
    if (!on.length) {
      throw new Error(`tactiql: the config's operationDirectives names @${name}, which the schema declares on ${directive.locations.join(', ')}, not on an operation. ${declared(schema)}`);
    }
    const own = new Map(directive.args.map((arg) => [arg.name, arg]));
    for (const argument of names) {
      if (!own.has(argument)) {
        throw new Error(`tactiql: the config's operationDirectives.${name} names "${argument}", which @${name} does not take${nearestNote(argument, own.keys())}. ` +
          `Its arguments: ${directive.args.map((arg) => `${arg.name}: ${String(arg.type)}`).join(', ') || 'none'}.`);
      }
    }
    const missing = directive.args.filter((arg) => isRequiredInput(arg) && !names.includes(arg.name));
    if (missing.length) {
      throw new Error(`tactiql: @${name} requires ${missing.map((arg) => `${arg.name} (${String(arg.type)})`).join(', ')}, which the config's ` +
        `operationDirectives.${name} does not name: an operation without ${missing.length === 1 ? 'it' : 'them'} is invalid. Name ${missing.length === 1 ? 'it' : 'them'}: ` +
        `operationDirectives: { ${name}: [${[...new Set([...names, ...missing.map((arg) => arg.name)])].map((each) => `'${each}'`).join(', ')}] }.`);
    }
    // In the directive's own order, each once.
    const named = directive.args.filter((arg) => names.includes(arg.name));
    return { directive: name, on, arguments: named.map((arg) => ({ name: arg.name, type: String(arg.type) })) };
  });
}

/**
 * The variables an operation of `kind` declares for the directives: `$<directive>_<argument>`,
 * with a number when one of the operation's own variables (`taken`) has the name.
 */
export function directiveVariables(directives: readonly OperationDirective[], kind: OperationType, taken: Iterable<string>): DirectiveVariable[] {
  const names = new Set(taken);
  const variables: DirectiveVariable[] = [];
  for (const directive of directives) {
    if (!directive.on.includes(kind)) continue;
    for (const argument of directive.arguments) {
      const base = `${directive.directive}_${argument.name}`;
      let name = base;
      for (let index = 2; names.has(name); index++) name = `${base}_${index}`;
      names.add(name);
      variables.push({ name, directive: directive.directive, argument: argument.name, type: argument.type });
    }
  }
  return variables;
}

/** `@inContext(country: $inContext_country, language: $inContext_language)`, in the order the variables are. */
export function printDirectives(variables: readonly DirectiveVariable[], directives: readonly OperationDirective[], kind: OperationType): string {
  return directives
    .filter((directive) => directive.on.includes(kind))
    .map((directive) => {
      const own = variables.filter((variable) => variable.directive === directive.directive);
      return ` @${directive.directive}${own.length ? `(${own.map((variable) => `${variable.argument}: $${variable.name}`).join(', ')})` : ''}`;
    })
    .join('');
}
