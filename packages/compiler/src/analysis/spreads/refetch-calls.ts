/**
 * `refetch()`, definitions handed on, and the `partial` option of a start.
 */
import type { Target } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { ERRORS_OF, REFETCH, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { type FragmentIR, type RootIR } from '../../ir.ts';
import { keyOf } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { resolve } from '../resolution/traced-values.ts';
import { keyedPath } from '../operations/pages-operations.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { definitionUse } from '../operations/definition-operations.ts';
import { bindingOf } from '../module/compiled-calls.ts';
import { nameOfProperty } from '../module-syntax.ts';

/**
 * `refetch(target)` runs the query `target` was returned by again: it has to be what
 * `startQuery()` or `startPages()` returned, which the runtime knows. Data read from
 * it, or handed to a component, is not, and selects nothing here either way.
 */
export function checkRefetch(mod: ModuleAnalysis, call: Ast.CallExpression, entry: string): void {
  const target = call.arguments[0];
  if (!target || target.kind === mod.kind.SpreadElement) return;
  const value = resolve(mod, target);
  const root = (t: Target) =>
    (t.root.kind === 'operation' && t.root.operation === 'query') || (t.root.kind === 'fragment' && mod.consumers.has(t.root));
  // What `startQuery(todo)` returned: the object, in its own operation's data (the runtime knows that operation by it).
  const keyed = (t: Target) => t.root.kind === 'operation' && !!mod.operationMeta.get(t.root)?.keyed && keyedPath(mod, t.root)?.entity === t.set;
  if (value.feed || (value.targets.length && value.targets.every((t) => (root(t) && t.set === t.root.set && t.set.type === mod.schema.queryType) || keyed(t)))) {
    if (entry === ERRORS_OF) checkPartial(mod, target, value.feed ? [value.feed] : value.targets.map((t) => t.root));
    return;
  }
  // What `startQuery(definition, arg)` returned: the runtime knows the request it came from. (Whether it
  // was started with `partial: true` is in its options, which `errorsOf` does not check here.)
  if (value.definition || (value.targets.length && value.targets.every((t) => mod.wholeResults.has(t.root as FragmentIR) && t.set === t.root.set))) {
    definitionHelper(mod, target, entry);
    return;
  }
  // A hook's feed, returned to its caller.
  if (!value.targets.length && value.lazy?.has('pages') && mod.facts.carried(typeAt(mod, target)).length) return;
  const does = entry === REFETCH ? 'which query to run again' : entry === ERRORS_OF ? 'which result\'s errors to return' : 'which query\'s data it asks about';
  reportAt(mod, 'error', codes.refetchTarget, target,
    `${entry}() takes what ${START_QUERY}() or ${START_PAGES}() returned (or a hook returned of it), so that it knows ${does}, ` +
    `and "${textOf(mod, target)}" is something else: data read from a query, or data a component received. ` +
    (entry === REFETCH
      ? 'Pass the query itself; a child component that needs to refresh its parent\'s query takes an onRefresh prop: ' +
        '<TodoList todos={todos} onRefresh={() => refetch(query)} />.'
      : `Pass the query itself, where it starts; a child component that needs to know takes it as a prop computed there.`));
}

/**
 * `errorsOf(name)`, `isStale(name)` or `refetch(name)` on what `startQuery(definition, arg)`
 * returned. The runtime knows an object it handed out by its identity, which a string, a
 * number or `null` does not have. So a helper given the name a `const` declares with the
 * call is compiled against the call itself: the declaration declares a handle first
 * (`const $tactiqlQuery_name = {}, name = startQuery(definition, arg, options, $tactiqlQuery_name)`),
 * fresh each render like the data, which the runtime keeps the request and its state on,
 * and the helper takes the handle. A value that travelled (a prop, a hook's return value)
 * keeps its identity, which only works for an object: a result that may be anything else
 * is an error there, rather than a helper that silently finds nothing.
 */
function definitionHelper(mod: ModuleAnalysis, target: Ast.Node, entry: string): void {
  const handle = definitionHandle(mod, target);
  if (handle) {
    if (!mod.handledHelpers.has(keyOf(target))) mod.edits.push({ start: target.getStart(mod.sourceFile), end: target.end, text: handle });
    mod.handledHelpers.add(keyOf(target));
    return;
  }
  if (!mayBePrimitive(mod, typeAt(mod, target))) return;
  reportAt(mod, 'error', codes.helperOnScalar, target,
    `${entry}() finds what it asks about by the object ${START_QUERY}() returned, and "${textOf(mod, target)}" may be a string, ` +
    `a number or null, which the runtime cannot tell apart from any other. Call ${entry}() on a const declared with the call, ` +
    `where ${START_QUERY}(definition, arg) runs (const name = ${START_QUERY}(definition, arg); ${entry}(name)), or ` +
    'make the definition return an object: (query) => ({ name: query.viewer.name }).', { recipe: 'call-on-const' });
}

/**
 * The handle of a `const` declared with `startQuery(definition, ...)` in this module that
 * `target` names, declared along with it on first use (see `definitionHelper`).
 */
function definitionHandle(mod: ModuleAnalysis, target: Ast.Node): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, target);
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  const list = variable.parent;
  if (!variable.initializer || variable.name.kind !== k.Identifier || !list || list.kind !== k.VariableDeclarationList) return undefined;
  if (!(list.flags & mod.host.backend.ast.NodeFlags.Const)) return undefined;
  const start = skipOuter(mod, variable.initializer);
  if (start.kind !== k.CallExpression || definitionUse(mod, start as Ast.CallExpression)?.kind !== 'start') return undefined;
  const startCall = start as Ast.CallExpression;
  if (startCall.arguments.some((argument) => argument.kind === k.SpreadElement) || startCall.arguments.length > 3) return undefined;
  const id = keyOf(variable);
  let handle = mod.definitionHandles.get(id);
  if (handle) return handle;
  handle = bindingOf(mod, `$tactiqlQuery_${(variable.name as Ast.Identifier).text}`);
  mod.definitionHandles.set(id, handle);
  const at = variable.getStart(mod.sourceFile);
  mod.edits.push({ start: at, end: at, text: `${handle} = {}, ` });
  // The handle goes fourth, after the argument and the options, whichever of them the call leaves out.
  const args = startCall.arguments;
  const last = args[args.length - 1]!;
  const padding = ', undefined'.repeat(3 - args.length);
  mod.edits.push({ start: last.end, end: startCall.end, text: `${padding}, ${handle})` });
  return handle;
}

