/**
 * What the server runs (`ServerGraph.serverRun`): from the roots and the top-level code of every server module, what
 * that code calls and renders, through the values that name a function on the way, and what a library is handed.
 */
import type { Ast } from '../checker/backend.ts';
import { loaderArgument } from './loader.ts';
import type { RootKind, ServerHost, ServerOrigin, ServerReach } from './server.ts';
import { ServerSyntax, type ModuleInfo, type Use } from './server-syntax.ts';

/** Library functions that render what they are handed: `memo(A)`, `forwardRef(A)`, `createElement(A)`. */
const RENDERS = new Set(['memo', 'forwardRef', 'createElement', 'lazy', 'dynamic', 'cloneElement']);

export class ServerRun extends ServerSyntax {
  protected readonly loads: Map<string, string>;
  private readonly modules: Map<string, { file: string; node: Ast.Node } | null>;
  private readonly project: Map<string, ModuleInfo>;
  private readonly roots: Map<string, RootKind>;
  private readonly run = new Map<string, ServerReach | ServerOrigin>();
  private next: Ast.Node[] = [];
  private pending: { node: Ast.Node; use: Use }[] = [];
  /** The calls and renders of each function the server reaches, and the uses of its parameters waiting for them. */
  private readonly sites = new Map<string, Use[]>();
  private readonly params = new Map<string, { index: number; path: readonly string[]; use: Use }[]>();
  private readonly seen = new Set<string>();
  private readonly reachable: Set<string>;

  constructor(host: ServerHost, loads: Map<string, string>, modules: Map<string, { file: string; node: Ast.Node } | null>, project: Map<string, ModuleInfo>, roots: Map<string, RootKind>) {
    super(host);
    this.loads = loads;
    this.modules = modules;
    this.project = project;
    this.roots = roots;
    this.reachable = new Set(modules.keys());
  }

  private once(key: string): boolean {
    return this.seen.has(key) ? false : (this.seen.add(key), true);
  }

  private useKey(use: Use): string {
    return `${use.how}|${use.origin ? `${use.origin.kind}:${use.origin.name}:${use.origin.file}` : ''}|${(use.path ?? []).join('.')}|${use.result ? 1 : 0}|${use.site ? this.keyOf(use.site) : ''}`;
  }

  /** What runs the code a use is in: the origin of the function it is in, or of the module's top-level code. */
  private originOf(use: Use): ServerOrigin {
    const outer = use.from && this.run.get(this.keyOf(use.from));
    if (outer) return 'how' in outer ? outer.origin! : outer;
    return { kind: this.roots.get(use.file) ?? 'module', name: 'top-level code', file: use.file };
  }

  private reach(node: Ast.Node, use: Use): void {
    const key = this.keyOf(node);
    if (this.run.has(key)) return;
    this.run.set(key, use.how === 'exported' ? use.origin! : {
      how: use.how, file: use.file, start: use.at!.getStart(), end: use.at!.end, node: use.at!,
      by: use.from && this.unitName(use.from), origin: this.originOf(use), direct: !use.from || !('how' in (this.run.get(this.keyOf(use.from)) ?? {})),
    });
    this.next.push(node);
  }

