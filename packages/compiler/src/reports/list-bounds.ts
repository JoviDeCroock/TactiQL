/**
 * How many objects a field of an operation's response can be fetched for: the lists on the way to it, each with what
 * limits it, and the product when every one has a number (`up to 50 todos · up to 5 comments each · at most 250`).
 * The operations snapshot names the same lists (`per item of todos(limit: 50) › comments(first: 5)`) by `listLabel`.
 *
 * The schema cannot say which argument limits a list, so this goes by name: an `Int` argument called `first`, `last`,
 * `limit` or `take` (`take`/`skip` paging). A limit is the most a server returns, so every output says "up to", never
 * "exactly". With both `first` and `last`, the larger counts.
 */
import { getNamedType, getNullableType, isListType, Kind, parse, type ArgumentNode, type DocumentNode, type FieldNode, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode } from 'graphql';
import { printInline } from '../shared/print.ts';
import type { SchemaModel } from '../schema/schema.ts';

/** The arguments that limit a list, by name (see above). */
export const LIMIT_ARGUMENTS: readonly string[] = ['first', 'last', 'limit', 'take'];

/** A field as the snapshot prints it: its name, its arguments as written (`(limit: 50)`, or empty), and whether its type is a list. */
export interface ListField {
  name: string;
  args: string;
  list: boolean;
}

/**
 * How the snapshot names a list a field is under: the list with its arguments (`todos(limit: 50)`), or for a list
 * without arguments in an object with them (a connection's `edges`), the object's (`todoPages(first: 10).edges`), whose
 * arguments are then the page size. `limitedBy`: the field whose arguments limit the list.
 */
export function listLabel<T extends ListField>(field: T, parent: T | undefined): { label: string; limitedBy: T } {
  if (!field.args && parent && !parent.list && parent.args) return { label: `${parent.name}${parent.args}.${field.name}`, limitedBy: parent };
  return { label: `${field.name}${field.args}`, limitedBy: field };
}

/** One list on the way to a field: its response path, its label as the snapshot prints it, and how many items it has at most. */
export interface ListStep {
  /** The response keys from the root to the list field. */
  path: string[];
  /** The list field's name (`todos`, `edges`). */
  field: string;
  /** As the snapshot's `per item of` names it (`todos(limit: 50)`, `todoPages(first: 10).edges`). */
  label: string;
  /** Up to how many items: set when `by` is `argument`. */
  limit?: number;
  /** The operation variable that limits it (`limit` of `$limit`): set when `by` is `variable`. */
  variable?: string;
  /** `argument`: a number written in the document (a constant the compiler folded in); `variable`: an operation variable; `unbounded`: no limit argument. */
  by: 'argument' | 'variable' | 'unbounded';
}

/** The lists on the way to a field, outermost first, and the most objects it can be fetched for when each has a number. */
export interface ListBound {
  steps: ListStep[];
  /** The product of every step's limit; absent when a step is unbounded or limited by a variable. */
  atMost?: number;
}

/**
 * A bound in words, as `tactiql why` and an editor's hover say it, in the snapshot's terms: `up to 50 todos · up to 5
 * comments each · at most 250`; `up to $limit todos` for a variable, `unbounded todos` for a list without a limit
 * argument; `at most` only where two or more numbered lists multiply. A connection's list is named with its object
 * (`up to 10 todoPages.edges`).
 */
export function boundLine(bound: ListBound): string {
  const parts = bound.steps.map((step, index) => {
    // `todoPages(first: 10).edges`: the list is named by the connection it is in.
    const noun = step.label === step.field || step.label.startsWith(`${step.field}(`) ? step.field : `${/^[_A-Za-z]\w*/.exec(step.label)![0]}.${step.field}`;
    const each = index ? ' each' : '';
    if (step.by === 'argument') return `up to ${step.limit} ${noun}${each}`;
    if (step.by === 'variable') return `up to $${step.variable} ${noun}${each}`;
    return `unbounded ${noun}${each}`;
  });
  if (bound.steps.length > 1 && bound.atMost !== undefined) parts.push(`at most ${bound.atMost}`);
  return parts.join(' · ');
}

