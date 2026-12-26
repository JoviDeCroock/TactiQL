/**
 * The operation of `startPages`, and the paths its next pages are refetched from.
 */
import { getNamedType } from 'graphql';
import { askedAgain } from '../../link/again.ts';
import type { KeyedQuery } from '../analysis-results.ts';
import type { FnNode, KeyedMeta, NestedMeta, NestedPath, PagesMeta } from '../analysis-types.ts';
import { responsePath, shortHash } from '../analyze-functions.ts';
import { IS_TEMPORARY_BINDING, REPORTED } from '../analyze-tables.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast } from '../../checker/backend.ts';
import { START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type Argument, type JsLiteral, type OperationIR, type RootIR, type SelectionSet } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { printArguments } from '../../shared/print.ts';
import { refetchProblem } from '../../schema/schema.ts';
import { isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { nullishPart } from '../places/passed-arguments.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { createOperation, operationFor } from './operation-starts.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { resolve, union } from '../resolution/traced-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { functionOf } from '../fragment-arguments.ts';
import { addVariable, hoistText, isArrayCallback } from '../hoisting/page-parameters.ts';
import { canHoist } from '../hoisting/hoisted-arguments.ts';
import { bindingOf } from '../module/compiled-calls.ts';
import { selectField } from '../selections.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { pagesOf } from './definition-operations.ts';
import { literalOf } from '../places/defaults.ts';
import { prepare } from '../module/drive.ts';

/**
 * `startPages(page, next)`: one query operation, run once per page. Named after the
 * binding it is assigned to (`const feed = ...` in `Feed` is `Feed_feedPagesQuery`),
 * so that two lists in one component get names of their own.
 */
export function pagesOperation(mod: ModuleAnalysis, call: Ast.CallExpression): OperationIR | undefined {
  const k = mod.kind;
  const all = call.arguments.map((arg) => skipOuter(mod, arg));
  // `startPages(issue, (issue, after = null) => ..., next)`: schema data first, then the two functions.
  const source = all[0] && all[0].kind !== k.SpreadElement && !isFunctionLiteral(mod, all[0]) && all[1] && isFunctionLiteral(mod, all[1])
    ? call.arguments[0]!
    : undefined;
  const [page, then, options] = source ? all.slice(1) : all;
  const chain = pagingOf(mod, then, START_PAGES);
  if (!chain) return undefined;
  const next = chain.fn;
  const plain = !options || (options.kind !== mod.kind.SpreadElement && !isFunctionLiteral(mod, options));
  if (call.arguments.length > (source ? 4 : 3) || !plain || !page || !next || !isFunctionLiteral(mod, page) || !isFunctionLiteral(mod, next)) {
    reportAt(mod, 'error', codes.pagesCallbacks, call,
      `${START_PAGES}() takes two functions written inline: the page, (query, after = null) => query.field({ ..., after }), ` +
      'and the parameter of the page after one, (page, after) => ... or undefined (or { previous: (page, before) => ... } for a list ' +
      'read from its end). The compiler builds the query from the first one ' +
      'and computes its variables per page, so it has to see both. For a list that belongs to an entity, its data comes first: ' +
      `${START_PAGES}(issue, (issue, after = null) => issue.comments({ first: 10, after }), next).`);
    return undefined;
  }
  const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, what: string): boolean => {
    const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
    const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
    if (!flags && !rest && fn.parameters.length <= 2) return true;
    mod.rejectedPages.add(keyOf(fn));
    reportAt(mod, 'error', codes.pagesShape, rest ?? fn,
      `The ${what} of ${START_PAGES}() must be a plain function of at most two parameters, (query, after) for the page and ` +
      '(page, after) for the next parameter, without rest parameters, async or function*: it runs while rendering, once per page.');
    return false;
  };
  if (!shape(page, 'page function') || !shape(next, 'second function')) return undefined;
  // A source that may be missing has no first page to read: it is narrowed first, where a hook may still run.
  if (source && nullishPart(mod, typeAt(mod, source))) {
    mod.rejectedPages.add(keyOf(page)).add(keyOf(next));
    const text = textOf(mod, source);
    const type = withoutNullish(mod, typeAt(mod, source));
    const typeName = mod.checker.typeToString(type);
    const prop = /^[A-Z]\w*$/.test(typeName) ? `${typeName[0]!.toLowerCase()}${typeName.slice(1)}` : 'item';
    reportAt(mod, 'error', codes.pagesSourceNullable, source,
      `"${text}" may be ${nullishPart(mod, typeAt(mod, source))} (its type is ${mod.checker.typeToString(typeAt(mod, source))}), and ${START_PAGES}() ` +
      `reads the list's first page from it and later pages by its key: while it is missing there is no list. Start the feed in a component ` +
      `rendered once it is there, {${text} && <Feed ${prop}={${text}} />}, calling ${START_PAGES}(${prop}, (${prop}, after = null) => ...) in Feed ` +
      `with the prop typed ${typeName}.`);
    return undefined;
  }

  let holder: Ast.Node = call;
  while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
    holder.parent.kind === k.SatisfiesExpression || holder.parent.kind === k.NonNullExpression)) holder = holder.parent;
  const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
  const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
  const operation = createOperation(mod, call, 'query', `${binding}PagesQuery`, mod.schema.queryType!);
  const nested = source ? { source, refetchFrom: refetchFromIn(mod, options) } : undefined;
  mod.operationMeta.get(operation)!.pages = { kind: 'pages', page, next, param: page.parameters[1], nested, stableUnder: stableUnderIn(mod, options), ...(chain.previous ? { previous: true } : {}) };
  return operation;
}

