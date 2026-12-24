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
import { KeptData } from './kept-data.ts';

export abstract class PagesData extends KeptData {
  /**
   * What the functions of a `startPages()` call may not do: start other operations
   * (they run once per page, while rendering), let the query root out of the page
   * function (it is the data of one page), take schema data as the page parameter (it
   * becomes variables), or read nothing from the query.
   */
  protected checkPages(operation: OperationIR): void {
    const meta = this.operationMeta.get(operation)?.pages;
    if (!meta) return;
    const k = this.kind;
    const starts = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, DEFINE_QUERY]);
    const query = meta.page.parameters[0];
    const root = query?.name.kind === k.Identifier ? query : undefined;
    const owner = meta.kind === 'pages' ? `a function of ${START_PAGES}()` : meta.kind === 'definition' ? `the definition "${meta.name ?? DEFINE_QUERY}"` : 'the function of api.query()';
    // The query root handed on (TACTIQL1062) is why the page reads nothing: one error, not two.
    let escaped = false;
    const visit = (node: Ast.Node) => {
      // Signals are state, known in a component when its query starts; a definition runs
      // outside components (TACTIQL1092), also where the signal decides what is read.
      const signal = meta.kind === 'definition' && this.signalRead(node);
      if (signal && !this.readsArgument(signal, meta) && !this.definitionReadReported(node)) {
        this.definitionReads(node, meta);
        return;
      }
      if (node.kind === k.CallExpression) {
        const entry = this.generatedEntry(node as Ast.CallExpression);
        if (entry && starts.has(entry) && meta.kind === 'pages') {
          this.report('error', codes.startInPages, node,
            `${entry}() cannot run inside a function of ${START_PAGES}(): those run once per page, and every page is read from ` +
            'the one query the page function is given. Read what the page needs from that query, or start the other operation ' +
            'in the component (or in a child component that renders a page).');
        } else if (entry && starts.has(entry)) {
          this.report('error', codes.startInDefinition, node,
            `${entry}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given. ` +
            'Read what it needs from that query, or define the other query on its own and run both.');
        } else if (meta.kind !== 'pages' && this.startsOperation(node as Ast.CallExpression)) {
          // connect(client)'s ways of running an operation, the same as startQuery().
          const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
          this.report('error', codes.startInDefinition, node,
            `${name}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given, and ` +
            `runs again for every response. Read what it needs from that query, or run ${name}() on its own, before or after.`);
        } else {
          // A function of this module called here that starts one: `const load = () => api.fetch(def)`.
          const started = this.startedThrough(node as Ast.CallExpression, starts, meta.kind !== 'pages');
          if (started) {
            const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
            const inner = started.entry ?? this.text(started.call.expression).replace(/\s+/g, '');
            this.report('error', meta.kind === 'pages' ? codes.startInPages : codes.startInDefinition, node,
              `${name}() cannot run inside ${owner}: it runs ${inner}(), which starts another operation, every time this runs. ` +
              `Read what it needs from the query it is given, or call ${name}() on its own, before or after.`);
          }
        }
      }
      if (root && node.kind === k.Identifier && (node as Ast.Identifier).text === (root.name as Ast.Identifier).text &&
          !same(node, root.name) && same(this.declarationOf(node), root)) {
        const parent = node.parent;
        const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
          same((parent as Ast.PropertyAccessExpression).expression, node);
        if (!read) {
          escaped = true;
          this.report('error', codes.queryRootEscapes, node,
            meta.kind === 'pages'
              ? `"${this.text(node)}" is the query root of one page; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or keeping it: what the page function returns is the page, and its fields are what gets fetched.'
              : `"${this.text(node)}" is the query root of ${owner}; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or returning it whole: what the function returns is read from it, and its fields are what gets fetched.');
        }
      }
      node.forEachChild(visit);
    };
    visit(meta.page);
    if (meta.next) visit(meta.next);
    if (meta.nested) this.checkNested(operation, meta, meta.nested);
    const param = meta.param;
    if (param && (this.carriedAt(param).length || this.typeHolds(this.typeAt(param)))) {
      this.report('error', codes.pageParameterData, param,
        meta.kind === 'pages'
          ? `The page parameter "${this.text(param.name)}" holds schema data, but it becomes variables of the query that ` +
            'fetches the page. Make it what the server takes to find the page, such as a cursor, an offset or an id.'
          : `The argument "${this.text(param.name)}" of ${owner} holds schema data, but it becomes variables of its query. ` +
            'Pass what the server takes to find the data, such as an id.');
    }
    const returns = this.returnsOf(meta.page);
    if (!escaped && !returns.some((node) => this.carriedAt(node).length || this.typeHolds(this.typeAt(node)) || this.readsFromRoot(node, meta))) {
      this.report('error', codes.pageReadsNothing, meta.page,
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
  private checkNested(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): void {
    this.nestedPath(operation, meta);
    const param = meta.param;
    if (param && !this.constantDefault(param)) {
      this.report('error', codes.pageDefault, param.initializer ?? param,
        `The page parameter "${this.text(param.name)}" needs a literal default: the first page is part of the parent's query with ` +
        `the page parameter at its default, which is written into that document${param.initializer ? `, and "${this.text(param.initializer)}" is not a literal` : ''}. ` +
        `Write (${this.text(meta.page.parameters[0]!.name)}, ${this.text(param.name)}${param.type ? `: ${this.text(param.type)}` : ''} = null) => ... for a cursor, = 0 for an offset.`);
    }
    const first = meta.page.parameters[0];
    const reported = new Set<string>();
    for (const node of meta.page.body ? this.foreignDataIn(meta.page.body, meta) : []) {
      const name = node.text;
      if (reported.has(name)) continue;
      reported.add(name);
      const combined = this.withPageParameter(node, meta);
      this.report('error', codes.pagesForeignData, node,
        `The page function reads "${name}", data from outside its first parameter${first ? ` ("${this.text(first.name)}")` : ''}: page one is ` +
        `read where the function reads ${this.text(nested.source)}, and later pages from ${this.text(nested.source)} read again, so "${name}" is in ` +
        (combined
          ? `neither. Here it is where the list starts (${this.text(combined)}), and page one is part of the parent's query, which cannot start ` +
            'at a value of its own response: start the list as a query of its own, startPages((query, after = null) => ...), with the value as a prop.'
          : 'neither. Read what you need of it outside the page function and pass the value in as a prop.'),
        { recipe: combined ? 'own-query' : 'pass-as-prop' });
    }
  }

  /**
   * The argument value of the page function that reads `node` together with the page
   * parameter (`after ?? viewer.name`): where page one starts is the outside value.
   */
  private withPageParameter(node: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
    const k = this.kind;
    const param = meta.param;
    if (!param || param.name.kind !== k.Identifier) return undefined;
    const target = this.symbolAt(param.name);
    // The value of the argument the read is in: a property of the arguments object, or an argument.
    let value: Ast.Node = node;
    while (value.parent && !same(value.parent, meta.page) && value.parent.kind !== k.PropertyAssignment && value.parent.kind !== k.CallExpression) value = value.parent;
    if (!value.parent || same(value.parent, meta.page)) return undefined;
    let reads = false;
    const visit = (child: Ast.Node) => {
      if (reads) return;
      if (child.kind === k.Identifier && target && this.symbolAt(child)?.id === target.id) reads = true;
      child.forEachChild(visit);
    };
    visit(value);
    return reads ? value : undefined;
  }

  /** References under `node` to schema data declared outside a nested feed's page function. */
  protected foreignDataIn(node: Ast.Node, meta: PagesMeta): Ast.Identifier[] {
    const k = this.kind;
    const out: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && this.isValueReference(node)) {
        const declaration = this.declarationOf(node);
        if (declaration && !within(declaration, meta.page) && this.carriedAt(node).length) out.push(node as Ast.Identifier);
      }
      node.forEachChild(visit);
    };
    visit(node);
    return out;
  }

  /** Whether a page parameter's default is a literal, its own or its destructuring's. */
  private constantDefault(param: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    if (!param.initializer || !this.literalOf(param.initializer) || this.literalOf(param.initializer)!.value === undefined) return false;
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
  private readsFromRoot(node: Ast.Node, meta: PagesMeta): boolean {
    if (meta.kind === 'pages') return false;
    const k = this.kind;
    const root = meta.page.parameters[0];
    if (!root) return false;
    const seen = new Set<string>();
    let found = false;
    const visit = (child: Ast.Node) => {
      if (found) return;
      if (child.kind === k.Identifier && this.isValueReference(child)) {
        const declaration = this.declarationOf(child);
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
  private startedThrough(
    call: Ast.CallExpression,
    starts: ReadonlySet<string>,
    connected: boolean,
    depth = 0,
    seen = new Set<string>(),
  ): { call: Ast.CallExpression; entry?: string } | undefined {
    if (depth >= 4) return undefined;
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression) return undefined;
    const fn = this.functionFromExpression(callee);
    if (!fn?.body || seen.has(keyOf(fn))) return undefined;
    let file: Ast.Node | undefined = fn;
    while (file && file.kind !== k.SourceFile) file = file.parent;
    if (!same(file, this.sourceFile)) return undefined;
    seen.add(keyOf(fn));
    let found: { call: Ast.CallExpression; entry?: string } | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if (node.kind === k.CallExpression) {
        const inner = node as Ast.CallExpression;
        const entry = this.generatedEntry(inner);
        if (entry && starts.has(entry)) found = { call: inner, entry };
        else if (connected && this.startsOperation(inner)) found = { call: inner };
        else found = this.startedThrough(inner, starts, connected, depth + 1, seen);
        if (found) return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  private startsOperation(call: Ast.CallExpression): boolean {
    if (this.definitionUse(call)) return true;
    const operation = this.operationFor(call);
    const meta = operation && this.operationMeta.get(operation);
    return !!meta && same(meta.call, call);
  }

  /** One page of a `startPages()` call: what its page function returns. */
  protected pageValue(meta: PagesMeta): Value {
    return this.pagesOfResult(this.union(this.returnsOf(meta.page)));
  }

  /** The pages of a feed, from what its page function returns: indexing and array callbacks keep its members. */
  protected pagesOfResult(value: Value): Value {
    return value.members || value.lazy ? { ...value, page: true } : value;
  }
}
