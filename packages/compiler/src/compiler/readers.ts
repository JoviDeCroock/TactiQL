/**
 * Who reads a hook, a context or a signal, and which modules name a variable or an export.
 */
import '../analysis/analysis-frames.ts';
import { isPackagePath } from '../analysis/builtins.ts';
import { readSourceText } from '../shared/source-text.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { same } from '../shared/node-keys.ts';
import { type FnNode } from '../analysis/analysis-types.ts';
import { type Consumer, type LiveQuery, type Passed } from '../analysis/analysis-results.ts';
import { CallerIndex, DEFAULT_READ, isIdentifierName } from '../project/callers.ts';
import { type Ast } from '../checker/backend.ts';
import { configFileOf, signalsFix } from '../project/config.ts';
import { mayImport, type ExportNames } from '../project/import-names.ts';
import { namespaceUses } from '../project/namespace-names.ts';
import { type Fix } from '../diagnostics/diagnostics.ts';
import { sortConsumers } from './compiler-types.ts';
import { CompilerState } from './compiler-state.ts';

export abstract class Readers extends CompilerState {
  protected abstract analysisOf(file: string): ModuleAnalysis | undefined;
  /** The caller index, brought up to date with this snapshot's files (in `CallSites`). */
  protected abstract callerIndex(): CallerIndex;

