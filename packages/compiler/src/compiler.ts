import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse, validate } from 'graphql';
import MagicString, { type SourceMap } from 'magic-string';
import { ModuleAnalysis, type AnalysisHost, type Entry, type FnNode } from './analyze.ts';
import { loadBackend, type Backend, type Sync } from './backend.ts';
import { generateSchemaModule } from './codegen.ts';
import type { ResolvedConfig } from './config.ts';
import { codes, type Diagnostic } from './diagnostics.ts';
import { TypeFacts } from './facts.ts';
import {
  artifactBinding,
  walkSelectionSets,
  type FragmentIR,
  type OperationIR,
  type OperationType,
  type SelectionSet,
  type VariableDef,
} from './ir.ts';
import { printFragment, printOperation } from './print.ts';
import { SchemaModel } from './schema.ts';

/** An operation with every fragment it spreads resolved into one document. */
export interface LinkedOperation {
  name: string;
  kind: OperationType;
  /** Module containing the `startQuery()` or executor call. */
  file: string;
  /** The full GraphQL document: the operation followed by the fragments it uses. */
  document: string;
  /** SHA-256 of the document; the persisted operation id. */
  id: string;
  variables: readonly VariableDef[];
  /** Other modules whose fragments are part of this document. */
  dependencies: readonly string[];
  diagnostics: readonly Diagnostic[];
}

export interface TransformResult {
  /** The compiled module, or undefined when there was nothing to compile. */
  code: string | undefined;
  map: SourceMap | undefined;
  operations: readonly LinkedOperation[];
  /** Modules this output depends on: when they change, this module must be recompiled. */
  dependencies: readonly string[];
  diagnostics: readonly Diagnostic[];
}

export interface CheckResult {
  diagnostics: Diagnostic[];
  operations: LinkedOperation[];
  /** Persisted operation manifest: document text by id. */
  manifest: Record<string, string>;
}

export interface UpdateOptions {
  /** Files that changed on disk. */
  changed?: readonly string[];
  /** In-memory contents that take precedence over what is on disk. */
  overlay?: Readonly<Record<string, string>>;
}

/** Generates the schema module for a config; returns whether the file changed. */
export function writeSchemaModule(config: ResolvedConfig, schema = SchemaModel.fromFiles(config.schema)): boolean {
  const code = generateSchemaModule(schema, { runtime: config.runtime, scalars: config.scalars });
  const { output } = config;
  if (existsSync(output) && readFileSync(output, 'utf8') === code) return false;
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, code);
  return true;
}

export class Compiler implements AnalysisHost {
  readonly config: ResolvedConfig;
  readonly backend: Backend;
  schema: SchemaModel;
  checker!: Sync.Checker;
  facts!: TypeFacts;
  generatedPath!: string;

  private readonly api: Sync.API;
  private snapshot: Sync.Snapshot;
  private program!: Sync.Program;
  private analyses = new Map<string, ModuleAnalysis | null>();
  private links = new Map<OperationIR, LinkedOperation>();
  private overlay = new Map<string, string>();

  private constructor(config: ResolvedConfig, backend: Backend, schema: SchemaModel) {
    this.config = config;
    this.backend = backend;
    this.schema = schema;
    this.writeSchemaModule();
    this.api = new backend.sync.API({ cwd: config.root });
    this.snapshot = this.api.createSnapshot({ openProjects: [config.tsconfig] });
    this.bind();
  }

  static async create(config: ResolvedConfig): Promise<Compiler> {
    const backend = await loadBackend(config.backend);
    return new Compiler(config, backend, SchemaModel.fromFiles(config.schema));
  }

  /** Writes the generated schema module; returns whether its contents changed. */
  writeSchemaModule(): boolean {
    return writeSchemaModule(this.config, this.schema);
  }

  private bind(): void {
    const { config } = this;
    const project = this.snapshot.getConfiguredProject(config.tsconfig) ?? this.snapshot.getProjects()[0];
    if (!project) throw new Error(`nogql: could not load the TypeScript project at ${config.tsconfig}.`);
    this.program = project.program;
    this.checker = project.checker;
    const generated = this.program.getSourceFile(config.output);
    if (!generated) {
      throw new Error(`nogql: the generated schema module ${config.output} is not part of ${config.tsconfig}. Add it to "include".`);
    }
    this.generatedPath = generated.path;
    this.facts = new TypeFacts(this.backend, this.checker, this.schema, this.generatedPath);
    this.analyses.clear();
    this.links.clear();
  }

