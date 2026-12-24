/**
 * The imports of compiled code: what a variable's value needs from another module, the runtime's entry, and names that
 * are taken.
 */
import { dirname, relative } from 'node:path';
import type { Ast, Sync } from '../../checker/backend.ts';
import { CONNECT, DEFINE_PAGES, DEFINE_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type VariableDef, type AmbientBinding, type AmbientSource, ambientBindingKey } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { same } from '../../shared/node-keys.ts';
import { CallSpreads } from '../spreads/call-spreads.ts';
import { OPERATION_ENTRIES, WATCHED_IMPORTS } from '../analyze-tables.ts';
import type { Edit } from '../analysis-results.ts';

export abstract class CompiledImports extends CallSpreads {
  /** Names the transform introduces, made unique in this module (see `binding`). */
  protected bindings = new Map<string, string>();
  /** The imports compiled code adds for ambient values, by binding (see `ambientName`). */
  private ambientImported = new Map<string, { name: string; from: string; specifier: string }>();
  /** A name compiled code introduces (`$tactiqlVerify`, an artifact, a page parameter), unique in this module (in `CompiledCalls`). */
  abstract binding(base: string): string;

  /**
   * An operation's variables as this module computes them: an ambient value (see
   * `AmbientValue`) reads its bindings under the names this module has for them, adding
   * the imports `ambientImports` declares. A page of `startPages()` computes its variables
   * when it is requested: there, ambient values are computed as the component renders.
   */
  ambientVariables(variables: readonly VariableDef[]): VariableDef[] {
    return variables.map((variable) => (variable.ambient ? { ...variable, expr: this.ambientText(variable.ambient) } : variable));
  }

  private ambientText(source: AmbientSource): string {
    const names = source.bindings.map((binding) => this.ambientLocal(binding));
    return source.template.map((part) => (typeof part === 'number' ? names[part]! : part)).join('');
  }

  /** The name a binding of an ambient value has here: its own in its module, a global's, or an import's. */
  private ambientLocal(binding: AmbientBinding): string {
    // An object a module exports as its default has no name there: that module imports itself.
    if ((binding.file === this.file && binding.local !== 'default') || (binding.file === undefined && binding.module === undefined)) return binding.local;
    const key = ambientBindingKey(binding);
    const known = this.ambientImported.get(key);
    // `this.binding` reserves a name per base: two bindings named alike get their own.
    if (known) return known.name;
    let base = `$tactiql_${graphqlName(binding.local)}`;
    for (let suffix = 2; this.bindings.has(base); suffix++) base = `$tactiql_${graphqlName(binding.local)}_${suffix}`;
    const name = this.binding(base);
    const from = binding.module ?? this.relativeSpecifier(binding.file!);
    this.ambientImported.set(key, { name, from, specifier: `${binding.export} as ${name}` });
    return name;
  }

  /** The imports `ambientVariables` needs, for the top of the compiled module. */
  ambientImports(): string {
    const byModule = new Map<string, string[]>();
    for (const { from, specifier } of this.ambientImported.values()) byModule.set(from, [...(byModule.get(from) ?? []), specifier]);
    return [...byModule].map(([from, specifiers]) => `import { ${specifiers.join(', ')} } from ${JSON.stringify(from)};`).join('');
  }

  /**
   * How this module imports another module of the project: relative, with the file's
   * extension when the module writes its own relative imports with one, else without.
   */
  private relativeSpecifier(file: string): string {
    const k = this.kind;
    const withExtension = this.sourceFile.statements.some((statement) => {
      if (statement.kind !== k.ImportDeclaration && statement.kind !== k.ExportDeclaration) return false;
      const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
      return !!specifier && specifier.kind === k.StringLiteral && /^\.\.?\/.*\.[cm]?[jt]sx?$/.test((specifier as Ast.StringLiteral).text);
    });
    let path = relative(dirname(this.file), file).split('\\').join('/');
    if (!withExtension) path = path.replace(/\.(?:d\.)?[cm]?[jt]sx?$/, '');
    return path.startsWith('.') ? path : `./${path}`;
  }