/**
 * The second argument of `startPages()` and `definePages()`: the function itself, or an object
 * `{ next }` or `{ previous }` holding it (a list read from its end). Undefined once reported:
 * both together (TACTIQL1295), a feed pages one way for now.
 */
export function pagingOf(mod: ModuleAnalysis, then: Ast.Node | undefined, entry: string): { fn: Ast.Node | undefined; previous: boolean } | undefined {
  const k = mod.kind;
  if (!then || then.kind !== k.ObjectLiteralExpression) return { fn: then, previous: false };
  const properties = (then as Ast.ObjectLiteralExpression).properties;
  const named = (name: string) => properties.find((property) =>
    property.kind === k.PropertyAssignment && nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === name) as Ast.PropertyAssignment | undefined;
  const next = named('next');
  const previous = named('previous');
  if (next && previous) {
    reportAt(mod, 'error', codes.pagesBothWays, then,
      `A feed pages one way for now: ${entry}() takes { next } or { previous }, not both. { previous } reads a list from its end ` +
      '(a chat, a log: it opens at the newest entries and loadPrevious() reads older ones); { next } reads it from its start. For both ' +
      'directions around an entry in the middle, start two feeds from its cursor, one with { previous } and one with { next }.',
      { recipe: 'one-direction' });
    return undefined;
  }
  const chosen = properties.length === 1 ? previous ?? next : undefined;
  // Anything else (another property, a method) is not a function the compiler sees: reported as one.
  return { fn: chosen ? skipOuter(mod, chosen.initializer) : undefined, previous: !!previous && chosen === previous };
}

/** A `startPages()` options' `stableUnder`, as `PagesMeta` has it. */
export function stableUnderIn(mod: ModuleAnalysis, options: Ast.Node | undefined): readonly string[] | 'none' | 'unknown' {
  const k = mod.kind;
  if (!options) return 'none';
  if (options.kind !== k.ObjectLiteralExpression) return 'unknown';
  let found: readonly string[] | 'none' | 'unknown' = 'none';
  for (const property of (options as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.SpreadAssignment) return 'unknown';
    if (property.kind === k.ShorthandPropertyAssignment && nameOfProperty(mod, (property as Ast.ShorthandPropertyAssignment).name) === 'stableUnder') return 'unknown';
    if (property.kind !== k.PropertyAssignment) continue;
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    if (name === undefined) return 'unknown';
    if (name !== 'stableUnder') continue;
    const value = skipOuter(mod, (property as Ast.PropertyAssignment).initializer);
    if (value.kind !== k.ArrayLiteralExpression) return 'unknown';
    const fields: string[] = [];
    for (const element of (value as Ast.ArrayLiteralExpression).elements) {
      const item = skipOuter(mod, element);
      if (item.kind !== k.StringLiteral && item.kind !== k.NoSubstitutionTemplateLiteral) return 'unknown';
      fields.push((item as Ast.StringLiteral).text);
    }
    found = fields;
  }
  return found;
}

