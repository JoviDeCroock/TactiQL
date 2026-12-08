/**
 * React Server Components (`serverComponents: true`): which modules are server modules,
 * what may not run there, and what development builds check where data crosses to the
 * client. React's rule: a module is a server module unless it starts with `'use client'`
 * or every import path to it from a server module passes through one that does. The roots
 * are the modules nothing in the project imports (a Next.js page or layout is imported by
 * the framework), except test files.
 */
import { relative } from 'node:path';
import type { Entry, Edit, FnNode } from './analyze.ts';
import type { Ast, Backend, Sync } from './backend.ts';
import { CONNECT, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION, USE_ACTION } from './codegen.ts';
import type { Fix, TextEdit } from './diagnostics.ts';
import type { TypeFacts } from './facts.ts';

export interface ServerHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly facts: TypeFacts;
  readonly generatedPath: string;
  readonly config: { readonly root: string };
  sourceFiles(): string[];
  sourceFileOf(file: string): Ast.SourceFile | undefined;
  entryFor(fn: FnNode): Entry | undefined;
}

/** The hooks of the generated module: none of them can run in a server component. */
const HOOKS = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, USE_ACTION]);

/**
 * A file in a directory of the project whose name starts with a dot: build output and
 * tooling (`.next/types/app/page.ts`, which Next.js writes for each route, imports the
 * page to check its exports, and is in the tsconfig's `include`). No module of the app:
 * it runs nowhere, and what it imports is not imported by the app.
 */
function isOutput(root: string, file: string): boolean {
  const path = relative(root, file);
  return !path.startsWith('..') && path.split(/[\\/]/).slice(0, -1).some((part) => part.startsWith('.'));
}

/** Files that only tests import or run: never a server component's root. */
const TEST_FILE = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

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
  /** For `connect`: the edits that make one client per request (see `perRequestFix`). */
  fix?: Fix | undefined;
}

/** The same node of one file: by its range, as handles of either backend compare. */
const at = (a: Ast.Node | undefined, b: Ast.Node): boolean => !!a && a.pos === b.pos && a.end === b.end && a.kind === b.kind;

/** A top-level declaration: a function, a variable, a class, or `export default ...`. */
type Unit = Ast.Node;

interface ModuleInfo {
  directive: 'use client' | 'use server' | undefined;
  /** Resolved project modules this one imports, with the specifier node. */
  imports: { file: string; node: Ast.Node }[];
}

