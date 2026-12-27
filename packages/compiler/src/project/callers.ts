/**
 * Which modules can call a function, for finding a hook's callers (see
 * `Compiler.consumersOf`) without asking the language service, whose reference search
 * reads the whole project on every request.
 *
 * A call the caller's module accepts as running `fn` (`callsFunction`)
 * names it through one of:
 * - a property, `x.useT()` or `x['useT']()`: a method, a namespace import,
 *   `typeof import()`, a global, an augmented type. The property's name is the name `fn`
 *   is declared or exported under, so the caller's text holds it, whatever the path to
 *   the declaration. A name that is not an identifier (`'a-b'`) is written as a string:
 *   the text holds it too, decoded.
 * - an identifier bound in the caller by a declaration (`const use = useT`,
 *   `import use = H.useT`, an object literal): its initializer names `fn` the same ways,
 *   so the text holds one of those names;
 * - an identifier bound by a named import: the name is an export name of the module
 *   imported, which exports `fn` under it. That module holds a name of `fn` itself
 *   (`export { useT as useX }`, `export const useX = useT`), or imports a module whose
 *   default it is, so following export tables from the modules found by name reaches it;
 * - an identifier bound by a default import or `import x = require()`: the caller
 *   imports a module whose `default` / `export =` is `fn` (a direct importer);
 * - an identifier declared by a script, which is global: the script is found by name
 *   and its top-level declarations play the part of exports.
 * A `.default` property read (`ns.default()`) is the one property name that is not a
 * declared name: files containing one are candidates for default-exported functions.
 * A function literal written as an argument (`todos.map((t) => ...)`) or a JSX attribute
 * is reached by none of these: only its own module is asked.
 *
 * A package file (under `node_modules`) that a project file imports can re-export a
 * project function too: those importing project files are searched like project files.
 * Chains of package files leading back to the project are not followed.
 *
 * Tokens over-approximate (strings and comments count too), which only costs time.
 * Escaped identifiers and strings (`use\u0054`, `'\x75seT'`) are tokenized decoded as well.
 */
import { foundOnce } from '../shared/files-on-disk.ts';
import { dirname, posix, resolve } from 'node:path';
import type { Ast, Sync } from '../checker/backend.ts';
import { OPERATION_ENTRIES } from '../analysis/analyze-tables.ts';
import { TACTIQL_PACKAGES } from './config.ts';
import { PackageManifests, tactiqlPackageOf } from '../shared/own-packages.ts';
import { declaresItsTypes } from './global-names.ts';
import { frameMethods, readText, type ReadFrame } from '../checker/text-reads.ts';

/** A pseudo-token for files that read a property named `default`. */
export const DEFAULT_READ = '.default';

