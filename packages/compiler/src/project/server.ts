/**
 * React Server Components (`serverComponents: true`): which modules are server modules,
 * what may not run there, and what development builds check where data crosses to the
 * client. React's rule: a module is a server module unless it starts with `'use client'`
 * or every import path to it from a server module passes through one that does. The roots
 * are the files the framework runs: in a Next.js project, its route files by their place
 * (see `next.ts`), whoever else imports them; elsewhere, the modules nothing in the project
 * imports (a route, which the framework imports), except tests (the config's `tests`). `entries` in the
 * config adds more either way.
 */
import { matchesGlob, relative } from 'node:path';
import type { Entry, Edit } from '../analysis/analysis-results.ts';
import type { FnNode } from '../analysis/analysis-types.ts';
import { isTestModule } from './config.ts';
import type { Ast, Backend, Sync } from '../checker/backend.ts';
import { CONNECT, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION, USE_ACTION } from '../schema/codegen.ts';
import type { Fix, TextEdit } from '../diagnostics/diagnostics.ts';
import type { TypeFacts } from '../checker/facts.ts';
import { inBuildDirectory, routeKindOf, type NextRoutes, type RouteKind } from './next.ts';
import { frameMethods, type ReadFrame } from '../checker/text-reads.ts';
import { ServerRun } from './server-run.ts';
import { directiveText, ServerSyntax, type ModuleInfo } from './server-syntax.ts';

export interface ServerHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly facts: TypeFacts;
  readonly generatedPath: string;
  readonly config: { readonly root: string; readonly next: NextRoutes | undefined; readonly serverEntries: readonly string[]; readonly tests: readonly string[] };
  sourceFiles(): string[];
  sourceFileOf(file: string): Ast.SourceFile | undefined;
  entryFor(fn: FnNode): Entry | undefined;
}

/** The hooks of the generated module: none of them can run in a server component. */
const HOOKS = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, USE_ACTION]);

/**
 * Why the framework runs a root on the server: a Next.js route file of a kind, a file the
 * config's `entries` name, (outside Next.js) a module nothing in the project imports, or a
 * `'use server'` module (or function): server actions, whoever imports them.
 */
export type RootKind = RouteKind | 'entry' | 'unimported' | 'server action';

/**
 * What starts the server running code: an export of a root the framework runs (`default`, `GET`,
 * `generateMetadata`, a server action's name), or the top-level code of a module (`kind:
 * 'module'`: a server module that is no root).
 */
export interface ServerOrigin {
  kind: RootKind | 'module';
  name: string;
  /** The root's file. */
  file: string;
}

/** Where the server reaches code: an import of its module, or a call or a render of its function. */
export interface ServerReach {
  how: 'imported' | 'called' | 'rendered';
  file: string;
  start: number;
  end: number;
  node: Ast.Node;
  /** The function the call or render is in, if it has a name. */
  by?: string | undefined;
  /** What runs that function, at the start of the chain. */
  origin?: ServerOrigin | undefined;
  /** Whether the call or render is in the code the origin names itself (the export, or the top-level code). */
  direct?: boolean | undefined;
}

/** A finding of this module, before it becomes a diagnostic. */
export interface ServerFinding {
  /**
   * `connect`: a client made at a server module's top level (TACTIQL1186). `visitor`: a client
   * whose options it says are the signed-in visitor's (`clientComponentsAsVisitor: true`) made
   * where no visitor is known (TACTIQL1270): at the top level, or in a function that neither
   * reads `cookies()` or `headers()` nor takes a request.
   */
  code: 'hook' | 'connect' | 'visitor';
  /** For `visitor`: made at the module's top level. */
  top?: boolean;
  start: number;
  end: number;
  name: string;
  /** For `connect`: it is given a signal of clients (`connect(signal)`), not a client or options. */
  signal?: boolean | undefined;
  /** For a hook in a function: the function's name (none for one at the module's top level). */
  unit?: string | undefined;
  /** For a hook: what makes the server run it (none: the module is a route, or the function is exported by one). */
  reach?: ServerReach | undefined;
  /** For `connect`: the edits that make one client per request (see `perRequestFix`). */
  fix?: Fix | undefined;
  /** For a hook the server runs because a root exports it, or is in a root's top-level code: which root, and what of it. */
  origin?: ServerOrigin | undefined;
}

