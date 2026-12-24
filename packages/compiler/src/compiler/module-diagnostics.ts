/**
 * The diagnostics of one module: syntax, its own, its links', the casing of its imports, fixtures and outside files.
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { parse } from 'graphql';
import '../analysis/analysis-frames.ts';
import { ProgramLinks, sameFile } from '../shared/file-identity.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { same } from '../shared/node-keys.ts';
import { type Ast, type Sync } from '../checker/backend.ts';
import { companionPath } from '../schema/companions.ts';
import { compiledEntryImports } from '../project/compiled-entries.ts';
import { codes, enrich, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { type SelectionSet } from '../ir.ts';
import { topicsIn, type Topic } from '../diagnostics/topics.ts';
import { entered, within } from '../checker/text-reads.ts';
import { type TransformResult, type ModuleDependencies, importedFile, casedSpecifier } from './compiler-types.ts';
import { ServerNotes } from './server-notes.ts';

export abstract class ModuleDiagnostics extends ServerNotes {
  /** Whether what a module specifier is of leaves nothing in the code that runs: `import type`, `{ type A }`, `import('x').A`. */
  protected importsTypesOnly(specifier: Ast.Node): boolean {
    const k = this.backend.ast.SyntaxKind;
    const { parent } = specifier;
    if (!parent) return false;
    if (parent.kind === k.LiteralType) return true;
    const only = (named: Ast.Node | undefined) =>
      (named?.kind === k.NamedImports || named?.kind === k.NamedExports) && (named as Ast.NamedImports).elements.length > 0 && (named as Ast.NamedImports).elements.every((element) => element.isTypeOnly);
    if (parent.kind === k.ImportDeclaration) {
      const clause = (parent as Ast.ImportDeclaration).importClause;
      return !!clause && (clause.phaseModifier === k.TypeKeyword || (!clause.name && only(clause.namedBindings)));
    }
    if (parent.kind === k.ExportDeclaration) return (parent as Ast.ExportDeclaration).isTypeOnly || only((parent as Ast.ExportDeclaration).exportClause);
    return false;
  }

  /**
   * Relative imports whose spelling differs from the file's name on disk only in case
   * (`./todorow` for `TodoRow.tsx`): on a case-insensitive volume the import works, but the
   * checker then knows the module by the spelling it saw first, which names its fragments
   * (a build session starts it again when the module with the import changes, see
   * `miscasedImports`). Reported rather than corrected: on a case-sensitive volume the
   * import does not resolve.
   */
  /**
   * TACTIQL2008: where a module does not parse, with the parser's message: once per module, at the
   * first error (what follows it is the parser's recovery). Its reads are then a guess.
   */
  protected parseDiagnostics(analysis: ModuleAnalysis, byFile?: ReadonlyMap<string, readonly Sync.Diagnostic[]>): Diagnostic[] {
    const found = (byFile ? byFile.get(analysis.file) ?? [] : this.program.getSyntacticDiagnostics(analysis.file)).filter((each) => each.category === 1);
    const first = found[0];
    if (!first) return [];
    const more = found.length > 1 ? ` (and ${found.length - 1} more after it)` : '';
    return [analysis.diagnostic('error', codes.unparsable, first.pos, Math.max(first.end, first.pos),
      `${relative(this.config.root, analysis.file)} does not parse: ${first.text.replace(/\.$/, '')}${more}. Its reads cannot be followed until it does.`)];
  }

  /**
   * A module's own diagnostics, besides those of its operations: its analysis's, and the checks
   * of its text the compiler makes itself. What they read of other files is recorded for the
   * module's output frame.
   */
  protected ownDiagnostics(analysis: ModuleAnalysis, parsed: ReadonlyMap<string, readonly Sync.Diagnostic[]> | undefined, stripDocuments: boolean | 'production'): Diagnostic[] {
    // Once per snapshot: a whole check gives `parsed`, a module's own check asks for the same parse errors itself.
    return [...this.ownInSnapshot.get(`${analysis.file}\0${stripDocuments}`, () => within(this.outputFrame(analysis.file), () => {
      // `analysis.diagnostics` is what the analysis computed: owed as its frame owes it.
      entered(analysis.file);
      // The spread links the component, which need not be the module that gave it a comparator.
      // Record the dependency even when the comparator is safe now. Its next edit can change that.
      const imported: Diagnostic[] = [];
      for (const [file, sites] of analysis.importedMemos) {
        const owner = this.analyze(file);
        if (!owner) continue;
        entered(owner.file);
        for (const site of sites) {
          const problem = owner.memoProblems.get(site);
          if (problem) imported.push(problem);
        }
      }
      // Only include reads inside a function this module gives a getter to.
      // A broken sibling in the same file need not be part of this screen.
      const readers = analysis.getterReaders.map((reader) => ({ reader, caller: analysis }));
      const seen = new Set<string>();
      for (const { reader, caller } of readers) {
        const { file, start, end } = reader;
        const key = file + ':' + start;
        const owner = file === analysis.file ? analysis : this.analyze(file);
        if (!owner) continue;
        if (file !== analysis.file) entered(owner.file);
        imported.push(...owner.getterProblems(reader, caller));
        if (file === analysis.file || seen.has(key)) continue;
        seen.add(key);
        for (const problem of owner.diagnostics) {
          if (problem.start < start || problem.end > end) continue;
          if (problem.code === codes.callbackReturn || problem.code === codes.typedAny ||
              problem.code === codes.untraceable && problem.recipe === 'pass-as-parameter') imported.push(problem);
        }
        for (const next of owner.getterReaders) if (next.site >= start && next.site < end) readers.push({ caller: owner, reader: next });
      }
      return [
        ...this.parseDiagnostics(analysis, parsed), ...analysis.diagnostics, ...imported, ...this.fixtureDiagnostics(analysis), ...this.serverDiagnostics(analysis),
        ...this.casingDiagnostics(analysis), ...this.linkDiagnostics(analysis), ...this.graphcacheDiagnostics(analysis, stripDocuments),
      ];
    }))];
  }

  /** What a module no schema data can be in still says (see `schemaModules`): the checks of its text, without its analysis. */
  protected textDiagnostics(analysis: ModuleAnalysis, parsed: ReadonlyMap<string, readonly Sync.Diagnostic[]>, stripDocuments: boolean | 'production'): Diagnostic[] {
    return within(this.outputFrame(analysis.file), () => [
      ...this.parseDiagnostics(analysis, parsed), ...this.serverDiagnostics(analysis), ...this.casingDiagnostics(analysis),
      ...this.linkDiagnostics(analysis), ...this.graphcacheDiagnostics(analysis, stripDocuments),
    ]);
  }

  private casingDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const source = this.sourceFileOf(analysis.file);
    if (!source) return [];
    const out: Diagnostic[] = [];
    const named: string[] = [];
    for (const node of source.imports) {
      const specifier = (node as Ast.StringLiteral).text;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const written = importedFile(dirname(analysis.file), specifier);
      if (!written) continue;
      let real: string;
      try {
        real = realpathSync.native(written);
        if (real === realpathSync(written)) continue;
      } catch {
        continue;
      }
      // Only the case differs (not a symlink): the spelling on disk, as the import would say it.
      if (real.toLowerCase() !== realpathSync(written).toLowerCase()) continue;
      named.push(written);
      const fixed = casedSpecifier(specifier, written, real);
      const end = node.end;
      out.push(analysis.diagnostic('error', codes.importCasing, end - specifier.length - 2, end,
        `The import "${specifier}" names ${relative(dirname(analysis.file), real)} in other case. Write "${fixed}": the module is otherwise known by two names, and its fragments are named after the one the checker met first.`));
    }
    // Kept when the import is fixed: the checker knows the file by that name still.
    if (named.length) this.miscased.set(analysis.file, [...new Set([...(this.miscased.get(analysis.file) ?? []), ...named])]);
    return out;
  }

  /**
   * TACTIQL1262: a module the program holds under more than one name, through a folder linked into the project twice (or
   * linked and included as well), at the start of each. TACTIQL1263: in a module of a linked folder, a relative import
   * the checker resolves from the link's path to another file than a bundler does from the real path, at the import.
   */
  private linkDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const links = this.onDiskLinks ??= new ProgramLinks(this.projectFiles());
    const file = analysis.file;
    const named = (path: string) => relative(this.config.root, path);
    const out: Diagnostic[] = [];
    const twins = links.twinsOf(file);
    if (twins.length) {
      const names = [file, ...twins].map(named).sort();
      out.push(analysis.diagnostic('error', codes.fileTwoNames, 0, 0,
        `The program holds ${named(links.onDisk(file))} under ${names.length} names, ${names.slice(0, -1).join(', ')} and ${names.at(-1)}, through folders linked to it: ` +
        'each is analyzed on its own, and a bundler, which takes the module by its real path, runs one of them. Link the folder into the project once.'));
    }
    const directory = dirname(file);
    const real = links.realDirectory(directory);
    if (real === directory) return out;
    for (const node of this.sourceFileOf(file)?.imports ?? []) {
      const specifier = (node as Ast.StringLiteral).text;
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue;
      const checked = importedFile(directory, specifier);
      const bundled = checked && importedFile(real, specifier);
      if (!checked || !bundled || sameFile(checked, bundled)) continue;
      out.push(analysis.diagnostic('error', codes.importLeavesLink, node.end - specifier.length - 2, node.end,
        `The import "${specifier}" leaves a linked folder: the type checker, which knows this module as ${named(file)}, takes it as ${named(checked)}, and a bundler, ` +
        `which takes the module by its real path (${named(links.onDisk(file))}), as ${named(bundled)}. Import it by a path both resolve alike, such as an alias of the tsconfig's "paths".`));
    }
    return out;
  }

  /**
   * TACTIQL1265, for a module a bundler hands over that the program does not hold: an error at each name it imports from
   * TactiQL's runtime or the generated schema module that it must be compiled to use (see compiled-entries.ts), and
   * otherwise nothing to compile (it runs as written).
   */
  protected outsideProgram(file: string, code: string): TransformResult | undefined {
    const output = this.config.output;
    const generated = [output, companionPath(output, 'cache'), companionPath(output, 'testing')];
    const stem = (path: string) => basename(path).replace(/\.[cm]?[jt]sx?$/, '');
    const fromTactiql = (specifier: string) => specifier.startsWith('.')
      ? generated.some((path) => { const found = importedFile(dirname(file), specifier); return found !== undefined && sameFile(found, path); })
      : specifier === '@tactiql/runtime' || specifier.startsWith('@tactiql/runtime/') ||
        // An alias of the generated module (`~/graphql`): not a package, which is a bare name or a scope's.
        (specifier.includes('/') && !/^@[\w-]/.test(specifier) && generated.some((path) => stem(specifier) === stem(path)));
    const imports = compiledEntryImports(code, fromTactiql, /\.[cm]?[jt]sx$/.test(file), this.backend);
    if (!imports.length) return undefined;
    const tsconfig = relative(this.config.root, this.config.tsconfig);
    const diagnostics = imports.map(({ name, entry, specifier, start, end }) => {
      const before = code.slice(0, start).split('\n');
      const use = name === 'mock' ? 'mock(), whose fixtures the compiler checks against what the components read' : `${entry}(), which runs only compiled`;
      return enrich({
        severity: 'error', code: codes.outsideProgram, file, start, end, line: before.length, column: before.at(-1)!.length + 1,
        message: `${relative(this.config.root, file)} imports ${name} from "${specifier}" for ${use}, and the program of ${tsconfig} does not hold it: ` +
          `the compiler cannot compile it or follow its reads. Add it to the "include" of ${tsconfig}. If it belongs to another tsconfig (a test's), ` +
          `set the tactiql config's "tsconfig" to one whose "include" holds both the app and this file.`,
      });
    });
    const depends: ModuleDependencies = { files: [], importersOf: [], anything: false, names: [], baseNames: [], dispatched: false };
    return { code: undefined, map: undefined, operations: [], dependencies: [], depends, namesInCode: [], diagnostics };
  }

  /**
   * The files a module's imports have named in other case since this compiler started
   * (TACTIQL1260), spelled as the imports spell them: the checker may know them by that name.
   */
  miscasedImports(file: string): readonly string[] {
    return this.miscased.get(this.analysisOf(file)?.file ?? file) ?? [];
  }

  private fixtureDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const site of analysis.fixtures) {
      if (site.mock) continue;
      const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
      const read = fragment && this.aliasedRead(fragment.set, new Set([fragment.name]));
      if (!read) continue;
      out.push(analysis.diagnostic('error', codes.fixtureNeedsMock, site.start, site.end,
        `This object is passed to ${site.callee} as ${site.on} data, and ${read.where} reads "${read.field}" with arguments: compiled, it ` +
        `reads "${read.key}", which a plain object does not have. Wrap it in mock<${site.on}>(...) from @tactiql/runtime/testing, ` +
        `which answers that read from "${read.field}" (or a function of its arguments).`));
    }
    return out;
  }

  /** A field with arguments a selection set reads, through the fragments it spreads. */
  private aliasedRead(set: SelectionSet, seen: Set<string>, where = 'it'): { field: string; key: string; where: string } | undefined {
    for (const field of set.fields.values()) {
      if (field.key !== field.name) return { field: field.name, key: field.key, where };
      const inner = field.set && this.aliasedRead(field.set, seen, where);
      if (inner) return inner;
    }
    for (const inline of set.inline.values()) {
      const inner = this.aliasedRead(inline, seen, where);
      if (inner) return inner;
    }
    for (const spread of set.spreads.values()) {
      if (seen.has(spread.name)) continue;
      seen.add(spread.name);
      const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
      const inner = fragment && this.aliasedRead(fragment.set, seen, `${spread.name}, which it spreads,`);
      if (inner) return inner;
    }
    return undefined;
  }

  /**
   * Analyzes and links the whole project, or only the given modules and the modules
   * their operations spread fragments from.
   */
  /**
   * The topics of the agents' guide the given modules use (all source files without them),
   * from their syntax: what `tactiql check` points at. No type is asked for, and no module is
   * analysed that a check of the project does not analyse (`schemaModules`): in a large app most
   * modules hold no schema data, and to analyse each one for this line took more memory than Node has.
   */
  topics(files?: readonly string[]): Topic[] {
    const region = files ? undefined : new Set(this.schemaModules());
    return topicsIn({
      kind: this.backend.ast.SyntaxKind,
      serverComponents: this.config.serverComponents,
      sourceFileOf: (file) => this.sourceFileOf(file),
      compiled: (file) => (!region || region.has(file) ? this.compiledTopics(file) : []),
    }, files ?? this.sourceFiles());
  }

  /**
   * The topics a module's compiled operations say: one that reads an object again by its key
   * (`startQuery(todo)`, again), one whose document has parts (later-parts), which its syntax
   * alone cannot tell (the object's type, a <Later> in another module).
   */
  private compiledTopics(file: string): Topic[] {
    const analysis = this.analyze(file);
    if (!analysis) return [];
    const found: Topic[] = [];
    if (analysis.keyedQueries().length) found.push('again');
    if (analysis.laterSites.length || analysis.operations.some((operation) => this.link(operation).parts?.length)) found.push('later-parts');
    return found;
  }
}
