/**
 * `const todo = api.live(definition, arg)`, a live query held in a module-level `const`, the
 * signals it and other modules' computed signals give, and the fragments of the functions that read
 * them.
 */
import type { LiveQuery, Returned } from './analysis-results.ts';
import type { CallLike, ComputedMember, DefinitionUse, FnNode, SignalSite, Value } from './analysis-types.ts';
import { consumerName, dataMember, lazyValue } from './analyze-functions.ts';
import { CALLED, COMPUTED, EMPTY, FEED_MEMBERS, LIVE_MEMBERS, REPORTED, SIGNAL_MODULE, SIGNAL_PATH } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { CONNECT, ERRORS_OF, IS_REFRESHING, IS_STALE, LIVE, REFETCH } from '../schema/codegen.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { createSelectionSet, type FragmentIR } from '../ir.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { framed, type Lazy } from '../checker/text-reads.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionLiteral, isWrapper, qualifiedName, reportAt, skipOuter, textOf } from './syntax-helpers.ts';
import { isConstName } from './bindings/assignments.ts';
import { definitionUse, isModuleLevel } from './operations/definition-operations.ts';
import { functionName, nameOfProperty } from './module-syntax.ts';
import { declarationOf, prefetchSymbols, symbolAt, typeAt } from './checker-access.ts';
import { pagesOfResult } from './resolution/pages-data.ts';
import { mergeLost, union } from './resolution/traced-values.ts';
import { branchName, visitQueryReturns } from './returns/consumers.ts';
import { acrossRenders, calleeTarget, signalRead } from './returns/settled-bindings.ts';
import { returnsOf } from './resolution/lost-reads.ts';
import { summaryOf } from './returns/summaries.ts';
import { functionOf } from './fragment-arguments.ts';
import { generatedEntry } from './operations/executor-calls.ts';
import { heldTypenames } from './resolution/loose-values.ts';
import { shortText, stringKey } from './provenance.ts';
import { withoutNullish } from './callbacks/expected-types.ts';
import { outOfSight } from './writes/opaque-calls.ts';
import { isMock } from './resolution/written-objects.ts';
import { calleeFunction } from './spreads/actions.ts';
import { dataContext, providerNamed } from './contexts/context-shapes.ts';

// ---------------------------------------------------------------------------
// Queries as signals: `const todo = api.live(definition, arg)`
// ---------------------------------------------------------------------------

/** Whether a declaration may hold a live query, by syntax alone: `const x = <something>.live(...)`. */
export function looksLive(mod: ModuleAnalysis, declaration: Ast.Node): declaration is Ast.VariableDeclaration {
  const k = mod.kind;
  if (declaration.kind !== k.VariableDeclaration) return false;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  const call = initializer && skipOuter(mod, initializer);
  if (call?.kind !== k.CallExpression) return false;
  return calleeMember(mod, skipOuter(mod, (call as Ast.CallExpression).expression))?.name === LIVE;
}

/**
 * The live query a module-level `const` of this module holds,
 * `export const todo = api.live(todoQuery, selected)`: what every reader of `todo`
 * reads of its data, in any module, is part of the definition's operation.
 */
export function liveOf(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): LiveQuery | undefined {
  const key = keyOf(declaration);
  const known = mod.lives.get(key);
  if (known !== undefined) return known ?? undefined;
  let found: LiveQuery | undefined;
  if (looksLive(mod, declaration) && declaration.name.kind === mod.kind.Identifier && isConstName(mod, declaration.name) && isModuleLevel(mod, declaration)) {
    const use = definitionUse(mod, skipOuter(mod, declaration.initializer!) as Ast.CallExpression);
    if (use?.kind === 'live' && use.fn) {
      found = { declaration, name: (declaration.name as Ast.Identifier).text, fn: use.fn, definition: functionName(mod, use.fn) ?? textOf(mod, use.arg), ...(use.feed ? { feed: true } : {}) };
    }
  }
  mod.lives.set(key, found ?? null);
  return found;
}

/**
 * The module-level `const`s of this module that hold a live query, by name: what a dev
 * server's hot update disposes when it replaces the module (`TransformOptions.hot`).
 */
export function moduleLives(mod: ModuleAnalysis): string[] {
  const out: string[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== mod.kind.VariableStatement) continue;
    for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
      const live = looksLive(mod, declaration) ? liveOf(mod, declaration) : undefined;
      if (live) out.push(live.name);
    }
  }
  return out;
}

/** The live queries of `fn` (a definition's callback) this module declares. */
export function livesOf(mod: ModuleAnalysis, fn: FnNode): Ast.VariableDeclaration[] {
  const out: Ast.VariableDeclaration[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== mod.kind.VariableStatement) continue;
    for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
      if (looksLive(mod, declaration) && same(liveOf(mod, declaration)?.fn, fn)) out.push(declaration);
    }
  }
  return out;
}

