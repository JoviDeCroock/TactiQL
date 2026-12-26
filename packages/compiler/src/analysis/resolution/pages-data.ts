/**
 * Reads of `startPages`: the page parameter, nested feeds, and reads from the root of a query.
 */
import { type NestedMeta, type PagesMeta, type Value } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import { DEFINE_QUERY, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { OperationIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { signalRead } from '../returns/settled-bindings.ts';
import { readsArgument } from '../hoisting/page-parameters.ts';
import { definitionReadReported, returnsOf } from './lost-reads.ts';
import { definitionReads } from '../argument-sites.ts';
import { generatedEntry } from '../operations/executor-calls.ts';
import { isFnNode, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, symbolAt, typeAt } from '../checker-access.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { nestedPath } from '../operations/pages-operations.ts';
import { isValueReference } from '../module/captures.ts';
import { literalOf } from '../places/defaults.ts';
import { functionFromExpression } from '../spreads/actions.ts';
import { definitionUse } from '../operations/definition-operations.ts';
import { operationFor } from '../operations/operation-starts.ts';
import { union } from './traced-values.ts';

/**
 * What the functions of a `startPages()` call may not do: start other operations
 * (they run once per page, while rendering), let the query root out of the page
 * function (it is the data of one page), take schema data as the page parameter (it
 * becomes variables), or read nothing from the query.
 */
export function checkPages(mod: ModuleAnalysis, operation: OperationIR): void {
  const meta = mod.operationMeta.get(operation)?.pages;
  if (!meta) return;
  const k = mod.kind;
  const starts = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, DEFINE_QUERY]);
  const query = meta.page.parameters[0];
  const root = query?.name.kind === k.Identifier ? query : undefined;
  const owner = meta.kind === 'pages' ? `a function of ${START_PAGES}()` : meta.kind === 'definition' ? `the definition "${meta.name ?? DEFINE_QUERY}"` : 'the function of api.query()';
  // The query root handed on (TACTIQL1062) is why the page reads nothing: one error, not two.
  let escaped = false;
  const visit = (node: Ast.Node) => {
    // Signals are state, known in a component when its query starts; a definition runs
    // outside components (TACTIQL1092), also where the signal decides what is read.
    const signal = meta.kind === 'definition' && signalRead(mod, node);
    if (signal && !readsArgument(mod, signal, meta) && !definitionReadReported(mod, node)) {
      definitionReads(mod, node, meta);
      return;
    }
    if (node.kind === k.CallExpression) {
      const entry = generatedEntry(mod, node as Ast.CallExpression);
      if (entry && starts.has(entry) && meta.kind === 'pages') {
        reportAt(mod, 'error', codes.startInPages, node,
          `${entry}() cannot run inside a function of ${START_PAGES}(): those run once per page, and every page is read from ` +
          'the one query the page function is given. Read what the page needs from that query, or start the other operation ' +
          'in the component (or in a child component that renders a page).');
      } else if (entry && starts.has(entry)) {
        reportAt(mod, 'error', codes.startInDefinition, node,
          `${entry}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given. ` +
          'Read what it needs from that query, or define the other query on its own and run both.');
      } else if (meta.kind !== 'pages' && startsOperation(mod, node as Ast.CallExpression)) {
        // connect(client)'s ways of running an operation, the same as startQuery().
        const name = textOf(mod, (node as Ast.CallExpression).expression).replace(/\s+/g, '');
        reportAt(mod, 'error', codes.startInDefinition, node,
          `${name}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given, and ` +
          `runs again for every response. Read what it needs from that query, or run ${name}() on its own, before or after.`);
      } else {
        // A function of this module called here that starts one: `const load = () => api.fetch(def)`.
        const started = startedThrough(mod, node as Ast.CallExpression, starts, meta.kind !== 'pages');
        if (started) {
          const name = textOf(mod, (node as Ast.CallExpression).expression).replace(/\s+/g, '');
          const inner = started.entry ?? textOf(mod, started.call.expression).replace(/\s+/g, '');
          reportAt(mod, 'error', meta.kind === 'pages' ? codes.startInPages : codes.startInDefinition, node,
            `${name}() cannot run inside ${owner}: it runs ${inner}(), which starts another operation, every time this runs. ` +
            `Read what it needs from the query it is given, or call ${name}() on its own, before or after.`);
        }
      }
    }
    if (root && node.kind === k.Identifier && (node as Ast.Identifier).text === (root.name as Ast.Identifier).text &&
        !same(node, root.name) && same(declarationOf(mod, node), root)) {
      const parent = node.parent;
      const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
        same((parent as Ast.PropertyAccessExpression).expression, node);
      if (!read) {
        escaped = true;
        reportAt(mod, 'error', codes.queryRootEscapes, node,
          meta.kind === 'pages'
            ? `"${textOf(mod, node)}" is the query root of one page; read fields from it here (${textOf(mod, node)}.field(...)) rather than ` +
              'handing it on or keeping it: what the page function returns is the page, and its fields are what gets fetched.'
            : `"${textOf(mod, node)}" is the query root of ${owner}; read fields from it here (${textOf(mod, node)}.field(...)) rather than ` +
              'handing it on or returning it whole: what the function returns is read from it, and its fields are what gets fetched.');
      }
    }
    node.forEachChild(visit);
  };
  visit(meta.page);
  if (meta.next) visit(meta.next);
  if (meta.nested) checkNested(mod, operation, meta, meta.nested);
  const param = meta.param;
  if (param && (carriedAt(mod, param).length || typeHolds(mod, typeAt(mod, param)))) {
    reportAt(mod, 'error', codes.pageParameterData, param,
      meta.kind === 'pages'
        ? `The page parameter "${textOf(mod, param.name)}" holds schema data, but it becomes variables of the query that ` +
          'fetches the page. Make it what the server takes to find the page, such as a cursor, an offset or an id.'
        : `The argument "${textOf(mod, param.name)}" of ${owner} holds schema data, but it becomes variables of its query. ` +
          'Pass what the server takes to find the data, such as an id.');
  }
  const returns = returnsOf(mod, meta.page);
  if (!escaped && !returns.some((node) => carriedAt(mod, node).length || typeHolds(mod, typeAt(mod, node)) || readsFromRoot(mod, node, meta))) {
    reportAt(mod, 'error', codes.pageReadsNothing, meta.page,
      meta.kind === 'pages'
        ? `The page function of ${START_PAGES}() returns nothing read from its query, so there is nothing to fetch per page. ` +
          'Return what the page reads: (query, after = null) => query.todoPages({ first: 10, after }).'
        : `${owner[0]!.toUpperCase()}${owner.slice(1)} returns nothing read from its query, so there is nothing to fetch. ` +
          'Return what it reads: (query, id: string) => query.todo({ id }).');
  }
}

