/**
 * React Server Components (`serverComponents: true`): which modules are server modules,
 * what may not run there, and what development builds check where data crosses to the
 * client. React's rule: a module is a server module unless it starts with `'use client'`
 * or every import path to it from a server module passes through one that does. The roots
 * are the files the framework runs: in a Next.js project, its route files by their place
 * (see `next.ts`), whoever else imports them; elsewhere, the modules nothing in the project
 * imports (a route, which the framework imports), except test files. `entries` in the
 * config adds more either way.
 */
import { matchesGlob, relative } from 'node:path';
import type { Entry, Edit, FnNode } from './analyze.ts';
import type { Ast, Backend, Sync } from './backend.ts';
import { CONNECT, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION, USE_ACTION } from './codegen.ts';
import type { TypeFacts } from './facts.ts';
import { inBuildDirectory, routeKindOf, type NextRoutes, type RouteKind } from './next.ts';

export interface ServerHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly facts: TypeFacts;
  readonly generatedPath: string;
  readonly config: { readonly root: string; readonly next: NextRoutes | undefined; readonly serverEntries: readonly string[] };
  sourceFiles(): string[];
  sourceFileOf(file: string): Ast.SourceFile | undefined;
  entryFor(fn: FnNode): Entry | undefined;
}

/** The hooks of the generated module: none of them can run in a server component. */
const HOOKS = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, USE_ACTION]);

/** Files that only tests import or run: never a server component's root, and their imports make nothing imported. */
const TEST_FILE = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

/**
 * Why the framework runs a root on the server: a Next.js route file of a kind, a file the
 * config's `entries` name, (outside Next.js) a module nothing in the project imports, or a
 * `'use server'` module (or function): server actions, whoever imports them.
 */
export type RootKind = RouteKind | 'entry' | 'unimported' | 'server action';

/** Where the server reaches code: an import of its module, or a call or a render of its function. */
export interface ServerReach {
  how: 'imported' | 'called' | 'rendered';
  file: string;
  start: number;
  end: number;
  node: Ast.Node;
}

/** A finding of this module, before it becomes a diagnostic. */
export interface ServerFinding {
  code: 'hook' | 'connect';
  start: number;
  end: number;
  name: string;
  /** For a hook in a function: the function's name (none for one at the module's top level). */
  unit?: string | undefined;
  /** For a hook: what makes the server run it (none: the module is a route, or the function is exported by one). */
  reach?: ServerReach | undefined;
  /** For a hook the server runs because a root exports it, or is in a root's top-level code: the root's kind. */
  root?: RootKind | undefined;
}

/** A top-level declaration: a function, a variable, a class, or `export default ...`. */
type Unit = Ast.Node;

interface ModuleInfo {
  directive: 'use client' | 'use server' | undefined;
  /** Resolved project modules this one imports, with the specifier node. */
  imports: { file: string; node: Ast.Node }[];
  /** The modules it re-exports everything of (`export * from './handlers'`). */
  stars: string[];
}

export class ServerGraph {
  private readonly host: ServerHost;
  private modules: Map<string, ModuleInfo> | undefined;
  /** Server modules, each with the import that reached it first (none for a root). */
  private server: Map<string, { file: string; node: Ast.Node } | null> | undefined;
  /** The roots of the server modules, with what makes each one a root. */
  private roots: Map<string, RootKind> | undefined;
  /** The functions and top-level declarations the server runs, each with what reached it first, or the kind of root that runs it. */
  private run: Map<string, ServerReach | RootKind> | undefined;

  constructor(host: ServerHost) {
    this.host = host;
  }

  private get kind() {
    return this.host.backend.ast.SyntaxKind;
  }