  /**
   * The direct calls of a function across the project, each named by its caller's module
   * (`ModuleAnalysis.consumerBase` alone decides whether a call runs it). Only modules
   * that can name the function are asked: those whose text holds a name it is visible
   * under (its own, or one a module exports it as, found through export tables), and,
   * where a module exports it as `default` or `export =`, the modules importing that one
   * and those reading a `.default` property. See `CallerIndex` for why that is all of them.
   */
  consumersOf(fn: FnNode): readonly Consumer[] {
    const k = this.backend.ast.SyntaxKind;
    // Callers are found by declaration: the function itself, or what holds it.
    let name: string | undefined;
    // A name that is not written (`[key]() {}`) may be any name: every module is a candidate.
    let anyName = false;
    // A function literal handed to a call or a JSX attribute: only its own module can call it.
    let ownModule = false;
    // The function a `useAction(fn)` is called in, whose callers may get `run` from it.
    let action: Ast.Node | undefined;
    const isFn = (node: Ast.Node) => node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction || node.kind === k.MethodDeclaration;
    const nameOf = (named: Ast.Node | undefined) => {
      if (named && (named.kind === k.Identifier || named.kind === k.StringLiteral || named.kind === k.NumericLiteral)) name = (named as Ast.Identifier).text;
      // A private name (`#use`) is only called in its own class, an unnamed function is found through export tables.
      else if (named && named.kind !== k.PrivateIdentifier) anyName = true;
    };
    if (fn.kind === k.FunctionDeclaration || fn.kind === k.MethodDeclaration) {
      nameOf(fn.name);
    } else {
      // A function literal, through what `calledFunctions` looks through.
      let child: Ast.Node = fn;
      let node = fn.parent;
      while (
        node &&
        (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.AsExpression ||
          node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression ||
          (node.kind === k.ConditionalExpression && child !== (node as Ast.ConditionalExpression).condition))
      ) {
        child = node;
        node = node.parent;
      }
      // A definition's callback: found by the name of the definition (`issue` in `const issue = defineQuery(...)`).
      // A module-level `computed(fn)`: by the name of the signal, which other modules read.
      if (node?.kind === k.CallExpression && (same(this.analysisOf(fn.getSourceFile().fileName)?.definitionOf(node), fn) || this.isComputedOf(node, fn))) {
        node = node.parent;
        while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression)) node = node.parent;
      }
      if (node?.kind === k.VariableDeclaration) {
        // A binding pattern's names are not followed to the function by any caller.
        const variable = node as Ast.VariableDeclaration;
        if (variable.name.kind === k.Identifier) name = (variable.name as Ast.Identifier).text;
      } else if (node?.kind === k.PropertyAssignment || node?.kind === k.PropertyDeclaration) {
        nameOf((node as Ast.PropertyAssignment).name);
      } else if (node?.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.Identifier &&
        ((node as Ast.CallExpression).expression as Ast.Identifier).text === 'useAction') {
        // `const [run] = useAction(fn)`: called through `run`, in its own module, or by the
        // callers of the function it is in, which may hand `run` back (`return { run, pending }`).
        let owner = node.parent;
        while (owner && !isFn(owner)) owner = owner.parent;
        if (owner) {
          action = owner;
          const named = (owner as Ast.FunctionDeclaration).name;
          if (owner.kind === k.FunctionDeclaration) nameOf(named);
          else {
            let held = owner.parent;
            while (held && (held.kind === k.ParenthesizedExpression || held.kind === k.AsExpression || held.kind === k.SatisfiesExpression || held.kind === k.CallExpression)) held = held.parent;
            if (held?.kind === k.VariableDeclaration && (held as Ast.VariableDeclaration).name.kind === k.Identifier) name = ((held as Ast.VariableDeclaration).name as Ast.Identifier).text;
          }
        }
      } else if (
        ((node?.kind === k.CallExpression || node?.kind === k.NewExpression) && (node as Ast.CallExpression).arguments?.some((argument) => same(argument, child))) ||
        (node?.kind === k.JsxExpression && same((node as Ast.JsxExpression).expression, child))
      ) {
        // `todos.map((t) => ...)`, `<Row render={(t) => ...} />`: a call of another module
        // runs a function only by a name that leads to its declaration, through `const`s
        // and properties of object literals (`callsFunction`), and no name
        // leads to a literal written as an argument: only its own module can call it.
        ownModule = true;
      } else if (node?.kind !== k.ExportAssignment) {
        anyName = true;
      }
    }
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}:${fn.kind}`;
    return this.consumers.get(key, () => {
      const found = new Map<string, Consumer & { start: number }>();
      const files = ownModule
        ? [fn.getSourceFile().fileName]
        : this.modulesNaming(fn, name, anyName, (declaration) => this.denotes(declaration, fn) || (!!action && this.denotes(declaration, action as FnNode)));
      for (const file of files) {
        // The caller's module decides whether it reads through the call, and names it.
        const analysis = this.analysisOf(file);
        if (!analysis) continue;
        for (const { base, start } of analysis.callersOf(fn)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
        // Reads of a module-level `computed(fn)` in other modules.
        for (const { base, start } of analysis.computedReadersOf(fn)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
      }
      this.liveReaders(fn, files, found);
      const consumers = sortConsumers(found);
      return consumers;
    });
  }

  /**
   * The reads of a context that carries schema data across the project (`useContext(Ctx)`,
   * `use(Ctx)`, `<Ctx.Consumer>`), each named by its reader's module: its providers spread
   * them. Found like the callers of a function, by the names the context is visible under.
   */
  contextReadersOf(declaration: Ast.VariableDeclaration): readonly Consumer[] {
    const key = `context:${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}`;
    return this.consumers.get(key, () => {
      const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
      const found = new Map<string, Consumer & { start: number }>();
      for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
        const analysis = this.analysisOf(file);
        if (!analysis) continue;
        for (const { base, start } of analysis.contextReadersOf(declaration)) found.set(`${analysis.file}#${base}`, { file: analysis.file, base, start });
      }
      const readers = sortConsumers(found);
      return readers;
    });
  }

  get signals(): boolean {
    return this.config.signals;
  }

  signalsFix(): Fix | undefined {
    const file = configFileOf(this.config);
    return file ? signalsFix(file, readSourceText(file)) : undefined;
  }

  liveOf(declaration: Ast.VariableDeclaration): LiveQuery | undefined {
    return this.analysisOf(declaration.getSourceFile().fileName)?.liveOf(declaration);
  }

  computedOf(declaration: Ast.VariableDeclaration): FnNode | undefined {
    return this.analysisOf(declaration.getSourceFile().fileName)?.computedOf(declaration);
  }

  /**
   * What reads a definition's result through its live queries (`const todo = api.live(definition, arg)`),
   * across the project: the references to each, named by their module.
   */
  private liveReaders(fn: FnNode, files: readonly string[], found: Map<string, Consumer & { start: number }>): void {
    for (const file of files) {
      const analysis = this.analysisOf(file);
      if (!analysis) continue;
      for (const live of analysis.livesOf(fn)) {
        const name = (live.name as Ast.Identifier).text;
        for (const reader of this.liveModules(live, name)) {
          const readers = this.analysisOf(reader);
          if (!readers) continue;
          for (const { base, start } of readers.liveReadersOf(live)) found.set(`${readers.file}#${base}`, { file: readers.file, base, start });
        }
      }
    }
  }

  /** Whether a call is the module-level `computed(fn)` a `const` holds. */
  private isComputedOf(call: Ast.Node, fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    let node = call.parent;
    while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression)) node = node.parent;
    if (node?.kind !== k.VariableDeclaration) return false;
    return same(this.analysisOf(fn.getSourceFile().fileName)?.computedOf(node as Ast.VariableDeclaration), fn);
  }

  /** The modules that provide a context that carries schema data, whose queries its readers add to. */
  contextProvidersOf(declaration: Ast.VariableDeclaration): readonly string[] {
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}`;
    return this.providers.get(key, () => {
      const name = declaration.name.kind === this.backend.ast.SyntaxKind.Identifier ? (declaration.name as Ast.Identifier).text : undefined;
      const files = new Set<string>();
      for (const file of this.modulesNaming(declaration, name, false, (other) => same(other, declaration))) {
        const analysis = this.analysisOf(file);
        if (analysis?.providesContext(declaration)) files.add(analysis.file);
      }
      const providers = [...files].sort();
      return providers;
    });
  }

  contextFunctionsOf(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}:${declaration.end}:${path.join('.')}`;
    // (Asked again while it is worked out, through a provider reading the context it provides: nothing more.)
    return this.contextFunctions.get(key, () => {
      const out: Passed = { fns: [], params: [] };
      for (const file of this.contextProvidersOf(declaration)) {
        const passed = this.analysisOf(file)?.contextFunctions(declaration, path);
        if (!passed) continue;
        for (const fn of passed.fns) if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
        out.params.push(...passed.params);
        out.unknown ??= passed.unknown;
      }
      return out;
    }, { value: { fns: [], params: [] } });
  }

  /**
   * The modules that can name a declaration: its own, those whose text holds a name it is
   * visible under (its own, or one a module exports it as, found through export tables),
   * and, where a module exports it as `default` or `export =`, the modules importing that
   * one and those reading a `.default` property. See `CallerIndex` for why that is all of them.
   */
  /**
   * The modules that may read a live query: those naming it, and those naming a module-level
   * alias of it or of its signals another module exports (`export const data = current.data`).
   */
  private liveModules(live: Ast.VariableDeclaration, name: string): string[] {
    this.projectWideLookup = true;
    const modules = new Set(this.modulesNaming(live, name, false, (other) => same(other, live)));
    const queue = [...modules];
    const seen = new Set<Ast.Node>();
    while (queue.length) {
      const file = queue.pop()!;
      for (const entry of this.exportsOf(file)) {
        const declaration = entry.declaration;
        if (seen.has(declaration)) continue;
        seen.add(declaration);
        const holder = this.analysisOf(declaration.getSourceFile().fileName)?.liveAliasOf(declaration);
        if (!holder || !same(holder.declaration, live)) continue;
        for (const reader of this.modulesNaming(declaration, entry.name, false, (other) => same(other, declaration))) {
          if (modules.has(reader)) continue;
          modules.add(reader);
          queue.push(reader);
        }
      }
    }
    return [...modules];
  }

  private modulesNaming(origin: Ast.Node, name: string | undefined, anyName: boolean, denotes: (declaration: Ast.Node) => boolean): string[] {
    return this.modulesSpelling(origin, name, anyName, denotes).files;
  }

  /**
   * The modules that can name a variable, in a stable order: its own, and those whose imports may bring it in (see
   * `mayImport`). `modulesNaming` finds every module that writes its name, whatever the name is there.
   */
  protected modulesNamingVariable(variable: Ast.VariableDeclaration): string[] {
    const k = this.backend.ast.SyntaxKind;
    const home = variable.getSourceFile().fileName;
    const name = variable.name.kind === k.Identifier ? (variable.name as Ast.Identifier).text : undefined;
    const { files, exported } = this.modulesSpelling(variable, name, false, (other) => same(other, variable));
    if (!exported.names.size && !exported.whole) return [home];
    // Under the name of a namespace too: `ns.columns` after `import { ns } from './barrel'`.
    const spaces = namespaceUses(k, home, (file) => this.callerIndex().importersOf(file), (file) => this.program.getSourceFile(file));
    const names = { names: new Set([...exported.names, ...spaces.names]), whole: exported.whole };
    return [...new Set([...files, ...spaces.whole])].filter((file) => {
      const sourceFile = file === home ? undefined : this.program.getSourceFile(file);
      return !sourceFile || mayImport(k, sourceFile, names);
    }).sort();
  }

  /** `modulesNaming`, with the names the declaration is exported under. */
  private modulesSpelling(origin: Ast.Node, name: string | undefined, anyName: boolean, denotes: (declaration: Ast.Node) => boolean): { files: string[]; exported: ExportNames } {
    const index = this.callerIndex();
    const source = origin.getSourceFile();
    if (anyName || source.isDeclarationFile || !source.externalModuleIndicator || source.moduleAugmentations.length || source.ambientModuleNames.length || source.fileName === this.config.output || isPackagePath(source.fileName)) {
      this.projectWideLookup = true;
    }
    const names = new Set<string>();
    const exportedAs = new Set<string>();
    let whole = false;
    const visited = new Set<string>();
    const queue: string[] = [];
    const visit = (file: string) => {
      if (visited.has(file)) return;
      visited.add(file);
      queue.push(file);
    };
    const addName = (named: string) => {
      if (names.has(named)) return;
      names.add(named);
      // A number's spelling varies (`x[0x1]`); any other name that is not an identifier is written as a string.
      const identifier = isIdentifierName(named);
      if (identifier) {
        let origins = this.callerNames.get(named);
        if (!origins) this.callerNames.set(named, (origins = new Set()));
        origins.add(source.fileName);
      } else {
        this.projectWideLookup = true;
      }
      const files = identifier ? index.filesWith(named) : /^[0-9]/.test(named) ? index.allFiles() : index.filesContaining(named);
      for (const file of files) visit(file);
    };
    visit(origin.getSourceFile().fileName);
    if (name !== undefined) addName(name);
    if (anyName) for (const file of index.allFiles()) visit(file);
    while (queue.length) {
      const file = queue.pop()!;
      for (const entry of this.exportsOf(file)) {
        if (entry.name === 'export=') whole = true;
        if (!denotes(entry.declaration)) continue;
        exportedAs.add(entry.name);
        if (entry.name === 'default' || entry.name === 'export=') {
          this.projectWideLookup = true;
          // Imported without its name (`import x from`, `import x = require()`): by the modules importing this one.
          const importers = entry.module !== undefined ? index.importersOfSpecifier(entry.module) : index.importersOf(file);
          for (const importer of importers) visit(importer);
          for (const reader of index.filesWith(DEFAULT_READ)) visit(reader);
        } else {
          addName(entry.name);
        }
      }
    }
    return { files: [...visited], exported: { names: exportedAs, whole } };
  }

  /**
   * Whether a declaration a module exports is `fn`, or holds it as callers follow one
   * (see `calledFunctions`): a `const`, `export =` / `export default` of an expression,
   * or a CommonJS assignment (`module.exports = useHook`).
   */
  protected denotes(declaration: Ast.Node, fn: FnNode): boolean {
    if (same(declaration, fn)) return true;
    const k = this.backend.ast.SyntaxKind;
    const value =
      declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer
      : declaration.kind === k.ExportAssignment ? (declaration as Ast.ExportAssignment).expression
      : declaration.kind === k.BinaryExpression ? (declaration as Ast.BinaryExpression).right
      : undefined;
    if (!value) return false;
    const analysis = this.analysisOf(declaration.getSourceFile().fileName);
    return !!analysis?.calledFunctions(value)?.some((other) => same(other, fn)) || same(analysis?.definitionOf(value), fn);
  }

  /**
   * What a module makes visible to other modules, by name: its exports (aliases
   * resolved to their declarations) and `export =`, the exports of namespaces it
   * declares (`M.renamed`), those of the ambient modules it declares (`module` is their
   * name), and the global declarations of a script or of `declare global`.
   */
  protected exportsOf(file: string): readonly { name: string; declaration: Ast.Node; module?: string }[] {
    return this.exportTables.get(file, () => {
      const k = this.backend.ast.SyntaxKind;
      const { SymbolFlags } = this.backend.sync;
      type Entry = { name: string; declaration: Ast.Node; module?: string };
      const table: Entry[] = [];
      const push = (name: string, declaration: Ast.Node, module: string | undefined) =>
        table.push(module === undefined ? { name, declaration } : { name, declaration, module });
      const expanded = new Set<Ast.Node>();
      /** Pushes the exports of a module or namespace; false when it has no symbol (a script). */
      const addExports = (owner: Ast.Node, module: string | undefined): boolean => {
        const symbol = this.checker.getSymbolOfNode(owner);
        if (!symbol) return false;
        for (const exported of this.checker.getExportsOfModule(symbol)) {
          const target = exported.flags & SymbolFlags.Alias ? this.facts.aliased(exported) : exported;
          for (const handle of target?.declarations ?? []) {
            const declaration = handle.resolve();
            if (!declaration) continue;
            push(exported.name, declaration, module);
            // Its own namespace's members are visible as its properties, under their names.
            if (isNamespace(declaration) && declaration.getSourceFile().fileName === file) addNamespace(declaration);
          }
        }
        return true;
      };
      const isNamespace = (node: Ast.Node) => node.kind === k.ModuleDeclaration && (node as Ast.ModuleDeclaration).name.kind === k.Identifier;
      const addNamespace = (namespace: Ast.Node) => {
        if (expanded.has(namespace)) return;
        expanded.add(namespace);
        addExports(namespace, undefined);
      };
      const statementsOf = (declaration: Ast.ModuleDeclaration): readonly Ast.Statement[] =>
        declaration.body?.kind === k.ModuleBlock ? (declaration.body as Ast.ModuleBlock).statements : [];
      /** `export =` among a module's statements, which export tables leave out. */
      const addExportEquals = (statements: readonly Ast.Statement[], module: string | undefined) => {
        for (const statement of statements) {
          if (statement.kind === k.ExportAssignment && (statement as Ast.ExportAssignment).isExportEquals) push('export=', statement, module);
          // CommonJS: `module.exports = useHook`.
          if (statement.kind !== k.ExpressionStatement) continue;
          const assignment = (statement as Ast.ExpressionStatement).expression;
          if (assignment.kind !== k.BinaryExpression || (assignment as Ast.BinaryExpression).operatorToken.kind !== k.EqualsToken) continue;
          const left = (assignment as Ast.BinaryExpression).left;
          if (left.kind !== k.PropertyAccessExpression || (left as Ast.PropertyAccessExpression).name.text !== 'exports') continue;
          const object = (left as Ast.PropertyAccessExpression).expression;
          if (object.kind === k.Identifier && (object as Ast.Identifier).text === 'module') push('export=', assignment, module);
        }
      };
      /** Declarations that are global: in a script, or in `declare global`. */
      const addGlobals = (statements: readonly Ast.Statement[]) => {
        for (const statement of statements) {
          if (statement.kind === k.FunctionDeclaration && (statement as Ast.FunctionDeclaration).name) {
            push((statement as Ast.FunctionDeclaration).name!.text, statement, undefined);
          } else if (statement.kind === k.VariableStatement) {
            for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
              if (declaration.name.kind === k.Identifier) push((declaration.name as Ast.Identifier).text, declaration, undefined);
            }
          } else if (isNamespace(statement)) {
            push(((statement as Ast.ModuleDeclaration).name as Ast.Identifier).text, statement, undefined);
            addNamespace(statement);
          }
        }
      };
      const sourceFile = this.program.getSourceFile(file);
      if (sourceFile) {
        // A script has no module symbol (an ES or CommonJS module does): its declarations are global.
        const isModule = addExports(sourceFile, undefined);
        if (isModule) addExportEquals(sourceFile.statements, undefined);
        else addGlobals(sourceFile.statements);
        for (const statement of sourceFile.statements) {
          if (statement.kind !== k.ModuleDeclaration) continue;
          const declaration = statement as Ast.ModuleDeclaration;
          if (declaration.name.kind === k.StringLiteral) {
            const module = (declaration.name as Ast.StringLiteral).text;
            addExports(declaration, module);
            addExportEquals(statementsOf(declaration), module);
          } else if (isModule && (declaration.name as Ast.Identifier).text === 'global') {
            addGlobals(statementsOf(declaration));
          }
        }
      }
      return table;
    });
  }
}