/**
 * What a nested feed's page function may not do: read data other than its first
 * parameter (it is in neither of the places page one and later pages are read from),
 * and have a page parameter without a literal default (page one is written into the
 * parent's document with it). Builds the refetch path, which reports its own errors.
 */
function checkNested(mod: ModuleAnalysis, operation: OperationIR, meta: PagesMeta, nested: NestedMeta): void {
  nestedPath(mod, operation, meta);
  const param = meta.param;
  if (param && !constantDefault(mod, param)) {
    reportAt(mod, 'error', codes.pageDefault, param.initializer ?? param,
      `The page parameter "${textOf(mod, param.name)}" needs a literal default: the first page is part of the parent's query with ` +
      `the page parameter at its default, which is written into that document${param.initializer ? `, and "${textOf(mod, param.initializer)}" is not a literal` : ''}. ` +
      `Write (${textOf(mod, meta.page.parameters[0]!.name)}, ${textOf(mod, param.name)}${param.type ? `: ${textOf(mod, param.type)}` : ''} = null) => ... for a cursor, = 0 for an offset.`);
  }
  const first = meta.page.parameters[0];
  const reported = new Set<string>();
  for (const node of meta.page.body ? foreignDataIn(mod, meta.page.body, meta) : []) {
    const name = node.text;
    if (reported.has(name)) continue;
    reported.add(name);
    const combined = withPageParameter(mod, node, meta);
    reportAt(mod, 'error', codes.pagesForeignData, node,
      `The page function reads "${name}", data from outside its first parameter${first ? ` ("${textOf(mod, first.name)}")` : ''}: page one is ` +
      `read where the function reads ${textOf(mod, nested.source)}, and later pages from ${textOf(mod, nested.source)} read again, so "${name}" is in ` +
      (combined
        ? `neither. Here it is where the list starts (${textOf(mod, combined)}), and page one is part of the parent's query, which cannot start ` +
          'at a value of its own response: start the list as a query of its own, startPages((query, after = null) => ...), with the value as a prop.'
        : 'neither. Read what you need of it outside the page function and pass the value in as a prop.'),
      { recipe: combined ? 'own-query' : 'pass-as-prop' });
  }
}

/**
 * The argument value of the page function that reads `node` together with the page
 * parameter (`after ?? viewer.name`): where page one starts is the outside value.
 */
function withPageParameter(mod: ModuleAnalysis, node: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
  const k = mod.kind;
  const param = meta.param;
  if (!param || param.name.kind !== k.Identifier) return undefined;
  const target = symbolAt(mod, param.name);
  // The value of the argument the read is in: a property of the arguments object, or an argument.
  let value: Ast.Node = node;
  while (value.parent && !same(value.parent, meta.page) && value.parent.kind !== k.PropertyAssignment && value.parent.kind !== k.CallExpression) value = value.parent;
  if (!value.parent || same(value.parent, meta.page)) return undefined;
  let reads = false;
  const visit = (child: Ast.Node) => {
    if (reads) return;
    if (child.kind === k.Identifier && target && symbolAt(mod, child)?.id === target.id) reads = true;
    child.forEachChild(visit);
  };
  visit(value);
  return reads ? value : undefined;
}