/**
 * The live query a module-level `const` holds, or one of its signals through module-level
 * aliases (`export const data = current.data`), wherever it is declared.
 */
export function liveBehind(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, depth = 0): LiveQuery | undefined {
  const k = mod.kind;
  if (depth > 8 || variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || isExternalPath(variable.getSourceFile().fileName)) return undefined;
  if (looksLive(mod, variable)) return variable.getSourceFile().fileName === mod.file ? liveOf(mod, variable) : mod.host.liveOf(variable);
  const initializer = (variable as Ast.VariableDeclaration).initializer;
  let node = initializer && skipOuter(mod, initializer);
  while (node?.kind === k.PropertyAccessExpression) node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  if (node?.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  return declaration?.kind === k.VariableDeclaration && isModuleLevel(mod, declaration as Ast.VariableDeclaration)
    ? liveBehind(mod, declaration as Ast.VariableDeclaration, depth + 1)
    : undefined;
}

/** Whether an expression reads a live query (`current.loading.value`), by its name or through a const taken from it. */
export function readsLive(mod: ModuleAnalysis, node: Ast.Node, depth: number): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (child: Ast.Node): void => {
    if (found) return;
    if (child.kind !== k.Identifier) {
      child.forEachChild(visit);
      return;
    }
    if (!isReference(mod, child)) return;
    if (liveAt(mod, child)) {
      found = true;
      return;
    }
    if (depth >= 4) return;
    // `const { loading } = current`, `const data = current.data`: the const the name was taken with.
    let declaration = declarationOf(mod, child);
    while (declaration && declaration.kind !== k.VariableDeclaration && (declaration.kind === k.BindingElement || declaration.kind === k.ObjectBindingPattern || declaration.kind === k.ArrayBindingPattern)) {
      declaration = declaration.parent;
    }
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (initializer && readsLive(mod, initializer, depth + 1)) found = true;
  };
  visit(node);
  return found;
}

/**
 * A module-level `const` of another module that holds a live query or one of its signals,
 * the guide's advice for handing it on: `export const data = current.data`,
 * `export const { data, loading } = current`, `export const same = current`.
 */
function liveAliasAt(mod: ModuleAnalysis, node: Ast.Node): { live: LiveQuery; path: readonly string[] } | undefined {
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName === mod.file || looksLive(mod, declaration)) return undefined;
  return liveAlias(mod, declaration, 0);
}

/** The live query a module-level alias holds (see `liveAliasAt`), for finding the modules that read it. */
export function liveAliasOf(mod: ModuleAnalysis, declaration: Ast.Node): LiveQuery | undefined {
  return looksLive(mod, declaration) ? undefined : liveAlias(mod, declaration, 0)?.live;
}