const TOKEN = /[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*/gu;
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*$/u;
/** An escape in an identifier (`useT`) or a string (`'\x75seT'`, `'us\eT'`, a line continuation). */
const ESCAPE = /\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g;
const SINGLE: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0' };
const LINE_TERMINATORS = new Set(['\n', '\r', ' ', ' ']);
/** `.default`, possibly with whitespace or comments around the dot. */
const DEFAULT_PROPERTY = /\.(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*default(?![\p{ID_Continue}$‌‍])/u;

/** Whether a name can be written as an identifier: otherwise it is imported by a string (`{ 'a-b' as x }`). */
export function isIdentifierName(name: string): boolean {
  return IDENTIFIER.test(name);
}

/** Text with its escapes decoded as a string literal would be; text that is not in one only gains tokens. */
function decode(text: string): string {
  return text.replace(ESCAPE, (escape, braced: string | undefined, short: string | undefined, hex: string | undefined, single: string | undefined) => {
    if (single !== undefined) return LINE_TERMINATORS.has(single[0]!) ? '' : SINGLE[single] ?? single;
    const code = parseInt(braced ?? short ?? hex!, 16);
    // Not a code point (`\u{110000}` in a comment): no identifier or string holds it.
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  });
}

export function tokenize(text: string): Set<string> {
  const tokens = new Set(text.match(TOKEN));
  if (DEFAULT_PROPERTY.test(text)) tokens.add(DEFAULT_READ);
  if (text.includes('\\')) {
    const decoded = decode(text);
    for (const token of decoded.match(TOKEN) ?? []) tokens.add(token);
    if (DEFAULT_PROPERTY.test(decoded)) tokens.add(DEFAULT_READ);
  }
  return tokens;
}

interface Importers {
  byFile: Map<string, Set<string>>;
  /** By specifier text, for ambient modules (`declare module 'virtual:x'`), which resolve to no file. */
  bySpecifier: Map<string, Set<string>>;
}

interface Indexed {
  source: Ast.SourceFile;
  tokens: ReadonlySet<string>;
  /** The text with its escapes decoded, when it has any, once asked for. */
  decoded?: string;
  /** The names it exports things under that it has under another name (see `renamesIn`), once asked for. */
  renames?: readonly (readonly [string, string])[];
}

interface Resolution {
  source: Ast.SourceFile;
  specifiers: string[];
  /** The program's names of the files the specifiers resolve to. */
  targets: (string | undefined)[];
}

const NONE: readonly string[] = Object.freeze([]);

/**
 * Each name a module takes or declares something under, with another it exports it under: `export { a as b }`, with or
 * without `from`, `import { a as c } from './x'; export { c }`, `export default a`. Import and export statements alone.
 */
function renamesIn(k: typeof Ast.SyntaxKind, source: Ast.SourceFile): (readonly [string, string])[] {
  const taken = new Map<string, string>();
  const renames: (readonly [string, string])[] = [];
  const add = (from: string, to: string) => {
    if (from !== to) renames.push([from, to]);
  };
  for (const statement of source.statements) {
    if (statement.kind === k.ImportDeclaration) {
      const clause = (statement as Ast.ImportDeclaration).importClause;
      if (clause?.name) taken.set(clause.name.text, 'default');
      if (clause?.namedBindings?.kind !== k.NamedImports) continue;
      for (const { name, propertyName } of (clause.namedBindings as Ast.NamedImports).elements) taken.set(name.text, (propertyName ?? name).text);
    } else if (statement.kind === k.ImportEqualsDeclaration) {
      const { name, moduleReference } = statement as Ast.ImportEqualsDeclaration;
      const right = moduleReference.kind === k.QualifiedName ? (moduleReference as Ast.QualifiedName).right : moduleReference;
      taken.set(name.text, right.kind === k.Identifier ? (right as Ast.Identifier).text : 'default');
    }
  }
  for (const statement of source.statements) {
    if (statement.kind === k.ExportAssignment) {
      const { expression } = statement as Ast.ExportAssignment;
      if (expression.kind === k.Identifier) add(taken.get((expression as Ast.Identifier).text) ?? (expression as Ast.Identifier).text, 'default');
    }
    if (statement.kind !== k.ExportDeclaration) continue;
    const { exportClause, moduleSpecifier } = statement as Ast.ExportDeclaration;
    if (exportClause?.kind !== k.NamedExports) continue;
    for (const { name, propertyName } of (exportClause as Ast.NamedExports).elements) {
      const from = (propertyName ?? name).text;
      add(moduleSpecifier ? from : taken.get(from) ?? from, name.text);
    }
  }
  return renames;
}
const JS_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs'];
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', ...JS_EXTENSIONS];
const isPackageFile = (file: string) => file.includes('/node_modules/');

/** Whether an import written in a package's file is a relative one that stays in that package. */
function withinPackage(file: string, specifier: string): boolean {
  if (!/^\.\.?(\/|$)/.test(specifier)) return false;
  const root = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+\//.exec(file)?.[0];
  return root !== undefined && posix.join(posix.dirname(file), specifier).startsWith(root);
}
/** The package a bare specifier names (`@scope/name/path`, `name/path`). */
const packageNameOf = (specifier: string) => specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
/** The package a file under `node_modules` is of. */
const packageOfPath = (file: string) => {
  const at = file.lastIndexOf('/node_modules/');
  return at < 0 ? undefined : packageNameOf(file.slice(at + '/node_modules/'.length));
};
/** A module's path without its extension. */
const moduleStem = (file: string) => file.replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '');
/** The paths a package's file names, relative or absolute, that are not under `node_modules`. */
const pathsOutsidePackages = foundOnce((file, text): readonly string[] => {
  const paths: string[] = [];
  for (const [, specifier] of (text ?? '').matchAll(/['"]((?:\.\/)*(?:\.\.)?\/[^'"\n]*)['"]/g)) {
    const path = resolve(dirname(file), specifier!);
    if (!isPackageFile(path)) paths.push(path);
  }
  return paths.length ? paths : NONE;
});
/** The packages a package.json says its package uses (none, when it cannot be read). */
const dependenciesIn = foundOnce((_manifest, text): readonly string[] => {
  try {
    const parsed = JSON.parse(text ?? '') as Record<string, Record<string, string> | undefined>;
    return Object.keys({ ...parsed.dependencies, ...parsed.peerDependencies, ...parsed.optionalDependencies });
  } catch {
    return NONE;
  }
});

export class CallerIndex {
  /**
   * Kept across snapshots: an unchanged file is the same `SourceFile` object in the next
   * snapshot, so only changed files are tokenized again.
   */
  /**
   * What building the index and finding the importers read (every file's imports, and the package files
   * between them): read under a frame of its own, which nobody enters, whether the index is refreshed or
   * first asked. A frame asking the index owes its answer through the `importers` and `names`
   * dependencies, and the text of a file it takes (`textOf`, `filesContaining`).
   */
  readonly frame: ReadFrame = { id: '', file: '', texts: new Set(), entered: new Set(), barrier: true };
  private files = new Map<string, Indexed>();
  private byToken = new Map<string, Set<string>>();
  /**
   * Resolved imports by importing file, kept across snapshots while the program has the
   * same files: a file's resolution then changes only with its own text.
   */
  private resolutions = new Map<string, Resolution>();
  private canonical = new Map<string, string | undefined>();
  private globals: string[] | undefined;
  /** The renames of every file (see `renamesIn`), once asked for in a snapshot. */
  private renames: (readonly [string, string])[] | undefined;
  private programFiles = '';
  private packagesReachProject: boolean | undefined;
  /** By package directory, kept while the program has the same files. */
  private packageDependencies = new Map<string, readonly string[]>();
  /** What each package file names by a path out of `node_modules` (see `pathsOutsidePackages`). */
  private pathsOutside = new Map<string, readonly string[]>();
  private nonlocalReferences = new WeakMap<Ast.SourceFile, boolean>();
  /**
   * Package files (under `node_modules`) that project files import and that import
   * project files: a declaration there may re-export a project function under another
   * name. Rebuilt per snapshot, with the importers.
   */
  private bridges = new Map<string, Indexed>();
  /** Undefined until needed in a snapshot; null when resolution failed: then every file is a candidate. */
  private importers: Importers | null | undefined;
  private program: Sync.Program | undefined;
  private api: Sync.API | undefined;

  /** Brings the index up to date with a program's project files. */
  refresh(program: Sync.Program, api: Sync.API): void {
    this.program = program;
    this.globals = undefined;
    this.renames = undefined;
    this.api = api;
    this.importers = undefined;
    const all = program.getSourceFileNames();
    const programFiles = all.join('\n');
    if (programFiles !== this.programFiles) {
      // A file appearing or going away can change what any specifier resolves to.
      this.programFiles = programFiles;
      this.resetResolutions();
    }
    const names = all.filter((name) => !isPackageFile(name));
    const sources = api.batch(...names.map((name) => program.getSourceFile.gen(name))) as (Ast.SourceFile | undefined)[];
    const present = new Set<string>();
    for (const source of sources) {
      if (!source) continue;
      const file = source.fileName;
      present.add(file);
      const known = this.files.get(file);
      if (known?.source === source) continue;
      if (known) this.forget(file, known.tokens);
      const tokens = tokenize(source.text);
      this.files.set(file, { source, tokens });
      for (const token of tokens) {
        let files = this.byToken.get(token);
        if (!files) this.byToken.set(token, (files = new Set()));
        files.add(file);
      }
    }
    for (const [file, known] of this.files) {
      if (present.has(file)) continue;
      this.forget(file, known.tokens);
      this.files.delete(file);
    }
  }

  private forget(file: string, tokens: ReadonlySet<string>): void {
    for (const token of tokens) {
      const files = this.byToken.get(token);
      files?.delete(file);
      if (files && !files.size) this.byToken.delete(token);
    }
  }

  /** Every file a caller can be in or a name can pass through. */
  allFiles(): Iterable<string> {
    this.resolveImporters();
    return [...this.files.keys(), ...this.bridges.keys()];
  }

  /** Files whose text contains a token. */
  filesWith(token: string): Iterable<string> {
    if (this.resolveImporters() === null) return this.allFiles();
    const files = this.byToken.get(token) ?? NONE;
    if (!this.bridges.size) return files;
    const bridged = [...this.bridges].filter(([, bridge]) => bridge.tokens.has(token)).map(([file]) => file);
    return bridged.length ? [...files, ...bridged] : files;
  }

  /**
   * Files whose text, or its decoded strings, contains some text: a name that is not an
   * identifier is only written as a string (`x['a-b']()`, `import { 'a-b' as x }`).
   */
  filesContaining(text: string): Iterable<string> {
    if (this.resolveImporters() === null) return this.allFiles();
    const files: string[] = [];
    for (const indexed of [this.files, this.bridges]) {
      for (const [file, entry] of indexed) {
        const source = entry.source.text;
        if (source.includes(text) || (source.includes('\\') && (entry.decoded ??= decode(source)).includes(text))) {
          // A file found by its text: the frame asking read it (a file that starts containing the text is the `names` dependency).
          readText(file);
          files.push(file);
        }
      }
    }
    return files;
  }

  /** Files that import a module directly (statically, dynamically, or in a type). */
  importersOf(file: string): Iterable<string> {
    const importers = this.resolveImporters();
    return importers ? importers.byFile.get(file) ?? NONE : this.allFiles();
  }

  /**
   * The project files a project file imports directly: statically, dynamically, in a type
   * (`import type`, `typeof import('./x')`) or to re-export. Undefined when resolution
   * failed: then any file can be one of them.
   */
  importsOf(file: string): readonly string[] | undefined {
    if (this.resolveImporters() === null) return undefined;
    const targets = this.resolutions.get(file)?.targets ?? NONE;
    return targets.filter((target): target is string => !!target && this.files.has(target));
  }

  /** Each import of a project file, with the file it resolves to. Empty when resolution failed. */
  resolvedImportsOf(file: string): readonly { specifier: string; target: string | undefined }[] {
    if (this.resolveImporters() === null) return [];
    const resolution = this.resolutions.get(file);
    return resolution ? resolution.specifiers.map((specifier, index) => ({ specifier, target: resolution.targets[index] })) : [];
  }

  /**
   * The relative imports of a project file that resolve to no file, each with the paths a file created
   * at would make it resolve (`./prio`: prio.ts, prio.tsx, prio.d.ts, prio/index.ts, ...; `./prio.js`:
   * prio.ts too). What a module compiles to can change when one appears: an import typed any until then
   * (TACTIQL1160), a component or hook it could not follow. Not a package's (where it would be installed
   * is not a path of the project), nor an import of another kind of file (`./app.css`).
   */
  unresolvedImportsOf(file: string): readonly { specifier: string; candidates: readonly string[] }[] {
    if (this.resolveImporters() === null) return [];
    const resolution = this.resolutions.get(file);
    if (!resolution) return [];
    const unresolved: { specifier: string; candidates: string[] }[] = [];
    resolution.specifiers.forEach((specifier, index) => {
      if (resolution.targets[index] !== undefined || !/^\.\.?(\/|$)|^\//.test(specifier)) return;
      const base = resolve(dirname(file), specifier);
      const extension = /\.[^./]+$/.exec(base)?.[0] ?? '';
      if (extension && !SCRIPT_EXTENSIONS.includes(extension) && extension !== '.json') return;
      // `./prio.js` names prio.ts as well (and `.mjs` prio.mts, `.jsx` prio.tsx).
      const stem = JS_EXTENSIONS.includes(extension) ? base.slice(0, -extension.length) : base;
      const candidates = new Set<string>([base]);
      for (const ending of SCRIPT_EXTENSIONS) candidates.add(stem + ending);
      for (const ending of ['.d.ts', '.d.mts', '.d.cts']) candidates.add(stem + ending);
      for (const ending of ['.ts', '.tsx', '.d.ts', '.js', '.jsx']) candidates.add(`${base}/index${ending}`);
      candidates.add(`${base}/package.json`);
      unresolved.push({ specifier, candidates: [...candidates] });
    });
    return unresolved;
  }

  /**
   * Project files whose declarations other files see without importing them: scripts
   * (their declarations are global), and modules that declare globals, augment a module
   * or declare an ambient one (`declare global`, `declare module 'x'`). A change in one
   * can change the types of any file.
   */
  globalFiles(): string[] {
    if (!this.globals) {
      this.globals = [];
      for (const [file, { source }] of this.files) {
        if (!source.externalModuleIndicator || source.moduleAugmentations.length || source.ambientModuleNames.length) this.globals.push(file);
      }
    }
    return this.globals.slice();
  }

  /** Config, membership or a dependency outside the project changed. */
  resetResolutions(): void {
    this.resolutions.clear();
    this.canonical.clear();
    this.packagesReachProject = undefined;
    this.packageDependencies.clear();
    this.pathsOutside.clear();
    this.nonlocalReferences = new WeakMap();
    this.importers = undefined;
  }

  /**
   * A package, even several re-exports away, can refer back into project source. Its
   * consumers then see edits through an edge outside our project import graph. Check
   * once per resolution change. Reference directives outside that graph also need a
   * full refresh.
   */
  private hasPackageBoundary(): boolean {
    if (this.packagesReachProject !== undefined) return this.packagesReachProject;
    const program = this.program!;
    const api = this.api!;
    const packages = program.getSourceFileNames().filter(isPackageFile);
    const metadata = api.batch(...packages.map((file) => program.getSourceFileMetadata.gen(file))) as (Sync.SourceFileMetadata | undefined)[];
    const external = packages.filter((_, i) => !metadata[i]?.isDefaultLibrary);
    // Keep only the boolean for transitive packages. A large project's declaration
    // trees need not all be loaded in one batch or retained by the caller index.
    for (let i = 0; i < external.length; i += 32) {
      const chunk = external.slice(i, i + 32);
      const sources = api.batch(...chunk.map((file) => program.getSourceFile.gen(file))) as (Ast.SourceFile | undefined)[];
      if (sources.some((source) => !source || this.referencesProject(source))) return (this.packagesReachProject = true);
      if (this.importingProject(sources.filter((source) => !!source)).length) return (this.packagesReachProject = true);
    }
    return (this.packagesReachProject = false);
  }

  /** Triple-slash references are outside the import graph; package-only ones cannot reach a project file directly. */
  private referencesProject(source: Ast.SourceFile): boolean {
    if (!source.referencedFiles.length && !source.typeReferenceDirectives.length) return false;
    const known = this.nonlocalReferences.get(source);
    if (known !== undefined) return known;
    const program = this.program!;
    const types = this.api!.batch(...source.typeReferenceDirectives.map((ref) =>
      program.getResolvedTypeReferenceDirectiveFromTypeReferenceDirective.gen(ref, source.fileName))) as (Sync.ResolvedTypeReferenceDirective | undefined)[];
    const paths = [...source.referencedFiles.map((ref) => resolve(dirname(source.fileName), ref.fileName)), ...types.map((type) => type?.resolvedFileName)];
    const nonlocal = paths.some((path) => !path || !isPackageFile(program.getSourceFile(path)?.fileName ?? ''));
    this.nonlocalReferences.set(source, nonlocal);
    return nonlocal;
  }

  /**
   * Files whose field reads an edit can change. Types and values flow to importers.
   * In the other direction a hook sees the files that could call it under a name it
   * searched for, and a registry sees its dynamic importers. Follow both to a fixed
   * point, including new matches in the edited text. Merely importing two features
   * from the same app entry does not make their field reads depend on each other.
   */
  selectionRegion(changes: readonly string[], generated: string, callerNames: ReadonlyMap<string, ReadonlySet<string>>, watchesImporters: ReadonlySet<string>): Set<string> | undefined {
    const importers = this.resolveImporters();
    if (!importers || this.bridges.size || changes.some((file) => !this.files.has(file) || file === generated)) return undefined;
    try {
      if (this.hasPackageBoundary()) return undefined;
      for (const { source } of this.files.values()) if (this.referencesProject(source)) return undefined;
    } catch {
      return undefined;
    }
    const globals = new Set(this.globalFiles());
    const reached = new Set(changes);
    for (const file of reached) {
      const indexed = this.files.get(file);
      if (!indexed || globals.has(file) || file === generated) return undefined;
      for (const importer of importers.byFile.get(file) ?? NONE) reached.add(importer);
      for (const token of indexed.tokens) {
        for (const origin of callerNames.get(token) ?? NONE) reached.add(origin);
      }
      const resolution = this.resolutions.get(file);
      if (!resolution) return undefined;
      for (const target of resolution.targets) {
        if (target && watchesImporters.has(target)) reached.add(target);
      }
    }
    return reached;
  }

  /**
   * The modules a type of the schema can be in: those that reach the generated module (`output`) or a package of
   * TactiQL's through imports. Not the modules these import in turn, though they can hand data to them.
   * Undefined when imports do not tell: a resolution failed, a file that reaches the schema declares something of its
   * types for every module (see `declaresItsTypes`; what a `/// <reference>` brings in without an import is global too),
   * or a package can import project files.
   */
  schemaRegion(output: string, k: typeof Ast.SyntaxKind): Set<string> | undefined {
    const importers = this.resolveImporters();
    if (!importers || this.bridges.size) return undefined;
    const reached = new Set<string>();
    try {
      const reaches = this.packagesReachingTactiql();
      if (!reaches) return undefined;
      for (const file of this.files.keys()) {
        const { specifiers, targets } = this.resolutions.get(file)!;
        const starts = file === output || specifiers.some((specifier, index) => {
          const target = targets[index];
          return target === output || TACTIQL_PACKAGES.has(packageNameOf(specifier)) || (!!target && (!!tactiqlPackageOf(target) || reaches.has(packageOfPath(target) ?? '')));
        });
        if (starts) reached.add(file);
      }
    } catch {
      return undefined;
    }
    for (const file of reached) for (const importer of importers.byFile.get(file) ?? NONE) reached.add(importer);
    if (this.globalFiles().some((file) => file !== output && reached.has(file) && declaresItsTypes(k, this.files.get(file)!.source))) return undefined;
    // An import that resolves to nothing may be a misspelt one of the schema: its module has that to say.
    for (const [file, { tokens }] of this.files) {
      if (this.unresolvedImportsOf(file).length) reached.add(file);
      // Through a path mapping or a package's name: one that names what the generated module exports (TACTIQL1353).
      else if (this.resolutions.get(file)!.targets.includes(undefined) && [...OPERATION_ENTRIES].some((name) => tokens.has(name))) reached.add(file);
    }
    return reached;
  }

  /**
   * The names of the packages of the program whose package.json depends on one of TactiQL's, directly or
   * through another: their types can hold schema data. Undefined when one depends on a package whose
   * files are the project's own, or has a file that names one of the project's by its path.
   */
  private packagesReachingTactiql(): ReadonlySet<string> | undefined {
    const directories = new Map<string, string>();
    for (const file of this.program!.getSourceFileNames()) {
      const name = isPackageFile(file) ? packageOfPath(file) : undefined;
      // Two versions of one package: both package.json files count.
      if (name) directories.set(file.slice(0, file.lastIndexOf(`/node_modules/${name}`) + `/node_modules/${name}`.length), name);
    }
    const own = new Set<string>();
    const manifests = new PackageManifests();
    for (const file of this.files.keys()) {
      const manifest = manifests.nearest(dirname(file));
      if (manifest?.name) own.add(manifest.name);
    }
    const dependents = new Map<string, Set<string>>();
    for (const [directory, name] of directories) {
      const known = this.packageDependencies.get(directory);
      const dependencies = known ?? dependenciesIn(`${directory}/package.json`);
      if (!known) this.packageDependencies.set(directory, dependencies);
      for (const dependency of dependencies) {
        if (own.has(dependency)) return undefined;
        let names = dependents.get(dependency);
        if (!names) dependents.set(dependency, (names = new Set()));
        names.add(name);
      }
    }
    if (this.packageNamesProject()) return undefined;
    const reaching = new Set<string>(TACTIQL_PACKAGES);
    for (const name of reaching) for (const dependent of dependents.get(name) ?? NONE) reaching.add(dependent);
    return reaching;
  }

  /**
   * Whether a package's file of the program names a project file by a path out of `node_modules` (`../../src/graphql`):
   * a package made for the project, which no package.json says. By their texts: `resolveImporters` asks the checker only
   * about the package files a project file imports itself, and one can re-export another's.
   */
  private packageNamesProject(): boolean {
    let stems: Set<string> | undefined;
    for (const file of this.program!.getSourceFileNames()) {
      if (!isPackageFile(file)) continue;
      let outside = this.pathsOutside.get(file);
      if (!outside) this.pathsOutside.set(file, (outside = pathsOutsidePackages(file)));
      if (!outside.length) continue;
      stems ??= new Set([...this.files.keys()].flatMap((own) => [own, moduleStem(own), moduleStem(own).replace(/\/index$/, '')]));
      if (outside.some((path) => stems!.has(path) || stems!.has(moduleStem(path)))) return true;
    }
    return false;
  }

  /** The names a reference to what is declared under `name` can be spelled by: its own, and those modules export it under. */
  namesFor(name: string, k: typeof Ast.SyntaxKind): ReadonlySet<string> {
    this.renames ??= [...this.files.values(), ...this.bridges.values()].flatMap((each) => (each.renames ??= renamesIn(k, each.source)));
    const names = new Set([name]);
    for (const known of names) for (const [from, to] of this.renames) if (from === known) names.add(to);
    return names;
  }

  /** Whether a project file's text holds one of these names, as `filesWith` finds it; true for a file it does not know. Its asker is no frame. */
  holdsAny(file: string, names: ReadonlySet<string>): boolean {
    const tokens = this.files.get(file)?.tokens;
    return !tokens || [...names].some((name) => tokens.has(name));
  }

  /** Every project file of the program. */
  projectFiles(): Iterable<string> {
    return this.files.keys();
  }

  /** The text of a project file of the program, and its tokens (see `tokenize`). */
  textOf(file: string): { text: string; tokens: ReadonlySet<string>; source: Ast.SourceFile } | undefined {
    const indexed = this.files.get(file);
    // Handed out without the checker: a read of the file's text by whoever runs (see text-reads.ts).
    if (indexed) readText(file);
    return indexed && { text: indexed.source.text, tokens: indexed.tokens, source: indexed.source };
  }

  /** Files that import a specifier matching an ambient module's name (`virtual:*` is a pattern). */
  importersOfSpecifier(name: string): Iterable<string> {
    const importers = this.resolveImporters();
    if (!importers) return this.allFiles();
    const star = name.indexOf('*');
    if (star < 0) return importers.bySpecifier.get(name) ?? NONE;
    const prefix = name.slice(0, star);
    const suffix = name.slice(star + 1);
    const files = new Set<string>();
    for (const [specifier, importing] of importers.bySpecifier) {
      if (specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
        for (const file of importing) files.add(file);
      }
    }
    return files;
  }

  /**
   * The bare specifiers of the project's imports that resolve to no file: a package not
   * installed yet (or a module only declared, `declare module 'x'`, which costs a look).
   */
  unresolvedPackages(): string[] {
    if (this.resolveImporters() === null) return [];
    const out = new Set<string>();
    for (const file of this.files.keys()) {
      const resolution = this.resolutions.get(file);
      resolution?.specifiers.forEach((specifier, index) => {
        if (resolution.targets[index] !== undefined || specifier.startsWith('.') || specifier.startsWith('/') || specifier.includes(':')) return;
        out.add(specifier);
      });
    }
    return [...out].sort();
  }

  private resolveImporters(): Importers | null {
    if (this.importers !== undefined) return this.importers;
    try {
      const program = this.program!;
      this.resolve([...this.files.values()].map(({ source }) => source));
      // The package files project files import, and of those the ones importing project files.
      const packages = new Set<string>();
      for (const file of this.files.keys()) {
        for (const target of this.resolutions.get(file)!.targets) if (target && isPackageFile(target)) packages.add(target);
      }
      const names = [...packages];
      const sources = this.api!.batch(...names.map((name) => program.getSourceFile.gen(name))) as (Ast.SourceFile | undefined)[];
      const bridging = this.importingProject(sources.filter((source) => !!source));
      this.resolve(bridging);
      const bridges = new Map<string, Indexed>();
      for (const source of bridging) {
        const known = this.bridges.get(source.fileName);
        bridges.set(source.fileName, known?.source === source ? known : { source, tokens: tokenize(source.text) });
      }
      this.bridges = bridges;
      const importers: Importers = { byFile: new Map(), bySpecifier: new Map() };
      const add = (map: Map<string, Set<string>>, key: string, file: string) => {
        let files = map.get(key);
        if (!files) map.set(key, (files = new Set()));
        files.add(file);
      };
      for (const file of [...this.files.keys(), ...bridges.keys()]) {
        const { specifiers, targets } = this.resolutions.get(file)!;
        specifiers.forEach((specifier, index) => {
          add(importers.bySpecifier, specifier, file);
          const target = targets[index];
          if (target && (this.files.has(target) || bridges.has(target))) add(importers.byFile, target, file);
        });
      }
      return (this.importers = importers);
    } catch {
      this.bridges = new Map();
      return (this.importers = null);
    }
  }

  /** The files of packages that import a project file. A relative import that stays in its package names none: only the others are asked of the checker. */
  private importingProject(sources: readonly Ast.SourceFile[]): Ast.SourceFile[] {
    const imports = sources.flatMap((source) =>
      (source.imports as readonly Ast.StringLiteral[]).filter((specifier) => !withinPackage(source.fileName, specifier.text)).map((specifier) => [source, specifier] as const));
    const importing = new Set<Ast.SourceFile>();
    this.targetsOf(imports).forEach((target, index) => {
      if (target && this.files.has(target)) importing.add(imports[index]![0]);
    });
    return [...importing];
  }

  /** Resolves the imports of the files whose resolution is not known for this text. */
  private resolve(sources: Ast.SourceFile[]): void {
    const stale = sources.filter((source) => this.resolutions.get(source.fileName)?.source !== source);
    if (!stale.length) return;
    const pairs: [Ast.SourceFile, Ast.StringLiteral][] = [];
    for (const source of stale) for (const specifier of source.imports) pairs.push([source, specifier as Ast.StringLiteral]);
    const targets = this.targetsOf(pairs);
    for (const source of stale) this.resolutions.set(source.fileName, { source, specifiers: [], targets: [] });
    pairs.forEach(([source, specifier], index) => {
      const resolution = this.resolutions.get(source.fileName)!;
      resolution.specifiers.push(specifier.text);
      resolution.targets.push(targets[index]);
    });
  }

  /** The file each import names, as the program spells it. */
  private targetsOf(imports: readonly (readonly [Ast.SourceFile, Ast.StringLiteral])[]): (string | undefined)[] {
    if (!imports.length) return [];
    const program = this.program!;
    const resolved = this.api!.batch(...imports.map(([source, specifier]) => program.getResolvedModuleFromModuleSpecifier.gen(specifier, source.fileName))) as (Sync.ResolvedModule | undefined)[];
    // The program's own name for a file, which resolution may spell differently (symlinks).
    const unknown = [...new Set(resolved.flatMap((module) => (module?.resolvedFileName && !this.canonical.has(module.resolvedFileName) ? [module.resolvedFileName] : [])))];
    const files = this.api!.batch(...unknown.map((name) => program.getSourceFile.gen(name))) as (Ast.SourceFile | undefined)[];
    unknown.forEach((name, index) => this.canonical.set(name, files[index]?.fileName));
    return resolved.map((module) => (module?.resolvedFileName === undefined ? undefined : this.canonical.get(module.resolvedFileName)));
  }
}

frameMethods(CallerIndex, ['refresh', 'resolveImporters', 'hasPackageBoundary', 'referencesProject'], (index) => (index as CallerIndex).frame);