  /** Brings the compiler up to date with file changes. Invalidates all analyses. */
  update(options: UpdateOptions = {}): void {
    for (const [file, text] of Object.entries(options.overlay ?? {})) this.overlay.set(file, text);
    // Snapshots keep earlier overlays, so a file that changed on disk has to be
    // overlaid again with what is there now.
    for (const file of options.changed ?? []) {
      if (!this.overlay.has(file)) continue;
      if (existsSync(file)) this.overlay.set(file, readFileSync(file, 'utf8'));
      else this.overlay.delete(file);
    }
    const previous = this.snapshot;
    this.snapshot = previous.update({
      fileNotifications: options.changed?.length ? { changed: [...options.changed] } : undefined,
      fileSystem: this.overlay.size ? this.backend.fs.createFileSystemLayer([...this.overlay]) : undefined,
      ensurePrograms: true,
    });
    previous.dispose();
    this.bind();
  }

  /** Re-reads the schema and regenerates the schema module. */
  reloadSchema(): void {
    this.schema = SchemaModel.fromFiles(this.config.schema);
    this.writeSchemaModule();
    this.update({ changed: [this.config.output] });
  }

  close(): void {
    this.snapshot.dispose();
    this.api.close();
  }

  /** Source files of the project that may contain selections. */
  sourceFiles(): string[] {
    return this.program
      .getSourceFileNames()
      .filter((file) => !file.includes('/node_modules/') && !/\.d\.[cm]?ts$/.test(file) && file !== this.config.output);
  }

  private analysisOf(file: string): ModuleAnalysis | undefined {
    let analysis = this.analyses.get(file);
    if (analysis === undefined) {
      const sourceFile = this.program.getSourceFile(file);
      analysis = sourceFile && sourceFile.path !== this.generatedPath ? new ModuleAnalysis(this, sourceFile) : null;
      this.analyses.set(file, analysis);
      if (analysis && analysis.file !== file) this.analyses.set(analysis.file, analysis);
    }
    return analysis ?? undefined;
  }

  /** Analyzes one module: its operations, fragments and diagnostics. */
  analyze(file: string): ModuleAnalysis | undefined {
    return this.analysisOf(file)?.run();
  }