/** Whether a value of this type may be something other than an object: a primitive, `null` or `undefined`. */
function mayBePrimitive(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const objectLike = TypeFlags.Object | TypeFlags.NonPrimitive | TypeFlags.Intersection;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mayBePrimitive(mod, member));
  return !(type.flags & objectLike);
}

/**
 * `errorsOf(query)` returns the errors of data shown despite them, which only a query
 * started with `{ partial: true }` hands out: any other query throws its errors to the
 * error boundary, so asking would always return nothing.
 */
function checkPartial(mod: ModuleAnalysis, target: Ast.Node, roots: readonly RootIR[]): void {
  for (const root of roots) {
    if (root.kind !== 'operation') continue; // a hook's query: its options are in its own module
    const meta = mod.operationMeta.get(root);
    if (!meta) continue;
    const options = meta.pages ? meta.call.arguments[2] : meta.options;
    if (options && partialOption(mod, options)) continue;
    const call = meta.pages ? `${START_PAGES}(page, next, { partial: true })` : `${START_QUERY}({ partial: true })`;
    reportAt(mod, 'error', codes.errorsWithoutPartial, target,
      `errorsOf() returns the errors of data shown in spite of them, and ${root.name} is not started with { partial: true }: ` +
      'a result with errors throws to the error boundary, so there is never data with errors to ask about. ' +
      `Start it with ${call} to show partial data, or drop errorsOf() and handle the error in the boundary.`,
      { recipe: 'start-partial', related: [mod.host.locate(mod.file, meta.call.getStart(mod.sourceFile), meta.call.end, `${root.name} starts here`)], ...partialFix(mod, meta.call, options, meta.pages ? 2 : 0) });
  }
}

