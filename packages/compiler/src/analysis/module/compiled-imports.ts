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
import { OPERATION_ENTRIES, WATCHED_IMPORTS } from '../analyze-tables.ts';
import type { Edit } from '../analysis-results.ts';
import type { ModuleAnalysis } from './module-analysis.ts';
import { bindingOf } from './compiled-calls.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { prefetchSymbols, symbolAt } from '../checker-access.ts';
import { reportAt, textOf } from '../syntax-helpers.ts';

/**
 * An operation's variables as this module computes them: an ambient value (see
 * `AmbientValue`) reads its bindings under the names this module has for them, adding
 * the imports `ambientImports` declares. A page of `startPages()` computes its variables
 * when it is requested: there, ambient values are computed as the component renders.
 */
export function ambientVariables(mod: ModuleAnalysis, variables: readonly VariableDef[]): VariableDef[] {
  return variables.map((variable) => (variable.ambient ? { ...variable, expr: ambientText(mod, variable.ambient) } : variable));
}

function ambientText(mod: ModuleAnalysis, source: AmbientSource): string {
  const names = source.bindings.map((binding) => ambientLocal(mod, binding));
  return source.template.map((part) => (typeof part === 'number' ? names[part]! : part)).join('');
}

/** The name a binding of an ambient value has here: its own in its module, a global's, or an import's. */
function ambientLocal(mod: ModuleAnalysis, binding: AmbientBinding): string {
  // An object a module exports as its default has no name there: that module imports itself.
  if ((binding.file === mod.file && binding.local !== 'default') || (binding.file === undefined && binding.module === undefined)) return binding.local;
  const key = ambientBindingKey(binding);
  const known = mod.ambientImported.get(key);
  // `this.binding` reserves a name per base: two bindings named alike get their own.
  if (known) return known.name;
  let base = `$tactiql_${graphqlName(binding.local)}`;
  for (let suffix = 2; mod.bindings.has(base); suffix++) base = `$tactiql_${graphqlName(binding.local)}_${suffix}`;
  const name = bindingOf(mod, base);
  const from = binding.module ?? relativeSpecifier(mod, binding.file!);
  mod.ambientImported.set(key, { name, from, specifier: `${binding.export} as ${name}` });
  return name;
}

/** The imports `ambientVariables` needs, for the top of the compiled module. */
export function ambientImports(mod: ModuleAnalysis): string {
  const byModule = new Map<string, string[]>();
  for (const { from, specifier } of mod.ambientImported.values()) byModule.set(from, [...(byModule.get(from) ?? []), specifier]);
  return [...byModule].map(([from, specifiers]) => `import { ${specifiers.join(', ')} } from ${JSON.stringify(from)};`).join('');
}

/**
 * How this module imports another module of the project: relative, with the file's
 * extension when the module writes its own relative imports with one, else without.
 */
