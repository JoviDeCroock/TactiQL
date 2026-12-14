/**
 * Layer 5 of the chain listed at the top of analyze.ts, the section "Queries as signals" of a
 * module's analysis: `const todo = api.live(definition, arg)`, a live query held in a
 * module-level `const`, the signals it and other modules' computed signals give, and the
 * fragments of the functions that read them. What it calls in the rest of the analysis is
 * declared as abstract members in `AnalysisSurface`, or here when no other section calls it.
 */
import { AmbientValues } from './ambient-values.ts';
import type { LiveQuery, Returned } from './analysis-results.ts';
import type { CallLike, ComputedMember, DefinitionUse, FnNode, SignalSite, Value } from './analysis-types.ts';
import { consumerName, dataMember, memo } from './analyze-functions.ts';
import { CALLED, COMPUTED, EMPTY, FEED_MEMBERS, LIVE_MEMBERS, REPORTED, SIGNAL_MODULE, SIGNAL_PATH } from './analyze-tables.ts';
import type { Ast, Sync } from './backend.ts';
import { isExternalPath } from './builtins.ts';
import { CONNECT, ERRORS_OF, IS_STALE, LIVE, REFETCH } from './codegen.ts';
import { codes } from './diagnostics.ts';
import { createSelectionSet, type FragmentIR } from './ir.ts';
import { graphqlName } from './module-names.ts';
import { keyOf, same } from './node-keys.ts';

export abstract class QueriesAsSignals extends AmbientValues {
  readonly fragments = new Map<string, FragmentIR>();
  /** The accesses `reportAddedMember` reported, once each. */
  private readonly reportedAdded = new Set<string>();
  private accessesInModule: readonly Ast.PropertyAccessExpression[] | undefined;
  /** Consumer fragments: reads of data a called function's query fetches, by the function's name. */
  protected consumers = new Map<FragmentIR, string>();
  /** Consumer fragments of what a definition returns. */
  protected definitionConsumers = new Set<FragmentIR>();
  /** Live queries of this module by the key of their declaration (see `liveOf`). */
  private lives = new Map<string, LiveQuery | null>();
  /** Reader fragments of live queries, with the name of the live query. */
  protected liveReaders = new Map<FragmentIR, string>();
  /** Reader fragments of live queries and of other modules' computed signals, with the named function they are read in. */
  protected signalReaders = new Map<FragmentIR, string | undefined>();
  private signalSiteMap: Map<string, SignalSite> | undefined;
  /** Consumer fragments of the whole of what `startQuery(definition, arg)` returned, directly or through hooks. */
  protected wholeResults = new Set<FragmentIR>();
  /** The module of the definition (or function) whose operation a consumer fragment is spread into: where `insert: { into }` finds its list. */
  protected consumerOrigins = new Map<FragmentIR, string>();
  /** Where in what a definition returns a live query's reader fragment reads: `['todo']` of `{ todo, me }`, empty for all of it. */
  protected livePaths = new Map<FragmentIR, readonly string[]>();
  /** Modules whose queries spread this module's consumer fragments. */
  readonly feeds = new Set<string>();

  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The help of a diagnostic about `what`, which keeps its value across renders: keep the id instead and look the object up in the current data. */
  protected abstract acrossRenders(what: string): string;
  /** The name a callee is known by: `f` for `f`, `o.f`, `o['f']` or `o[key]` (`const key = 'f'`). */
  protected abstract branchName(node: Ast.Node): string | undefined;
  /** How a call runs a definition: `startQuery(def, ...)`, or `preload`, `fetch` or `watch` of what `connect(client)` returned; undefined for any other call. */
  abstract definitionUse(call: Ast.CallExpression): DefinitionUse | undefined;
  /** Name a function goes by: its own, or that of the variable/property it is assigned to. */
  protected abstract functionName(fn: FnNode): string | undefined;
  /** The function a node is in (undefined: the module). */
  protected abstract functionOf(node: Ast.Node): Ast.Node | undefined;
  /** Which entry point of the generated module a call calls (`startQuery`, `refetch`, ...), if any. */
  protected abstract generatedEntry(call: Ast.CallExpression): string | undefined;
  /** The schema types a value of a library type may hold: in its type arguments, or else in its properties and index signatures. */
  protected abstract heldTypenames(type: Sync.Type): readonly string[];
  /** A call of `mock()` from `@tactiql/runtime/testing`, recognised by the module that declares it. */
  protected abstract isMock(call: Ast.CallExpression, name?: string): boolean;
  /** `mergeValues` for values that may be untraceable: then so is the whole. */
  protected abstract mergeLost(values: readonly Value[]): Value;
  /** The pages of a feed, from what its page function returns: indexing and array callbacks keep its members. */
  protected abstract pagesOfResult(value: Value): Value;
  /** The expression naming the context a JSX element provides, by syntax. */
  protected abstract providerNamed(node: Ast.Node): Ast.Node | undefined;
  /** Expressions a function can return. */
  protected abstract returnsOf(fn: FnNode): Ast.Node[];
  /** An expression's text on one line, cut at 60 characters. */
  protected abstract shortText(node: Ast.Node): string;
  /** The text of a string literal key (`'fetch'`, `` `fetch` ``), else undefined. */
  protected abstract stringKey(key: Ast.Node): string | undefined;
  /** What a function of this module returns, as far as schema data goes (computed where its parameters resolve to its fragments, replayed by callers). */
  abstract summaryOf(fn: FnNode): readonly Returned[];
  /** Where a value that may be one of several expressions comes from: untraceable when one of them carries schema data that cannot be traced. */
  protected abstract union(nodes: readonly (Ast.Node | undefined)[]): Value;
  /** Every member path of a summary that holds the function's own query data. */
  protected abstract visitQueryReturns(items: readonly Returned[], path: readonly string[], found: (path: readonly string[], on: string, split?: true) => void): void;