/** The same node of one file: by its range, as handles of either backend compare. */
const at = (a: Ast.Node | undefined, b: Ast.Node): boolean => !!a && a.pos === b.pos && a.end === b.end && a.kind === b.kind;

/** A function's parameters and body, whichever kind of function. */
type FnLike = { parameters?: readonly Ast.ParameterDeclaration[]; body?: Ast.Node };

export class ServerGraph extends ServerSyntax {
  /** The project module each `import('./x')` loads, by the key of its specifier (see `keyOf`). */
  protected readonly loads = new Map<string, string>();
  private modules: Map<string, ModuleInfo> | undefined;
  /** Server modules, each with the import that reached it first (none for a root). */
  private server: Map<string, { file: string; node: Ast.Node } | null> | undefined;
  /** The roots of the server modules, with what makes each one a root. */
  private roots: Map<string, RootKind> | undefined;
  /** The functions and top-level declarations the server runs, each with what reached it first, or the kind of root that runs it. */
  private run: Map<string, ServerReach | ServerOrigin> | undefined;

  /**
   * What the graph reads it reads for the whole project, and keeps for later questions: its reads
   * are recorded here and nowhere else, and whoever takes the graph owes every file
   * (`WHOLE_PROJECT`, see `Compiler.server`).
   */
  readonly frame: ReadFrame = { id: '', file: '', texts: new Set(), entered: new Set(), barrier: true };

  constructor(host: ServerHost) {
    super(host);
  }