function relativeSpecifier(mod: ModuleAnalysis, file: string): string {
  const k = mod.kind;
  const withExtension = mod.sourceFile.statements.some((statement) => {
    if (statement.kind !== k.ImportDeclaration && statement.kind !== k.ExportDeclaration) return false;
    const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
    return !!specifier && specifier.kind === k.StringLiteral && /^\.\.?\/.*\.[cm]?[jt]sx?$/.test((specifier as Ast.StringLiteral).text);
  });
  let path = relative(dirname(mod.file), file).split('\\').join('/');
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
export function checkGeneratedImports(mod: ModuleAnalysis): void {
  const k = mod.kind;
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    const clause = declaration.importClause;
    if (!clause || clause.phaseModifier !== undefined || clause.namedBindings?.kind !== k.NamedImports || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
    const names = (clause.namedBindings as Ast.NamedImports).elements
      .filter((element) => !element.isTypeOnly)
      .map((element) => nameOfProperty(mod, element.propertyName ?? element.name));
    const entry = [...OPERATION_ENTRIES].find((name) => names.includes(name));
    if (entry === undefined) continue;
    const specifier = declaration.moduleSpecifier as Ast.StringLiteral;
    const module = symbolAt(mod, specifier);
    if (!module) {
      const generated = relativeSpecifier(mod, mod.host.generatedFile);
      reportAt(mod, 'error', codes.unresolvedRuntime, specifier,
        `"${specifier.text}" does not resolve, so the compiler cannot tell that ${entry}() is the one tactiql generates, and compiles no ` +
        `query from this module. Import it from the generated schema module, "${generated}" from here (run tactiql codegen if it is not ` +
        `written yet), or map "${specifier.text}" to it in tsconfig.json's paths.`, { recipe: 'import-generated' });
      continue;
    }
    if (!module.declarations.some((handle) => handle.path === mod.host.generatedPath)) continue;
    const runtime = unresolvedRuntime(mod, module.declarations.find((handle) => handle.path === mod.host.generatedPath)!);
    if (runtime === undefined) continue;
    reportAt(mod, 'error', codes.unresolvedRuntime, specifier,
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
function unresolvedRuntime(mod: ModuleAnalysis, generated: Sync.Symbol['declarations'][number]): string | undefined {
  const k = mod.kind;
  const file = generated.resolve();
  if (file?.kind !== k.SourceFile) return undefined;
  for (const statement of (file as unknown as Ast.SourceFile).statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    if (declaration.importClause?.phaseModifier !== k.TypeKeyword || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
    if (!symbolAt(mod, declaration.moduleSpecifier)) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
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
export function importEdits(mod: ModuleAnalysis, core: string | undefined): Edit[] {
  const k = mod.kind;
  const out: Edit[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    const clause = declaration.importClause;
    if (clause && clause.phaseModifier === undefined && !clause.name && clause.namedBindings?.kind === k.NamespaceImport) {
      const edits = namespaceImportEdits(mod, declaration, clause.namedBindings as Ast.NamespaceImport, core);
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
      const text = textOf(mod, specifier);
      if (specifier.isTypeOnly) {
        types.push(text.replace(/^type\s+/, ''));
        continue;
      }
      // Only a name the generated module exports as defineQuery or connect is resolved.
      const exported = (specifier.propertyName ?? specifier.name) as Ast.Node;
      if (!WATCHED_IMPORTS.has(textOf(mod, exported))) {
        kept.push(text);
        continue;
      }
      let symbol = symbolAt(mod, specifier.name);
      if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
      const generated = symbol?.declarations.some((handle) => handle.path === mod.host.generatedPath) ? symbol!.name : undefined;
      if ((generated === DEFINE_QUERY || generated === DEFINE_PAGES) && !reexported(mod, (specifier.name as Ast.Identifier).text)) types.push(text);
      else if (generated === CONNECT && core) moved.push(text);
      else {
        kept.push(text);
        continue;
      }
      changed = true;
    }
    if (!changed) continue;
    const from = textOf(mod, declaration.moduleSpecifier);
    const parts: string[] = [];
    if (moved.length) parts.push(`import { ${moved.join(', ')} } from ${JSON.stringify(core)};`);
    if (kept.length) parts.push(`import { ${[...kept, ...types.map((text) => `type ${text}`)].join(', ')} } from ${from};`);
    else if (types.length) parts.push(`import type { ${types.join(', ')} } from ${from};`);
    out.push({ start: declaration.getStart(mod.sourceFile), end: declaration.end, text: parts.join(' ') });
  }
  return out;
}

/**
 * For a name in `export { name }` or `export { name as other }`: whether it exports the module's value `name`
 * (false: only its type, another module's name, or the name it is exported by). Undefined anywhere else.
 */
function exportsValue(mod: ModuleAnalysis, use: Ast.Identifier): boolean | undefined {
  const k = mod.kind;
  if (use.parent?.kind !== k.ExportSpecifier) return undefined;
  const specifier = use.parent as Ast.ExportSpecifier;
  const declaration = specifier.parent.parent as Ast.ExportDeclaration;
  return !specifier.isTypeOnly && !declaration.isTypeOnly && !declaration.moduleSpecifier && same(specifier.propertyName ?? specifier.name, use);
}

/** Whether the module exports the value it imports as `name` by an `export { name }`. */
const reexported = (mod: ModuleAnalysis, name: string): boolean =>
  mod.sourceFile.statements.some((statement) => {
    const clause = statement.kind === mod.kind.ExportDeclaration ? (statement as Ast.ExportDeclaration).exportClause : undefined;
    return clause?.kind === mod.kind.NamedExports && (clause as Ast.NamedExports).elements.some((each) => {
      const own = (each.propertyName ?? each.name) as Ast.Identifier;
      return own.text === name && !!exportsValue(mod, own);
    });
  });

/**
 * `import * as graphql from './graphql'` of the generated module, used only as
 * `graphql.defineQuery(...)` (compiled away), `graphql.connect` (taken from the core) and
 * in types: it becomes `import type * as graphql`, and `graphql.connect` the core's, so
 * the module loads no view library, as with named imports. Any other use keeps it.
 */
function namespaceImportEdits(mod: ModuleAnalysis, declaration: Ast.ImportDeclaration, namespace: Ast.NamespaceImport, core: string | undefined): Edit[] | undefined {
  const k = mod.kind;
  const name = namespace.name as Ast.Identifier;
  let symbol = symbolAt(mod, name);
  if (!symbol || !(symbol.flags & mod.host.backend.sync.SymbolFlags.Alias)) return undefined;
  symbol = mod.facts.aliased(symbol);
  if (!symbol.declarations.some((handle) => handle.path === mod.host.generatedPath)) return undefined;
  const uses: Ast.Identifier[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name.text && !same(node, name)) uses.push(node as Ast.Identifier);
    node.forEachChild(visit);
  };
  for (const statement of mod.sourceFile.statements) if (!same(statement, declaration)) visit(statement);
  prefetchSymbols(mod, uses);
  const edits: Edit[] = [];
  const connect = core && bindingOf(mod, '$tactiqlConnect');
  let connected = false;
  for (const use of uses) {
    const exported = exportsValue(mod, use);
    // `export { graphql }`: its own symbol is the export's, not the import's.
    if (exported) return undefined;
    if (exported === false) continue;
    const own = symbolAt(mod, use);
    // Another binding of the same name (a parameter, a local) is not a use.
    if (!own || !same(own.declarations[0]?.resolve(), namespace)) continue;
    const parent = use.parent!;
    // `graphql.Client`, `typeof graphql.defineQuery`: a type, which `import type` keeps.
    if (parent.kind === k.QualifiedName) continue;
    if (parent.kind !== k.PropertyAccessExpression || !same((parent as Ast.PropertyAccessExpression).expression, use)) return undefined;
    const member = textOf(mod, (parent as Ast.PropertyAccessExpression).name);
    if ((member === DEFINE_QUERY || member === DEFINE_PAGES) && parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) continue;
    if (member === CONNECT && connect) {
      edits.push({ start: parent.getStart(mod.sourceFile), end: parent.end, text: connect });
      connected = true;
      continue;
    }
    return undefined;
  }
  const from = textOf(mod, declaration.moduleSpecifier);
  const parts = [`import type * as ${name.text} from ${from};`];
  if (connected) parts.push(`import { ${CONNECT} as ${connect} } from ${JSON.stringify(core)};`);
  edits.push({ start: declaration.getStart(mod.sourceFile), end: declaration.end, text: parts.join(' ') });
  return edits;
}

/** The names a binding pattern binds, in order: `{ a, b: { c = 1 }, ...rest }` binds a, c and rest. */
export function namesBound(mod: ModuleAnalysis, name: Ast.Node): Ast.Identifier[] {
  const k = mod.kind;
  if (name.kind === k.Identifier) return [name as Ast.Identifier];
  if (name.kind !== k.ObjectBindingPattern && name.kind !== k.ArrayBindingPattern) return [];
  return (name as Ast.ObjectBindingPattern).elements.flatMap((element) =>
    element.kind === k.BindingElement && (element as Ast.BindingElement).name ? namesBound(mod, (element as Ast.BindingElement).name!) : []);
}