/** The live query a declaration holds, and the members of it it holds (see `liveAliasAt`). */
function liveAlias(mod: ModuleAnalysis, declaration: Ast.Node, depth: number): { live: LiveQuery; path: readonly string[] } | undefined {
  const k = mod.kind;
  if (depth > 8 || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
  const path: string[] = [];
  let variable: Ast.Node = declaration;
  // `const { data: shown } = current`: the member each binding takes.
  while (variable.kind === k.BindingElement) {
    const element = variable as Ast.BindingElement;
    if (element.dotDotDotToken || element.initializer || element.parent.kind !== k.ObjectBindingPattern) return undefined;
    const key = nameOfProperty(mod, element.propertyName ?? element.name);
    if (key === undefined) return undefined;
    path.unshift(key);
    variable = element.parent.parent;
  }
  if (variable.kind !== k.VariableDeclaration) return undefined;
  const holder = variable as Ast.VariableDeclaration;
  if (!isModuleLevel(mod, holder) || !holder.initializer || (holder.name.kind === k.Identifier && !isConstName(mod, holder.name))) return undefined;
  if (holder.name.kind !== k.Identifier && !path.length) return undefined;
  if (looksLive(mod, holder)) {
    const live = holder.getSourceFile().fileName === mod.file ? liveOf(mod, holder) : mod.host.liveOf(holder);
    return live && path.length <= 1 ? { live, path } : undefined;
  }
  let node = skipOuter(mod, (holder as Ast.VariableDeclaration).initializer!);
  const members: string[] = [];
  while (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    if (access.name.kind !== k.Identifier) return undefined;
    members.unshift((access.name as Ast.Identifier).text);
    node = skipOuter(mod, access.expression);
  }
  if (node.kind !== k.Identifier) return undefined;
  const inner = declarationOf(mod, node);
  const found = inner && liveAlias(mod, inner, depth + 1);
  if (!found) return undefined;
  const full = [...found.path, ...members, ...path];
  // The live query, or one of its signals.
  const signals = found.live.feed ? ['pages', 'hasMore', 'loading', 'error'] : ['data', 'loading', 'error'];
  if (full.length > 1 || (full.length === 1 && !signals.includes(full[0]!))) return undefined;
  return { live: found.live, path: full };
}

/** The live query a name refers to, wherever it is declared. */
function liveAt(mod: ModuleAnalysis, node: Ast.Node): LiveQuery | undefined {
  const declaration = declarationOf(mod, node);
  if (!declaration || !looksLive(mod, declaration)) return undefined;
  return declaration.getSourceFile().fileName === mod.file ? liveOf(mod, declaration) : mod.host.liveOf(declaration);
}

/**
 * The references of this module to live queries and to module-level `computed()` signals
 * of other modules, by the key of the identifier, with the base names of their reader
 * fragments: `<Module>_<function>_<name>`, one per function and name. Only syntax and the
 * declarations of the names go into it, so every module names them alike.
 */
export function signalSites(mod: ModuleAnalysis): ReadonlyMap<string, SignalSite> {
  if (mod.signalSiteMap) return mod.signalSiteMap;
  const k = mod.kind;
  const sites = new Map<string, SignalSite>();
  mod.signalSiteMap = sites;
  // Names a reference to one can have here: imported ones, and this module's own live queries;
  // and namespace imports, whose members (`queries.todo`) can be one.
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind === k.ImportDeclaration) {
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (!clause) continue;
      if (clause.name) names.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) names.add(element.name.text);
      if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
    } else if (statement.kind === k.VariableStatement) {
      for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
        if (looksLive(mod, declaration) && declaration.name.kind === k.Identifier) names.add((declaration.name as Ast.Identifier).text);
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
      const declaration = declarationOf(mod, name);
      known = !!declaration && (declaration.kind === k.NamespaceImport || declaration.kind === k.SourceFile);
      namespaceNames.set(name.text, known);
    }
    return known;
  };
  const visit = (node: Ast.Node) => {
    if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text) && isReference(mod, node)) references.push(node as Ast.Identifier);
    if (node.kind === k.PropertyAccessExpression) {
      const { expression, name } = node as Ast.PropertyAccessExpression;
      if (expression.kind === k.Identifier && name.kind === k.Identifier) {
        const text = (expression as Ast.Identifier).text;
        if (namespaces.has(text) || (names.has(text) && isNamespace(expression as Ast.Identifier))) references.push(name as Ast.Identifier);
      }
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  if (!references.length) return sites;
  prefetchSymbols(mod, references);
  const bases = new Map<string, string>();
  for (const node of references) {
    const alias = liveAt(mod, node) ? undefined : liveAliasAt(mod, node);
    const live = alias?.live ?? liveAt(mod, node);
    const computed = live ? undefined : foreignComputed(mod, node);
    if (!live && !computed) continue;
    let owner: FnNode | undefined;
    for (let parent = node.parent; parent && !owner; parent = parent.parent) if (isFnNode(mod, parent) && functionName(mod, parent)) owner = parent;
    const group = `${owner ? keyOf(owner) : ''}:${node.text}`;
    const name = owner && functionName(mod, owner);
    let base = bases.get(group);
    if (!base) bases.set(group, (base = `${qualifiedName(mod, name)}_${graphqlName(node.text)}`));
    sites.set(keyOf(node), live ? { node, base, owner: name, live, ...(alias ? { path: alias.path } : {}) } : { node, base, owner: name, computed: computed! });
  }
  return sites;
}

