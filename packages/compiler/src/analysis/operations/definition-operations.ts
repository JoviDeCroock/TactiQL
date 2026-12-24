/**
 * Queries defined outside a component and passed to a start, in this module or another.
 */
import type { CallLike, DefinitionUse, FnNode, PagesMeta } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { DEFINE_PAGES, DEFINE_QUERY, LIVE, START_PAGES, START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type OperationIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { PagesOperations } from './pages-operations.ts';

export abstract class DefinitionOperations extends PagesOperations {
  private definitionUses = new Map<string, DefinitionUse | null>();

  /**
   * The feed definitions this module starts with a `stableUnder` (`startPages(todoFeed, { stableUnder: ['status'] })`),
   * by the definition's module and name: the option is the start's, and the operation is the definition's module's.
   */
  readonly stableStarts: { readonly file: string; readonly definition: string; readonly fields: readonly string[] }[] = [];
  /** The named function a node is in, or the module (in `Entries`). */
  protected abstract ownerName(node: Ast.Node): string | undefined;

  /**
   * `export const issue = defineQuery((query, number: number) => query.issue({ number }))`:
   * the callback is the body of one query operation, named after the binding
   * (`issue_issueQuery` in `issue.ts` is `issueQuery`), and its argument is a page
   * parameter: what it computes becomes the variables, per argument. Readers anywhere in
   * the project add to it through consumer fragments, as callers of a hook do.
   */
  protected definitionOperation(call: Ast.CallExpression, entry: string): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    const declaration = this.definitionBinding(call);
    const name = declaration && (declaration.name as Ast.Identifier).text;
    if (entry === DEFINE_PAGES) return this.feedDefinitionOperation(call, name, declaration);
    if (call.arguments.length < 1 || call.arguments.length > 2 || !callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.definitionPlacement, call,
        `${DEFINE_QUERY}() takes one function written inline, (query, arg) => ..., and its options ({ stableUnder }) if any: the compiler ` +
        'builds the operation from its body and computes the variables from its argument, so it has to see the function itself.', { recipe: 'write-inline' });
      return undefined;
    }
    if (!name || !this.isModuleLevel(declaration!)) {
      this.report('error', codes.definitionPlacement, call,
        `A definition is a module-level const: export const ${name ?? 'issue'} = ${DEFINE_QUERY}((query, arg) => ...). The binding names the ` +
        'operation, and every reader in the project finds it by that name; one made inside a function, a component or a factory ' +
        'would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.', { recipe: 'define-top-level' });
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    const rest = callback.parameters.find((parameter) => parameter.dotDotDotToken);
    if (async || rest || callback.parameters.length > 2) {
      this.report('error', codes.definitionShape, rest ?? callback.parameters[2] ?? callback,
        `The callback of ${DEFINE_QUERY}() takes the query and at most one argument, (query, arg) => ..., and returns synchronously. ` +
        'Pass several values as one object: (query, { owner, name }: { owner: string; name: string }) => query.repository({ owner, name }).');
    }
    const operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!, undefined, name ?? this.ownerName(call));
    operation.definition = name ?? DEFINE_QUERY;
    operation.outsideRender = `the definition "${operation.definition}" runs outside components (api.preload, api.fetch, a route loader)`;
    this.operationMeta.get(operation)!.pages = { kind: 'definition', page: callback, next: undefined, param: callback.parameters[1], name };
    this.readStableUnder(operation, call.arguments[1], `${DEFINE_QUERY}()`);
    return operation;
  }

  /**
   * A query's `stableUnder`, where its definition writes it (`startQuery({ stableUnder })`,
   * `defineQuery(fn, { stableUnder })`): an array of strings written in the call, which its
   * artifact carries to every reader of the operation. A value the compiler cannot read there
   * (a variable, a spread, options passed whole) is TACTIQL1373: the declaration would be lost.
   */
  protected readStableUnder(operation: OperationIR, options: Ast.Node | undefined, entry: string): void {
    const k = this.kind;
    if (!options) return;
    const node = this.skipOuter(options);
    const mayHold = (at: Ast.Node) => !!this.checker.getPropertyOfType(this.withoutNullish(this.typeAt(at)), 'stableUnder');
    const unread = (at: Ast.Node, what: string) => this.report('error', codes.stableUnderUnread, at,
      `The stableUnder of ${operation.name} is ${what}: the compiler reads it where ${entry} is written and carries it to every reader of ` +
      'the query, so it has to be an array of strings written there, { stableUnder: [\'done\'] }. Read from anywhere else it would be ' +
      'lost, and the list asked again after every mutation that returns one of its items, as any list.', { recipe: 'literal' });
    if (node.kind !== k.ObjectLiteralExpression) {
      if (mayHold(node)) unread(node, 'in options the call does not write as an object literal');
      return;
    }
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        if (mayHold((property as Ast.SpreadAssignment).expression)) unread(property, 'in a spread');
        continue;
      }
      const name = property.name && this.nameOfProperty(property.name);
      if (name === undefined) {
        unread(property, 'perhaps under a computed name');
        continue;
      }
      if (name !== 'stableUnder') continue;
      if (property.kind !== k.PropertyAssignment) {
        unread(property, property.kind === k.ShorthandPropertyAssignment ? 'a variable' : 'not a value written in the call');
        continue;
      }
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      const items = value.kind === k.ArrayLiteralExpression ? (value as Ast.ArrayLiteralExpression).elements.map((element) => this.skipOuter(element)) : undefined;
      if (!items || items.some((item) => item.kind !== k.StringLiteral && item.kind !== k.NoSubstitutionTemplateLiteral)) {
        unread(value, items ? 'an array with a value that is not a string written there' : 'not an array written in the call');
        continue;
      }
      operation.stableUnder = { fields: items.map((item) => (item as Ast.StringLiteral).text), start: value.getStart(this.sourceFile), end: value.end };
    }
  }

  /**
   * `export const todoFeed = definePages((query, after = null, filter = {}) => query.todoPages({ ... }), next)`:
   * a definition read page by page. Its page function is the body of one query operation,
   * named after the binding (`todoFeedPagesQuery`), its page parameter and argument the
   * variables; readers anywhere in the project add to it, as a definition's do.
   */
  private feedDefinitionOperation(call: Ast.CallExpression, name: string | undefined, declaration: Ast.VariableDeclaration | undefined): OperationIR | undefined {
    const k = this.kind;
    const [page, then] = call.arguments.map((arg) => this.skipOuter(arg));
    const chain = this.pagingOf(then, DEFINE_PAGES);
    if (!chain) return undefined;
    const next = chain.fn;
    if (call.arguments.length !== 2 || !page || !next || !this.isFunctionLiteral(page) || !this.isFunctionLiteral(next)) {
      this.report('error', codes.definitionPlacement, call,
        `${DEFINE_PAGES}() takes two functions written inline: the page, (query, after = null, arg) => query.field({ ..., after }), ` +
        'and the parameter of the page after one, (page) => ... or null. The compiler builds the operation from the first one and ' +
        'computes its variables per page, so it has to see both.', { recipe: 'write-inline' });
      return undefined;
    }
    if (!name || !this.isModuleLevel(declaration!)) {
      this.report('error', codes.definitionPlacement, call,
        `A definition is a module-level const: export const ${name ?? 'feed'} = ${DEFINE_PAGES}((query, after = null) => ..., next). The binding ` +
        'names the operation, and every reader in the project finds it by that name; one made inside a function, a component or a ' +
        'factory would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.',
        { recipe: 'define-top-level' });
    }
    const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, max: number, what: string): boolean => {
      const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
      const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
      if (!flags && !rest && fn.parameters.length <= max) return true;
      this.rejectedPages.add(keyOf(fn));
      this.report('error', codes.definitionShape, rest ?? fn.parameters[max] ?? fn,
        `The ${what} of ${DEFINE_PAGES}() must be a plain function of at most ${max} parameters, ` +
        (max === 3 ? '(query, after, arg): the query root, the page parameter and at most one argument' : '(page, after): a page and its parameter') +
        ', without rest parameters, async or function*. Pass several values as one object: (query, after = null, { status, first }: Filter) => ....');
      return false;
    };
    if (!shape(page as Ast.ArrowFunction, 3, 'page function') || !shape(next as Ast.ArrowFunction, 2, 'second function')) return undefined;
    const pageFn = page as Ast.ArrowFunction | Ast.FunctionExpression;
    const operation = this.createOperation(call, 'query', 'PagesQuery', this.schema.queryType!, undefined, name ?? this.ownerName(call));
    operation.definition = name ?? DEFINE_PAGES;
    operation.outsideRender = `the definition "${operation.definition}" runs outside components (api.preload, api.pages, a route loader)`;
    this.operationMeta.get(operation)!.pages = {
      kind: 'definition', page: pageFn, next: next as Ast.ArrowFunction | Ast.FunctionExpression, param: pageFn.parameters[1], arg: pageFn.parameters[2], name,
      ...(chain.previous ? { previous: true } : {}),
    };
    return operation;
  }

  /** The `const` a `defineQuery()` call initializes, through parentheses and `as`. */
  private definitionBinding(call: Ast.CallExpression): Ast.VariableDeclaration | undefined {
    const k = this.kind;
    let holder: Ast.Node = call;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const declaration = holder.parent;
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable : undefined;
  }

  /** Whether a variable is declared at the top level of its module. */
  protected isModuleLevel(declaration: Ast.VariableDeclaration): boolean {
    const statement = declaration.parent?.parent;
    return statement?.kind === this.kind.VariableStatement && statement.parent?.kind === this.kind.SourceFile;
  }

  /** `api.query(callback)` on what `connect(client)` returned. */
  protected isAdhocCall(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(this.skipOuter(call.expression));
    return member?.name === 'query' && this.facts.isApi(this.typeAt(member.receiver));
  }

  /**
   * `api.query((query) => ...)`: an operation of its own, like a mutation call site.
   * Named after the binding it is assigned to, like a feed; the values the callback
   * captures are computed when the call runs.
   */
  protected adhocOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.adhocCallback, call,
        'api.query() takes a function written inline, (query) => query.field(...): the call is compiled into an operation ' +
        'of its own, built from what the function reads.', { recipe: 'write-inline' });
      return undefined;
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    if (async || callback.parameters.length > 1) {
      this.report('error', codes.adhocCallback, callback.parameters[1] ?? callback,
        'The function of api.query() takes the query root only and returns synchronously what it reads: (query) => query.todos({ limit }). ' +
        'Values it needs are captured from around the call, where they are evaluated when the call runs.', { recipe: 'query-root-only' });
    }
    let holder: Ast.Node = call;
    while (holder.parent && (this.isWrapper(holder.parent) || holder.parent.kind === k.AwaitExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}Query`, this.schema.queryType!);
    operation.outsideRender = 'api.query() computes its variables when it is called, outside rendering';
    this.operationMeta.get(operation)!.pages = { kind: 'adhoc', page: callback, next: undefined, param: undefined };
    return operation;
  }

  /**
   * The callback of the definition an expression names: a `const` initialized with
   * `defineQuery(...)`, by its name, through imports and namespace imports, or the call
   * itself. Undefined for anything else (a parameter, a property of an object).
   */
  definitionOf(expression: Ast.Node): (Ast.ArrowFunction | Ast.FunctionExpression) | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    let call: Ast.Node | undefined;
    if (node.kind === k.CallExpression) call = node;
    else {
      const name = node.kind === k.Identifier ? node : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name : undefined;
      const declaration = name && this.declarationOf(name);
      if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
      call = this.skipOuter(variable.initializer);
    }
    const entry = call.kind === k.CallExpression ? this.generatedEntry(call as Ast.CallExpression) : undefined;
    if (entry !== DEFINE_QUERY && entry !== DEFINE_PAGES) return undefined;
    const callback = (call as Ast.CallExpression).arguments[0];
    const fn = callback && this.skipOuter(callback);
    return fn && this.isFunctionLiteral(fn) ? fn : undefined;
  }

  /**
   * How a call runs a definition: `startQuery(def, ...)`, or `preload`, `fetch` or
   * `watch` of what `connect(client)` returned. Undefined for any other call.
   */
  definitionUse(call: Ast.CallExpression): DefinitionUse | undefined {
    const key = keyOf(call);
    const known = this.definitionUses.get(key);
    if (known !== undefined) return known ?? undefined;
    const use = this.definitionUseUncached(call);
    this.definitionUses.set(key, use ?? null);
    return use;
  }

  private definitionUseUncached(call: Ast.CallExpression): DefinitionUse | undefined {
    const k = this.kind;
    const arg = call.arguments[0];
    if (!arg || arg.kind === k.SpreadElement || this.skipOuter(arg).kind === k.ObjectLiteralExpression) return undefined;
    const callee = this.skipOuter(call.expression);
    let kind: DefinitionUse['kind'] | undefined;
    const member = this.calleeMember(callee);
    if (member && (member.name === 'preload' || member.name === 'fetch' || member.name === 'watch' || member.name === LIVE || member.name === 'pages')) {
      if (this.facts.isApi(this.typeAt(member.receiver))) kind = member.name === 'pages' ? 'iterate' : member.name === LIVE ? 'live' : member.name;
    } else if (callee.kind === k.Identifier || member) {
      // The generated module's entry first: the type of the argument of every other call is a round trip to the checker for nothing.
      const entry = this.generatedEntry(call);
      if ((entry === START_QUERY || entry === START_PAGES) && this.facts.isDefinition(this.typeAt(arg))) kind = entry === START_QUERY ? 'start' : 'pages';
    }
    return kind && { kind, arg, fn: this.definitionOf(arg), feed: this.facts.isFeedDefinition(this.typeAt(arg)) };
  }

  private noteStableStarts(calls: readonly CallLike[]): void {
    for (const call of calls) {
      if (call.kind !== this.kind.CallExpression) continue;
      const use = this.definitionUse(call as Ast.CallExpression);
      if (use?.kind !== 'pages' || !use.feed || !use.fn) continue;
      let holder: Ast.Node = use.fn;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const binding = holder.parent?.kind === this.kind.CallExpression ? this.definitionBinding(holder.parent as Ast.CallExpression) : undefined;
      if (binding?.name.kind !== this.kind.Identifier) continue;
      // `startPages(def, options)`, or `startPages(def, arg, options)` where the page function takes an argument.
      const fields = this.stableUnderIn((call as Ast.CallExpression).arguments.map((each) => this.skipOuter(each))[use.fn.parameters.length > 2 ? 2 : 1]);
      if (Array.isArray(fields)) this.stableStarts.push({ file: use.fn.getSourceFile().fileName, definition: (binding.name as Ast.Identifier).text, fields });
    }
  }

  /**
   * A definition is run by its name: the compiler links what each reader reads into its
   * operation, so it has to know which definition a call runs. A preload reads nothing,
   * so any definition will do there. A watch listener is read like a callback written
   * where the data is: inline.
   */
  protected checkDefinitionUses(calls: readonly CallLike[]): void {
    this.noteStableStarts(calls);
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      this.checkStream(call as Ast.CallExpression);
      this.checkConnect(call as Ast.CallExpression);
      const use = this.definitionUse(call as Ast.CallExpression);
      if (!use) continue;
      const entry = this.useEntry(use);
      if (this.mismatchedUse(use)) {
        const text = this.text(use.arg);
        this.report('error', codes.feedDefinitionUse, call,
          use.feed
            ? `"${text}" is a feed definition (${DEFINE_PAGES}()), read page by page, and ${entry} runs a definition for one result. ` +
              `Read its pages: ${START_PAGES}(${text}, arg) in a component, for await (const page of api.pages(${text}, arg)) elsewhere, ` +
              `api.preload(${text}, arg) for its first page.`
            : `"${text}" is a definition of one result (${DEFINE_QUERY}()), and ${entry} reads a feed definition page by page. Run it with ` +
              `${use.kind === 'pages' ? `${START_QUERY}(${text}, arg)` : `api.fetch(${text}, arg)`}, or define the list with ` +
              `${DEFINE_PAGES}((query, after = null) => query.field({ ..., after }), next).`,
          { recipe: use.kind === 'fetch' || use.kind === 'watch' || use.kind === 'iterate' ? 'pages-loop' : 'start-pages' });
        continue;
      }
      if (!use.fn && !(use.kind === 'preload' && this.facts.isDefinition(this.typeAt(use.arg)))) {
        const define = use.feed ? `${DEFINE_PAGES}(...)` : `${DEFINE_QUERY}(...)`;
        const name = use.feed ? 'feed' : 'todo';
        this.report('error', codes.notADefinition, use.arg,
          `${entry} runs a definition, and the compiler cannot tell which one "${this.text(use.arg)}" is, so what is read from its result ` +
          `would not be fetched. Pass a definition by its name, as it is declared or imported: export const ${name} = ${define}, ` +
          `then ${entry.slice(0, -1)}${name}, ${use.feed ? 'arg' : 'id'}).`);
        continue;
      }
      if (use.kind === 'live') this.checkLive(call as Ast.CallExpression, use);
      if (use.kind !== 'watch') continue;
      const args = (call as Ast.CallExpression).arguments;
      const listener = args[args.length - 1];
      if (args.length >= 2 && listener && !this.isFunctionLiteral(this.skipOuter(listener))) {
        this.report('error', codes.watchListener, listener,
          `Write the listener of api.watch() inline, (state) => ..., so the compiler sees what it reads from state.data and fetches it.`);
      }
    }
  }

  /**
   * A subscription of `connect(client)` is read with `for await`, directly or through a
   * const: what the loop variable reads is selected. Iterated any other way (`.next()`,
   * passed on, returned), the events' fields could not be followed.
   */
  private checkStream(call: Ast.CallExpression): void {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return;
    if (!this.facts.isStream(this.typeAt((callee as Ast.PropertyAccessExpression).expression))) return;
    const outer = (node: Ast.Node) => {
      while (node.parent && this.isWrapper(node.parent)) node = node.parent;
      return node;
    };
    const iterated = (node: Ast.Node) =>
      node.parent?.kind === k.ForOfStatement && !!(node.parent as Ast.ForOfStatement).awaitModifier && same((node.parent as Ast.ForOfStatement).expression, node);
    const node = outer(call);
    if (iterated(node)) return;
    const declaration = node.parent;
    let ok = false;
    if (declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      const name = (declaration as Ast.VariableDeclaration).name;
      ok = true;
      const visit = (child: Ast.Node): void => {
        if (!ok) return;
        if (child.kind === k.Identifier && !same(child, name) && same(this.declarationOf(child), declaration)) ok = iterated(outer(child));
        child.forEachChild(visit);
      };
      (this.functionOf(call) ?? this.sourceFile).forEachChild(visit);
    }
    if (ok) return;
    this.report('error', codes.streamUse, call,
      `Read the events of ${this.text(call.expression)}() with for await (const event of ...) { ... }: what the loop reads from each ` +
      'event is selected. Iterated another way (next(), passed on or returned), the compiler cannot follow the events, and their ' +
      'fields would not be fetched. Breaking out of the loop unsubscribes.');
  }

  /** How a definition use is written, for messages: `startQuery()`, `startPages()`, `api.fetch()`. */
  private useEntry(use: DefinitionUse): string {
    return use.kind === 'start' ? `${START_QUERY}()` : use.kind === 'pages' ? `${START_PAGES}()` : use.kind === 'iterate' ? 'api.pages()' : `api.${use.kind}()`;
  }

  /**
   * A feed definition run for one result (`startQuery`, `api.fetch`, `api.watch`), or a
   * definition of one result read page by page (`startPages`, `api.pages`): reported (TACTIQL1150).
   */
  protected mismatchedUse(use: DefinitionUse): boolean {
    if (use.kind === 'preload' || use.kind === 'live') return false;
    return use.feed !== (use.kind === 'pages' || use.kind === 'iterate');
  }

  /** Whether a function is the callback of a `defineQuery()` call, in any module. */
  protected isDefinitionCallback(fn: FnNode): boolean {
    if (!this.isFunctionLiteral(fn)) return false;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== this.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], node)) return false;
    const entry = this.generatedEntry(call as Ast.CallExpression);
    return entry === DEFINE_QUERY || entry === DEFINE_PAGES;
  }

  /** The `api.watch(def, arg, listener)` call a function literal is the listener of. */
  protected watchOf(fn: Ast.Node): { call: Ast.CallExpression; use: DefinitionUse } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const args = (call as Ast.CallExpression).arguments;
    if (!same(args[args.length - 1], node) || args.length < 2) return undefined;
    const use = this.definitionUse(call as Ast.CallExpression);
    return use?.kind === 'watch' ? { call: call as Ast.CallExpression, use } : undefined;
  }

  /** The `startPages()` operation a function is the page function (0) or second function (1) of. */
  protected pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    const outward = () => {
      while (node.parent && (node.parent.kind === this.kind.ParenthesizedExpression || node.parent.kind === this.kind.AsExpression ||
        node.parent.kind === this.kind.SatisfiesExpression)) node = node.parent;
    };
    outward();
    // `{ next: fn }` or `{ previous: fn }`: the object is the argument.
    if (node.parent?.kind === this.kind.PropertyAssignment && node.parent.parent?.kind === this.kind.ObjectLiteralExpression) {
      node = node.parent.parent;
      outward();
    }
    const call = node.parent;
    if (!call || call.kind !== this.kind.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(arg, node))) return undefined;
    // Operations get their names in source order, whichever module asks first.
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    if (!operation || !meta) return undefined;
    if (same(meta.page, fn)) return { operation, meta, role: 0 };
    return same(meta.next, fn) ? { operation, meta, role: 1 } : undefined;
  }
}
