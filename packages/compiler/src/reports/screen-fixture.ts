/**
 * `tactiql print --fixture` of a function that starts queries: the `mockClient()` call to render it on, with a
 * result for each operation it starts, made the way `fixture.ts` makes a component's fixture.
 */
import {
  getNamedType,
  isNonNullType,
  Kind,
  parse,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { Compiler } from '../compiler/compiler.ts';
import type { OperationIR } from '../ir.ts';
import { modulesNamingFunction } from './scope.ts';
import { applies, argumentsOf, type Collecting, depth, type FixtureOptions, keyPlaceholder, pageVariables, placeholder, print, typename, type Value } from './fixture.ts';

/** `print --fixture` of a function that starts queries: the `mockClient()` call to render it on. */
export interface ScreenFixture {
  component: string;
  file: string;
  /** `mockClient({ query: { ... }, mutation: { ... }, subscription: { ... } })`, from the generated `graphql.testing.ts`. */
  code: string;
  /** The operations the fixture answers: the function's and those started below it. */
  operations: string[];
  needs?: string[];
  types?: string[];
  /** Other modules with a screen of this name: name the module to print one of them. */
  others?: string[];
  /**
   * The module-level `connect(client)` calls of the modules whose operations the screen starts
   * (a definition run by a live query or a preload runs on that api, whatever Provider is
   * above): the api, the client's name, the module that declares the client, and what holds
   * it: a `signal`, which a test sets to the fixture client (`client.value = mockClient(fixture)`);
   * a `computed`, which a test cannot set; a `value`, made once.
   */
  clients?: { file: string; api: string; client: string; declaredIn: string; holds: 'signal' | 'computed' | 'value' }[];
  /**
   * The props the screen must be given (`<CharacterList filter={...} />`): each with its type,
   * a value of it to start from (none where the compiler has none to write), and the
   * variables of its operations it becomes (`$filter of CharacterList_feedPagesQuery`), which
   * the fixture answers whatever their value.
   */
  props?: { name: string; type: string; value?: string; variables?: string[] }[];
}

/** `const api = connect(client)` at the top level of a module. */
const MODULE_CONNECT = /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*connect\(\s*([A-Za-z_$][\w$]*)\s*\)/gm;

/** The module a relative import names, among the project's files. */
function importedModule(compiler: Compiler, from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, ...['.ts', '.tsx', '.mts', '.js', '.jsx'].map((ext) => base + ext), ...['/index.ts', '/index.tsx'].map((ext) => base + ext)]) {
    if (existsSync(candidate) && compiler.analyze(candidate)) return candidate;
  }
  return undefined;
}

