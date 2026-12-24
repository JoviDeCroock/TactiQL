/**
 * A compiler's start: the checker process, the config held to the schema, and the generated module.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../analysis/analysis-frames.ts';
import { tactiqlPackageOf } from '../shared/own-packages.ts';
import { same } from '../shared/node-keys.ts';
import { type Ast } from '../checker/backend.ts';
import { CORE_RUNTIME } from '../schema/codegen.ts';
import { finiteKeysNotes, graphcacheVersionDiagnostic, idFieldsOf, keylessNote, keylessSelected } from '../schema/companions.ts';
import { during } from '../shared/doing.ts';
import { runtimeHelp } from '../project/config.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { keyFieldsOf } from '../analysis/optimistic.ts';
import { refetchProblem } from '../schema/schema.ts';
import { ownFrame, within } from '../checker/text-reads.ts';
import { type LinkedOperation, generatedFiles, writeSchemaModule, coreRuntimeOf } from './compiler-types.ts';
import { FeedLists } from './feed-lists.ts';

export abstract class CompilerStart extends FeedLists {
  get generatedFile(): string {
    return this.config.output;
  }

  /** The config's `refetch` entries must fit the schema: said when the config loads, not at each list. */
  protected checkRefetch(): void {
    const problems = Object.entries(this.config.refetch).flatMap(([type, field]) => {
      const problem = refetchProblem(this.schema, type, field);
      return problem ? [`refetch: { ${type}: '${field}' }: ${problem}`] : [];
    });
    if (problems.length) {
      throw new Error(`tactiql: ${codes.refetchConfig} the config's refetch does not fit the schema. ${problems.join(' ')} Each entry names a ` +
        'Query field that returns the type and takes its key fields as arguments.');
    }
  }

  /**
   * In a project that uses Graphcache: the note that names the object types the queries select
   * without a key (see `keylessSelected`; a mutation's result or a subscription's event is never
   * read again by a key), with the config's two ways to settle them: key fields, or `embedKeyless`.
   */
  keylessNote(operations: readonly Pick<LinkedOperation, 'document' | 'kind'>[]): string | undefined {
    if (!this.config.graphcache) return undefined;
    return during({ task: 'writing the note on keyless types' }, () => {
      const queries = operations.filter((operation) => operation.kind === 'query').map((operation) => operation.document);
      const names = keylessSelected(this.schema, queries, (type) => this.keyFieldsOf(type), this.config.keys);
      return keylessNote(names, (type) => idFieldsOf(this.schema, type), this.config.embedKeyless);
    });
  }

  /**
   * One note per entry of the config's `keys` whose every key field is an enum or a Boolean: how
   * many objects of the type such a key can tell apart (see `finiteKeysNotes`). With any cache:
   * tactiql's own matching of results and optimistic values goes by the same keys.
   */
  finiteKeysNotes(): string[] {
    return finiteKeysNotes(this.schema, this.config.keys);
  }

  /** TACTIQL1250, when graphql.cache.ts is generated for a Graphcache that ignores its possibleTypes. */
  graphcacheDiagnostic(): Diagnostic | undefined {
    if (!this.config.graphcache) return undefined;
    return graphcacheVersionDiagnostic(this.config.root);
  }

  /** Whether the config's `keys` says a type has no key (`keys: { Money: null }`). */
  keyless(type: string): boolean {
    return Object.hasOwn(this.config.keys, type) && this.config.keys[type] === null;
  }

  /** The `Query` field the config's `refetch` names for a type. */
  refetchFieldOf(type: string): string | undefined {
    return Object.hasOwn(this.config.refetch, type) ? this.config.refetch[type] : undefined;
  }

  /**
   * The generated module imports the runtime's functions and option types from the
   * configured `runtime`: a module that lacks one of them is a config error, not a type
   * error (TS2305) to find in the generated file.
   */
  protected checkRuntime(): void {
    const k = this.backend.ast.SyntaxKind;
    const generated = within(ownFrame(), () => this.program.getSourceFile(this.config.output)!);
    const missing = new Set<string>();
    for (const statement of generated.statements) {
      // Imports, and re-exports (`export { QueryBoundary } from ...`).
      if (statement.kind !== k.ImportDeclaration && !(statement.kind === k.ExportDeclaration && (statement as Ast.ExportDeclaration).moduleSpecifier)) continue;
      const declaration = statement as Ast.ImportDeclaration | Ast.ExportDeclaration;
      // One that is not installed (yet) is TACTIQL1353, in each module that imports an entry.
      const module = this.checker.getSymbolAtLocation(declaration.moduleSpecifier!);
      if (!module) continue;
      const exported = new Set(this.checker.getExportsOfModule(module).map((symbol) => symbol.name));
      const bindings = declaration.kind === k.ImportDeclaration
        ? (declaration as Ast.ImportDeclaration).importClause?.namedBindings
        : (declaration as Ast.ExportDeclaration).exportClause;
      if (!bindings || (bindings.kind !== k.NamedImports && bindings.kind !== k.NamedExports)) continue;
      for (const element of (bindings as Ast.NamedImports).elements) {
        const name = (element.propertyName ?? element.name).text;
        if (!exported.has(name)) missing.add(name);
      }
    }
    if (missing.size) {
      throw new Error(`tactiql: the runtime "${this.config.runtime}" does not export ${[...missing].join(', ')}, which the generated module imports. ${runtimeHelp()}`);
    }
  }

  /**
   * Where compiled code takes the runtime's features from (`installMutations`): the package of a runtime of the
   * `@tactiql/runtime` family, also behind a module of the app's own that hands its exports on (`runtime: './custom'`),
   * which the program then has files of. Undefined for a runtime made of something else.
   */
  protected featuresFrom(): string | undefined {
    const core = coreRuntimeOf(this.config.runtime);
    if (core) return core;
    this.wrapsRuntime ??= within(ownFrame(), () => this.program.getSourceFileNames().some((file) => tactiqlPackageOf(file) === CORE_RUNTIME));
    return this.wrapsRuntime ? CORE_RUNTIME : undefined;
  }

  /** Writes the generated schema module; returns whether its contents changed. Without writes, writes nothing (false). */
  writeSchemaModule(): boolean {
    if (!this.writes) return false;
    return writeSchemaModule(this.config, this.schema);
  }

  /**
   * Without writes: the generated files whose contents on disk are not what codegen would write
   * (or that are missing), overlaid with what it would write. Returns them, by path.
   */
  protected generateInMemory(): Record<string, string> {
    const generated: Record<string, string> = {};
    for (const { path, code } of generatedFiles(this.config, this.schema)) {
      if (!this.generatedInMemory.has(path) && existsSync(path) && readFileSync(path, 'utf8') === code) continue;
      this.overlay.set(path, code);
      this.generatedInMemory.add(path);
      generated[path] = code;
    }
    return generated;
  }
}