/** References under `node` to schema data declared outside a nested feed's page function. */
export function foreignDataIn(mod: ModuleAnalysis, node: Ast.Node, meta: PagesMeta): Ast.Identifier[] {
  const k = mod.kind;
  const out: Ast.Identifier[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.Identifier && isValueReference(mod, node)) {
      const declaration = declarationOf(mod, node);
      if (declaration && !within(declaration, meta.page) && carriedAt(mod, node).length) out.push(node as Ast.Identifier);
    }
    node.forEachChild(visit);
  };
  visit(node);
  return out;
}

/** Whether a page parameter's default is a literal, its own or its destructuring's. */
function constantDefault(mod: ModuleAnalysis, param: Ast.ParameterDeclaration): boolean {
  const k = mod.kind;
  if (!param.initializer || !literalOf(mod, param.initializer) || literalOf(mod, param.initializer)!.value === undefined) return false;
  const visit = (node: Ast.Node): boolean =>
    (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) ||
    (node as Ast.ObjectBindingPattern).elements.every((element) =>
      element.kind !== k.BindingElement || (!(element as Ast.BindingElement).initializer && visit((element as Ast.BindingElement).name!)));
  return visit(param.name);
}

/**
 * Whether an expression a definition returns reads a field of its query (a scalar:
 * `query.viewer.name`), directly, through locals of the callback computed from it
 * (`const name = query.viewer?.name; return name`), or from a destructured root.
 */
function readsFromRoot(mod: ModuleAnalysis, node: Ast.Node, meta: PagesMeta): boolean {
  if (meta.kind === 'pages') return false;
  const k = mod.kind;
  const root = meta.page.parameters[0];
  if (!root) return false;
  const seen = new Set<string>();
  let found = false;
  const visit = (child: Ast.Node) => {
    if (found) return;
    if (child.kind === k.Identifier && isValueReference(mod, child)) {
      const declaration = declarationOf(mod, child);
      if (declaration && within(declaration, root)) found = true;
      else if (declaration && within(declaration, meta.page) && !seen.has(keyOf(declaration))) {
        seen.add(keyOf(declaration));
        // A local of the callback: what it was computed from.
        let holder: Ast.Node | undefined = declaration;
        while (holder && holder.kind !== k.VariableDeclaration && holder.kind !== k.Parameter && within(holder, meta.page)) holder = holder.parent;
        const initializer = holder?.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
        if (initializer) visit(initializer);
      }
    } else child.forEachChild(visit);
  };
  visit(node);
  return found;
}

/**
 * A call that starts an operation other than through the generated entries: `api.fetch`,
 * `api.preload`, `api.watch`, `api.query` and the executors of `connect(client)`.
 */
/**
 * The call that starts an operation in the body of a function of this module that
 * `call` calls, or in one that function calls in turn (a few hops): the entries in
 * `starts`, and with `connected`, connect(client)'s ways of running one. Functions
 * defined in those bodies (run later, or never) are not followed.
 */
function startedThrough(mod: ModuleAnalysis, 
  call: Ast.CallExpression,
  starts: ReadonlySet<string>,
  connected: boolean,
  depth = 0,
  seen = new Set<string>(),
): { call: Ast.CallExpression; entry?: string } | undefined {
  if (depth >= 4) return undefined;
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression) return undefined;
  const fn = functionFromExpression(mod, callee);
  if (!fn?.body || seen.has(keyOf(fn))) return undefined;
  let file: Ast.Node | undefined = fn;
  while (file && file.kind !== k.SourceFile) file = file.parent;
  if (!same(file, mod.sourceFile)) return undefined;
  seen.add(keyOf(fn));
  let found: { call: Ast.CallExpression; entry?: string } | undefined;
  const visit = (node: Ast.Node) => {
    if (found || isFnNode(mod, node)) return;
    if (node.kind === k.CallExpression) {
      const inner = node as Ast.CallExpression;
      const entry = generatedEntry(mod, inner);
      if (entry && starts.has(entry)) found = { call: inner, entry };
      else if (connected && startsOperation(mod, inner)) found = { call: inner };
      else found = startedThrough(mod, inner, starts, connected, depth + 1, seen);
      if (found) return;
    }
    node.forEachChild(visit);
  };
  visit(fn.body);
  return found;
}

function startsOperation(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  if (definitionUse(mod, call)) return true;
  const operation = operationFor(mod, call);
  const meta = operation && mod.operationMeta.get(operation);
  return !!meta && same(meta.call, call);
}

/** One page of a `startPages()` call: what its page function returns. */
export function pageValue(mod: ModuleAnalysis, meta: PagesMeta): Value {
  return pagesOfResult(mod, union(mod, returnsOf(mod, meta.page)));
}

/** The pages of a feed, from what its page function returns: indexing and array callbacks keep its members. */
export function pagesOfResult(mod: ModuleAnalysis, value: Value): Value {
  return value.members || value.lazy ? { ...value, page: true } : value;
}