/** Where a module's binding is declared: this module, or the module it imports it from (one step), with the name it has there. */
function declarationOf(compiler: Compiler, file: string, name: string): { file: string; name: string } {
  const text = compiler.analyze(file)?.sourceText ?? '';
  for (const match of text.matchAll(/import\s*(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    for (const part of match[1]!.split(',')) {
      const [imported, local] = part.trim().split(/\s+as\s+/);
      if ((local ?? imported)?.trim() !== name) continue;
      const module = importedModule(compiler, file, match[2]!);
      if (module) return { file: module, name: imported!.trim() };
    }
  }
  return { file, name };
}

/** The module-level `connect(client)` calls of these modules (see `ScreenFixture.clients`). Read off their text: a hint, not a proof. */
function moduleClients(compiler: Compiler, files: readonly string[]): NonNullable<ScreenFixture['clients']> {
  const out: NonNullable<ScreenFixture['clients']> = [];
  for (const file of new Set(files)) {
    const text = compiler.analyze(file)?.sourceText ?? '';
    for (const match of text.matchAll(MODULE_CONNECT)) {
      const declared = declarationOf(compiler, file, match[2]!);
      const there = compiler.analyze(declared.file)?.sourceText ?? '';
      const made = new RegExp(`(?:const|let)\\s+${declared.name}\\b[^=\\n]*=\\s*(signal|computed)\\s*[<(]`).exec(there)?.[1];
      out.push({ file, api: match[1]!, client: match[2]!, declaredIn: declared.file, holds: made === 'signal' || made === 'computed' ? made : 'value' });
    }
  }
  return out;
}

export interface ScreenFixtureOptions extends FixtureOptions {
  /** The modules to look for the function in (another module's function of the same name is a different screen); every module when absent. */
  files?: readonly string[] | undefined;
}

/**
 * The fixture of a screen: the smallest roots that answer every operation the function
 * starts and every one started below it, in the functions it renders or calls (components,
 * hooks, definitions it runs, mutations its handlers send), as one `mockClient({ ... })`
 * call. Read off the documents the operations send, so it has what the mock client will
 * select: each field by its name
 * (a plain value answers every alias and argument), lists of one, the placeholders of
 * `mock()` fixtures; an interface or union as one of its types, with `__typename` and a
 * comment naming the others. A subscription's field yields one event. Undefined when the
 * function starts nothing, there or below.
 */
export function screenFixtureOf(compiler: Compiler, name: string, options: ScreenFixtureOptions = {}): ScreenFixture | undefined {
  if (options.files?.length) return screenFrom(compiler, name, options.files, options);
  // Each module's function of this name is a screen of its own: the first that starts a query, the others named.
  const screens = modulesNamingFunction(compiler, name).flatMap((file) => {
    if (!compiler.analyze(file)?.screenOf(name)) return [];
    const screen = screenFrom(compiler, name, [file], options);
    return screen ? [screen] : [];
  });
  const [first, ...others] = screens;
  return first && (others.length ? { ...first, others: others.map((screen) => screen.file) } : first);
}

function screenFrom(compiler: Compiler, name: string, starts: readonly string[], options: FixtureOptions): ScreenFixture | undefined {
  const queue: { file: string; name: string }[] = starts.map((file) => ({ file, name }));
  const seen = new Set<string>();
  const operations = new Map<string, OperationIR>();
  let file: string | undefined;
  for (let index = 0; index < queue.length; index++) {
    const entry = queue[index]!;
    const key = `${entry.file}#${entry.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const analysis = compiler.analyze(entry.file);
    const screen = analysis?.screenOf(entry.name);
    if (!screen) continue;
    if (index < starts.length) file ??= entry.file;
    for (const operation of screen.operations) operations.set(operation.name, operation);
    for (const reference of screen.references) {
      if (!reference.definition) {
        queue.push({ file: reference.file, name: reference.name });
        continue;
      }
      const operation = compiler.analyze(reference.file)?.operations.find((candidate) => candidate.definition === reference.name);
      if (operation) operations.set(operation.name, operation);
    }
  }
  // Queries, mutations and subscriptions; a nested feed's later pages are not asked for by rendering (page one rides in its parent).
  const started = [...operations.values()].filter((operation) => operation.operation !== 'query' || !operation.feed);
  if (!file || !started.length) return undefined;
  const roots = new Map<string, Map<string, Value>>();
  const context: Collecting = { compiler, options, typeOf: new WeakMap(), spread: new WeakMap(), types: new Set(), needs: [], ids: new Map(), idOf: new WeakMap() };
  for (const operation of started.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const document = parse(compiler.link(operation).document);
    const fragments = new Map(document.definitions.filter((definition) => definition.kind === Kind.FRAGMENT_DEFINITION).map((definition) => [definition.name.value, definition]));
    const definition = document.definitions.find((candidate) => candidate.kind === Kind.OPERATION_DEFINITION);
    const rootType = { query: compiler.schema.queryType, mutation: compiler.schema.mutationType, subscription: compiler.schema.subscriptionType }[operation.operation];
    if (!definition || !rootType) continue;
    const root = roots.get(operation.operation) ?? new Map<string, Value>();
    roots.set(operation.operation, root);
    context.pageVariables = pageVariables(compiler, operation);
    collectDocument(context, definition.selectionSet, rootType, root, fragments, []);
  }
  const top = new Map<string, Value>();
  const query = roots.get('query');
  if (query) top.set('query', { kind: 'object', fields: query, list: 0 });
  const mutation = roots.get('mutation');
  if (mutation) top.set('mutation', { kind: 'object', fields: mutation, list: 0 });
  const subscription = roots.get('subscription');
  if (subscription) {
    // Each subscription field yields one event, then waits: what a screen shows once one came in.
    const events = new Map<string, Value>();
    for (const [field, value] of subscription) events.set(field, { kind: 'leaf', text: `async function* () { yield ${print({ ...value, list: value.list }, '    ')}; }`, list: 0 });
    top.set('subscription', { kind: 'object', fields: events, list: 0 });
  }
  const clients = moduleClients(compiler, started.map((operation) => operation.file));
  const props = (compiler.analyze(file)?.propsOf(name) ?? []).map((prop) => {
    const variables = started.filter((operation) => operation.file === file).flatMap((operation) =>
      operation.variables.filter((variable) => mentions(variable.expr, prop.name)).map((variable) => `$${variable.name.replace(/^[$]/, '')} of ${operation.name}`));
    return { ...prop, ...(variables.length ? { variables } : {}) };
  });
  return {
    component: name,
    file,
    code: `mockClient(${print({ kind: 'object', fields: top, list: 0 }, '')})`,
    operations: started.map((operation) => operation.name),
    ...(context.needs.length ? { needs: context.needs } : {}),
    ...(context.types.size ? { types: [...context.types].sort() } : {}),
    ...(clients.length ? { clients } : {}),
    ...(props.length ? { props } : {}),
  };
}

/** Whether an expression reads a name: `filter`, `filter.name`, not `other.filter`. */
function mentions(expression: string, name: string): boolean {
  let at = expression.indexOf(name);
  while (at >= 0) {
    const before = expression[at - 1];
    const after = expression[at + name.length];
    if ((before === undefined || !/[\w$.]/.test(before)) && (after === undefined || !/[\w$]/.test(after))) return true;
    at = expression.indexOf(name, at + 1);
  }
  return false;
}

/** The object type a fixture's object of `declared` is printed as: itself, the one asked for, the first a type condition in the selection names. */
function chooseDocumentType(context: Collecting, declared: string, selections: readonly SelectionNode[], fragments: ReadonlyMap<string, FragmentDefinitionNode>): string {
  const { schema } = context.compiler;
  const possible = schema.possibleTypes(declared);
  if (!schema.isAbstract(declared) || !possible.length) return declared;
  for (const type of possible) context.types.add(type);
  const asked = context.options.type;
  if (asked !== undefined && possible.includes(asked)) return asked;
  const conditions = (nodes: readonly SelectionNode[], depth = 0): string[] => nodes.flatMap((node) => {
    if (node.kind === Kind.INLINE_FRAGMENT) return [...(node.typeCondition ? [node.typeCondition.name.value] : []), ...conditions(node.selectionSet.selections, depth + 1)];
    if (node.kind === Kind.FRAGMENT_SPREAD && depth < 8) {
      const fragment = fragments.get(node.name.value);
      return fragment ? [fragment.typeCondition.name.value, ...conditions(fragment.selectionSet.selections, depth + 1)] : [];
    }
    return [];
  });
  return conditions(selections).find((condition) => possible.includes(condition)) ?? possible[0]!;
}

function collectDocument(
  context: Collecting,
  set: SelectionSetNode,
  declared: string,
  into: Map<string, Value>,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  path: readonly string[],
): void {
  const { schema } = context.compiler;
  let type = context.typeOf.get(into);
  if (type === undefined) {
    type = chooseDocumentType(context, declared, set.selections, fragments);
    context.typeOf.set(into, type);
    if (schema.isAbstract(declared)) into.set('__typename', typename(context, declared, type));
  }
  const visited = new Set<string>();
  const walk = (selections: readonly SelectionNode[]) => {
    for (const node of selections) {
      if (node.kind === Kind.INLINE_FRAGMENT) {
        if (!node.typeCondition || applies(context, node.typeCondition.name.value, type)) walk(node.selectionSet.selections);
        continue;
      }
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(node.name.value);
        if (fragment && !visited.has(fragment.name.value) && applies(context, fragment.typeCondition.name.value, type)) {
          visited.add(fragment.name.value);
          walk(fragment.selectionSet.selections);
        }
        continue;
      }
      const name = node.name.value;
      // The mock client writes `__typename` of a type that can be only one.
      if (name === '__typename') continue;
      const definition = schema.field(type, name);
      if (!definition) continue;
      const list = depth(definition.type);
      const nullable = !isNonNullType(definition.type);
      if (node.selectionSet) {
        const existing = into.get(name);
        const fields = existing?.kind === 'object' ? existing.fields : new Map<string, Value>();
        collectDocument(context, node.selectionSet, getNamedType(definition.type).name, fields, fragments, [...path, name]);
        const args = argumentsOf(context, definition.args, node.arguments ?? [], existing?.kind === 'object' ? existing.args : undefined);
        into.set(name, { kind: 'object', fields, list, ...(nullable ? { nullable } : {}), ...(args ? { args } : {}) });
      } else if (!into.has(name)) {
        const value = keyPlaceholder(context, into, type, name, definition.type) ?? placeholder(context.compiler, name, definition.type);
        if (value.needs) context.needs.push(`${[...path, name].join('.')}: ${value.needs}`);
        const boolean = getNamedType(definition.type).name === 'Boolean';
        into.set(name, { kind: 'leaf', text: value.text, list, ...(nullable ? { nullable } : {}), ...(boolean ? { boolean } : {}) });
      }
    }
  };
  walk(set.selections);
}