  /** The module's directive: a `'use client'` or `'use server'` string at the top. */
  directiveOf(sourceFile: Ast.SourceFile): ModuleInfo['directive'] {
    for (const statement of sourceFile.statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) break;
      const text = (expression as Ast.StringLiteral).text;
      if (text === 'use client' || text === 'use server') return text;
    }
    return undefined;
  }

  /** Every module's directive and imports: one batched round trip resolves the specifiers of all of them. */
  private build(): Map<string, ModuleInfo> {
    if (this.modules) return this.modules;
    const k = this.kind;
    // The build directory holds what the framework writes (Next.js's type file per route imports the page): no module of the app.
    const next = this.host.config.next;
    const files = this.host.sourceFiles().filter((file) => !next || !inBuildDirectory(next, file));
    const specifiers: { file: string; node: Ast.Node; star?: boolean }[] = [];
    const modules = new Map<string, ModuleInfo>();
    for (const file of files) {
      const sourceFile = this.host.sourceFileOf(file);
      if (!sourceFile) continue;
      modules.set(sourceFile.fileName, { directive: this.directiveOf(sourceFile), imports: [], stars: [] });
      const visit = (node: Ast.Node) => {
        if (node.kind === k.ImportDeclaration) {
          const declaration = node as Ast.ImportDeclaration;
          if (!this.typeOnly(declaration)) specifiers.push({ file: sourceFile.fileName, node: declaration.moduleSpecifier });
          return;
        }
        if (node.kind === k.ExportDeclaration) {
          const declaration = node as Ast.ExportDeclaration;
          if (declaration.moduleSpecifier && !declaration.isTypeOnly) specifiers.push({ file: sourceFile.fileName, node: declaration.moduleSpecifier, star: !declaration.exportClause });
          return;
        }
        // `import('./Chart')`: loaded from here, on this side.
        if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) {
          const [argument] = (node as Ast.CallExpression).arguments;
          if (argument && argument.kind === k.StringLiteral) specifiers.push({ file: sourceFile.fileName, node: argument });
        }
        node.forEachChild(visit);
      };
      sourceFile.forEachChild(visit);
    }
    const symbols = specifiers.length ? this.host.checker.getSymbolAtLocation(specifiers.map((specifier) => specifier.node)) : [];
    specifiers.forEach((specifier, index) => {
      const target = symbols[index]?.declarations?.[0]?.resolve()?.getSourceFile().fileName;
      if (!target || !modules.has(target)) return;
      modules.get(specifier.file)!.imports.push({ file: target, node: specifier.node });
      if (specifier.star) modules.get(specifier.file)!.stars.push(target);
    });
    this.modules = modules;
    return modules;
  }

  /** An import of types only, which the module does not load. */
  private typeOnly(declaration: Ast.ImportDeclaration): boolean {
    const clause = declaration.importClause;
    if (!clause) return false;
    if (clause.phaseModifier === this.kind.TypeKeyword) return true;
    const bindings = clause.namedBindings;
    return !clause.name && !!bindings && bindings.kind === this.kind.NamedImports &&
      (bindings as Ast.NamedImports).elements.length > 0 && (bindings as Ast.NamedImports).elements.every((element) => element.isTypeOnly);
  }

  /** The files the framework runs on the server, with why (see `RootKind`). */
  private rootsOf(): Map<string, RootKind> {
    if (this.roots) return this.roots;
    const modules = this.build();
    const { config } = this.host;
    const roots = new Map<string, RootKind>();
    if (config.next) {
      for (const file of modules.keys()) {
        const kind = routeKindOf(config.next, file);
        if (kind) roots.set(file, kind);
      }
    } else {
      // Imports from tests do not count: a test importing a route does not make it anything else.
      const imported = new Set<string>();
      for (const [file, info] of modules) if (!TEST_FILE.test(file)) for (const target of info.imports) imported.add(target.file);
      for (const file of modules.keys()) if (!imported.has(file) && !TEST_FILE.test(file)) roots.set(file, 'unimported');
    }
    if (config.serverEntries.length) {
      for (const file of modules.keys()) {
        const path = relative(config.root, file).split('\\').join('/');
        if (config.serverEntries.some((glob) => matchesGlob(path, glob))) roots.set(file, roots.get(file) ?? 'entry');
      }
    }
    for (const [file, info] of modules) {
      // A server action runs on the server whoever imports it: a client component's button, usually.
      if (info.directive === 'use server' && !roots.has(file)) roots.set(file, 'server action');
      if (info.directive === 'use client') roots.delete(file);
    }
    this.roots = roots;
    return roots;
  }

  /** The server modules, each with the import that reached it first. */
  private serverModules(): Map<string, { file: string; node: Ast.Node } | null> {
    if (this.server) return this.server;
    const modules = this.build();
    const server = new Map<string, { file: string; node: Ast.Node } | null>();
    const queue: string[] = [];
    for (const file of this.rootsOf().keys()) {
      server.set(file, null);
      queue.push(file);
    }
    for (let index = 0; index < queue.length; index++) {
      const file = queue[index]!;
      for (const next of modules.get(file)!.imports) {
        if (server.has(next.file) || modules.get(next.file)!.directive === 'use client') continue;
        server.set(next.file, { file, node: next.node });
        queue.push(next.file);
      }
    }
    this.server = server;
    return server;
  }

  /** Whether a module runs as a server component (it may also run on the client, when a client module imports it too). */
  isServerModule(file: string): boolean {
    return this.serverModules().has(file);
  }

  /** Whether a module starts with `'use client'`: what it exports is where data crosses to the browser. */
  isClientBoundary(sourceFile: Ast.SourceFile): boolean {
    return this.directiveOf(sourceFile) === 'use client';
  }

  /**
   * The top-level declarations the server runs. A module being a server module is not enough:
   * one module may export a helper the server calls and a component only client components
   * render. So start from what runs for sure (what a route or a `'use server'` module
   * exports, and the top-level code of every server module), and follow the calls and JSX
   * renders of project functions from there. A function passed around as a value (chosen
   * from an object at run time, handed to another function) is not followed: the compiler
   * cannot tell where it runs, and React's own error is the backstop there.
   */
  private serverRun(): Map<string, ServerReach | RootKind> {
    if (this.run) return this.run;
    const k = this.kind;
    const modules = this.serverModules();
    const project = this.build();
    const roots = this.rootsOf();
    const run = new Map<string, ServerReach | RootKind>();
    let next: Unit[] = [];
    const reach = (unit: Unit, how: ServerReach | RootKind) => {
      const key = this.keyOf(unit);
      if (run.has(key)) return;
      run.set(key, how);
      next.push(unit);
    };
    // References waiting to be resolved, with how they reach what they name ('exported': a root's export, run by the framework).
    let references: { node: Ast.Node; file: string; how: 'called' | 'rendered' | 'exported'; root?: RootKind }[] = [];
    /**
     * What a root exports runs: its exported declarations, what `export default memo(Page)`
     * renders, and what it re-exports (`export { default } from './Impl'`, `export { GET as
     * POST }`, `export * from './handlers'`, which leaves out `default`), through barrels.
     */
    const exported = new Set<string>();
    const seed = (file: string, withDefault: boolean, root: RootKind) => {
      const key = `${file}:${withDefault}`;
      const sourceFile = this.host.sourceFileOf(file);
      if (exported.has(key) || !sourceFile) return;
      exported.add(key);
      for (const statement of sourceFile.statements) {
        if (this.isExported(statement) && (withDefault || !this.isDefault(statement))) for (const unit of this.unitsOf(statement)) reach(unit, root);
        if (statement.kind === k.ExportAssignment && withDefault) {
          // `export default Page`, `export default memo(Page)`: what the framework renders.
          const expression = (statement as Ast.ExportAssignment).expression;
          const named = expression.kind === k.CallExpression ? (expression as Ast.CallExpression).arguments : [expression];
          for (const argument of named) if (argument.kind === k.Identifier) references.push({ node: argument, file, how: 'rendered' });
        }
        if (statement.kind !== k.ExportDeclaration || (statement as Ast.ExportDeclaration).isTypeOnly) continue;
        const clause = (statement as Ast.ExportDeclaration).exportClause;
        if (clause && clause.kind === k.NamedExports) {
          // The checker follows each name to its declaration, here or in the module it comes from.
          for (const element of (clause as Ast.NamedExports).elements) {
            if (element.isTypeOnly || (!withDefault && element.name.kind === k.Identifier && (element.name as Ast.Identifier).text === 'default')) continue;
            references.push({ node: element.name, file, how: 'exported', root });
          }
        }
      }
      for (const target of project.get(file)?.stars ?? []) seed(target, false, root);
    };
    for (const file of modules.keys()) {
      const sourceFile = this.host.sourceFileOf(file);
      if (!sourceFile) continue;
      const root = roots.get(file);
      if (root) seed(file, true, root);
      // Top-level code runs when the server loads the module (function bodies only when called).
      for (const statement of sourceFile.statements) this.collect(statement, file, references, false);
    }
    // A function marked 'use server' is a server action wherever it is written (a server
    // component's form action, a module client components import): its body runs on the server,
    // and so do the modules it imports (with no 'use client' module on the way).
    const reachable = new Set(modules.keys());
    for (const [file, info] of project) {
      const sourceFile = this.host.sourceFileOf(file);
      if (info.directive === 'use client' || !sourceFile || !sourceFile.text.includes('use server')) continue;
      let found = false;
      const visit = (node: Ast.Node) => {
        if (this.isFunction(node) && this.isServerFunction(node)) {
          reach(node, 'server action');
          found = true;
        }
        node.forEachChild(visit);
      };
      sourceFile.forEachChild(visit);
      if (!found || reachable.has(file)) continue;
      const queue = [file];
      reachable.add(file);
      while (queue.length) {
        for (const target of project.get(queue.pop()!)!.imports) {
          if (reachable.has(target.file) || project.get(target.file)!.directive === 'use client') continue;
          reachable.add(target.file);
          queue.push(target.file);
        }
      }
    }
    const { SymbolFlags } = this.host.backend.sync;
    while (next.length || references.length) {
      for (const unit of next) this.collect(unit, unit.getSourceFile().fileName, references, true);
      next = [];
      if (!references.length) break;
      const batch = references;
      references = [];
      const symbols = this.host.checker.getSymbolAtLocation(batch.map((reference) => reference.node));
      batch.forEach((reference, index) => {
        let symbol = symbols[index];
        if (symbol && symbol.flags & SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
        // A declaration in a module the server reaches with no 'use client' module on the way:
        // past one, the server only has a reference to what the browser runs (`path` is folded
        // to lower case on some systems: compare file names).
        const resolved = symbol?.declarations?.[0]?.resolve();
        if (!resolved || !reachable.has(resolved.getSourceFile().fileName)) return;
        // Only a declaration at the top of its module: a local (`const View = views[kind]`) is a value.
        const node = resolved && this.unitsOf(this.topOf(resolved)).find((unit) => unit.pos === resolved.pos && unit.end === resolved.end);
        if (!node) return;
        const at = reference.node;
        reach(node, reference.how === 'exported' ? reference.root! : { how: reference.how, file: reference.file, start: at.getStart(), end: at.end, node: at });
      });
    }
    this.run = run;
    return run;
  }

  /** Calls and JSX renders of named things in a node; inside functions too when `deep`. */
  private collect(root: Ast.Node, file: string, out: { node: Ast.Node; file: string; how: 'called' | 'rendered' | 'exported' }[], deep: boolean) {
    const k = this.kind;
    const nameOf = (callee: Ast.Node) =>
      callee.kind === k.Identifier ? callee : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name : undefined;
    const visit = (node: Ast.Node) => {
      if (!deep && this.isFunction(node)) return;
      if (node.kind === k.CallExpression) {
        const name = nameOf((node as Ast.CallExpression).expression);
        if (name) out.push({ node: name, file, how: 'called' });
      } else if (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) {
        const tag = nameOf((node as Ast.JsxOpeningElement).tagName);
        // A lowercase tag is an element of the host (`<div>`), not a component.
        if (tag && !(tag === (node as Ast.JsxOpeningElement).tagName && /^[a-z]/.test((tag as Ast.Identifier).text))) out.push({ node: tag, file, how: 'rendered' });
      }
      node.forEachChild(visit);
    };
    if (deep && root.kind === k.VariableDeclaration) {
      const init = (root as Ast.VariableDeclaration).initializer;
      if (init) visit(init);
    } else if (deep && this.isFunction(root)) {
      root.forEachChild(visit);
    } else {
      visit(root);
    }
  }

  /** A unit's identity: nodes handed back for a declaration may be other objects than the module's own. */
  private keyOf(unit: Unit): string {
    return `${unit.getSourceFile().fileName}:${unit.pos}:${unit.kind}`;
  }

  /** A function whose body starts with `'use server'`: an inline server action. */
  private isServerFunction(node: Ast.Node): boolean {
    const body = (node as { body?: Ast.Node }).body;
    if (!body || body.kind !== this.kind.Block) return false;
    for (const statement of (body as Ast.Block).statements) {
      const expression = (statement as Ast.ExpressionStatement).expression;
      if (statement.kind !== this.kind.ExpressionStatement || expression.kind !== this.kind.StringLiteral) return false;
      if ((expression as Ast.StringLiteral).text === 'use server') return true;
    }
    return false;
  }

  /**
   * What the server runs of the code around a node: the innermost function or top-level
   * declaration it is in that the server runs, with what reached it. Undefined: none.
   */
  private runAround(node: Ast.Node): { unit: Ast.Node; how: ServerReach | RootKind } | undefined {
    const run = this.serverRun();
    for (let at = node.parent; at && at.kind !== this.kind.SourceFile; at = at.parent) {
      if (!this.isFunction(at) && at.parent?.kind !== this.kind.SourceFile && at.kind !== this.kind.VariableDeclaration) continue;
      const how = run.get(this.keyOf(at));
      if (how !== undefined) return { unit: at, how };
    }
    return undefined;
  }

  /** What a function or declaration is called, for the messages. */
  private unitName(unit: Ast.Node): string {
    const k = this.kind;
    if (unit.kind === k.ExportAssignment || this.isDefault(unit)) return 'the default export';
    const own = this.nameOf(unit);
    if (own) return own;
    const parent = unit.parent;
    if (parent && (parent.kind === k.VariableDeclaration || parent.kind === k.PropertyAssignment)) {
      const name = (parent as { name?: Ast.Node }).name;
      if (name && name.kind === k.Identifier) return (name as Ast.Identifier).text;
    }
    return 'a function';
  }

  /** The top-level statement a node is in. */
  private topOf(node: Ast.Node): Ast.Node {
    let top = node;
    while (top.parent && top.parent.kind !== this.kind.SourceFile) top = top.parent;
    return top;
  }

  /** The declarations of a top-level statement that the server can run. */
  private unitsOf(statement: Ast.Node): Unit[] {
    const k = this.kind;
    if (statement.kind === k.FunctionDeclaration || statement.kind === k.ClassDeclaration || statement.kind === k.ExportAssignment) return [statement];
    if (statement.kind === k.VariableStatement) return [...(statement as Ast.VariableStatement).declarationList.declarations];
    return [];
  }

  private nameOf(unit: Unit): string | undefined {
    const name = (unit as { name?: Ast.Node }).name;
    return name && name.kind === this.kind.Identifier ? (name as Ast.Identifier).text : undefined;
  }

  /** `export default function Page`, `export default memo(Page)`. */
  private isDefault(statement: Ast.Node): boolean {
    return statement.kind === this.kind.ExportAssignment ||
      ((statement as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).some((modifier) => modifier.kind === this.kind.DefaultKeyword);
  }

  private isExported(statement: Ast.Node): boolean {
    return statement.kind === this.kind.ExportAssignment ||
      ((statement as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).some((modifier) => modifier.kind === this.kind.ExportKeyword);
  }

  /** Whether a node is inside a function (a hook there runs only when the function does). */
  private inFunction(node: Ast.Node): boolean {
    for (let at = node.parent; at && at.kind !== this.kind.SourceFile; at = at.parent) if (this.isFunction(at)) return true;
    return false;
  }

  /**
   * The calls in a module that may be one of the generated module's hooks or `connect`: by
   * name, or by a name the module imports one under. `top`: at the module's top level.
   */
  private named(sourceFile: Ast.SourceFile): { node: Ast.Node; call: Ast.CallExpression; top: boolean }[] {
    const k = this.kind;
    const names = new Set<string>([...HOOKS, CONNECT]);
    const candidates: { node: Ast.Node; call: Ast.CallExpression; top: boolean }[] = [];
    const visit = (node: Ast.Node, top: boolean) => {
      if (node.kind === k.ImportSpecifier) {
        const specifier = node as Ast.ImportSpecifier;
        if (specifier.propertyName && names.has(specifier.propertyName.text)) names.add(specifier.name.text);
      }
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = call.expression;
        const name = callee.kind === k.Identifier ? callee : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name : undefined;
        if (name) candidates.push({ node: name, call, top });
      }
      const inner = top && !this.isFunction(node);
      node.forEachChild((child) => visit(child, inner));
    };
    sourceFile.forEachChild((child) => visit(child, true));
    return candidates.filter((candidate) => names.has((candidate.node as Ast.Identifier).text));
  }

  /**
   * Whether what this module compiles to can depend on the modules that import it: it calls
   * something that may be a hook or `connect`, which is a finding when the server runs it
   * (see `findings`): when a server module reaches it with no `'use client'` module on the
   * way, and calls or renders the function the call is in. Those modules all reach it
   * through imports. Its own text says so.
   */
  dependsOnImporters(sourceFile: Ast.SourceFile): boolean {
    return this.named(sourceFile).length > 0;
  }

  /** The hooks the server runs in a module, and a module-level `connect()` in it. */
  findings(sourceFile: Ast.SourceFile): ServerFinding[] {
    // A hook at the top of a module runs when a server module loads it; one in a function when
    // the server runs that function, which can be in a module only client modules import (an
    // inline server action, a component the server reaches as a value).
    const reached = this.serverModules().get(sourceFile.fileName);
    const info = this.build().get(sourceFile.fileName);
    if (!info || info.directive === 'use client') return [];
    const named = this.named(sourceFile);
    if (!named.length) return [];
    const symbols = this.host.checker.getSymbolAtLocation(named.map((candidate) => candidate.node));
    const { SymbolFlags } = this.host.backend.sync;
    const findings: ServerFinding[] = [];
    named.forEach((candidate, index) => {
      let symbol = symbols[index];
      if (symbol && symbol.flags & SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
      if (!symbol || !symbol.declarations.some((declaration) => declaration.path === this.host.generatedPath)) return;
      const start = candidate.call.getStart(sourceFile);
      if (HOOKS.has(symbol.name)) {
        if (!this.inFunction(candidate.call)) {
          if (reached === undefined) return;
          // At the top of the module: it runs when the server loads it.
          const reach = reached && { how: 'imported' as const, file: reached.file, start: reached.node.getStart(), end: reached.node.end, node: reached.node };
          findings.push({ code: 'hook', start, end: candidate.call.end, name: symbol.name, reach: reach ?? undefined, root: reached ? undefined : this.rootsOf().get(sourceFile.fileName) });
          return;
        }
        const around = this.runAround(candidate.call);
        if (!around) return;
        const { how } = around;
        findings.push({
          code: 'hook', start, end: candidate.call.end, name: symbol.name, unit: this.unitName(around.unit),
          reach: typeof how === 'string' ? undefined : how, root: typeof how === 'string' ? how : undefined,
        });
      } else if (symbol.name === CONNECT && candidate.top && reached !== undefined) {
        findings.push({ code: 'connect', start, end: candidate.call.end, name: symbol.name });
      }
    });
    return findings;
  }

  private isFunction(node: Ast.Node): boolean {
    const k = this.kind;
    return node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration || node.kind === k.Constructor || node.kind === k.GetAccessor || node.kind === k.SetAccessor ||
      node.kind === k.ClassStaticBlockDeclaration;
  }

  /**
   * Development builds of a `'use client'` module: the components it exports receive props
   * from server components as plain JSON (Flight), without the guard. Each fragment prop is
   * wrapped again as the component starts (`todo = $nogqlSnapshot(todo, "Status_todo")`),
   * so a read its fragment does not select throws there too. Props destructured in the
   * parameter list, or read from a `props` parameter, are covered; others are left alone.
   */
  snapshotEdits(sourceFile: Ast.SourceFile, helper: string): Edit[] {
    if (!this.isClientBoundary(sourceFile)) return [];
    const k = this.kind;
    const exported = new Set<string>();
    for (const statement of sourceFile.statements) {
      if (statement.kind !== k.ExportDeclaration) continue;
      const declaration = statement as Ast.ExportDeclaration;
      if (declaration.moduleSpecifier || !declaration.exportClause || declaration.exportClause.kind !== k.NamedExports) continue;
      for (const element of (declaration.exportClause as Ast.NamedExports).elements) exported.add((element.propertyName ?? element.name).text);
    }
    const isExported = (node: Ast.Node, name: string | undefined) =>
      ((node as { modifiers?: readonly Ast.Node[] }).modifiers ?? []).some((modifier) => modifier.kind === k.ExportKeyword) || (name !== undefined && exported.has(name));
    const functions: FnNode[] = [];
    for (const statement of sourceFile.statements) {
      if (statement.kind === k.FunctionDeclaration) {
        const fn = statement as Ast.FunctionDeclaration;
        if (fn.body && isExported(fn, fn.name?.text)) functions.push(fn);
      } else if (statement.kind === k.VariableStatement) {
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          const name = declaration.name.kind === k.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
          const init = declaration.initializer;
          if (!init || !isExported(statement, name)) continue;
          if (init.kind === k.ArrowFunction || init.kind === k.FunctionExpression) functions.push(init as FnNode);
        }
      }
    }
    const edits: Edit[] = [];
    for (const fn of functions) {
      const entry = this.host.entryFor(fn);
      if (!entry) continue;
      const statements: string[] = [];
      for (const slot of entry.slots) {
        const parameter = fn.parameters[slot.index];
        if (!parameter || slot.path.length > 1) continue;
        const fragment = JSON.stringify(slot.fragment);
        const name = parameter.name;
        if (name.kind === k.Identifier) {
          const id = (name as Ast.Identifier).text;
          if (!slot.path.length) statements.push(`${id} = ${helper}(${id}, ${fragment})`);
          else statements.push(`${id} = { ...${id}, ${JSON.stringify(slot.path[0])}: ${helper}(${id}[${JSON.stringify(slot.path[0])}], ${fragment}) }`);
        } else if (name.kind === k.ObjectBindingPattern && slot.path.length === 1) {
          const element = (name as Ast.ObjectBindingPattern).elements.find((candidate) =>
            !candidate.dotDotDotToken && (candidate.propertyName ?? candidate.name!).kind === k.Identifier &&
            ((candidate.propertyName ?? candidate.name) as Ast.Identifier).text === slot.path[0]);
          if (element?.name && element.name.kind === k.Identifier) {
            const id = (element.name as Ast.Identifier).text;
            statements.push(`${id} = ${helper}(${id}, ${fragment})`);
          }
        }
      }
      if (!statements.length || !fn.body) continue;
      if (fn.body.kind === k.Block) {
        edits.push({ start: fn.body.getStart(sourceFile) + 1, end: fn.body.getStart(sourceFile) + 1, text: ` ${statements.join('; ')};` });
      } else {
        // An expression body: the assignments go in front of it, in a comma expression.
        edits.push({ start: fn.body.getStart(sourceFile), end: fn.body.getStart(sourceFile), text: `(${statements.join(', ')}, ` });
        edits.push({ start: fn.body.end, end: fn.body.end, text: ')' });
      }
    }
    return edits;
  }
}