  /** The module's directive: a `'use client'` or `'use server'` string at the top. */
  directiveOf(sourceFile: Ast.SourceFile): ModuleInfo['directive'] {
    for (const statement of sourceFile.statements) {
      const text = directiveText(this.kind, statement);
      if (text === undefined) break;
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
    const specifiers: { file: string; node: Ast.Node; star?: boolean; load?: boolean }[] = [];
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
        // `import('./Chart')`: loaded from here, on this side (not `dynamic(() => import('./Chart'), { ssr: false })`, in the browser only).
        if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) {
          const [argument] = (node as Ast.CallExpression).arguments;
          if (argument && argument.kind === k.StringLiteral) specifiers.push({ file: sourceFile.fileName, node: argument, load: !this.loadedInBrowser(node) });
        }
        node.forEachChild(visit);
      };
      sourceFile.forEachChild(visit);
    }
    const symbols = specifiers.length ? this.host.checker.getSymbolAtLocation(specifiers.map((specifier) => specifier.node)) : [];
    specifiers.forEach((specifier, index) => {
      const target = symbols[index]?.declarations?.[0]?.resolve()?.getSourceFile().fileName;
      if (!target || !modules.has(target)) return;
      if (specifier.load !== undefined) {
        this.loads.set(this.keyOf(specifier.node), target);
        if (!specifier.load) return;
      }
      modules.get(specifier.file)!.imports.push({ file: target, node: specifier.node });
      if (specifier.star) modules.get(specifier.file)!.stars.push(target);
    });
    this.modules = modules;
    return modules;
  }

  /** An `import()` in a loader with `{ ssr: false }` (`next/dynamic`): the browser loads the module, the server does not. */
  private loadedInBrowser(load: Ast.Node): boolean {
    let at: Ast.Node | undefined = load.parent;
    // `() => import('./x')`, `() => import('./x').then((mod) => mod.X)`, with a block body or not.
    while (at && at.kind !== this.kind.ArrowFunction && at.kind !== this.kind.FunctionExpression && at.kind !== this.kind.SourceFile) at = at.parent;
    const call = at?.parent;
    return !!call && call.kind === this.kind.CallExpression && (call as Ast.CallExpression).arguments.some((argument) => this.isBrowserOnly(argument));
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
      // Imports from tests (the config's `tests`) do not count: a test importing a route does
      // not make it anything else, and a test is never a root.
      const test = (file: string) => isTestModule(config, file);
      const imported = new Set<string>();
      for (const [file, info] of modules) if (!test(file)) for (const target of info.imports) imported.add(target.file);
      for (const file of modules.keys()) if (!imported.has(file) && !test(file)) roots.set(file, 'unimported');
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
   * The functions the server runs. A module being a server module is not enough: one module
   * may export a helper the server calls and a component only client components render. So
   * start from what runs for sure (what a route or a server action exports, and the
   * top-level code of every server module), and follow what that code calls and renders:
   * project functions by name, and the values that name them on the way (`const Tab =
   * tabs.a`, `cond ? A : B`, a component passed as a prop or an argument and rendered where
   * it is received, what a higher-order function returns, `memo(A)`, `createElement(A)`,
   * `lazy(() => import('./A'))`, `await import('./A')`). What a library function is handed
   * (`items.map(Row)`) counts as called. Not followed: values kept where only the run
   * decides (a `let` assigned later, an array, a Map, a function's mutable state).
   */
  private serverRun(): Map<string, ServerReach | ServerOrigin> {
    if (this.run) return this.run;
    const run = new ServerRun(this.host, this.loads, this.serverModules(), this.build(), this.rootsOf()).walk();
    this.run = run;
    return run;
  }

  /**
   * The flags `connect()` is given (`clientComponentsAsVisitor`, `shared`): `true` or any
   * value but `false`. Read where the options are written: an object literal (its spreads
   * too, a later member over an earlier one), followed through a `const` of the project,
   * `satisfies`/`as`/parentheses, either branch of `?:`, and what a function of the project
   * returns (a helper making the options); else from the argument's type (`true` only).
   */
  private connectFlags(call: Ast.CallExpression): { visitor: boolean; shared: boolean; seen: boolean } {
    const argument = call.arguments[0];
    const found = argument ? this.flagsOf(argument, 0) : {};
    return { visitor: !!found.visitor, shared: !!found.shared, seen: found.visitor !== undefined };
  }

  private flagsOf(node: Ast.Node, depth: number): { visitor?: boolean; shared?: boolean } {
    const k = this.kind;
    if (depth > 8) return {};
    const at = this.unwrap(node);
    const either = (all: { visitor?: boolean; shared?: boolean }[]) => ({
      visitor: all.some((each) => each.visitor) || undefined,
      shared: all.some((each) => each.shared) || undefined,
    });
    if (at.kind === k.ObjectLiteralExpression) {
      const flags: { visitor?: boolean; shared?: boolean } = {};
      for (const property of (at as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          const spread = this.flagsOf((property as Ast.SpreadAssignment).expression, depth + 1);
          if (spread.visitor !== undefined) flags.visitor = spread.visitor;
          if (spread.shared !== undefined) flags.shared = spread.shared;
          continue;
        }
        if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) continue;
        const name = this.propertyName((property as Ast.PropertyAssignment).name);
        const set = property.kind === k.ShorthandPropertyAssignment ||
          this.unwrap((property as Ast.PropertyAssignment).initializer).kind !== k.FalseKeyword;
        if (name === 'clientComponentsAsVisitor') flags.visitor = set;
        else if (name === 'shared') flags.shared = set;
      }
      return flags;
    }
    if (at.kind === k.ConditionalExpression) {
      const conditional = at as Ast.ConditionalExpression;
      return either([this.flagsOf(conditional.whenTrue, depth + 1), this.flagsOf(conditional.whenFalse, depth + 1)]);
    }
    if (at.kind === k.Identifier || at.kind === k.CallExpression) {
      const target = at.kind === k.Identifier ? at : (at as Ast.CallExpression).expression;
      let [symbol] = this.host.checker.getSymbolAtLocation([target]);
      if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
      let declaration = symbol && this.declarationOf(symbol);
      if (at.kind === k.Identifier) {
        if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) {
          return this.flagsOf((declaration as Ast.VariableDeclaration).initializer!, depth + 1);
        }
      } else {
        if (declaration?.kind === k.VariableDeclaration) declaration = (declaration as Ast.VariableDeclaration).initializer;
        if (declaration && this.isFunction(this.unwrap(declaration))) {
          const returns = this.returnsOf(this.unwrap(declaration));
          if (returns.length) return either(returns.map((each) => this.flagsOf(each, depth + 1)));
        }
      }
    }
    // Out of sight (a parameter, a library's function): what the type says, when it says `true`.
    const { checker } = this.host;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(at));
    const literal = (name: string) => {
      const property = checker.getPropertyOfType(type, name);
      return property ? checker.typeToString(checker.getTypeOfSymbol(property)) === 'true' || undefined : undefined;
    };
    return { visitor: literal('clientComponentsAsVisitor'), shared: literal('shared') };
  }

  /**
   * Whether a call is in a function that knows the request's visitor: one that calls
   * `cookies()` or `headers()` (Next.js's, or a framework's of the same name), also through
   * functions of the project it calls (`await getSession()`, as an auth helper reads the
   * cookie), or takes a request (a parameter named `request` or `req`, or typed `Request`,
   * `NextRequest`, ...). A library's function (an auth library's `auth()`) is out of sight.
   */
  private knowsVisitor(call: Ast.Node): boolean {
    const k = this.kind;
    const seen = new Set<Ast.Node>();
    const reads = (node: Ast.Node, depth: number): boolean => {
      if (node.kind === k.CallExpression) {
        const callee = (node as Ast.CallExpression).expression;
        if (callee.kind === k.Identifier && /^(cookies|headers)$/.test((callee as Ast.Identifier).text)) return true;
        if (depth < 4 && callee.kind === k.Identifier) {
          let [symbol] = this.host.checker.getSymbolAtLocation([callee]);
          if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
          let declaration = symbol && this.declarationOf(symbol);
          if (declaration?.kind === k.VariableDeclaration) declaration = (declaration as Ast.VariableDeclaration).initializer;
          const fn = declaration && this.unwrap(declaration);
          const body = fn && this.isFunction(fn) ? (fn as FnLike).body : undefined;
          if (body && !seen.has(body)) {
            seen.add(body);
            if (reads(body, depth + 1)) return true;
          }
        }
      }
      return node.forEachChild((child) => reads(child, depth)) === true;
    };
    for (let at = call.parent; at && at.kind !== k.SourceFile; at = at.parent) {
      if (!this.isFunction(at)) continue;
      const fn = at as FnLike;
      for (const parameter of fn.parameters ?? []) {
        if (parameter.name.kind === k.Identifier && /^(request|req)$/.test((parameter.name as Ast.Identifier).text)) return true;
        const type = parameter.type;
        if (type && type.kind === k.TypeReference && /Request$/.test(this.typeName((type as Ast.TypeReferenceNode).typeName))) return true;
      }
      if (fn.body && reads(fn.body, 0)) return true;
    }
    return false;
  }

  private typeName(name: Ast.EntityName): string {
    return name.kind === this.kind.Identifier ? (name as Ast.Identifier).text : (name as Ast.QualifiedName).right.text;
  }

  /**
   * What the server runs of the code around a node: the innermost function or top-level
   * declaration it is in that the server runs, with what reached it. Undefined: none.
   */
  private runAround(node: Ast.Node): { unit: Ast.Node; how: ServerReach | ServerOrigin } | undefined {
    const run = this.serverRun();
    for (let at = node.parent; at && at.kind !== this.kind.SourceFile; at = at.parent) {
      const how = run.get(this.keyOf(at));
      if (how !== undefined) return { unit: at, how };
    }
    return undefined;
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
   * What decides the findings of each module, by file: whether it is a server module and
   * through which import, and what the server runs in it and how it gets there. A module
   * whose signature changes between two graphs can report something else, though it imports
   * none of the files that changed: a value (a component handed on as a prop, a function
   * returned) reaches it through modules that are not among its importers.
   */
  signatures(): Map<string, string> {
    const parts = new Map<string, string[]>();
    const add = (file: string, part: string) => {
      let list = parts.get(file);
      if (!list) parts.set(file, (list = []));
      list.push(part);
    };
    for (const [file, by] of this.serverModules()) add(file, `server ${by ? `${by.file}:${by.node.pos}` : 'root'}`);
    const origin = (o: ServerOrigin | undefined) => (o ? `${o.kind}:${o.name}:${o.file}` : '');
    for (const [key, how] of this.serverRun()) {
      // `file:pos:end:kind`: the file is what comes before the last three fields.
      const file = key.split(':').slice(0, -3).join(':');
      const at = key.slice(file.length + 1);
      add(file, 'how' in how
        ? `${at} ${how.how} ${how.file}:${how.start}:${how.end} ${how.by ?? ''} ${origin(how.origin)} ${how.direct ? 1 : 0}`
        : `${at} ${origin(how)}`);
    }
    const out = new Map<string, string>();
    for (const [file, list] of parts) out.set(file, list.sort().join('\n'));
    return out;
  }

  /**
   * Whether what this module compiles to can depend on the modules that import it: it calls
   * something that may be a hook or `connect`, which is a finding when the server runs it
   * (see `findings`): when a server module reaches it with no `'use client'` module on the
   * way, and calls or renders the function the call is in. Those modules all reach it
   * through imports. Its own text says so; a `'use client'` module is never a server module.
   */
  dependsOnImporters(sourceFile: Ast.SourceFile): boolean {
    return this.directiveOf(sourceFile) !== 'use client' && this.named(sourceFile).length > 0;
  }

  /**
   * `export const api = connect(...)` → `export const api = cache(() => connect(...))`, with
   * `cache` imported from React, and every use of it in the project, `api.fetch(...)`,
   * called first: `api().fetch(...)`. React's cache() hands each request its own client.
   * Only when the client is a `const` of the module's top level, and every use of it is a
   * property read (an import, an export or a property read); else the author decides.
   */
  private perRequestFix(sourceFile: Ast.SourceFile, call: Ast.CallExpression): Fix | undefined {
    const k = this.kind;
    const declaration = call.parent;
    if (declaration?.kind !== k.VariableDeclaration || !at((declaration as Ast.VariableDeclaration).initializer, call)) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    const list = declaration.parent as Ast.VariableDeclarationList;
    if (name.kind !== k.Identifier || !(list.flags & this.host.backend.ast.NodeFlags.Const) || list.parent?.parent?.kind !== k.SourceFile) return undefined;
    const [target] = this.host.checker.getSymbolAtLocation([name]);
    if (!target) return undefined;
    const edits: TextEdit[] = [
      { file: sourceFile.fileName, start: call.getStart(sourceFile), end: call.getStart(sourceFile), text: 'cache(() => ' },
      { file: sourceFile.fileName, start: call.end, end: call.end, text: ')' },
    ];
    // Every identifier of the project that may be it (by its text, and the names it is imported under).
    const names = new Set([(name as Ast.Identifier).text]);
    // `import { api as client }`, `export { api as client }`: until no module gives it another name.
    for (let before = 0; before < names.size;) {
      before = names.size;
      for (const file of this.host.sourceFiles()) {
        const source = this.host.sourceFileOf(file);
        if (!source || ![...names].some((each) => source.text.includes(each))) continue;
        for (const statement of source.statements) {
          const clause = statement.kind === k.ImportDeclaration ? (statement as Ast.ImportDeclaration).importClause : undefined;
          if (clause?.name && names.has('default')) names.add(clause.name.text);
          const bindings = statement.kind === k.ImportDeclaration ? clause?.namedBindings
            : statement.kind === k.ExportDeclaration ? (statement as Ast.ExportDeclaration).exportClause : undefined;
          if (bindings?.kind !== k.NamedImports && bindings?.kind !== k.NamedExports) continue;
          for (const specifier of (bindings as Ast.NamedImports | Ast.NamedExports).elements) {
            if (names.has((specifier.propertyName ?? specifier.name).text)) names.add(specifier.name.text);
          }
        }
      }
    }
    for (const file of this.host.sourceFiles()) {
      const source = this.host.sourceFileOf(file);
      if (!source || file === this.host.generatedPath) continue;
      const identifiers: Ast.Identifier[] = [];
      const visit = (node: Ast.Node) => {
        if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text)) identifiers.push(node as Ast.Identifier);
        node.forEachChild(visit);
      };
      if (![...names].some((each) => source.text.includes(each))) continue;
      visit(source);
      const symbols = this.host.checker.getSymbolAtLocation(identifiers);
      for (const [index, identifier] of identifiers.entries()) {
        let symbol = symbols[index];
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.host.facts.aliased(symbol);
        if (symbol?.id !== target.id || (file === sourceFile.fileName && at(identifier, name))) continue;
        const parent = identifier.parent;
        if (parent.kind === k.ImportSpecifier || parent.kind === k.ExportSpecifier || parent.kind === k.ImportClause) continue;
        if (parent.kind !== k.PropertyAccessExpression || !at((parent as Ast.PropertyAccessExpression).expression, identifier)) return undefined;
        edits.push({ file, start: identifier.end, end: identifier.end, text: '()' });
      }
    }
    const reactImport = sourceFile.statements.find((statement) =>
      statement.kind === k.ImportDeclaration && ((statement as Ast.ImportDeclaration).moduleSpecifier as Ast.StringLiteral).text === 'react');
    const named = reactImport && (reactImport as Ast.ImportDeclaration).importClause?.namedBindings;
    if (named?.kind === k.NamedImports && (named as Ast.NamedImports).elements.some((element) => element.name.text === 'cache' && !element.propertyName)) {
      // Imported already.
    } else if (sourceFile.text.match(/\bcache\b/)) {
      return undefined; // another `cache` in the module: the author names it
    } else {
      // After the directives: `'use server'` below an import is no directive.
      const end = sourceFile.statements.findIndex((statement) => directiveText(this.kind, statement) === undefined);
      const directive = sourceFile.statements[end - 1];
      edits.push(directive
        ? { file: sourceFile.fileName, start: directive.end, end: directive.end, text: "\nimport { cache } from 'react';" }
        : { file: sourceFile.fileName, start: 0, end: 0, text: "import { cache } from 'react';\n" });
    }
    return { description: 'Make a client per request with React\'s cache()', edits };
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
          findings.push({
            code: 'hook', start, end: candidate.call.end, name: symbol.name, reach: reach ?? undefined,
            origin: reached ? undefined : { kind: this.rootsOf().get(sourceFile.fileName)!, name: 'top-level code', file: sourceFile.fileName },
          });
          return;
        }
        const around = this.runAround(candidate.call);
        if (!around) return;
        const { how } = around;
        findings.push({
          code: 'hook', start, end: candidate.call.end, name: symbol.name, unit: this.unitName(around.unit),
          reach: 'how' in how ? how : undefined, origin: 'how' in how ? undefined : how,
        });
      } else if (symbol.name === CONNECT && reached !== undefined) {
        const options = this.connectFlags(candidate.call);
        if (options.visitor && (candidate.top || !this.knowsVisitor(candidate.call))) {
          findings.push({ code: 'visitor', start, end: candidate.call.end, name: symbol.name, top: candidate.top });
        } else if (candidate.top && !options.shared) {
          // Its fix makes the client per request: never offered where the options may say they are the visitor's
          // (out of sight here), which would make a module-level token a visitor's per request.
          const fix = !options.seen && this.mayBeVisitor(candidate.call) ? undefined : this.perRequestFix(sourceFile, candidate.call);
          findings.push({ code: 'connect', start, end: candidate.call.end, name: symbol.name, signal: this.givenSignal(candidate.call), fix });
        }
      }
    });
    return findings;
  }

  /** Whether the options of a `connect()` call have a `clientComponentsAsVisitor` that is not `false` by its type. */
  private mayBeVisitor(call: Ast.CallExpression): boolean {
    const argument = call.arguments[0];
    if (!argument) return false;
    const { checker } = this.host;
    const property = checker.getPropertyOfType(checker.getNonNullableType(checker.getTypeAtLocation(argument)), 'clientComponentsAsVisitor');
    return !!property && !['false', 'undefined', 'never'].includes(checker.typeToString(checker.getTypeOfSymbol(property)));
  }

  /** Whether a `connect()` call is given a signal (`connect(session)`): its argument's type has `value`, `peek` and `subscribe`. */
  private givenSignal(call: Ast.CallExpression): boolean {
    const arg = call.arguments[0];
    if (!arg) return false;
    const { checker } = this.host;
    const type = checker.getNonNullableType(checker.getTypeAtLocation(arg));
    return ['value', 'peek', 'subscribe'].every((name) => !!checker.getPropertyOfType(type, name));
  }

  /**
   * Development builds of a `'use client'` module: the components it exports receive props
   * from server components as plain JSON (Flight), without the guard. Each fragment prop is
   * wrapped again as the component starts (`todo = $tactiqlSnapshot(todo, "Status_todo")`),
   * so a read its fragment does not select throws there too. Props destructured in the
   * parameter list, or read from a `props` parameter, are covered; others are left alone.
   */
  snapshotEdits(sourceFile: Ast.SourceFile, helper: string): Edit[] {
    if (!this.isClientBoundary(sourceFile)) return [];
    const k = this.kind;
    const exported = new Set<string>();
    for (const statement of sourceFile.statements) {
      // `export default Status;`
      if (statement.kind === k.ExportAssignment && (statement as Ast.ExportAssignment).expression.kind === k.Identifier) {
        exported.add(((statement as Ast.ExportAssignment).expression as Ast.Identifier).text);
      }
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

frameMethods(ServerGraph, ['directiveOf', 'isServerModule', 'isClientBoundary', 'signatures', 'dependsOnImporters', 'findings', 'snapshotEdits'], (graph) => (graph as ServerGraph).frame);
