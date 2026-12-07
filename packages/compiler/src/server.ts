/**
 * React Server Components (`serverComponents: true`): which modules are server modules,
 * what may not run there, and what development builds check where data crosses to the
 * client. React's rule: a module is a server module unless it starts with `'use client'`
 * or every import path to it from a server module passes through one that does. The roots
 * are the modules nothing in the project imports (a Next.js page or layout is imported by
 * the framework), except test files.
 */
import type { Entry, Edit, FnNode } from './analyze.ts';
import type { Ast, Backend, Sync } from './backend.ts';
import { CONNECT, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION, USE_ACTION } from './codegen.ts';
import type { TypeFacts } from './facts.ts';

export interface ServerHost {
  readonly backend: Backend;
  readonly checker: Sync.Checker;
  readonly facts: TypeFacts;
  readonly generatedPath: string;
  sourceFiles(): string[];
  sourceFileOf(file: string): Ast.SourceFile | undefined;
  entryFor(fn: FnNode): Entry | undefined;
}

/** The hooks of the generated module: none of them can run in a server component. */
const HOOKS = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, USE_ACTION]);

/** Files that only tests import or run: never a server component's root. */
const TEST_FILE = /(^|\/)(__tests__|__mocks__)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/;

/** A finding of this module, before it becomes a diagnostic. */
export interface ServerFinding {
  code: 'hook' | 'connect';
  start: number;
  end: number;
  name: string;
  /** For a hook: the import that makes this module a server module, and the module it is in. */
  importer?: { file: string; start: number; end: number; node: Ast.Node } | undefined;
}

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
    const files = this.host.sourceFiles();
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
   * Whether what this module compiles to can depend on which modules import it: it calls
   * something that may be a hook or `connect`, which is a finding when a server module
   * reaches it with no `'use client'` module on the way (see `findings`). Its own text
   * says so.
   */
  dependsOnImporters(sourceFile: Ast.SourceFile): boolean {
    return this.named(sourceFile).length > 0;
  }

  /** The hooks a server module calls, and a module-level `connect()` in it. */
  findings(sourceFile: Ast.SourceFile): ServerFinding[] {
    const reached = this.serverModules().get(sourceFile.fileName);
    const via = reached ?? undefined;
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
        const importer = via && { file: via.file, start: via.node.getStart(), end: via.node.end, node: via.node };
        findings.push({ code: 'hook', start, end: candidate.call.end, name: symbol.name, importer });
      } else if (symbol.name === CONNECT && candidate.top) {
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
