/**
 * What the runtime needs to send nothing for a query whose every root field is excluded
 * by its conditions, and to know which variables change the shape of the response.
 * Read from the linked document, so every read of a root field and every fragment
 * spread on the root count, however they were merged.
 */
import { Kind, parse, type DirectiveNode, type DocumentNode, type FragmentDefinitionNode, type SelectionSetNode } from 'graphql';

export interface SkipInfo {
  /** The root type, `__typename` of the empty root handed out instead. */
  root: string;
  /**
   * One list per place a root field is selected: the variables of the `@include`
   * conditions around it, all of which must be true for it to be selected. The query is
   * sent when one list holds.
   */
  unless: string[][];
}

/** The variables of `@include` conditions; undefined when another directive decides (`@skip`, a literal). */
function includes(directives: readonly DirectiveNode[] | undefined): string[] | undefined {
  const out: string[] = [];
  for (const directive of directives ?? []) {
    if (directive.name.value === 'include') {
      const value = directive.arguments?.find((arg) => arg.name.value === 'if')?.value;
      if (value?.kind === Kind.VARIABLE) out.push(value.name.value);
      else if (!(value?.kind === Kind.BOOLEAN && value.value)) return undefined;
    } else if (directive.name.value === 'skip') {
      return undefined;
    }
  }
  return out;
}

function fragmentsOf(ast: DocumentNode): Map<string, FragmentDefinitionNode> {
  const map = new Map<string, FragmentDefinitionNode>();
  for (const definition of ast.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) map.set(definition.name.value, definition);
  return map;
}

/**
 * When the query's root fields are all conditional: under which conditions it is sent.
 * Undefined when a root field is always selected. `__typename` on the root does not
 * count: the empty root has it. A condition the runtime cannot evaluate (`@skip`) makes
 * its field count as always selected, so the query is sent.
 */
export function skipInfo(document: string, rootType: string): SkipInfo | undefined {
  const ast = parse(document, { noLocation: true });
  const fragments = fragmentsOf(ast);
  const unless: string[][] = [];
  let always = false;
  const visit = (set: SelectionSetNode | undefined, around: readonly string[], seen: ReadonlySet<string>): void => {
    for (const selection of set?.selections ?? []) {
      if (always) return;
      const own = includes(selection.directives);
      if (!own) {
        // Not decided by `@include` alone: counted as always there.
        if (selection.kind !== Kind.FIELD || selection.name.value !== '__typename') always = true;
        continue;
      }
      const conditions = [...around, ...own];
      if (selection.kind === Kind.FIELD) {
        if (selection.name.value === '__typename') continue;
        if (!conditions.length) always = true;
        else unless.push([...new Set(conditions)].sort());
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        visit(selection.selectionSet, conditions, seen);
      } else if (!seen.has(selection.name.value)) {
        visit(fragments.get(selection.name.value)?.selectionSet, conditions, new Set([...seen, selection.name.value]));
      }
    }
  };
  const operation = ast.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
  if (!operation || operation.operation !== 'query') return undefined;
  visit(operation.selectionSet, [], new Set());
  if (always || !unless.length) return undefined;
  // A list that another list contains adds nothing: when the longer holds, so does the shorter.
  const distinct = [...new Map(unless.map((list) => [list.join(','), list])).values()];
  const minimal = distinct.filter((list) => !distinct.some((other) => other !== list && other.length < list.length && other.every((name) => list.includes(name))));
  minimal.sort((a, b) => (a.join(',') < b.join(',') ? -1 : 1));
  return { root: rootType, unless: minimal };
}

/** The variables of every `@include`/`@skip` condition in the document, sorted. */
export function guardVariables(document: string): string[] {
  const ast = parse(document, { noLocation: true });
  const names = new Set<string>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const value = node as { kind?: string; name?: { value: string }; arguments?: readonly { value: { kind: string; name?: { value: string } } }[] };
    if (value.kind === Kind.DIRECTIVE && (value.name?.value === 'include' || value.name?.value === 'skip')) {
      for (const arg of value.arguments ?? []) if (arg.value.kind === Kind.VARIABLE && arg.value.name) names.add(arg.value.name.value);
      return;
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === 'object') visit(child);
    }
  };
  visit(ast);
  return [...names].sort();
}

/**
 * The condition under which a query is not sent, in source terms, for `tactiql print`:
 * `!signedIn`, `!a || !b`. `expressions` are the variables' source expressions.
 */
export function skipCondition(info: SkipInfo, expressions: ReadonlyMap<string, string>): string {
  const negate = (name: string): string => {
    const expression = expressions.get(name) ?? `$${name}`;
    // The compiler writes a guard as `!!(x)` or `!(x)`, or several joined by `&&`.
    const positive = inside(expression, '!!(');
    if (positive !== undefined) return `!${wrap(positive)}`;
    const negative = inside(expression, '!(');
    if (negative !== undefined) return wrap(negative);
    return `!(${expression})`;
  };
  const wrap = (text: string) => (/^[\w$.?]+$/.test(text) ? text : `(${text})`);
  const parts = info.unless.map((list) => {
    const failed = list.map(negate);
    return failed.length === 1 || info.unless.length === 1 ? failed.join(' || ') : `(${failed.join(' || ')})`;
  });
  return parts.join(' && ');
}

/** `x` when `text` is `prefix` + `x` + `)` with the parentheses matching; undefined otherwise. */
function inside(text: string, prefix: string): string | undefined {
  if (!text.startsWith(prefix) || !text.endsWith(')')) return undefined;
  let depth = 1;
  for (let index = prefix.length; index < text.length; index++) {
    const char = text[index];
    if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return index === text.length - 1 ? text.slice(prefix.length, -1) : undefined;
    // A string may hold parentheses: not worth reading it.
    else if (char === '"' || char === "'" || char === '`') return undefined;
  }
  return undefined;
}