/** What limits a list: the limit arguments of the field that `listLabel` takes them from. */
export function listLimit(schema: SchemaModel, on: string, field: FieldNode): Pick<ListStep, 'limit' | 'variable' | 'by'> {
  const definition = schema.field(on, field.name.value);
  const limits = (field.arguments ?? []).filter((argument: ArgumentNode) => {
    if (!LIMIT_ARGUMENTS.includes(argument.name.value)) return false;
    const type = definition?.args.find((each) => each.name === argument.name.value)?.type;
    return !!type && getNamedType(type).name === 'Int' && !isListType(getNullableType(type));
  });
  if (!limits.length) return { by: 'unbounded' };
  const variable = limits.find((argument) => argument.value.kind === Kind.VARIABLE)?.value;
  if (variable?.kind === Kind.VARIABLE) return { variable: variable.name.value, by: 'variable' };
  const numbers = limits.flatMap((argument) => (argument.value.kind === Kind.INT ? [Number(argument.value.value)] : []));
  // `null` written for a limit: no limit.
  if (!numbers.length) return { by: 'unbounded' };
  return { limit: Math.max(...numbers), by: 'argument' };
}

/** A field on a response path, with the type it is selected on. */
interface PathEntry extends ListField {
  node: FieldNode;
  on: string;
  key: string;
}

/**
 * The bound of each response path of an operation (`listBounds(schema, operation)(path)`), undefined for a path the
 * document does not select or one under no list. Parses the document once.
 */
export function listBounds(schema: SchemaModel, operation: { kind: string; document: string | DocumentNode }): (path: readonly string[]) => ListBound | undefined {
  const document = typeof operation.document === 'string' ? parse(operation.document, { noLocation: true }) : operation.document;
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const definition = document.definitions.find((each): each is OperationDefinitionNode => each.kind === Kind.OPERATION_DEFINITION);
  const rootType = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind];
  return (path) => {
    if (!definition || !rootType) return undefined;
    const entries = fieldsOnPath(schema, fragments, definition.selectionSet, rootType, path);
    if (!entries) return undefined;
    const steps: ListStep[] = [];
    entries.forEach((entry, index) => {
      if (!entry.list) return;
      const { label, limitedBy } = listLabel(entry, entries[index - 1]);
      steps.push({ path: entries.slice(0, index + 1).map((each) => each.key), field: entry.name, label, ...listLimit(schema, limitedBy.on, limitedBy.node) });
    });
    if (!steps.length) return undefined;
    const bounded = steps.every((step) => step.limit !== undefined);
    return { steps, ...(bounded ? { atMost: steps.reduce((product, step) => product * step.limit!, 1) } : {}) };
  };
}

/** The field at each response key of a path, through fragments and inline fragments; undefined when one is not selected. */
function fieldsOnPath(
  schema: SchemaModel,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  root: SelectionSetNode,
  rootType: string,
  path: readonly string[],
): PathEntry[] | undefined {
  const out: PathEntry[] = [];
  let sets: { set: SelectionSetNode; on: string }[] = [{ set: root, on: rootType }];
  for (const key of path) {
    let found: PathEntry | undefined;
    const next: { set: SelectionSetNode; on: string }[] = [];
    const visit = (set: SelectionSetNode, on: string, seen: ReadonlySet<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          if ((selection.alias ?? selection.name).value !== key) continue;
          const type = schema.field(on, selection.name.value)?.type;
          found ??= {
            node: selection,
            on,
            key,
            name: selection.name.value,
            args: selection.arguments?.length ? `(${selection.arguments.map(printInline).join(', ')})` : '',
            list: !!type && isListType(getNullableType(type)),
          };
          if (selection.selectionSet && type) next.push({ set: selection.selectionSet, on: getNamedType(type).name });
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          visit(selection.selectionSet, selection.typeCondition?.name.value ?? on, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value)) visit(fragment.selectionSet, fragment.typeCondition.name.value, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const { set, on } of sets) visit(set, on, new Set());
    if (!found) return undefined;
    out.push(found);
    sets = next;
  }
  return out;
}