/** Whether an identifier is a reference to a binding: not a declaration's name, a property name or an import. */
function isReference(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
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
export function liveReadersOf(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
  const out = new Map<string, number>();
  for (const site of signalSites(mod).values()) {
    if (site.live && same(site.live.declaration, declaration) && !out.has(site.base)) out.set(site.base, site.node.pos);
  }
  return [...out].map(([base, start]) => ({ base, start }));
}

/** The reader sites in this module of a `computed(fn)` declared in another module. */
export function computedReadersOf(mod: ModuleAnalysis, fn: FnNode): { base: string; start: number }[] {
  const out = new Map<string, number>();
  for (const site of signalSites(mod).values()) {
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
export function liveValue(mod: ModuleAnalysis, node: Ast.Node): Value {
  const site = signalSites(mod).get(keyOf(node));
  if (!site?.live) return EMPTY;
  const data = lazyValue(() => fromSignalShape(mod, mod.host.summaryFor(site.live!.fn), (path, on) => liveFragment(mod, site, path, on), []));
  if (site.live.feed) {
    // A live feed: `pages` holds a list of what the page function returns, one per page.
    const pages = signalOf(mod, lazyValue(() => pagesOfResult(mod, data())));
    return { targets: EMPTY.targets, why: pages.why, definition: true, lazy: new Map([['pages', framed(() => pages)], ['hasMore', framed(() => EMPTY)], ['loading', framed(() => EMPTY)], ['error', framed(() => EMPTY)]]) };
  }
  const signal = signalOf(mod, data);
  return { targets: signal.targets, why: signal.why, definition: true, lazy: new Map([['data', framed(() => signal)], ['loading', framed(() => EMPTY)], ['error', framed(() => EMPTY)]]) };
}

/** A signal holding a value: `.value` (and `.peek()`) read it; passed whole, it stands for it. */
function signalOf(mod: ModuleAnalysis, get: Lazy<Value>): Value {
  const held = get();
  return { targets: held.targets, why: held.why, lazy: new Map([['value', get]]) };
}

/** A shape of schema data (a function's return summary) read through the fragments `fragmentAt` makes. */
function fromSignalShape(mod: ModuleAnalysis, items: readonly Returned[], fragmentAt: (path: readonly string[], on: string) => FragmentIR | undefined, path: readonly string[]): Value {
  return mergeLost(mod, items.map((item): Value => {
    switch (item.kind) {
      case 'opaque':
        return item.lost ? { targets: EMPTY.targets, why: item.why, lost: item.lost } : { targets: EMPTY.targets, why: item.why };
      case 'query': {
        const fragment = fragmentAt(path, item.on);
        return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
      }
      case 'function':
        return { targets: EMPTY.targets, result: lazyValue(() => fromSignalShape(mod, item.returns, fragmentAt, [...path, CALLED])) };
      case 'object': {
        const lazy = new Map<string, Lazy<Value>>();
        let computed: ComputedMember[] | undefined;
        for (const [name, members] of item.members) {
          const get = lazyValue(() => fromSignalShape(mod, members, fragmentAt, [...path, name]));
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
function liveFragment(mod: ModuleAnalysis, site: SignalSite, path: readonly string[], on: string): FragmentIR | undefined {
  const live = site.live!;
  const name = consumerName(site.base, path);
  let fragment = mod.fragments.get(name);
  if (fragment && mod.liveReaders.get(fragment) !== live.name) {
    reportAt(mod, 'error', codes.duplicateName, site.node,
      `The fragment for what this reads from ${live.name} is named "${name}", like another fragment of this module. Rename the function.`, { recipe: 'rename' });
    return undefined;
  }
  if (!fragment) {
    fragment = signalFragment(mod, site, name, on, live.definition);
    mod.definitionConsumers.add(fragment);
    mod.liveReaders.set(fragment, live.name);
    // What the definition returns whole: `refetch`, `errorsOf` and `isStale` take it.
    if (!path.length) mod.wholeResults.add(fragment);
    mod.livePaths.set(fragment, path);
    mod.consumerOrigins.set(fragment, live.fn.getSourceFile().fileName);
    // Editing what this reads changes the definition's operation.
    mod.feeds.add(live.fn.getSourceFile().fileName);
  }
  return fragment;
}

function signalFragment(mod: ModuleAnalysis, site: SignalSite, name: string, on: string, consumer: string): FragmentIR {
  const fragment: FragmentIR = {
    kind: 'fragment',
    name,
    on,
    file: mod.file,
    set: createSelectionSet(on),
    arguments: [],
    start: site.node.getStart(mod.sourceFile),
    end: site.node.end,
    consumer,
  };
  mod.fragments.set(name, fragment);
  mod.consumers.set(fragment, consumer);
  mod.signalReaders.set(fragment, site.owner);
  return fragment;
}

/**
 * `computed(fn)` or `useComputed(fn)` of `@preact/signals` with a function written inline:
 * the function. Its `.value` is what the function returns, read again when a signal it
 * reads changes.
 */
export function computedCallback(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
  // By the name it is called by first: most calls are not of one.
  const written = branchName(mod, call.expression);
  if (written !== undefined && written !== 'computed' && written !== 'useComputed') return undefined;
  const fn = call.arguments[0] && skipOuter(mod, call.arguments[0]);
  if (!fn || !isFunctionLiteral(mod, fn) || call.arguments.length > 2) return undefined;
  const target = calleeTarget(mod, call.expression, 'literal');
  const name = target?.symbol?.name ?? target?.text;
  if (name !== 'computed' && name !== 'useComputed') return undefined;
  return target?.symbol && fromSignals(mod, target.symbol) ? fn : undefined;
}

/** Whether a symbol is declared by a `@preact/signals` module (the package, or a declaration of its module name). */
export function fromSignals(mod: ModuleAnalysis, symbol: Sync.Symbol): boolean {
  const k = mod.kind;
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
export function computedValue(mod: ModuleAnalysis, fn: Ast.ArrowFunction | Ast.FunctionExpression): Value {
  return signalOf(mod, lazyValue(() => {
    const value = union(mod, returnsOf(mod, fn));
    if (value.targets.some((target) => !mod.signalReaders.has(target.root as FragmentIR))) {
      return { targets: EMPTY.targets, why: acrossRenders(mod, `what ${functionName(mod, fn) ?? 'the computed signal'} computes`) };
    }
    return value;
  }));
}

/** The function of a module-level `const x = computed(fn)` of another module a name refers to. */
function foreignComputed(mod: ModuleAnalysis, node: Ast.Node): FnNode | undefined {
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.kind !== mod.kind.VariableDeclaration || declaration.getSourceFile().fileName === mod.file) return undefined;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  const call = initializer && skipOuter(mod, initializer);
  if (call?.kind !== mod.kind.CallExpression) return undefined;
  const callee = skipOuter(mod, (call as Ast.CallExpression).expression);
  const name = callee.kind === mod.kind.Identifier ? (callee as Ast.Identifier).text : callee.kind === mod.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
  if (name !== 'computed') return undefined;
  return mod.host.computedOf(declaration as Ast.VariableDeclaration);
}

/** The function of a module-level `const x = computed(fn)` of this module that returns schema data (see `foreignComputed`). */
export function computedOf(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): FnNode | undefined {
  if (declaration.name.kind !== mod.kind.Identifier || !isConstName(mod, declaration.name) || !isModuleLevel(mod, declaration)) return undefined;
  const call = declaration.initializer && skipOuter(mod, declaration.initializer);
  if (call?.kind !== mod.kind.CallExpression) return undefined;
  const fn = computedCallback(mod, call as Ast.CallExpression);
  return fn && summaryOf(mod, fn).length ? fn : undefined;
}

/** A reference to a module-level `computed()` of another module: what its function returns, through consumer fragments. */
export function foreignComputedValue(mod: ModuleAnalysis, node: Ast.Node): Value | undefined {
  const site = signalSites(mod).get(keyOf(node));
  if (!site?.computed) return undefined;
  const fn = site.computed;
  return signalOf(mod, lazyValue(() => fromSignalShape(mod, mod.host.summaryFor(fn), (path, on) => computedFragment(mod, site, fn, path, on), [])));
}

/** The consumer fragment a reference to a computed of another module reads its data at a member path through. */
function computedFragment(mod: ModuleAnalysis, site: SignalSite, fn: FnNode, path: readonly string[], on: string): FragmentIR | undefined {
  const name = consumerName(site.base, path);
  let fragment = mod.fragments.get(name);
  if (fragment && !mod.signalReaders.has(fragment)) {
    reportAt(mod, 'error', codes.duplicateName, site.node,
      `The fragment for what this reads from ${site.node.text} is named "${name}", like another fragment of this module. Rename the function.`, { recipe: 'rename' });
    return undefined;
  }
  if (!fragment) {
    fragment = signalFragment(mod, site, name, on, site.node.text);
    mod.feeds.add(fn.getSourceFile().fileName);
  }
  return fragment;
}

/** Every reference to a live query or a computed of another module needs its reader fragments, read from or not. */
export function ensureSignalReaders(mod: ModuleAnalysis): void {
  const seen = new Set<string>();
  for (const site of signalSites(mod).values()) {
    if (seen.has(site.base)) continue;
    seen.add(site.base);
    if (site.live) visitQueryReturns(mod, mod.host.summaryFor(site.live.fn), [], (path, on) => liveFragment(mod, site, path, on));
    else if (site.computed) {
      // Every path, read here or not: the computed's module spreads them all.
      const fn = site.computed;
      visitQueryReturns(mod, mod.host.summaryFor(fn), [], (path, on) => computedFragment(mod, site, fn, path, on));
    }
  }
}

/**
 * `api.live(definition, arg)`: the option is set, the result is a module-level `const`
 * its readers find it by, and the argument is a value or a signal.
 */
export function checkLive(mod: ModuleAnalysis, call: Ast.CallExpression, use: DefinitionUse): void {
  const k = mod.kind;
  if (!mod.host.signals) {
    const fix = mod.host.signalsFix?.();
    reportAt(mod, 'error', codes.liveOption, call.expression,
      'api.live() needs signals: true in tactiql.config.ts: the generated module then takes connect from @tactiql/runtime/signals, whose ' +
      'api has live(). It builds on @preact/signals-core, which @preact/signals and @preact/signals-react install.', fix ? { fix } : undefined);
    return;
  }
  let node: Ast.Node = call;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const declaration = node.parent;
  const bound = declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) &&
    (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && isConstName(mod, (declaration as Ast.VariableDeclaration).name) &&
    isModuleLevel(mod, declaration as Ast.VariableDeclaration);
  if (!bound) {
    reportAt(mod, 'error', codes.livePlacement, call,
      'Bind api.live() to a module-level const, export const todo = api.live(todoQuery, selected): the compiler finds what is read ' +
      'from it by that name, in every module that imports it, and what it cannot find would not be fetched. With a client per ' +
      'request (a server), run the definition with api.fetch() or api.watch() there instead.');
  }
  if (!use.fn || use.fn.parameters.length < (use.feed ? 3 : 2)) return;
  const arg = call.arguments[1];
  if (!arg || arg.kind === k.SpreadElement) return;
  const value = skipOuter(mod, arg);
  const signal = signalRead(mod, value);
  if (signal) {
    reportAt(mod, 'error', codes.liveArgument, arg,
      `"${textOf(mod, arg)}" reads the signal once, when the module loads, so the query would never follow it. Pass the signal itself, ` +
      `api.live(${textOf(mod, use.arg)}, ${textOf(mod, signal)}), or one computed from it: computed(() => ...).`, { recipe: 'pass-signal' });
    return;
  }
  const type = typeAt(mod, value);
  if (isFunctionLiteral(mod, value) || (mod.checker.getSignaturesOfType(type, mod.host.backend.sync.SignatureKind.Call).length && !isSignalType(mod, type))) {
    reportAt(mod, 'error', codes.liveArgument, arg,
      `The argument of api.live() is a value or a signal, and "${textOf(mod, arg)}" is a function. To derive it from signals, pass ` +
      `computed(() => ...) (import computed from @preact/signals): the query runs again when it changes.`, { recipe: 'computed-argument' });
    return;
  }
  // A signal read anywhere in the argument (`{ limit: n.value }`, `` `${sel.value}` ``): read once, too.
  const read = signalReadIn(mod, value);
  if (read) {
    const body = value.kind === k.ObjectLiteralExpression ? `(${textOf(mod, value)})` : textOf(mod, value);
    const fixed = `computed(() => ${body})`;
    const computed = importedFromSignals(mod, 'computed');
    reportAt(mod, 'error', codes.liveArgument, arg,
      `"${textOf(mod, arg)}" reads ${textOf(mod, read)} once, when the module loads, so the query would never follow it. Compute the ` +
      `argument in a signal: api.live(${textOf(mod, use.arg)}, ${fixed})${computed ? '' : ' (import computed from @preact/signals)'}, ` +
      'and the query runs again when it changes.',
      { recipe: 'computed-argument', ...(computed ? { fix: { description: 'Compute the argument with computed()', edits: [{ file: mod.file, start: value.getStart(mod.sourceFile), end: value.end, text: fixed }] } } : {}) });
  }
}

/**
 * `connect(session.value)` where the module loads: the api would hold the client of that
 * moment for good. `connect(session)` follows it (TACTIQL1245). In a function (a component
 * that renders again when the signal changes) the value is read each time: not reported.
 */
export function checkConnect(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  // Cheap checks first: a module-level call with one argument that reads `.value` or `.peek()`.
  if (!mod.host.signals || call.arguments.length !== 1 || functionOf(mod, call)) return;
  const arg = call.arguments[0]!;
  if (arg.kind === mod.kind.SpreadElement) return;
  const value = skipOuter(mod, arg);
  if (!/\.(value|peek\(\))$/.test(textOf(mod, value))) return;
  if (generatedEntry(mod, call) !== CONNECT) return;
  const read = signalRead(mod, value);
  if (!read) return;
  const signal = textOf(mod, read);
  reportAt(mod, 'error', codes.connectSignalValue, arg,
    `"${textOf(mod, arg)}" reads the signal once, when the module loads, so the api would keep the client it holds then: after a ` +
      `sign-in it still has none, after a sign-out it keeps the last user's. Pass the signal itself, connect(${signal}): its live ` +
      'queries and watches follow it, and its other calls use the client current when called.',
    { fix: { description: `Pass the signal: connect(${signal})`, edits: [{ file: mod.file, start: value.getStart(mod.sourceFile), end: value.end, text: signal }] } });
}

/** The first signal read (`.value`, `.peek()`) in an expression, outside the functions written in it (`computed(() => ...)`). */
function signalReadIn(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || isFunctionLiteral(mod, node)) return;
    if (signalRead(mod, node)) found = node;
    else node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** Whether this module imports `name` (unrenamed) from `@preact/signals`, so a fix may call it. */
function importedFromSignals(mod: ModuleAnalysis, name: string): boolean {
  const k = mod.kind;
  return mod.sourceFile.statements.some((statement) => {
    if (statement.kind !== k.ImportDeclaration) return false;
    const declaration = statement as Ast.ImportDeclaration;
    const bindings = declaration.importClause?.namedBindings;
    if (bindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) return false;
    if (!SIGNAL_MODULE.test((declaration.moduleSpecifier as Ast.StringLiteral).text)) return false;
    return (bindings as Ast.NamedImports).elements.some((element) => !element.isTypeOnly && !element.propertyName && element.name.text === name);
  });
}

/** Whether a type is a signal of `@preact/signals` (its `value` is a signal member). */
export function isSignalType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const value = mod.facts.propertySymbol(mod.checker.getNonNullableType(type), 'value');
  return !!value && fromSignals(mod, value);
}

/**
 * TACTIQL1148 at a reference to a live query handed somewhere the compiler cannot follow
 * what is read from it: what is read there would not be fetched.
 */
/** Every access of a member the project adds to a library type on schema data (see `reportAddedMember`). */
export function checkAddedMembers(mod: ModuleAnalysis): void {
  for (const access of propertyAccesses(mod)) reportAddedMember(mod, access);
}

/**
 * The module's property accesses, their members' symbols looked up in one round trip the first time: each is asked
 * whether it is a member the project adds (`addedMemberOwner`), and most are not, which is all that is asked of them.
 */
function propertyAccesses(mod: ModuleAnalysis): readonly Ast.PropertyAccessExpression[] {
  if (mod.accessesInModule) return mod.accessesInModule;
  const k = mod.kind;
  const accesses: Ast.PropertyAccessExpression[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.PropertyAccessExpression) accesses.push(node as Ast.PropertyAccessExpression);
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  mod.accessesInModule = accesses;
  prefetchSymbols(mod, accesses.map((access) => access.name));
  return accesses;
}

/**
 * A member the project adds to a library type with an interface (`declare global { interface Array<T> { mine(): T } }`),
 * read or called on schema data: its code is a patched prototype the compiler does not see (SOUNDNESS.md), so what
 * that code reads of the data, gives back, or calls a function with, is not followed. TACTIQL1007, once, at the access.
 * True when the access is one (reported here or before), so a read of what it gives says nothing more.
 */
export function reportAddedMember(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression): boolean {
  const key = keyOf(access);
  if (mod.reportedAdded.has(key)) return true;
  const owner = addedMemberOwner(mod, access);
  if (!owner || !heldTypenames(mod, typeAt(mod, access.expression)).length) return false;
  mod.reportedAdded.add(key);
  const name = access.name.text;
  const receiver = shortText(mod, access.expression);
  reportAt(mod, 'error', codes.slotNotTraceable, access,
    `"${shortText(mod, access)}" is a member the project adds to ${owner} with an interface (declare global), so its code is a patched ` +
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
function addedMemberOwner(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression): string | undefined {
  const k = mod.kind;
  propertyAccesses(mod);
  const handles = symbolAt(mod, access.name)?.declarations ?? [];
  if (!handles.length || handles.some((handle) => isExternalPath(handle.path) || (handle.kind !== k.MethodSignature && handle.kind !== k.PropertySignature))) {
    return undefined;
  }
  // (A list field with optional arguments is a list and a function at once: the list's.)
  const type = withoutNullish(mod, typeAt(mod, access.expression));
  const types = type.flags & mod.host.backend.sync.TypeFlags.Intersection ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  for (const each of types) {
    // The augmentation itself is an interface of the project merged into the library's type (not a mapped type of the
    // library's over the project's properties, `Readonly<{ viewer: User }>`, whose members are the project's too).
    const owner = each.getSymbol();
    const augmented = owner?.declarations.some((handle) => handle.kind === k.InterfaceDeclaration && !isExternalPath(handle.path));
    if (owner && augmented && outOfSight(mod, owner.declarations)) return owner.name;
  }
  return undefined;
}

export function checkSignalSites(mod: ModuleAnalysis): void {
  const reported = new Set<string>();
  for (const site of signalSites(mod).values()) {
    if (!site.live) continue;
    // `queries.todo` for a member of a namespace import.
    const parent = site.node.parent;
    const start = parent?.kind === mod.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, site.node) ? parent : site.node;
    const member = dataMember(site.live);
    // An alias of `loading` or `error` holds no data.
    if (site.path?.length && site.path[0] !== member) continue;
    const at = liveHandoff(mod, start, site.path?.length ? 'data' : 'live', 0, site.live);
    if (!at || reported.has(keyOf(at.node))) continue;
    reported.add(keyOf(at.node));
    const name = site.live.name;
    reportAt(mod, 'error', codes.liveHandoff, at.node,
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
function liveHandoff(mod: ModuleAnalysis, reference: Ast.Node, kind: 'live' | 'data', depth: number, live?: LiveQuery): { node: Ast.Node; what: string } | undefined {
  const k = mod.kind;
  let node = reference;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parent = node.parent;
  if (!parent || depth > 8) return undefined;
  const text = textOf(mod, node);
  switch (parent.kind) {
    case k.PropertyAccessExpression:
    case k.ElementAccessExpression: {
      const key = parent.kind === k.PropertyAccessExpression
        ? (parent as Ast.PropertyAccessExpression).name.text
        : stringKey(mod, (parent as Ast.ElementAccessExpression).argumentExpression);
      if (key === undefined) return { node: parent, what: `"${textOf(mod, parent)}" reads it under a key the compiler cannot tell,` };
      if (kind === 'data') {
        // `todo.data.value`, `todo.data.peek()`: the data, which reads follow from here.
        if (key === 'value') return undefined;
        if (key === 'peek' && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) return undefined;
        return { node: parent, what: `"${textOf(mod, parent)}" hands the data to a method of the signal,` };
      }
      if (key === dataMember(live)) return liveHandoff(mod, parent, 'data', depth + 1, live);
      const members = live?.feed ? FEED_MEMBERS : LIVE_MEMBERS;
      if (members.has(key)) return undefined;
      return { node: parent, what: `"${textOf(mod, parent)}" is not one of ${[dataMember(live), ...members].join(', ').replace(/, (\w+)$/, ' and $1')},` };
    }
    case k.VariableDeclaration: {
      const declaration = parent as Ast.VariableDeclaration;
      if (!same(declaration.initializer, node)) return undefined;
      if (!isConstName(mod, declaration.name)) return { node: declaration, what: `"${textOf(mod, declaration.name)}" is a variable that can be changed,` };
      if (declaration.name.kind === k.Identifier) return aliasHandoff(mod, declaration.name as Ast.Identifier, kind, depth, live);
      if (declaration.name.kind !== k.ObjectBindingPattern) return { node: declaration.name, what: `"${textOf(mod, declaration.name)}" takes it apart as a list,` };
      for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
        const key = element.dotDotDotToken ? undefined : nameOfProperty(mod, element.propertyName ?? element.name);
        if (kind === 'data' || key === undefined || element.name?.kind !== k.Identifier) {
          return { node: element, what: `"${textOf(mod, element)}" takes it apart in a way the compiler does not follow,` };
        }
        if (key !== dataMember(live)) continue;
        const found = aliasHandoff(mod, element.name as Ast.Identifier, 'data', depth, live);
        if (found) return found;
      }
      return undefined;
    }
    case k.CallExpression: {
      const call = parent as Ast.CallExpression;
      if (same(call.expression, node)) return { node, what: `"${text}" is called,` };
      const entry = generatedEntry(mod, call);
      if (kind === 'live' && (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE || entry === IS_REFRESHING)) return undefined;
      // `mockLive(current, fixture)` of @tactiql/runtime/testing reads nothing of it.
      if (kind === 'live' && same(call.arguments[0], node) && isMock(mod, call, 'mockLive')) return undefined;
      const fn = calleeFunction(mod, call);
      if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
      return { node, what: `"${text}" is passed to ${textOf(mod, call.expression)}(), which is not a function of the project,` };
    }
    case k.JsxExpression: {
      const attribute = parent.parent;
      if (attribute?.kind === k.JsxAttribute) {
        const element = attribute.parent?.parent;
        const fn = element && (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement) ? calleeFunction(mod, element as CallLike) : undefined;
        if (fn && !isExternalPath(fn.getSourceFile().fileName)) return undefined;
        // `<Ctx.Provider value={current.data}>` of a context of the project: its readers' reads are followed.
        const named = element && providerNamed(mod, element);
        if (named && nameOfProperty(mod, (attribute as Ast.JsxAttribute).name) === 'value' && dataContext(mod, named)) return undefined;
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
      if (kind === 'live' && live?.feed && isFeedOption(mod, parent as Ast.PropertyAssignment)) return undefined;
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
function isFeedOption(mod: ModuleAnalysis, property: Ast.PropertyAssignment): boolean {
  const k = mod.kind;
  const name = nameOfProperty(mod, property.name);
  const option = property.parent?.parent;
  if ((name !== 'into' && name !== 'from') || option?.kind !== k.PropertyAssignment) return false;
  const which = nameOfProperty(mod, (option as Ast.PropertyAssignment).name);
  return (name === 'into' ? which === 'insert' : which === 'remove') && option.parent?.parent?.kind === k.CallExpression;
}

/** The uses of a `const` that holds a live query or its data signal (see `liveHandoff`). */
function aliasHandoff(mod: ModuleAnalysis, name: Ast.Identifier, kind: 'live' | 'data', depth: number, live?: LiveQuery): { node: Ast.Node; what: string } | undefined {
  const declaration = name.parent;
  const scope = functionOf(mod, name) ?? mod.sourceFile;
  const uses: Ast.Identifier[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === mod.kind.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name) && isReference(mod, node)) uses.push(node as Ast.Identifier);
    node.forEachChild(visit);
  };
  scope.forEachChild(visit);
  prefetchSymbols(mod, uses);
  for (const use of uses) {
    if (!same(declarationOf(mod, use), declaration)) continue;
    const found = liveHandoff(mod, use, kind, depth + 1, live);
    if (found) return found;
  }
  return undefined;
}