  /** What an expression may be when the server calls or renders it (or takes `use.path` of it). */
  private value(expression: Ast.Node, use: Use): void {
    const k = this.kind;
    const node = this.unwrap(expression);
    if (!this.once(`v|${this.keyOf(node)}|${this.useKey(use)}`)) return;
    const path = use.path ?? [];
    switch (node.kind) {
      case k.Identifier:
        this.pending.push({ node, use });
        return;
      case k.PropertyAccessExpression: {
        // The checker names the member (`tabs.a`, `UI.Hook`); when it is a type's (a prop), take it of the object.
        const access = node as Ast.PropertyAccessExpression;
        this.pending.push({ node: access.name, use: { ...use, object: access.expression } });
        return;
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const argument = access.argumentExpression;
        const member = argument.kind === k.StringLiteral || argument.kind === k.NumericLiteral ? (argument as Ast.StringLiteral).text : '*';
        this.value(access.expression, { ...use, path: [member, ...path] });
        return;
      }
      case k.ConditionalExpression:
        this.value((node as Ast.ConditionalExpression).whenTrue, use);
        this.value((node as Ast.ConditionalExpression).whenFalse, use);
        return;
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) this.value(binary.left, use);
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken || operator === k.CommaToken) this.value(binary.right, use);
        return;
      }
      case k.ArrowFunction:
      case k.FunctionExpression:
        this.func(node, use);
        return;
      case k.ClassExpression:
        if (!path.length) this.reach(node, use);
        return;
      case k.ObjectLiteralExpression:
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const key = (property as { name?: Ast.Node }).name;
          const name = key && this.propertyName(key);
          if (!path.length || (path[0] !== '*' && name !== path[0])) continue;
          this.declared(property, { ...use, path: path.slice(1) });
        }
        return;
      case k.CallExpression: {
        const call = node as Ast.CallExpression;
        const target = this.loadOf(call);
        // `await import('./Tabs')`: the module, whose export is taken.
        if (target) {
          if (path.length && path[0] !== '*') this.exportOf(target, path[0]!, { ...use, path: path.slice(1) });
          return;
        }
        // What the call returns: the callee's returned values (a higher-order function), or what a library makes of its arguments.
        this.value(call.expression, { ...use, site: call, result: true });
        return;
      }
      default:
        return;
    }
  }

  /** A function the server calls or renders: it runs, its parameters take the arguments, and its result may be used. */
  private func(fn: Ast.Node, use: Use): void {
    if (!(fn as { body?: Ast.Node }).body) return this.library(use);
    if (use.path?.length) return;
    this.reach(fn, use);
    const key = this.keyOf(fn);
    if (use.site && this.once(`s|${key}|${this.keyOf(use.site)}`)) {
      let list = this.sites.get(key);
      if (!list) this.sites.set(key, (list = []));
      list.push(use);
      for (const parameter of this.params.get(key) ?? []) this.flow(use, parameter);
    }
    if (use.result) {
      const result: Use = { how: use.how, file: use.file, at: use.at, origin: use.origin, from: use.from };
      for (const returned of this.returnsOf(fn)) this.value(returned, result);
    }
  }

  /** A call of something outside the project (or only declared): what it is handed runs, a module it loads is rendered. */
  private library(use: Use): void {
    const k = this.kind;
    if (!use.site || use.site.kind !== k.CallExpression) return;
    const call = use.site as Ast.CallExpression;
    const callee = this.calleeName(call.expression);
    const renders = callee !== undefined && RENDERS.has(callee);
    // `dynamic(() => import('./Chart'), { ssr: false })` loads it in the browser only.
    const browserOnly = call.arguments.some((argument) => this.isBrowserOnly(argument));
    for (const [index, argument] of call.arguments.entries()) {
      // (`dynamic({ loader: () => import('./Chart') })`: the loader of the options.)
      const loaded = this.loaderOf(argument) ?? (index === 0 ? this.loaderOf(loaderArgument(k, call)) : undefined);
      if (loaded) {
        if (!browserOnly) this.exportOf(loaded.file, loaded.name, { how: use.how === 'exported' ? 'exported' : 'rendered', file: use.file, at: argument, origin: use.origin, from: use.from });
        continue;
      }
      // `export default memo(Page)`: still what the root exports.
      const how = use.how === 'exported' ? 'exported' : renders ? 'rendered' : 'called';
      this.value(argument, { how, file: use.file, at: this.atOf(argument), origin: use.origin, from: use.from });
    }
  }

  /** A parameter used as a function (or a member of one): what the function's calls and renders pass there. */
  private parameter(declaration: Ast.ParameterDeclaration, path: readonly string[], use: Use): void {
    const fn = declaration.parent;
    const index = (fn as { parameters?: readonly Ast.Node[] }).parameters?.indexOf(declaration) ?? -1;
    if (index < 0) return;
    const key = this.keyOf(fn);
    const entry = { index, path: [...path, ...(use.path ?? [])], use: { ...use, path: [] } };
    if (!this.once(`p|${key}|${index}|${entry.path.join('.')}|${this.useKey(use)}`)) return;
    let list = this.params.get(key);
    if (!list) this.params.set(key, (list = []));
    list.push(entry);
    for (const site of this.sites.get(key) ?? []) this.flow(site, entry);
  }

  /** The argument a call or render passes to a parameter's member. */
  private flow(site: Use, entry: { index: number; path: readonly string[]; use: Use }): void {
    const k = this.kind;
    const node = site.site!;
    if (node.kind === k.CallExpression) {
      const argument = (node as Ast.CallExpression).arguments[entry.index];
      if (argument) this.value(argument, { ...entry.use, path: entry.path });
      return;
    }
    // A JSX element passes its props: the attribute of the member's name (`slot={Hook}`).
    if (entry.index !== 0 || !entry.path.length) return;
    const [name, ...rest] = entry.path;
    for (const attribute of this.attributesOf(node)) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const jsx = attribute as Ast.JsxAttribute;
      if (this.propertyName(jsx.name) !== name || !jsx.initializer || jsx.initializer.kind !== k.JsxExpression) continue;
      const expression = (jsx.initializer as Ast.JsxExpression).expression;
      if (expression) this.value(expression, { ...entry.use, path: rest });
    }
  }

  /** The export of a module (`default` or a name), as a module that loads it takes it. */
  private exportOf(file: string, name: string, use: Use): void {
    const k = this.kind;
    const info = this.project.get(file);
    const sourceFile = this.host.sourceFileOf(file);
    if (!info || info.directive === 'use client' || !sourceFile || !this.once(`e|${file}|${name}|${this.useKey(use)}`)) return;
    for (const statement of sourceFile.statements) {
      if (statement.kind === k.ExportAssignment) {
        if (name === 'default') this.value((statement as Ast.ExportAssignment).expression, use);
      } else if (statement.kind === k.ExportDeclaration) {
        const clause = (statement as Ast.ExportDeclaration).exportClause;
        if (!clause || clause.kind !== k.NamedExports || (statement as Ast.ExportDeclaration).isTypeOnly) continue;
        for (const element of (clause as Ast.NamedExports).elements) if (this.propertyName(element.name) === name) this.pending.push({ node: element.name, use });
      } else if (this.isExported(statement)) {
        for (const unit of this.unitsOf(statement)) {
          if (name === 'default' ? this.isDefault(statement) : !this.isDefault(statement) && this.nameOf(unit) === name) this.declared(unit, use);
        }
      }
    }
    if (name !== 'default') for (const target of info.stars) this.exportOf(target, name, use);
  }

  /** What a declaration the server calls, renders or takes a member of makes run. */
  private declared(declaration: Ast.Node, reached: Use): void {
    const k = this.kind;
    if (!this.once(`d|${this.keyOf(declaration)}|${this.useKey(reached)}`)) return;
    // The object a member was read from matters only when the member is a type's.
    const { object } = reached;
    const use: Use = object ? { ...reached, object: undefined } : reached;
    switch (declaration.kind) {
      case k.FunctionDeclaration:
      case k.FunctionExpression:
      case k.ArrowFunction:
      case k.MethodDeclaration:
      case k.GetAccessor:
        this.func(declaration, use);
        return;
      case k.ClassDeclaration:
        if (!use.path?.length) this.reach(declaration, use);
        return;
      case k.VariableDeclaration: {
        const init = (declaration as Ast.VariableDeclaration).initializer;
        if (init) this.value(init, use);
        return;
      }
      case k.PropertyAssignment:
        this.value((declaration as Ast.PropertyAssignment).initializer, use);
        return;
      case k.ShorthandPropertyAssignment: {
        // `{ List, Grid }`: the value the name stands for (one round trip each; objects of components are few).
        const symbol = this.host.checker.getShorthandAssignmentValueSymbol(declaration);
        const target = symbol && this.declarationOf(symbol);
        if (target) this.resolved(target, use);
        return;
      }
      case k.ExportAssignment:
        this.value((declaration as Ast.ExportAssignment).expression, use);
        return;
      case k.Parameter:
        this.parameter(declaration as Ast.ParameterDeclaration, [], use);
        return;
      case k.BindingElement: {
        // `{ slot: Slot }` of a parameter or a variable: the member of what it destructures.
        const path: string[] = [];
        let element: Ast.Node = declaration;
        while (element.kind === k.BindingElement && element.parent.kind === k.ObjectBindingPattern) {
          const binding = element as Ast.BindingElement;
          const key = binding.propertyName ?? binding.name;
          const name = key && this.propertyName(key);
          if (name === undefined) return;
          path.unshift(name);
          element = element.parent.parent;
        }
        if (element.kind === k.Parameter) this.parameter(element as Ast.ParameterDeclaration, path, use);
        else if (element.kind === k.VariableDeclaration && (element as Ast.VariableDeclaration).initializer) {
          this.value((element as Ast.VariableDeclaration).initializer!, { ...use, path: [...path, ...(use.path ?? [])] });
        }
        return;
      }
      default:
        // A member of a type (a prop's declared type): take it of the object it was read from.
        if (object) {
          const name = (declaration as { name?: Ast.Node }).name;
          const member = name && this.propertyName(name);
          if (member !== undefined) this.value(object, { ...use, path: [member, ...(use.path ?? [])] });
        }
    }
  }

  /** A declaration a name resolved to: in the project (with no 'use client' module on the way), or a library's. */
  private resolved(declaration: Ast.Node, use: Use): void {
    const file = declaration.getSourceFile().fileName;
    if (/\.d\.[cm]?ts$/.test(file) || !this.project.has(file)) return this.library(use);
    // Past a 'use client' module, the server only has a reference to what the browser runs
    // (`path` is folded to lower case on some systems: compare file names).
    if (!this.reachable.has(file)) return;
    this.declared(declaration, use);
  }

  // Roots: what a root exports, through what it re-exports ('export *' leaves out default).
  private seed(file: string, withDefault: boolean, kind: RootKind, root = file): void {
    const k = this.kind;
    const sourceFile = this.host.sourceFileOf(file);
    if (!sourceFile || !this.once(`r|${file}|${withDefault}|${root}`)) return;
    const use = (name: string): Use => ({ how: 'exported', file, origin: { kind, name, file: root } });
    for (const statement of sourceFile.statements) {
      if (statement.kind === k.ExportDeclaration) {
        const clause = (statement as Ast.ExportDeclaration).exportClause;
        if ((statement as Ast.ExportDeclaration).isTypeOnly || !clause || clause.kind !== k.NamedExports) continue;
        for (const element of (clause as Ast.NamedExports).elements) {
          const name = this.propertyName(element.name) ?? 'default';
          if (!element.isTypeOnly && (withDefault || name !== 'default')) this.pending.push({ node: element.name, use: use(name) });
        }
      } else if (this.isExported(statement) && (withDefault || !this.isDefault(statement))) {
        for (const unit of this.unitsOf(statement)) this.declared(unit, use(this.isDefault(statement) ? 'default' : this.nameOf(unit) ?? 'default'));
      }
    }
    for (const target of this.project.get(file)?.stars ?? []) this.seed(target, false, kind, root);
  }

  /** Follows what runs from the roots and the top-level code of every server module, until nothing new is reached. */
  walk(): Map<string, ServerReach | ServerOrigin> {
    // A function marked 'use server' is a server action wherever it is written (a server
    // component's form action, a module client components import): its body runs on the server,
    // and so do the modules it imports (with no 'use client' module on the way).
    for (const [file, info] of this.project) {
      const sourceFile = this.host.sourceFileOf(file);
      if (info.directive === 'use client' || !sourceFile || !sourceFile.text.includes('use server')) continue;
      let found = false;
      const visit = (node: Ast.Node) => {
        if (this.isFunction(node) && this.isServerFunction(node)) {
          this.reach(node, { how: 'exported', file, origin: { kind: 'server action', name: this.unitName(node), file } });
          found = true;
        }
        node.forEachChild(visit);
      };
      sourceFile.forEachChild(visit);
      if (!found || this.reachable.has(file)) continue;
      const queue = [file];
      this.reachable.add(file);
      while (queue.length) {
        for (const target of this.project.get(queue.pop()!)!.imports) {
          if (this.reachable.has(target.file) || this.project.get(target.file)!.directive === 'use client') continue;
          this.reachable.add(target.file);
          queue.push(target.file);
        }
      }
    }
    for (const file of this.modules.keys()) {
      const sourceFile = this.host.sourceFileOf(file);
      if (!sourceFile) continue;
      const root = this.roots.get(file);
      if (root) this.seed(file, true, root);
      // Top-level code runs when the server loads the module (function bodies only when called).
      for (const statement of sourceFile.statements) this.collect(statement, file, (expression: Ast.Node, use: Use) => this.value(expression, use), false);
    }

    const { SymbolFlags } = this.host.backend.sync;
    while (this.next.length || this.pending.length) {
      for (const unit of this.next) this.collect(unit, unit.getSourceFile().fileName, (expression: Ast.Node, use: Use) => this.value(expression, use), true, unit);
      this.next = [];
      if (!this.pending.length) break;
      const batch = this.pending;
      this.pending = [];
      const symbols = this.host.checker.getSymbolAtLocation(batch.map((reference) => reference.node));
      batch.forEach(({ node, use }, index) => {
        let symbol = symbols[index];
        if (symbol && symbol.flags & SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
        const declaration = symbol && this.declarationOf(symbol);
        if (declaration) this.resolved(declaration, use);
        else if (use.object) this.value(use.object, { ...use, object: undefined, path: [(node as Ast.Identifier).text, ...(use.path ?? [])] } as Use);
        else if (use.site) this.library(use);
      });
    }
    return this.run;
  }
}