  // ---------------------------------------------------------------------------
  // Queries as signals: `const todo = api.live(definition, arg)`
  // ---------------------------------------------------------------------------

  /** Whether a declaration may hold a live query, by syntax alone: `const x = <something>.live(...)`. */
  protected looksLive(declaration: Ast.Node): declaration is Ast.VariableDeclaration {
    const k = this.kind;
    if (declaration.kind !== k.VariableDeclaration) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== k.CallExpression) return false;
    return this.calleeMember(this.skipOuter((call as Ast.CallExpression).expression))?.name === LIVE;
  }

  /**
   * The live query a module-level `const` of this module holds,
   * `export const todo = api.live(todoQuery, selected)`: what every reader of `todo`
   * reads of its data, in any module, is part of the definition's operation.
   */
  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined {
    const key = keyOf(declaration);
    const known = this.lives.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: LiveQuery | undefined;
    if (this.looksLive(declaration) && declaration.name.kind === this.kind.Identifier && this.isConstName(declaration.name) && this.isModuleLevel(declaration)) {
      const use = this.definitionUse(this.skipOuter(declaration.initializer!) as Ast.CallExpression);
      if (use?.kind === 'live' && use.fn) {
        found = { declaration, name: (declaration.name as Ast.Identifier).text, fn: use.fn, definition: this.functionName(use.fn) ?? this.text(use.arg), ...(use.feed ? { feed: true } : {}) };
      }
    }
    this.lives.set(key, found ?? null);
    return found;
  }

  /**
   * The module-level `const`s of this module that hold a live query, by name: what a dev
   * server's hot update disposes when it replaces the module (`TransformOptions.hot`).
   */
  moduleLives(): string[] {
    const out: string[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== this.kind.VariableStatement) continue;
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        const live = this.looksLive(declaration) ? this.liveOf(declaration) : undefined;
        if (live) out.push(live.name);
      }
    }
    return out;
  }

  /** The live queries of `fn` (a definition's callback) this module declares. */
  livesOf(fn: FnNode): Ast.VariableDeclaration[] {
    const out: Ast.VariableDeclaration[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== this.kind.VariableStatement) continue;
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        if (this.looksLive(declaration) && same(this.liveOf(declaration)?.fn, fn)) out.push(declaration);
      }
    }
    return out;
  }

  /**
   * The live query a module-level `const` holds, or one of its signals through module-level
   * aliases (`export const data = current.data`), wherever it is declared.
   */
  protected liveBehind(variable: Ast.VariableDeclaration, depth = 0): LiveQuery | undefined {
    const k = this.kind;
    if (depth > 8 || variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || isExternalPath(variable.getSourceFile().fileName)) return undefined;
    if (this.looksLive(variable)) return variable.getSourceFile().fileName === this.file ? this.liveOf(variable) : this.host.liveOf(variable);
    const initializer = (variable as Ast.VariableDeclaration).initializer;
    let node = initializer && this.skipOuter(initializer);
    while (node?.kind === k.PropertyAccessExpression) node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    if (node?.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    return declaration?.kind === k.VariableDeclaration && this.isModuleLevel(declaration as Ast.VariableDeclaration)
      ? this.liveBehind(declaration as Ast.VariableDeclaration, depth + 1)
      : undefined;
  }

  /** Whether an expression reads a live query (`current.loading.value`), by its name or through a const taken from it. */
  protected readsLive(node: Ast.Node, depth: number): boolean {
    const k = this.kind;
    let found = false;
    const visit = (child: Ast.Node): void => {
      if (found) return;
      if (child.kind !== k.Identifier) {
        child.forEachChild(visit);
        return;
      }
      if (!this.isReference(child)) return;
      if (this.liveAt(child)) {
        found = true;
        return;
      }
      if (depth >= 4) return;
      // `const { loading } = current`, `const data = current.data`: the const the name was taken with.
      let declaration = this.declarationOf(child);
      while (declaration && declaration.kind !== k.VariableDeclaration && (declaration.kind === k.BindingElement || declaration.kind === k.ObjectBindingPattern || declaration.kind === k.ArrayBindingPattern)) {
        declaration = declaration.parent;
      }
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.readsLive(initializer, depth + 1)) found = true;
    };
    visit(node);
    return found;
  }

  /**
   * A module-level `const` of another module that holds a live query or one of its signals,
   * the guide's advice for handing it on: `export const data = current.data`,
   * `export const { data, loading } = current`, `export const same = current`.
   */
  private liveAliasAt(node: Ast.Node): { live: LiveQuery; path: readonly string[] } | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName === this.file || this.looksLive(declaration)) return undefined;
    return this.liveAlias(declaration, 0);
  }

  /** The live query a module-level alias holds (see `liveAliasAt`), for finding the modules that read it. */
  liveAliasOf(declaration: Ast.Node): LiveQuery | undefined {
    return this.looksLive(declaration) ? undefined : this.liveAlias(declaration, 0)?.live;
  }

  /** The live query a declaration holds, and the members of it it holds (see `liveAliasAt`). */
  private liveAlias(declaration: Ast.Node, depth: number): { live: LiveQuery; path: readonly string[] } | undefined {
    const k = this.kind;
    if (depth > 8 || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
    const path: string[] = [];
    let variable: Ast.Node = declaration;
    // `const { data: shown } = current`: the member each binding takes.
    while (variable.kind === k.BindingElement) {
      const element = variable as Ast.BindingElement;
      if (element.dotDotDotToken || element.initializer || element.parent.kind !== k.ObjectBindingPattern) return undefined;
      const key = this.nameOfProperty(element.propertyName ?? element.name);
      if (key === undefined) return undefined;
      path.unshift(key);
      variable = element.parent.parent;
    }
    if (variable.kind !== k.VariableDeclaration) return undefined;
    const holder = variable as Ast.VariableDeclaration;
    if (!this.isModuleLevel(holder) || !holder.initializer || (holder.name.kind === k.Identifier && !this.isConstName(holder.name))) return undefined;
    if (holder.name.kind !== k.Identifier && !path.length) return undefined;
    if (this.looksLive(holder)) {
      const live = holder.getSourceFile().fileName === this.file ? this.liveOf(holder) : this.host.liveOf(holder);
      return live && path.length <= 1 ? { live, path } : undefined;
    }
    let node = this.skipOuter((holder as Ast.VariableDeclaration).initializer!);
    const members: string[] = [];
    while (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      members.unshift((access.name as Ast.Identifier).text);
      node = this.skipOuter(access.expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    const inner = this.declarationOf(node);
    const found = inner && this.liveAlias(inner, depth + 1);
    if (!found) return undefined;
    const full = [...found.path, ...members, ...path];
    // The live query, or one of its signals.
    const signals = found.live.feed ? ['pages', 'hasMore', 'loading', 'error'] : ['data', 'loading', 'error'];
    if (full.length > 1 || (full.length === 1 && !signals.includes(full[0]!))) return undefined;
    return { live: found.live, path: full };
  }

  /** The live query a name refers to, wherever it is declared. */
  private liveAt(node: Ast.Node): LiveQuery | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || !this.looksLive(declaration)) return undefined;
    return declaration.getSourceFile().fileName === this.file ? this.liveOf(declaration) : this.host.liveOf(declaration);
  }

  /**
   * The references of this module to live queries and to module-level `computed()` signals
   * of other modules, by the key of the identifier, with the base names of their reader
   * fragments: `<Module>_<function>_<name>`, one per function and name. Only syntax and the
   * declarations of the names go into it, so every module names them alike.
   */
  protected signalSites(): ReadonlyMap<string, SignalSite> {
    if (this.signalSiteMap) return this.signalSiteMap;
    const k = this.kind;
    const sites = new Map<string, SignalSite>();
    this.signalSiteMap = sites;
    // Names a reference to one can have here: imported ones, and this module's own live queries;
    // and namespace imports, whose members (`queries.todo`) can be one.
    const names = new Set<string>();
    const namespaces = new Set<string>();
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.ImportDeclaration) {
        const clause = (statement as Ast.ImportDeclaration).importClause;
        if (!clause) continue;
        if (clause.name) names.add(clause.name.text);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) names.add(element.name.text);
        if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
      } else if (statement.kind === k.VariableStatement) {
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (this.looksLive(declaration) && declaration.name.kind === k.Identifier) names.add((declaration.name as Ast.Identifier).text);
        }
      }
    }
    if (!names.size && !namespaces.size) return sites;
    const references: Ast.Identifier[] = [];
    // A name imported from a module that re-exports a namespace (`export { queries }` of `import * as queries`).
    const namespaceNames = new Map<string, boolean>();
    const isNamespace = (name: Ast.Identifier) => {
      let known = namespaceNames.get(name.text);
      if (known === undefined) {
        const declaration = this.declarationOf(name);
        known = !!declaration && (declaration.kind === k.NamespaceImport || declaration.kind === k.SourceFile);
        namespaceNames.set(name.text, known);
      }
      return known;
    };
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text) && this.isReference(node)) references.push(node as Ast.Identifier);
      if (node.kind === k.PropertyAccessExpression) {
        const { expression, name } = node as Ast.PropertyAccessExpression;
        if (expression.kind === k.Identifier && name.kind === k.Identifier) {
          const text = (expression as Ast.Identifier).text;
          if (namespaces.has(text) || (names.has(text) && isNamespace(expression as Ast.Identifier))) references.push(name as Ast.Identifier);
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    if (!references.length) return sites;
    this.prefetchSymbols(references);
    const bases = new Map<string, string>();
    for (const node of references) {
      const alias = this.liveAt(node) ? undefined : this.liveAliasAt(node);
      const live = alias?.live ?? this.liveAt(node);
      const computed = live ? undefined : this.foreignComputed(node);
      if (!live && !computed) continue;
      let owner: FnNode | undefined;
      for (let parent = node.parent; parent && !owner; parent = parent.parent) if (this.isFnNode(parent) && this.functionName(parent)) owner = parent;
      const group = `${owner ? keyOf(owner) : ''}:${node.text}`;
      const name = owner && this.functionName(owner);
      let base = bases.get(group);
      if (!base) bases.set(group, (base = `${this.qualifiedName(name)}_${graphqlName(node.text)}`));
      sites.set(keyOf(node), live ? { node, base, owner: name, live, ...(alias ? { path: alias.path } : {}) } : { node, base, owner: name, computed: computed! });
    }
    return sites;
  }

  /** Whether an identifier is a reference to a binding: not a declaration's name, a property name or an import. */
  private isReference(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.ImportSpecifier:
      case k.ImportClause:
      case k.NamespaceImport:
      case k.ExportSpecifier:
      case k.PropertySignature:
      case k.MethodDeclaration:
      case k.QualifiedName:
      case k.TypeReference:
      case k.JsxAttribute:
        return false;
      case k.PropertyDeclaration:
        return (parent as Ast.PropertyDeclaration).initializer === node;
      case k.PropertyAssignment:
        return (parent as Ast.PropertyAssignment).initializer === node;
      case k.PropertyAccessExpression:
        return (parent as Ast.PropertyAccessExpression).expression === node;
      case k.VariableDeclaration:
      case k.Parameter:
      case k.FunctionDeclaration:
      case k.ClassDeclaration:
        return (parent as Ast.VariableDeclaration).name !== node;
      case k.BindingElement:
        return false;
    }
    return true;
  }

  /** The reader sites of a live query declared anywhere, in this module, by base: its readers' fragments. */
  liveReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    const out = new Map<string, number>();
    for (const site of this.signalSites().values()) {
      if (site.live && same(site.live.declaration, declaration) && !out.has(site.base)) out.set(site.base, site.node.pos);
    }
    return [...out].map(([base, start]) => ({ base, start }));
  }

  /** The reader sites in this module of a `computed(fn)` declared in another module. */
  computedReadersOf(fn: FnNode): { base: string; start: number }[] {
    const out = new Map<string, number>();
    for (const site of this.signalSites().values()) {
      if (site.computed && same(site.computed, fn) && !out.has(site.base)) out.set(site.base, site.node.pos);
    }
    return [...out].map(([base, start]) => ({ base, start }));
  }

  /**
   * What a reference to a live query is: `{ data, loading, error }`, where `data` is a
   * signal of what the definition's callback returns, read through reader fragments the
   * definition's operation spreads. The object and the signal stand for that data where
   * they are passed whole (a component typed `ReadonlySignal<Todo | undefined>`).
   */
  protected liveValue(node: Ast.Node): Value {
    const site = this.signalSites().get(keyOf(node));
    if (!site?.live) return EMPTY;
    const data = memo(() => this.fromSignalShape(this.host.summaryFor(site.live!.fn), (path, on) => this.liveFragment(site, path, on), []));
    if (site.live.feed) {
      // A live feed: `pages` holds a list of what the page function returns, one per page.
      const pages = this.signalOf(memo(() => this.pagesOfResult(data())));
      return { targets: EMPTY.targets, why: pages.why, definition: true, lazy: new Map([['pages', () => pages], ['hasMore', () => EMPTY], ['loading', () => EMPTY], ['error', () => EMPTY]]) };
    }
    const signal = this.signalOf(data);
    return { targets: signal.targets, why: signal.why, definition: true, lazy: new Map([['data', () => signal], ['loading', () => EMPTY], ['error', () => EMPTY]]) };
  }

  /** A signal holding a value: `.value` (and `.peek()`) read it; passed whole, it stands for it. */
  private signalOf(get: () => Value): Value {
    const held = get();
    return { targets: held.targets, why: held.why, lazy: new Map([['value', get]]) };
  }

  /** A shape of schema data (a function's return summary) read through the fragments `fragmentAt` makes. */
  private fromSignalShape(items: readonly Returned[], fragmentAt: (path: readonly string[], on: string) => FragmentIR | undefined, path: readonly string[]): Value {
    return this.mergeLost(items.map((item): Value => {
      switch (item.kind) {
        case 'opaque':
          return item.lost ? { targets: EMPTY.targets, why: item.why, lost: item.lost } : { targets: EMPTY.targets, why: item.why };
        case 'query': {
          const fragment = fragmentAt(path, item.on);
          return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
        }
        case 'function':
          return { targets: EMPTY.targets, result: memo(() => this.fromSignalShape(item.returns, fragmentAt, [...path, CALLED])) };
        case 'object': {
          const lazy = new Map<string, () => Value>();
          let computed: ComputedMember[] | undefined;
          for (const [name, members] of item.members) {
            const get = memo(() => this.fromSignalShape(members, fragmentAt, [...path, name]));
            if (name === COMPUTED) computed = [{ get }];
            else lazy.set(name, get);
          }
          return item.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
        }
        case 'slot':
          return EMPTY;
      }
    }));
  }

  /**
   * The fragment a reference to a live query reads its data at a member path through,
   * merged into the definition's operation like what `startQuery(definition, arg)` reads.
   */
  private liveFragment(site: SignalSite, path: readonly string[], on: string): FragmentIR | undefined {
    const live = site.live!;
    const name = consumerName(site.base, path);
    let fragment = this.fragments.get(name);
    if (fragment && this.liveReaders.get(fragment) !== live.name) {
      this.report('error', codes.duplicateName, site.node,
        `The fragment for what this reads from ${live.name} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = this.signalFragment(site, name, on, live.definition);
      this.definitionConsumers.add(fragment);
      this.liveReaders.set(fragment, live.name);
      // What the definition returns whole: `refetch`, `errorsOf` and `isStale` take it.
      if (!path.length) this.wholeResults.add(fragment);
      this.livePaths.set(fragment, path);
      this.consumerOrigins.set(fragment, live.fn.getSourceFile().fileName);
      // Editing what this reads changes the definition's operation.
      this.feeds.add(live.fn.getSourceFile().fileName);
    }
    return fragment;
  }

  private signalFragment(site: SignalSite, name: string, on: string, consumer: string): FragmentIR {
    const fragment: FragmentIR = {
      kind: 'fragment',
      name,
      on,
      file: this.file,
      set: createSelectionSet(on),
      arguments: [],
      start: site.node.getStart(this.sourceFile),
      end: site.node.end,
      consumer,
    };
    this.fragments.set(name, fragment);
    this.consumers.set(fragment, consumer);
    this.signalReaders.set(fragment, site.owner);
    return fragment;
  }

  /**
   * `computed(fn)` or `useComputed(fn)` of `@preact/signals` with a function written inline:
   * the function. Its `.value` is what the function returns, read again when a signal it
   * reads changes.
   */
  protected computedCallback(call: Ast.CallExpression): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
    // By the name it is called by first: most calls are not of one.
    const written = this.branchName(call.expression);
    if (written !== undefined && written !== 'computed' && written !== 'useComputed') return undefined;
    const fn = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!fn || !this.isFunctionLiteral(fn) || call.arguments.length > 2) return undefined;
    const target = this.calleeTarget(call.expression, 'literal');
    const name = target?.symbol?.name ?? target?.text;
    if (name !== 'computed' && name !== 'useComputed') return undefined;
    return target?.symbol && this.fromSignals(target.symbol) ? fn : undefined;
  }

  /** Whether a symbol is declared by a `@preact/signals` module (the package, or a declaration of its module name). */
  protected fromSignals(symbol: Sync.Symbol): boolean {
    const k = this.kind;
    return symbol.declarations.length > 0 && symbol.declarations.every((handle) => {
      if (SIGNAL_PATH.test(handle.path)) return true;
      for (let node = handle.resolve()?.parent; node; node = node.parent) {
        if (node.kind !== k.ModuleDeclaration) continue;
        const moduleName = (node as Ast.ModuleDeclaration).name;
        return moduleName.kind === k.StringLiteral && SIGNAL_MODULE.test((moduleName as Ast.StringLiteral).text);
      }
      return false;
    });
  }

  /**
   * What a `computed()` signal of this module holds: what its function returns. Data of a
   * live query keeps up (the function runs again when the data changes); other schema
   * data would be that of an earlier render, which the reads here cannot select for.
   */
  protected computedValue(fn: Ast.ArrowFunction | Ast.FunctionExpression): Value {
    return this.signalOf(memo(() => {
      const value = this.union(this.returnsOf(fn));
      if (value.targets.some((target) => !this.signalReaders.has(target.root as FragmentIR))) {
        return { targets: EMPTY.targets, why: this.acrossRenders(`what ${this.functionName(fn) ?? 'the computed signal'} computes`) };
      }
      return value;
    }));
  }

  /** The function of a module-level `const x = computed(fn)` of another module a name refers to. */
  private foreignComputed(node: Ast.Node): FnNode | undefined {
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== this.kind.VariableDeclaration || declaration.getSourceFile().fileName === this.file) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    const name = callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text : callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    if (name !== 'computed') return undefined;
    return this.host.computedOf(declaration as Ast.VariableDeclaration);
  }

  /** The function of a module-level `const x = computed(fn)` of this module that returns schema data (see `foreignComputed`). */
  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined {
    if (declaration.name.kind !== this.kind.Identifier || !this.isConstName(declaration.name) || !this.isModuleLevel(declaration)) return undefined;
    const call = declaration.initializer && this.skipOuter(declaration.initializer);
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const fn = this.computedCallback(call as Ast.CallExpression);
    return fn && this.summaryOf(fn).length ? fn : undefined;
  }

  /** A reference to a module-level `computed()` of another module: what its function returns, through consumer fragments. */
  protected foreignComputedValue(node: Ast.Node): Value | undefined {
    const site = this.signalSites().get(keyOf(node));
    if (!site?.computed) return undefined;
    const fn = site.computed;
    return this.signalOf(memo(() => this.fromSignalShape(this.host.summaryFor(fn), (path, on) => this.computedFragment(site, fn, path, on), [])));
  }

  /** The consumer fragment a reference to a computed of another module reads its data at a member path through. */
  private computedFragment(site: SignalSite, fn: FnNode, path: readonly string[], on: string): FragmentIR | undefined {
    const name = consumerName(site.base, path);
    let fragment = this.fragments.get(name);
    if (fragment && !this.signalReaders.has(fragment)) {
      this.report('error', codes.duplicateName, site.node,
        `The fragment for what this reads from ${site.node.text} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = this.signalFragment(site, name, on, site.node.text);
      this.feeds.add(fn.getSourceFile().fileName);
    }
    return fragment;
  }

  /** Every reference to a live query or a computed of another module needs its reader fragments, read from or not. */
  protected ensureSignalReaders(): void {
    const seen = new Set<string>();
    for (const site of this.signalSites().values()) {
      if (seen.has(site.base)) continue;
      seen.add(site.base);
      if (site.live) this.visitQueryReturns(this.host.summaryFor(site.live.fn), [], (path, on) => this.liveFragment(site, path, on));
      else if (site.computed) {
        // Every path, read here or not: the computed's module spreads them all.
        const fn = site.computed;
        this.visitQueryReturns(this.host.summaryFor(fn), [], (path, on) => this.computedFragment(site, fn, path, on));
      }
    }
  }

  /**
   * `api.live(definition, arg)`: the option is set, the result is a module-level `const`
   * its readers find it by, and the argument is a value or a signal.
   */
  protected checkLive(call: Ast.CallExpression, use: DefinitionUse): void {
    const k = this.kind;
    if (!this.host.signals) {
      const fix = this.host.signalsFix?.();
      this.report('error', codes.liveOption, call.expression,
        'api.live() needs signals: true in tactiql.config.ts: the generated module then takes connect from @tactiql/runtime/signals, whose ' +
        'api has live(). It builds on @preact/signals-core, which @preact/signals and @preact/signals-react install.', fix ? { fix } : undefined);
      return;
    }
    let node: Ast.Node = call;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const declaration = node.parent;
    const bound = declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) &&
      (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((declaration as Ast.VariableDeclaration).name) &&
      this.isModuleLevel(declaration as Ast.VariableDeclaration);
    if (!bound) {
      this.report('error', codes.livePlacement, call,
        'Bind api.live() to a module-level const, export const todo = api.live(todoQuery, selected): the compiler finds what is read ' +
        'from it by that name, in every module that imports it, and what it cannot find would not be fetched. With a client per ' +
        'request (a server), run the definition with api.fetch() or api.watch() there instead.');
    }
    if (!use.fn || use.fn.parameters.length < (use.feed ? 3 : 2)) return;
    const arg = call.arguments[1];
    if (!arg || arg.kind === k.SpreadElement) return;
    const value = this.skipOuter(arg);
    const signal = this.signalRead(value);
    if (signal) {
      this.report('error', codes.liveArgument, arg,
        `"${this.text(arg)}" reads the signal once, when the module loads, so the query would never follow it. Pass the signal itself, ` +
        `api.live(${this.text(use.arg)}, ${this.text(signal)}), or one computed from it: computed(() => ...).`, { recipe: 'pass-signal' });
      return;
    }
    const type = this.typeAt(value);
    if (this.isFunctionLiteral(value) || (this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length && !this.isSignalType(type))) {
      this.report('error', codes.liveArgument, arg,
        `The argument of api.live() is a value or a signal, and "${this.text(arg)}" is a function. To derive it from signals, pass ` +
        `computed(() => ...) (import computed from @preact/signals): the query runs again when it changes.`, { recipe: 'computed-argument' });
      return;
    }
    // A signal read anywhere in the argument (`{ limit: n.value }`, `` `${sel.value}` ``): read once, too.
    const read = this.signalReadIn(value);
    if (read) {
      const body = value.kind === k.ObjectLiteralExpression ? `(${this.text(value)})` : this.text(value);
      const fixed = `computed(() => ${body})`;
      const computed = this.importedFromSignals('computed');
      this.report('error', codes.liveArgument, arg,
        `"${this.text(arg)}" reads ${this.text(read)} once, when the module loads, so the query would never follow it. Compute the ` +
        `argument in a signal: api.live(${this.text(use.arg)}, ${fixed})${computed ? '' : ' (import computed from @preact/signals)'}, ` +
        'and the query runs again when it changes.',
        { recipe: 'computed-argument', ...(computed ? { fix: { description: 'Compute the argument with computed()', edits: [{ file: this.file, start: value.getStart(this.sourceFile), end: value.end, text: fixed }] } } : {}) });
    }
  }

  /**
   * `connect(session.value)` where the module loads: the api would hold the client of that
   * moment for good. `connect(session)` follows it (TACTIQL1245). In a function (a component
   * that renders again when the signal changes) the value is read each time: not reported.
   */
  protected checkConnect(call: Ast.CallExpression): void {
    // Cheap checks first: a module-level call with one argument that reads `.value` or `.peek()`.
    if (!this.host.signals || call.arguments.length !== 1 || this.functionOf(call)) return;
    const arg = call.arguments[0]!;
    if (arg.kind === this.kind.SpreadElement) return;
    const value = this.skipOuter(arg);
    if (!/\.(value|peek\(\))$/.test(this.text(value))) return;
    if (this.generatedEntry(call) !== CONNECT) return;
    const read = this.signalRead(value);
    if (!read) return;
    const signal = this.text(read);
    this.report('error', codes.connectSignalValue, arg,
      `"${this.text(arg)}" reads the signal once, when the module loads, so the api would keep the client it holds then: after a ` +
        `sign-in it still has none, after a sign-out it keeps the last user's. Pass the signal itself, connect(${signal}): its live ` +
        'queries and watches follow it, and its other calls use the client current when called.',
      { fix: { description: `Pass the signal: connect(${signal})`, edits: [{ file: this.file, start: value.getStart(this.sourceFile), end: value.end, text: signal }] } });
  }

  /** The first signal read (`.value`, `.peek()`) in an expression, outside the functions written in it (`computed(() => ...)`). */
  private signalReadIn(expression: Ast.Node): Ast.Node | undefined {
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || this.isFunctionLiteral(node)) return;
      if (this.signalRead(node)) found = node;
      else node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** Whether this module imports `name` (unrenamed) from `@preact/signals`, so a fix may call it. */
  private importedFromSignals(name: string): boolean {
    const k = this.kind;
    return this.sourceFile.statements.some((statement) => {
      if (statement.kind !== k.ImportDeclaration) return false;
      const declaration = statement as Ast.ImportDeclaration;
      const bindings = declaration.importClause?.namedBindings;
      if (bindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) return false;
      if (!SIGNAL_MODULE.test((declaration.moduleSpecifier as Ast.StringLiteral).text)) return false;
      return (bindings as Ast.NamedImports).elements.some((element) => !element.isTypeOnly && !element.propertyName && element.name.text === name);
    });
  }

  /** Whether a type is a signal of `@preact/signals` (its `value` is a signal member). */
  protected isSignalType(type: Sync.Type): boolean {
    const value = this.facts.propertySymbol(this.checker.getNonNullableType(type), 'value');
    return !!value && this.fromSignals(value);
  }

  /**
   * TACTIQL1148 at a reference to a live query handed somewhere the compiler cannot follow
   * what is read from it: what is read there would not be fetched.
   */
  /** Every access of a member the project adds to a library type on schema data (see `reportAddedMember`). */
  protected checkAddedMembers(): void {
    for (const access of this.propertyAccesses()) this.reportAddedMember(access);
  }

  /**
   * The module's property accesses, their members' symbols looked up in one round trip the first time: each is asked
   * whether it is a member the project adds (`addedMemberOwner`), and most are not, which is all that is asked of them.
   */
  private propertyAccesses(): readonly Ast.PropertyAccessExpression[] {
    if (this.accessesInModule) return this.accessesInModule;
    const k = this.kind;
    const accesses: Ast.PropertyAccessExpression[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.PropertyAccessExpression) accesses.push(node as Ast.PropertyAccessExpression);
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    this.accessesInModule = accesses;
    this.prefetchSymbols(accesses.map((access) => access.name));
    return accesses;
  }

  /**
   * A member the project adds to a library type with an interface (`declare global { interface Array<T> { mine(): T } }`),
   * read or called on schema data: its code is a patched prototype the compiler does not see (SOUNDNESS.md), so what
   * that code reads of the data, gives back, or calls a function with, is not followed. TACTIQL1007, once, at the access.
   * True when the access is one (reported here or before), so a read of what it gives says nothing more.
   */
  protected reportAddedMember(access: Ast.PropertyAccessExpression): boolean {
    const key = keyOf(access);
    if (this.reportedAdded.has(key)) return true;
    const owner = this.addedMemberOwner(access);
    if (!owner || !this.heldTypenames(this.typeAt(access.expression)).length) return false;
    this.reportedAdded.add(key);
    const name = access.name.text;
    const receiver = this.shortText(access.expression);
    this.report('error', codes.slotNotTraceable, access,
      `"${this.shortText(access)}" is a member the project adds to ${owner} with an interface (declare global), so its code is a patched ` +
        `prototype the compiler cannot see: it cannot tell which fields of "${receiver}" that code reads, what it gives back, or what it ` +
        `calls a function with, so those fields would not be fetched. Write it as a function of the project that takes the data ` +
        `(${name}(${receiver}, ...)) and call that, or use the language's own methods.`,
      { recipe: 'function-not-added-member' });
    return true;
  }

  /**
   * The library type a property access reads a member the project adds to: one declared only by signatures of the
   * project's interfaces (no code), on a type whose code is out of sight (`outOfSight`). Undefined otherwise.
   */
  private addedMemberOwner(access: Ast.PropertyAccessExpression): string | undefined {
    const k = this.kind;
    this.propertyAccesses();
    const handles = this.symbolAt(access.name)?.declarations ?? [];
    if (!handles.length || handles.some((handle) => isExternalPath(handle.path) || (handle.kind !== k.MethodSignature && handle.kind !== k.PropertySignature))) {
      return undefined;
    }
    // (A list field with optional arguments is a list and a function at once: the list's.)
    const type = this.withoutNullish(this.typeAt(access.expression));
    const types = type.flags & this.host.backend.sync.TypeFlags.Intersection ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    for (const each of types) {
      // The augmentation itself is an interface of the project merged into the library's type (not a mapped type of the
      // library's over the project's properties, `Readonly<{ viewer: User }>`, whose members are the project's too).
      const owner = each.getSymbol();
      const augmented = owner?.declarations.some((handle) => handle.kind === k.InterfaceDeclaration && !isExternalPath(handle.path));
      if (owner && augmented && this.outOfSight(owner.declarations)) return owner.name;
    }
    return undefined;
  }

  protected checkSignalSites(): void {
    const reported = new Set<string>();
    for (const site of this.signalSites().values()) {
      if (!site.live) continue;
      // `queries.todo` for a member of a namespace import.
      const parent = site.node.parent;
      const start = parent?.kind === this.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, site.node) ? parent : site.node;
      const member = dataMember(site.live);
      // An alias of `loading` or `error` holds no data.
      if (site.path?.length && site.path[0] !== member) continue;
      const at = this.liveHandoff(start, site.path?.length ? 'data' : 'live', 0, site.live);
      if (!at || reported.has(keyOf(at.node))) continue;
      reported.add(keyOf(at.node));
      const name = site.live.name;
      this.report('error', codes.liveHandoff, at.node,
        `${at.what} so the compiler cannot follow what is read from ${name}, and it would not be fetched. Read it where the ` +
        `compiler can follow it (${name}.${member}.value in a component, an effect or a computed), pass ${name}.${member}.value or ` +
        `${name}.${member} to a component, or hand on only what is needed: ` +
        (site.live.feed ? `computed(() => ${name}.pages.value.flatMap((page) => ...))).` : `computed(() => ({ text: ${name}.data.value?.text })).`), { recipe: 'read-where-followed' });
    }
  }

  /**
   * Where a live query (`kind` `live`) or its data signal (`data`) is handed to something the
   * compiler cannot follow, and what that is; undefined when every use is followed.
   */
  private liveHandoff(reference: Ast.Node, kind: 'live' | 'data', depth: number, live?: LiveQuery): { node: Ast.Node; what: string } | undefined {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent || depth > 8) return undefined;
    const text = this.text(node);
    switch (parent.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression: {
        const key = parent.kind === k.PropertyAccessExpression
          ? (parent as Ast.PropertyAccessExpression).name.text
          : this.stringKey((parent as Ast.ElementAccessExpression).argumentExpression);
        if (key === undefined) return { node: parent, what: `"${this.text(parent)}" reads it under a key the compiler cannot tell,` };
        if (kind === 'data') {
          // `todo.data.value`, `todo.data.peek()`: the data, which reads follow from here.
          if (key === 'value') return undefined;
          if (key === 'peek' && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return undefined;
          return { node: parent, what: `"${this.text(parent)}" hands the data to a method of the signal,` };
        }
        if (key === dataMember(live)) return this.liveHandoff(parent, 'data', depth + 1, live);
        const members = live?.feed ? FEED_MEMBERS : LIVE_MEMBERS;
        if (members.has(key)) return undefined;
        return { node: parent, what: `"${this.text(parent)}" is not one of ${[dataMember(live), ...members].join(', ').replace(/, (\w+)$/, ' and $1')},` };
      }
      case k.VariableDeclaration: {
        const declaration = parent as Ast.VariableDeclaration;
        if (!same(declaration.initializer, node)) return undefined;
        if (!this.isConstName(declaration.name)) return { node: declaration, what: `"${this.text(declaration.name)}" is a variable that can be changed,` };
        if (declaration.name.kind === k.Identifier) return this.aliasHandoff(declaration.name as Ast.Identifier, kind, depth, live);
        if (declaration.name.kind !== k.ObjectBindingPattern) return { node: declaration.name, what: `"${this.text(declaration.name)}" takes it apart as a list,` };
        for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
          const key = element.dotDotDotToken ? undefined : this.nameOfProperty(element.propertyName ?? element.name);
          if (kind === 'data' || key === undefined || element.name?.kind !== k.Identifier) {
            return { node: element, what: `"${this.text(element)}" takes it apart in a way the compiler does not follow,` };
          }
          if (key !== dataMember(live)) continue;
          const found = this.aliasHandoff(element.name as Ast.Identifier, 'data', depth, live);
          if (found) return found;
        }
        return undefined;
      }
      case k.CallExpression: {
        const call = parent as Ast.CallExpression;
        if (same(call.expression, node)) return { node, what: `"${text}" is called,` };
        const entry = this.generatedEntry(call);
        if (kind === 'live' && (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE)) return undefined;
        // `mockLive(current, fixture)` of @tactiql/runtime/testing reads nothing of it.
        if (kind === 'live' && same(call.arguments[0], node) && this.isMock(call, 'mockLive')) return undefined;
        const fn = this.calleeFunction(call);
        if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
        return { node, what: `"${text}" is passed to ${this.text(call.expression)}(), which is not a function of the project,` };
      }
      case k.JsxExpression: {
        const attribute = parent.parent;
        if (attribute?.kind === k.JsxAttribute) {
          const element = attribute.parent?.parent;
          const fn = element && (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement) ? this.calleeFunction(element as CallLike) : undefined;
          if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
          // `<Ctx.Provider value={current.data}>` of a context of the project: its readers' reads are followed.
          const named = element && this.providerNamed(element);
          if (named && this.nameOfProperty((attribute as Ast.JsxAttribute).name) === 'value' && this.dataContext(named)) return undefined;
          return { node, what: `"${text}" is passed to an element that is not a component of the project,` };
        }
        return { node, what: `"${text}" is rendered as it is,` };
      }
      case k.ExportAssignment:
      case k.ExportSpecifier:
      case k.TypeQuery:
        return undefined;
      case k.ReturnStatement:
      case k.ArrowFunction:
        return { node, what: `"${text}" is returned from a function,` };
      case k.PropertyAssignment:
        // `insert: { into: feed }`, `remove: { from: feed }` of a mutation: the feed the runtime finds its list in.
        if (kind === 'live' && live?.feed && this.isFeedOption(parent as Ast.PropertyAssignment)) return undefined;
        return { node, what: `"${text}" is put in an object or a list that can be changed or passed on,` };
      case k.ShorthandPropertyAssignment:
      case k.ArrayLiteralExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
        return { node, what: `"${text}" is put in an object or a list that can be changed or passed on,` };
      case k.BinaryExpression:
        return { node, what: `"${text}" is stored,` };
      case k.PropertyDeclaration:
        return { node, what: `"${text}" is kept in a class field,` };
    }
    return { node, what: `"${text}" is used as a value here,` };
  }

  /** `into: feed` of an `insert` option, or `from: feed` of a `remove` one, written in a call. */
  private isFeedOption(property: Ast.PropertyAssignment): boolean {
    const k = this.kind;
    const name = this.nameOfProperty(property.name);
    const option = property.parent?.parent;
    if ((name !== 'into' && name !== 'from') || option?.kind !== k.PropertyAssignment) return false;
    const which = this.nameOfProperty((option as Ast.PropertyAssignment).name);
    return (name === 'into' ? which === 'insert' : which === 'remove') && option.parent?.parent?.kind === k.CallExpression;
  }

  /** The uses of a `const` that holds a live query or its data signal (see `liveHandoff`). */
  private aliasHandoff(name: Ast.Identifier, kind: 'live' | 'data', depth: number, live?: LiveQuery): { node: Ast.Node; what: string } | undefined {
    const declaration = name.parent;
    const scope = this.functionOf(name) ?? this.sourceFile;
    const uses: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === this.kind.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name) && this.isReference(node)) uses.push(node as Ast.Identifier);
      node.forEachChild(visit);
    };
    scope.forEachChild(visit);
    this.prefetchSymbols(uses);
    for (const use of uses) {
      if (!same(this.declarationOf(use), declaration)) continue;
      const found = this.liveHandoff(use, kind, depth + 1, live);
      if (found) return found;
    }
    return undefined;
  }
}