/**
 * `{ partial: true }` written into the call that starts the query: as its options when it
 * has none, as a property of an options object literal, or in place of `partial: false`.
 * Options from elsewhere (a variable) get no fix: the object may be shared.
 */
function partialFix(mod: ModuleAnalysis, call: Ast.CallExpression, options: Ast.Node | undefined, position: number): Pick<Diagnostic, 'fix'> {
  const k = mod.kind;
  const edit = (start: number, end: number, text: string): Pick<Diagnostic, 'fix'> =>
    ({ fix: { description: 'Start the query with { partial: true }', edits: [{ file: mod.file, start, end, text }] } });
  if (!options) {
    if (call.arguments.length !== position) return {};
    if (position === 0) {
      const open = mod.sourceFile.text.indexOf('(', call.expression.end);
      return open < 0 || open >= call.end ? {} : edit(open + 1, open + 1, '{ partial: true }');
    }
    const last = call.arguments[position - 1]!;
    return edit(last.end, last.end, ', { partial: true }');
  }
  const node = skipOuter(mod, options);
  if (node.kind !== k.ObjectLiteralExpression) return {};
  const properties = (node as Ast.ObjectLiteralExpression).properties;
  const written = properties.find((property) => property.kind === k.PropertyAssignment && nameOfProperty(mod, (property as Ast.PropertyAssignment).name) === 'partial');
  if (written) {
    const value = (written as Ast.PropertyAssignment).initializer;
    return skipOuter(mod, value).kind === k.FalseKeyword ? edit(value.getStart(mod.sourceFile), value.end, 'true') : {};
  }
  if (properties.some((property) => property.kind === k.SpreadAssignment || property.kind === k.ShorthandPropertyAssignment && nameOfProperty(mod, (property as Ast.ShorthandPropertyAssignment).name) === 'partial')) return {};
  const start = node.getStart(mod.sourceFile) + 1;
  return edit(start, start, properties.length ? ' partial: true,' : ' partial: true ');
}

/** Whether query options written in the source set `partial` to `true`. */
const partialOption = (mod: ModuleAnalysis, options: Ast.Node): boolean => partialOf(mod, options) === true;

/**
 * What query options say of `partial`, as far as their source and types tell; undefined where they do not have it or it may
 * be either. The last one that says it counts: `{ partial: true, ...options }` has what `options` say.
 */
function partialOf(mod: ModuleAnalysis, options: Ast.Node): boolean | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, options);
  const said = (type: Sync.Type | undefined): boolean | undefined => {
    const text = type && mod.checker.typeToString(type);
    return text === 'true' ? true : text === 'false' ? false : undefined;
  };
  if (node.kind !== k.ObjectLiteralExpression) return said(mod.facts.propertyType(typeAt(mod, node), 'partial'));
  for (const property of [...(node as Ast.ObjectLiteralExpression).properties].reverse()) {
    if (property.kind === k.SpreadAssignment) {
      const spread = partialOf(mod, (property as Ast.SpreadAssignment).expression);
      if (spread !== undefined) return spread;
    } else if (property.kind === k.ShorthandPropertyAssignment || property.kind === k.PropertyAssignment) {
      const { name } = property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment;
      if (nameOfProperty(mod, name) !== 'partial') continue;
      // A name that may be either (`{ partial }` of a prop) is a query someone starts with it.
      if (property.kind === k.ShorthandPropertyAssignment) return said(typeAt(mod, name)) ?? true;
      const value = skipOuter(mod, (property as Ast.PropertyAssignment).initializer);
      return value.kind === k.TrueKeyword || said(typeAt(mod, value));
    }
  }
  return undefined;
}