export class ServerGraph {
  private readonly host: ServerHost;
  private modules: Map<string, ModuleInfo> | undefined;
  /** Server modules, each with the import that reached it first (none for a root). */
  private server: Map<string, { file: string; node: Ast.Node } | null> | undefined;
  /** The top-level declarations the server runs, each with what reached it first (none: a route exports it). */
  private run: Map<string, ServerReach | null> | undefined;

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
    const files = this.host.sourceFiles().filter((file) => !isOutput(this.host.config.root, file));
    const specifiers: { file: string; node: Ast.Node }[] = [];
    const modules = new Map<string, ModuleInfo>();
    for (const file of files) {
      const sourceFile = this.host.sourceFileOf(file);
      if (!sourceFile) continue;
      modules.set(sourceFile.fileName, { directive: this.directiveOf(sourceFile), imports: [] });
      const visit = (node: Ast.Node) => {
        if (node.kind === k.ImportDeclaration) {
          const declaration = node as Ast.ImportDeclaration;
          if (!this.typeOnly(declaration)) specifiers.push({ file: sourceFile.fileName, node: declaration.moduleSpecifier });
          return;
        }
        if (node.kind === k.ExportDeclaration) {
          const declaration = node as Ast.ExportDeclaration;
          if (declaration.moduleSpecifier && !declaration.isTypeOnly) specifiers.push({ file: sourceFile.fileName, node: declaration.moduleSpecifier });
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
      if (target && modules.has(target)) modules.get(specifier.file)!.imports.push({ file: target, node: specifier.node });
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

  /** The server modules, each with the import that reached it first. */
  private serverModules(): Map<string, { file: string; node: Ast.Node } | null> {
    if (this.server) return this.server;
    const modules = this.build();
    const imported = new Set<string>();
    for (const info of modules.values()) for (const { file } of info.imports) imported.add(file);
    const server = new Map<string, { file: string; node: Ast.Node } | null>();
    const queue: string[] = [];
    for (const [file, info] of modules) {
      if (imported.has(file) || info.directive === 'use client' || TEST_FILE.test(file)) continue;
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
  private serverRun(): Map<string, ServerReach | null> {
    if (this.run) return this.run;
    const k = this.kind;
    const modules = this.serverModules();
    const run = new Map<string, ServerReach | null>();
    let next: Unit[] = [];
    const reach = (unit: Unit, how: ServerReach | null) => {
      const key = this.keyOf(unit);
      if (run.has(key)) return;
      run.set(key, how);
      next.push(unit);
    };
    // References waiting to be resolved, with how they reach what they name.
    let references: { node: Ast.Node; file: string; how: 'called' | 'rendered' }[] = [];
    for (const [file, reached] of modules) {
      const sourceFile = this.host.sourceFileOf(file);
      if (!sourceFile) continue;
      const routes = reached === null || this.directiveOf(sourceFile) === 'use server';
      const local = new Map<string, Unit>();
      for (const statement of sourceFile.statements) {
        for (const unit of this.unitsOf(statement)) {
          const name = this.nameOf(unit);
          if (name) local.set(name, unit);
          if (routes && this.isExported(statement)) reach(unit, null);
        }
        // `export default Page`, `export default memo(Page)`: what the framework renders.
        if (routes && statement.kind === k.ExportAssignment) {
          const expression = (statement as Ast.ExportAssignment).expression;
          const named = expression.kind === k.CallExpression ? (expression as Ast.CallExpression).arguments : [expression];
          for (const argument of named) if (argument.kind === k.Identifier) references.push({ node: argument, file, how: 'rendered' });
        }
        // Top-level code runs when the server loads the module (function bodies only when called).
        this.collect(statement, file, references, false);
      }
      if (!routes) continue;
      // `export { Page as default }`
      for (const statement of sourceFile.statements) {
        if (statement.kind !== k.ExportDeclaration) continue;
        const declaration = statement as Ast.ExportDeclaration;
        if (declaration.moduleSpecifier || !declaration.exportClause || declaration.exportClause.kind !== k.NamedExports) continue;
        for (const element of (declaration.exportClause as Ast.NamedExports).elements) {
          const unit = local.get((element.propertyName ?? element.name).text);
          if (unit) reach(unit, null);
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
        // A declaration in a server module (`path` is folded to lower case on some systems: compare file names).
        const resolved = symbol?.declarations?.[0]?.resolve();
        if (!resolved || !modules.has(resolved.getSourceFile().fileName)) return;
        // Only a declaration at the top of its module: a local (`const View = views[kind]`) is a value.
        const node = resolved && this.unitsOf(this.topOf(resolved)).find((unit) => unit.pos === resolved.pos && unit.end === resolved.end);
        if (!node) return;
        const at = reference.node;
        reach(node, { how: reference.how, file: reference.file, start: at.getStart(), end: at.end, node: at });
      });
    }
    this.run = run;
    return run;
  }

  /** Calls and JSX renders of named things in a node; inside functions too when `deep`. */
  private collect(root: Ast.Node, file: string, out: { node: Ast.Node; file: string; how: 'called' | 'rendered' }[], deep: boolean) {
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
    return `${unit.getSourceFile().fileName}:${unit.pos}`;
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

  /** The unit of a top-level statement that a node is in. */
  private unitAt(node: Ast.Node): Unit | undefined {
    const units = this.unitsOf(this.topOf(node));
    if (units.length <= 1) return units[0];
    let at: Ast.Node | undefined = node;
    while (at && !units.includes(at)) at = at.parent;
    return at;
  }

  private nameOf(unit: Unit): string | undefined {
    const name = (unit as { name?: Ast.Node }).name;
    return name && name.kind === this.kind.Identifier ? (name as Ast.Identifier).text : undefined;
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
    for (const file of this.host.sourceFiles()) {
      const source = this.host.sourceFileOf(file);
      if (!source || file === this.host.generatedPath) continue;
      const identifiers: Ast.Identifier[] = [];
      const visit = (node: Ast.Node) => {
        if (node.kind === k.ImportSpecifier) {
          const specifier = node as Ast.ImportSpecifier;
          if (names.has((specifier.propertyName ?? specifier.name).text)) names.add(specifier.name.text);
        }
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
        if (parent.kind === k.ImportSpecifier || parent.kind === k.ExportSpecifier) continue;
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
      edits.push({ file: sourceFile.fileName, start: 0, end: 0, text: "import { cache } from 'react';\n" });
    }
    return { description: 'Make a client per request with React\'s cache()', edits };
  }

  /** The hooks the server runs in a module, and a module-level `connect()` in it. */
  findings(sourceFile: Ast.SourceFile): ServerFinding[] {
    const reached = this.serverModules().get(sourceFile.fileName);
    if (reached === undefined) return [];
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
          // At the top of the module: it runs when the server loads it.
          const reach = reached && { how: 'imported' as const, file: reached.file, start: reached.node.getStart(), end: reached.node.end, node: reached.node };
          findings.push({ code: 'hook', start, end: candidate.call.end, name: symbol.name, reach: reach ?? undefined });
          return;
        }
        const unit = this.unitAt(candidate.call);
        const how = unit && this.serverRun().get(this.keyOf(unit));
        if (!unit || how === undefined) return;
        findings.push({ code: 'hook', start, end: candidate.call.end, name: symbol.name, unit: this.nameOf(unit) ?? 'the default export', reach: how ?? undefined });
      } else if (symbol.name === CONNECT && candidate.top) {
        findings.push({ code: 'connect', start, end: candidate.call.end, name: symbol.name, fix: this.perRequestFix(sourceFile, candidate.call) });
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