  entryFor(fn: FnNode): Entry | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.entryOf(fn);
  }

  /** Resolves the fragments an operation spreads, across modules, into one document. */
  link(operation: OperationIR): LinkedOperation {
    const cached = this.links.get(operation);
    if (cached) return cached;

    const owner = this.analysisOf(operation.file)!;
    const diagnostics: Diagnostic[] = [];
    const error = (code: string, message: string) =>
      diagnostics.push(owner.diagnostic('error', code, operation.start, operation.end, message));

    const fragments = new Map<string, FragmentIR>();
    const visit = (set: SelectionSet, stack: readonly string[]) => {
      walkSelectionSets(set, (inner) => {
        for (const spread of inner.spreads.values()) {
          if (stack.includes(spread.name)) {
            error(codes.fragmentCycle,
              `Fragments cannot be recursive, but ${[...stack, spread.name].join(' → ')} spreads itself. Recursive components need a query per level.`);
            continue;
          }
          const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
          if (!fragment) {
            error(codes.missingFragment, `Fragment "${spread.name}" was not found in ${spread.file}.`);
            continue;
          }
          const existing = fragments.get(spread.name);
          if (existing && existing !== fragment) {
            error(codes.duplicateName,
              `Two different fragments are named "${spread.name}" (${existing.file} and ${fragment.file}). Rename one of the functions or modules.`);
            continue;
          }
          fragments.set(spread.name, fragment);
          visit(fragment.set, [...stack, spread.name]);
        }
      });
    };
    visit(operation.set, []);

    const sorted = [...fragments.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    const document = [printOperation(operation), ...sorted.map(printFragment)].join('\n\n') + '\n';

    if (!diagnostics.length) {
      try {
        for (const problem of validate(this.schema.schema, parse(document))) {
          error(codes.invalidDocument, `The query built for ${operation.name} is not valid: ${problem.message}`);
        }
      } catch (cause) {
        error(codes.invalidDocument, `The query built for ${operation.name} could not be parsed: ${(cause as Error).message}`);
      }
    }

    const linked: LinkedOperation = {
      name: operation.name,
      kind: operation.operation,
      file: operation.file,
      document,
      id: createHash('sha256').update(document).digest('hex'),
      variables: operation.variables,
      dependencies: [...new Set(sorted.map((fragment) => fragment.file))].filter((file) => file !== operation.file),
      diagnostics,
    };
    this.links.set(operation, linked);
    return linked;
  }

  /**
   * Compiles one module: `startQuery()` calls receive their operation and variables,
   * executor calls (`mutation.addTodo(args)`) become `mutation(operation, "addTodo",
   * variables)`, and calls of fields with arguments become reads of the aliased
   * response key.
   */
  transform(file: string, code?: string): TransformResult | undefined {
    let analysis = this.analyze(file);
    if (!analysis) return undefined;
    if (code !== undefined && code !== analysis.sourceText) {
      this.update({ overlay: { [analysis.file]: code } });
      analysis = this.analyze(file);
      if (!analysis) return undefined;
    }

    const operations = analysis.operations.map((operation) => this.link(operation));
    const diagnostics = [...analysis.diagnostics, ...operations.flatMap((operation) => operation.diagnostics)];
    const dependencies = [...new Set(operations.flatMap((operation) => operation.dependencies))];
    if (!operations.length && !analysis.edits.length) {
      return { code: undefined, map: undefined, operations, dependencies, diagnostics };
    }

    const output = new MagicString(analysis.sourceText);
    for (const edit of analysis.edits) output.overwrite(edit.start, edit.end, edit.text);

    const strip = this.config.persisted?.stripDocuments ?? false;
    let declarations = '';
    analysis.operations.forEach((operation, index) => {
      const linked = operations[index]!;
      const local = artifactBinding(operation);
      const artifact: Record<string, string> = { kind: linked.kind, name: linked.name, id: linked.id };
      if (!strip) artifact.document = linked.document;
      declarations += `const ${local} = ${JSON.stringify(artifact)};`;
      // The analyzer already rewrote executor calls: their arguments stay in place.
      if (operation.operation !== 'query') return;
      const variables = operation.variables.length
        ? `, { ${operation.variables.map((variable) => `${variable.name}: ${variable.expr}`).join(', ')} }`
        : '';
      output.overwrite(operation.argsStart, operation.end, `(${local}${variables})`);
    });
    if (declarations) {
      // Kept on the first line so line numbers stay stable, but after any directives.
      const at = analysis.prologueEnd;
      if (at === 0) output.prepend(declarations + ' ');
      else output.appendRight(at, ' ' + declarations);
    }

    return {
      code: output.toString(),
      map: output.generateMap({ hires: true, source: analysis.file, includeContent: true }),
      operations,
      dependencies,
      diagnostics,
    };
  }

  /** Analyzes and links the whole project. */
  check(): CheckResult {
    const diagnostics: Diagnostic[] = [];
    const operations: LinkedOperation[] = [];
    const seenOperations = new Map<string, string>();
    const seenFragments = new Map<string, string>();

    for (const file of this.sourceFiles()) {
      const analysis = this.analyze(file);
      if (!analysis) continue;
      diagnostics.push(...analysis.diagnostics);
      for (const fragment of analysis.fragments.values()) {
        const other = seenFragments.get(fragment.name);
        if (other && other !== fragment.file) {
          diagnostics.push(analysis.diagnostic('error', codes.duplicateName, fragment.start, fragment.end,
            `Fragment "${fragment.name}" is also produced by ${other}. Rename one of the functions or modules.`));
        }
        seenFragments.set(fragment.name, fragment.file);
      }
      for (const operation of analysis.operations) {
        const other = seenOperations.get(operation.name);
        if (other) {
          diagnostics.push(analysis.diagnostic('error', codes.duplicateName, operation.start, operation.end,
            `Operation "${operation.name}" is also produced by ${other}. Rename one of the functions or modules.`));
        }
        seenOperations.set(operation.name, operation.file);
        const linked = this.link(operation);
        diagnostics.push(...linked.diagnostics);
        operations.push(linked);
      }
    }

    const manifest: Record<string, string> = {};
    for (const operation of operations) manifest[operation.id] = operation.document;
    return { diagnostics, operations, manifest };
  }
}