/** The `refetchFrom` function literal of a nested feed's options object. */
function refetchFromIn(mod: ModuleAnalysis, options: Ast.Node | undefined): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
  const k = mod.kind;
  if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
  for (const property of (options as Ast.ObjectLiteralExpression).properties) {
    if (property.kind !== k.PropertyAssignment || nameOfProperty(mod, (property as Ast.PropertyAssignment).name) !== 'refetchFrom') continue;
    const value = skipOuter(mod, (property as Ast.PropertyAssignment).initializer);
    return isFunctionLiteral(mod, value) ? (value as Ast.ArrowFunction) : undefined;
  }
  return undefined;
}

/** The `refetchFrom` property of a nested feed's options, when it is not a function written there (reported). */
function refetchFromProperty(mod: ModuleAnalysis, options: Ast.Node | undefined): Ast.PropertyAssignment | undefined {
  const k = mod.kind;
  if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
  return (options as Ast.ObjectLiteralExpression).properties.find((property) =>
    (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) &&
    nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === 'refetchFrom') as Ast.PropertyAssignment | undefined;
}

/**
 * The refetch path of a nested feed, built once: none for the query root itself; the
 * call's `refetchFrom`; the config's `refetch` field for the type; `node(id:)` for a type
 * that implements Node. Reported at the call when there is none.
 */
export function nestedPath(mod: ModuleAnalysis, operation: OperationIR, meta: PagesMeta): NestedPath | undefined {
  const nested = meta.nested!;
  if (nested.path !== undefined) return nested.path ?? undefined;
  nested.path = null;
  const built = buildNestedPath(mod, operation, meta, nested);
  nested.path = built ?? null;
  if (built) {
    const parent = resolve(mod, nested.source).targets[0]?.root.name ?? '';
    operation.feed = { path: built.path, keys: built.keys, type: built.type, via: built.via, parent };
  }
  return built;
}

/** An expression's text as the object of a member access (`${text}.id`): in parentheses unless a name or a member. */
function memberBase(mod: ModuleAnalysis, node: Ast.Node, text: string): string {
  const k = mod.kind;
  const kind = node.kind;
  return kind === k.Identifier || kind === k.PropertyAccessExpression || kind === k.ElementAccessExpression || kind === k.ParenthesizedExpression || kind === k.ThisKeyword
    ? text
    : `(${text})`;
}

/** `startQuery(x)` where `x` is typed as an object of the schema (not options, not a definition). */
export function isKeyedSource(mod: ModuleAnalysis, arg: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, arg);
  if (node.kind === k.SpreadElement || node.kind === k.ObjectLiteralExpression) return false;
  const carried = carriedAt(mod, arg);
  return carried.length > 0 && !carried.includes(mod.schema.queryType!);
}

/**
 * How `startQuery(todo)` reads `todo` again: its key fields become the variables of a root
 * field that takes them, the config's `refetch` field for the type or `node(id:)`, as later
 * pages of `startPages(author, ...)` are read (see `buildNestedPath`). Reported at the call
 * when there is no way. The root field is under `@include` of a variable that says every key is
 * one the server gave (not `temporaryId()`'s): with one that is not, nothing is sent.
 */
export function keyedPath(mod: ModuleAnalysis, operation: OperationIR): NestedPath | undefined {
  const meta = mod.operationMeta.get(operation)!;
  const keyed = meta.keyed!;
  if (keyed.path !== undefined) return keyed.path ?? undefined;
  keyed.path = null;
  const built = buildKeyedPath(mod, operation, meta.call, keyed);
  keyed.path = built ?? null;
  return built;
}

/** The `startQuery(todo)` calls of this module that compile (see `keyedPath`). */
export function keyedQueries(mod: ModuleAnalysis): KeyedQuery[] {
  const out: KeyedQuery[] = [];
  for (const operation of mod.operations) {
    const meta = mod.operationMeta.get(operation);
    const path = meta?.keyed && keyedPath(mod, operation);
    if (!meta?.keyed || !path) continue;
    const fn = functionOf(mod, meta.call);
    out.push({
      operation,
      component: (fn && functionName(mod, fn as FnNode)) ?? operation.name,
      text: textOf(mod, meta.keyed.source),
      fragments: meta.keyed.fragments ?? [],
      keys: path.keys,
    });
  }
  return out;
}