  /**
   * TACTIQL1353: the entries this module imports (`startQuery`, `startPages`, ...) are the
   * generated module's only if their import resolves to it, and they are typed only if its
   * own type imports from `@tactiql/runtime` resolve (the checker's TS2307 in the generated
   * module, which `tactiql check` does not show). Otherwise a call of one compiles no
   * query, or what it returns is typed any and the reads of it are not followed: either way
   * fields the code reads would be missing at run time, with nothing said.
   */
  protected checkGeneratedImports(): void {
    const k = this.kind;
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      if (!clause || clause.phaseModifier !== undefined || clause.namedBindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      const names = (clause.namedBindings as Ast.NamedImports).elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => this.nameOfProperty(element.propertyName ?? element.name));
      const entry = [...OPERATION_ENTRIES].find((name) => names.includes(name));
      if (entry === undefined) continue;
      const specifier = declaration.moduleSpecifier as Ast.StringLiteral;
      const module = this.symbolAt(specifier);
      if (!module) {
        const generated = this.relativeSpecifier(this.host.generatedFile);
        this.report('error', codes.unresolvedRuntime, specifier,
          `"${specifier.text}" does not resolve, so the compiler cannot tell that ${entry}() is the one tactiql generates, and compiles no ` +
          `query from this module. Import it from the generated schema module, "${generated}" from here (run tactiql codegen if it is not ` +
          `written yet), or map "${specifier.text}" to it in tsconfig.json's paths.`, { recipe: 'import-generated' });
        continue;
      }
      if (!module.declarations.some((handle) => handle.path === this.host.generatedPath)) continue;
      const runtime = this.unresolvedRuntime(module.declarations.find((handle) => handle.path === this.host.generatedPath)!);
      if (runtime === undefined) continue;
      this.report('error', codes.unresolvedRuntime, specifier,
        `${entry}() comes from "${specifier.text}", the generated schema module, which imports its types from "${runtime}", and that ` +
        `does not resolve from there: what ${entry}() returns is then typed any, so the compiler cannot follow what this module reads ` +
        'of it, and those fields would be missing from its queries at run time. Install @tactiql/runtime where the generated module can ' +
        `resolve it (the version of tactiql), or map "${runtime}" to it in tsconfig.json's paths.`, { recipe: 'install-runtime' });
    }
  }

  /**
   * The first type import of the generated module that does not resolve. (One that resolves
   * to a module without the runtime's exports, `declare module` with no body too, is an error
   * when the compiler starts: `Compiler.checkRuntime`.)
   */
  private unresolvedRuntime(generated: Sync.Symbol['declarations'][number]): string | undefined {
    const k = this.kind;
    const file = generated.resolve();
    if (file?.kind !== k.SourceFile) return undefined;
    for (const statement of (file as unknown as Ast.SourceFile).statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      if (declaration.importClause?.phaseModifier !== k.TypeKeyword || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      if (!this.symbolAt(declaration.moduleSpecifier)) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /**
   * The imports of the generated module that compiled code no longer needs from it:
   * `defineQuery` is compiled away (kept as a type, for `typeof defineQuery`), and
   * `connect` comes from the framework-free core (`core`), the same function. A module of
   * definitions, or a script that only connects, then loads no view library, whatever
   * runtime the generated module binds its hooks to.
   */
  importEdits(core: string | undefined): Edit[] {
    const k = this.kind;
    const out: Edit[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      if (clause && clause.phaseModifier === undefined && !clause.name && clause.namedBindings?.kind === k.NamespaceImport) {
        const edits = this.namespaceImportEdits(declaration, clause.namedBindings as Ast.NamespaceImport, core);
        if (edits) out.push(...edits);
        continue;
      }
      // `import type { ... }` and `import defer` (a phase modifier) stay as written.
      if (!clause || clause.phaseModifier !== undefined || clause.name || clause.namedBindings?.kind !== k.NamedImports) continue;
      const kept: string[] = [];
      const types: string[] = [];
      const moved: string[] = [];
      let changed = false;
      for (const specifier of (clause.namedBindings as Ast.NamedImports).elements) {
        const text = this.text(specifier);
        if (specifier.isTypeOnly) {
          types.push(text.replace(/^type\s+/, ''));
          continue;
        }
        // Only a name the generated module exports as defineQuery or connect is resolved.
        const exported = (specifier.propertyName ?? specifier.name) as Ast.Node;
        if (!WATCHED_IMPORTS.has(this.text(exported))) {
          kept.push(text);
          continue;
        }
        let symbol = this.symbolAt(specifier.name);
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
        const generated = symbol?.declarations.some((handle) => handle.path === this.host.generatedPath) ? symbol!.name : undefined;
        if (generated === DEFINE_QUERY || generated === DEFINE_PAGES) types.push(text);
        else if (generated === CONNECT && core) moved.push(text);
        else {
          kept.push(text);
          continue;
        }
        changed = true;
      }
      if (!changed) continue;
      const from = this.text(declaration.moduleSpecifier);
      const parts: string[] = [];
      if (moved.length) parts.push(`import { ${moved.join(', ')} } from ${JSON.stringify(core)};`);
      if (kept.length) parts.push(`import { ${[...kept, ...types.map((text) => `type ${text}`)].join(', ')} } from ${from};`);
      else if (types.length) parts.push(`import type { ${types.join(', ')} } from ${from};`);
      out.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    }
    return out;
  }

  /**
   * `import * as graphql from './graphql'` of the generated module, used only as
   * `graphql.defineQuery(...)` (compiled away), `graphql.connect` (taken from the core) and
   * in types: it becomes `import type * as graphql`, and `graphql.connect` the core's, so
   * the module loads no view library, as with named imports. Any other use keeps it.
   */
  private namespaceImportEdits(declaration: Ast.ImportDeclaration, namespace: Ast.NamespaceImport, core: string | undefined): Edit[] | undefined {
    const k = this.kind;
    const name = namespace.name as Ast.Identifier;
    let symbol = this.symbolAt(name);
    if (!symbol || !(symbol.flags & this.host.backend.sync.SymbolFlags.Alias)) return undefined;
    symbol = this.facts.aliased(symbol);
    if (!symbol.declarations.some((handle) => handle.path === this.host.generatedPath)) return undefined;
    const uses: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name)) uses.push(node as Ast.Identifier);
      node.forEachChild(visit);
    };
    for (const statement of this.sourceFile.statements) if (!same(statement, declaration)) visit(statement);
    this.prefetchSymbols(uses);
    const edits: Edit[] = [];
    const connect = core && this.binding('$tactiqlConnect');
    let connected = false;
    for (const use of uses) {
      const own = this.symbolAt(use);
      // Another binding of the same name (a parameter, a local) is not a use.
      if (!own || !same(own.declarations[0]?.resolve(), namespace)) continue;
      const parent = use.parent!;
      // `graphql.Client`, `typeof graphql.defineQuery`: a type, which `import type` keeps.
      if (parent.kind === k.QualifiedName) continue;
      if (parent.kind !== k.PropertyAccessExpression || !same((parent as Ast.PropertyAccessExpression).expression, use)) return undefined;
      const member = this.text((parent as Ast.PropertyAccessExpression).name);
      if ((member === DEFINE_QUERY || member === DEFINE_PAGES) && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) continue;
      if (member === CONNECT && connect) {
        edits.push({ start: parent.getStart(this.sourceFile), end: parent.end, text: connect });
        connected = true;
        continue;
      }
      return undefined;
    }
    const from = this.text(declaration.moduleSpecifier);
    const parts = [`import type * as ${name.text} from ${from};`];
    if (connected) parts.push(`import { ${CONNECT} as ${connect} } from ${JSON.stringify(core)};`);
    edits.push({ start: declaration.getStart(this.sourceFile), end: declaration.end, text: parts.join(' ') });
    return edits;
  }

  /** The names a binding pattern binds, in order: `{ a, b: { c = 1 }, ...rest }` binds a, c and rest. */
  protected namesBound(name: Ast.Node): Ast.Identifier[] {
    const k = this.kind;
    if (name.kind === k.Identifier) return [name as Ast.Identifier];
    if (name.kind !== k.ObjectBindingPattern && name.kind !== k.ArrayBindingPattern) return [];
    return (name as Ast.ObjectBindingPattern).elements.flatMap((element) =>
      element.kind === k.BindingElement && (element as Ast.BindingElement).name ? this.namesBound((element as Ast.BindingElement).name!) : []);
  }
}