function buildKeyedPath(mod: ModuleAnalysis, operation: OperationIR, call: Ast.CallExpression, keyed: KeyedMeta): NestedPath | undefined {
  const { source } = keyed;
  const queryType = mod.schema.queryType!;
  const text = textOf(mod, source);
  const fn = functionOf(mod, call);
  const own = (fn && functionName(mod, fn as FnNode)) ?? 'this component';
  // In a list's callback, one call per item: a hook in a loop.
  if (fn && isArrayCallback(mod, fn)) {
    reportAt(mod, 'error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) runs once per item here, in a callback of the list, and ${START_QUERY}() is a hook, which runs the same ` +
      `number of times on every render. Render each item with a component of its own and call ${START_QUERY}(${text.split('.').pop()}) in it: ` +
      `{items.map((item) => <Row key={item.id} item={item} />)}.`, { recipe: 'row-component' });
    return undefined;
  }
  const value = resolve(mod, source);
  const typenames = carriedAt(mod, source);
  keyed.fragments = [...new Set(value.targets.flatMap((target) => (target.root.kind === 'fragment' ? [target.root.name] : [])))];
  if (!value.targets.length) {
    if (value.why === REPORTED) return undefined;
    reportAt(mod, 'error', codes.keyedNotHere, source,
      `${START_QUERY}(${text}) reads "${text}" again by its key, and the compiler cannot tell where "${text}" comes from, so not which key ` +
      `to send. Pass schema data ${own} was given: a prop or parameter typed with a schema type (todo: Todo).` + (value.why ? ` (${value.why})` : ''), { recipe: 'given-object' });
    return undefined;
  }
  if (!canHoist(mod, source, operation)) {
    reportAt(mod, 'error', codes.keyedNotHere, source,
      `"${text}" must be known where ${START_QUERY}() is called, because its key is what the query sends: pass a prop or parameter of ` +
      `${own}, or a const read from data before the call, without calling functions.`, { recipe: 'given-object' });
    return undefined;
  }
  const type = typenames.length === 1 ? typenames[0]! : mod.schema.typeConditionFor(typenames);
  if (!type) {
    reportAt(mod, 'error', codes.keyedNotHere, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be: ` +
      `pass one object of one type.`, { recipe: 'given-object' });
    return undefined;
  }
  const keyless = typenames.find((one) => mod.host.keyless(one));
  if (keyless !== undefined) {
    reportAt(mod, 'error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) reads ${keyless} again by its key, and the config says ${keyless} has none (keys: { ${keyless}: null }), so ` +
      `nothing says which ${keyless} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query of the component ` +
      `that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
    return undefined;
  }
  // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
  // Anything but a plain name is evaluated once, as the source does: the key variables read the object's binding (see `queryEdit`).
  if (skipOuter(mod, source).kind !== mod.kind.Identifier) keyed.once ??= bindingOf(mod, '$tactiql_object');
  const sourceText = keyed.once ?? memberBase(mod, source, hoistText(mod, source));
  // `members`: a union's (or an interface's without the key), each of which node(id:) can ask: the keys are selected on each.
  const byKey = (name: string, via: string, members?: readonly string[]): NestedPath | undefined => {
    const field = mod.schema.field(queryType, name)!;
    const keys = field.args.map((arg) => arg.name);
    const identity = mod.host.identityOf(type);
    const missing = members ? [] : keys.filter((key) => !mod.schema.field(type, key) && !(key === 'id' && identity.includes('id')));
    if (!keys.length || missing.length) {
      reportAt(mod, 'error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${type} again by its key, and ${name}(...) takes ${keys.length ? keys.join(', ') : 'no argument'}, ` +
        `${missing.length ? `which ${type} has no field for (${missing.join(', ')})` : 'so nothing says which one'}. ` +
        `Name a Query field that takes ${type}'s key fields in the config: refetch: { ${type}: '<field>' }.`, { recipe: 'config-refetch' });
      return undefined;
    }
    const args: Argument[] = field.args.map((arg) => ({
      name: arg.name,
      value: { kind: 'variable', name: addVariable(mod, operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
    }));
    const key = `${name}_${shortHash(printArguments(args))}`;
    const real = keys.map((key) => `!${bindingOf(mod, IS_TEMPORARY_BINDING)}(${sourceText}.${key})`).join(' && ');
    mod.guardNames.set(real, 'keyed');
    mod.usesAgain = true;
    const node = { key, name, args, set: createSelectionSet(mod.schema.compositeFieldType(field)!), cond: new Set([real]), note: `how ${operation.name} finds its entity` };
    operation.set.fields.set(key, node);
    let entity = node.set!;
    if (entity.type !== type) {
      let inline = entity.inline.get(type);
      if (!inline) entity.inline.set(type, (inline = createSelectionSet(type)));
      entity = inline;
    }
    for (const name of keys) {
      selectField(mod, value.targets, typenames, name, source);
      for (const member of members ?? [undefined]) {
        let set = entity;
        if (member !== undefined) {
          let inline = entity.inline.get(member);
          if (!inline) entity.inline.set(member, (inline = createSelectionSet(member)));
          set = inline;
        }
        if (!set.fields.has(name)) set.fields.set(name, { key: name, name, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
      }
    }
    return { entity, path: [key], keys, type, via };
  };
  const configured = mod.host.refetchFieldOf(type);
  if (configured !== undefined) {
    const problem = refetchProblem(mod.schema, type, configured);
    if (problem) {
      reportAt(mod, 'error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
      return undefined;
    }
    return byKey(configured, `config:${configured}`);
  }
  const node = mod.schema.field(queryType, 'node');
  if (node && !refetchProblem(mod.schema, type, 'node') && mod.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
    return byKey('node', 'node');
  }
  // A union (no fields of its own): node(id:) with a fragment per member, when every member can be asked so.
  if (node && mod.schema.isAbstract(type) && refetchProblem(mod.schema, type, 'node')) {
    const nodeType = getNamedType(node.type).name;
    const members = mod.schema.possibleTypes(type);
    const problemOf = (member: string) => mod.schema.possibleTypes(nodeType).includes(member)
      ? refetchProblem(mod.schema, member, 'node')
      : `${member} does not implement ${nodeType}.`;
    const stuck = members.find((member) => problemOf(member) !== undefined);
    if (stuck === undefined) return byKey('node', 'node', members);
    reportAt(mod, 'error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) reads ${type} again by its key, through node(id:) as each of its members, and ${stuck}, one of them, cannot be ` +
      `asked so: ${problemOf(stuck)} Make ${stuck} implement ${nodeType} with an id, or read what ${own} shows from "${text}" itself: it comes ` +
      `with the query of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
    return undefined;
  }
  // What the config could name (a Query field that returns the type and takes only fields of it), or nothing at all.
  const way = askedAgain(mod.schema, type, undefined);
  if ('none' in way && !mod.host.identityOf(type).length) {
    reportAt(mod, 'error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) reads ${type} again by its key, and ${type} has none: no id, and no Query field takes fields of it as ` +
      `arguments, so nothing says which ${type} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query ` +
      `of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
    return undefined;
  }
  const line = 'config' in way ? way.config : `refetch: { ${type}: '${graphqlName(type[0]!.toLowerCase() + type.slice(1))}' }`;
  reportAt(mod, 'error', codes.keyedNotHere, call,
    `${START_QUERY}(${text}) reads ${type} again by its key, and the compiler finds no way to: ${type} does not implement Node with a ` +
    `node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ${line} ` +
    `(a Query field that returns ${type} and takes its key fields as arguments).`, { recipe: 'config-refetch' });
  return undefined;
}

function buildNestedPath(mod: ModuleAnalysis, operation: OperationIR, meta: PagesMeta, nested: NestedMeta): NestedPath | undefined {
  const { source } = nested;
  const { call } = mod.operationMeta.get(operation)!;
  const queryType = mod.schema.queryType!;
  const value = resolve(mod, source);
  const typenames = carriedAt(mod, source);
  const text = textOf(mod, source);
  const own = functionName(mod, functionOf(mod, call) as FnNode) ?? 'this function';
  if (!value.targets.length || !typenames.length) {
    if (value.why === REPORTED) return undefined;
    reportAt(mod, 'error', codes.pagesSource, source,
      `"${text}" is not schema data ${own} received, so ${START_PAGES}() cannot read its first page from the query it comes from. ` +
      `Pass a parameter or prop typed with a schema type (issue: Issue), data from ${START_QUERY}() in ${own}, or the query root; ` +
      `for a list of its own, leave it out: ${START_PAGES}((query, after = null) => query.field({ ..., after }), next).` +
      (value.why ? ` (${value.why})` : ''));
    return undefined;
  }
  // Its key becomes a variable of every later page: it must be known when the list starts.
  if (!canHoist(mod, source, operation)) {
    reportAt(mod, 'error', codes.pagesSource, source,
      `"${text}" must be known where ${START_PAGES}() is called, because later pages are asked for with its key: pass a parameter ` +
      `of ${own}, or a const read from data before the call, without calling functions.`);
    return undefined;
  }
  if (value.targets.every((target) => target.root.kind === 'operation' && target.set === target.root.set && target.set.type === queryType)) {
    return { entity: operation.set, path: [], keys: [], type: queryType, via: 'root' };
  }
  const type = typenames.length === 1 ? typenames[0]! : mod.schema.typeConditionFor(typenames);
  if (!type) {
    reportAt(mod, 'error', codes.pagesSource, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be.`);
    return undefined;
  }
  // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
  const sourceText = memberBase(mod, source, hoistText(mod, source));
  const entityIn = (set: SelectionSet): SelectionSet => {
    if (set.type === type) return set;
    let inline = set.inline.get(type);
    if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
    return inline;
  };
  const selectKeys = (keys: readonly string[], entity: SelectionSet) => {
    for (const key of keys) {
      selectField(mod, value.targets, typenames, key, source);
      if (!entity.fields.has(key)) entity.fields.set(key, { key, name: key, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
    }
  };
  /** A root field taking the entity's key fields: `node(id: $id)`, `issue(number: $number)`. */
  const byKey = (name: string, via: string): NestedPath => {
    const field = mod.schema.field(queryType, name)!;
    const args: Argument[] = field.args.map((arg) => ({
      name: arg.name,
      value: { kind: 'variable', name: addVariable(mod, operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
    }));
    const key = args.length ? `${name}_${shortHash(printArguments(args))}` : name;
    let node = operation.set.fields.get(key);
    if (!node) operation.set.fields.set(key, (node = { key, name, args, set: createSelectionSet(mod.schema.compositeFieldType(field)!), cond: null, note: `how ${operation.name} finds its entity` }));
    const entity = entityIn(node.set!);
    const keys = field.args.map((arg) => arg.name);
    selectKeys(keys, entity);
    return { entity, path: [key], keys, type, via };
  };

  if (nested.refetchFrom) return refetchFromPath(mod, operation, nested.refetchFrom, type, entityIn, selectKeys);
  const property = refetchFromProperty(mod, call.arguments[3]);
  if (property) {
    reportAt(mod, 'error', codes.refetchFromType, property,
      `Write refetchFrom as a function in the call, refetchFrom: (query) => query.field({ ... }), so the compiler can build the query of ` +
      'later pages from it.');
    return undefined;
  }
  const configured = mod.host.refetchFieldOf(type);
  if (configured !== undefined) {
    const problem = refetchProblem(mod.schema, type, configured);
    if (problem) {
      reportAt(mod, 'error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
      return undefined;
    }
    return byKey(configured, `config:${configured}`);
  }
  const node = mod.schema.field(queryType, 'node');
  if (node && !refetchProblem(mod.schema, type, 'node') && mod.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
    return byKey('node', 'node');
  }
  // No lookup by key: later pages read the entity again by the path each parent's query
  // took to it, replayed with the values that request was sent with (see `derivedRoutes`
  // in operation-link.ts, which reports TACTIQL1165 for a path it cannot replay). The entity's key
  // fields are selected on both sides: the runtime checks later pages against page one.
  const candidate = Object.values(mod.schema.schema.getQueryType()!.getFields()).find((field) =>
    mod.schema.possibleTypes(getNamedType(field.type).name).includes(type));
  const name = candidate?.name ?? graphqlName(type[0]!.toLowerCase() + type.slice(1));
  const args = candidate?.args.length ? `{ ${candidate.args.map((arg) => `${arg.name}: ${text}.${arg.name}`).join(', ')} }` : `{ ... }`;
  const entity = createSelectionSet(type);
  const keys = mod.host.identityOf(type);
  selectKeys(keys, entity);
  operation.derived = {
    entity,
    advice: `${type} does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ` +
      `refetch: { ${type}: '${name}' } (a Query field that returns ${type} and takes its key fields as arguments), or give the call one, ` +
      `{ refetchFrom: (query) => query.${name}(${args}) }.`,
  };
  return { entity, path: [], keys, type, via: 'path' };
}

/** The path `refetchFrom` returns: the entity of its type in the pages operation, with its key fields. */
function refetchFromPath(mod: ModuleAnalysis, 
  operation: OperationIR,
  fn: Ast.ArrowFunction | Ast.FunctionExpression,
  type: string,
  entityIn: (set: SelectionSet) => SelectionSet,
  selectKeys: (keys: readonly string[], entity: SelectionSet) => void,
): NestedPath | undefined {
  const returned = union(mod, returnsOf(mod, fn));
  const sets = returned.targets.filter((target) => target.root === operation).map((target) => target.set);
  const set = sets.find((candidate) => mod.schema.possibleTypes(candidate.type).includes(type) || candidate.type === type);
  if (!set) {
    const got = sets.length ? sets.map((candidate) => candidate.type).join(' | ') : 'nothing read from the query it is given';
    reportAt(mod, 'error', codes.refetchFromType, fn,
      `refetchFrom must return the ${type} the list belongs to, read from the query it is given, and returns ${got}. ` +
      `Read it by a root field: refetchFrom: (query) => query.${graphqlName(type[0]!.toLowerCase() + type.slice(1))}({ ... }).`);
    return undefined;
  }
  const entity = entityIn(set);
  const path = responsePath(operation.set, set);
  if (!path) return undefined;
  const keys = mod.host.identityOf(type);
  selectKeys(keys, entity);
  return { entity, path, keys, type, via: 'refetchFrom' };
}

/**
 * The value an expression of a nested feed's page function has where page one is read
 * (any root but its pages operation): the page parameter at its default. Undefined for
 * any other expression; null when the default is not a constant (reported at the default).
 */
export function pageDefault(mod: ModuleAnalysis, expression: Ast.Node, root: RootIR): { value: JsLiteral } | null | undefined {
  const k = mod.kind;
  const names: string[] = [];
  let node = skipOuter(mod, expression);
  while (node.kind === k.PropertyAccessExpression) {
    names.unshift((node as Ast.PropertyAccessExpression).name.text);
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
  let parameter: Ast.Node | undefined = declaration;
  const path: string[] = [];
  let plain = true;
  while (parameter && parameter.kind === k.BindingElement) {
    const element = parameter as Ast.BindingElement;
    if (element.parent.kind !== k.ObjectBindingPattern || element.initializer) plain = false;
    path.unshift(nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName) ?? '');
    parameter = element.parent.parent;
  }
  if (parameter?.kind !== k.Parameter) return undefined;
  const pages = pagesOf(mod, parameter.parent);
  if (!pages || pages.role !== 0 || !pages.meta.nested || !same(pages.meta.param, parameter) || pages.operation === root) return undefined;
  if (!plain) return null;
  const initializer = (parameter as Ast.ParameterDeclaration).initializer;
  let value = initializer ? literalOf(mod, initializer)?.value : undefined;
  for (const name of [...path, ...names]) {
    value = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, name) ? (value as Record<string, JsLiteral>)[name] : undefined;
  }
  return value === undefined ? null : { value };
}

/** The page function of a nested feed an expression is in. */
export function nestedPageAround(mod: ModuleAnalysis, expression: Ast.Node): PagesMeta | undefined {
  for (let node = expression.parent; node; node = node.parent) {
    if (!isFunctionLiteral(mod, node)) continue;
    const pages = pagesOf(mod, node);
    if (pages?.role === 0 && pages.meta.nested) return pages.meta;
  }
  return undefined;
}

/** The nested feed whose `refetchFrom` a function literal is. */
export function refetchFromOf(mod: ModuleAnalysis, fn: Ast.Node): { operation: OperationIR; meta: PagesMeta } | undefined {
  const k = mod.kind;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  let node: Ast.Node = fn;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const property = node.parent;
  if (property?.kind !== k.PropertyAssignment || nameOfProperty(mod, (property as Ast.PropertyAssignment).name) !== 'refetchFrom') return undefined;
  let options: Ast.Node = property.parent;
  while (options.parent && isWrapper(mod, options.parent)) options = options.parent;
  const call = options.parent;
  if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(skipOuter(mod, arg), skipOuter(mod, options)))) return undefined;
  if (!mod.collected && !mod.preparing) prepare(mod);
  const operation = operationFor(mod, call as Ast.CallExpression);
  const meta = operation && mod.operationMeta.get(operation)?.pages;
  return operation && meta?.nested && same(meta.nested.refetchFrom, fn) ? { operation, meta } : undefined;
}

