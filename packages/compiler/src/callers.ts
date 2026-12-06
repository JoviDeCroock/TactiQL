/**
 * Which modules can call a function, for finding a hook's callers (see
 * `Compiler.consumersOf`) without asking the language service, whose reference search
 * reads the whole project on every request.
 *
 * A call the caller's module accepts as running `fn` (`ModuleAnalysis.callsFunction`)
 * names it through one of:
 * - a property, `x.useT()`: a method, a namespace import, `typeof import()`, a global,
 *   an augmented type. The property's name is the name `fn` is declared or exported
 *   under, so the caller's text holds it, whatever the path to the declaration.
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
 *
 * Tokens over-approximate (strings and comments count too), which only costs time.
 * Escaped identifiers (`useT`) are tokenized decoded as well.
 */
import type { Ast, Sync } from './backend.ts';

/** A pseudo-token for files that read a property named `default`. */
export const DEFAULT_READ = '.default';

const TOKEN = /[\p{ID_Start}$_][\p{ID_Continue}$‌‍]*/gu;
const ESCAPE = /\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g;
/** `.default`, possibly with whitespace or comments around the dot. */
const DEFAULT_PROPERTY = /\.(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*default(?![\p{ID_Continue}$‌‍])/u;

function tokenize(text: string): Set<string> {
  const tokens = new Set(text.match(TOKEN));
  if (text.includes('\\u')) {
    const decoded = text.replace(ESCAPE, (_, braced: string | undefined, short: string | undefined) => String.fromCodePoint(parseInt(braced ?? short!, 16)));
    for (const token of decoded.match(TOKEN) ?? []) tokens.add(token);
    if (DEFAULT_PROPERTY.test(decoded)) tokens.add(DEFAULT_READ);
  }
  if (DEFAULT_PROPERTY.test(text)) tokens.add(DEFAULT_READ);
  return tokens;
}

interface Importers {
  byFile: Map<string, Set<string>>;
  /** By specifier text, for ambient modules (`declare module 'virtual:x'`), which resolve to no file. */
  bySpecifier: Map<string, Set<string>>;
}

const NONE: readonly string[] = Object.freeze([]);

export class CallerIndex {
  /**
   * Kept across snapshots: an unchanged file is the same `SourceFile` object in the next
   * snapshot, so only changed files are tokenized again.
   */
  private files = new Map<string, { source: Ast.SourceFile; tokens: ReadonlySet<string> }>();
  private byToken = new Map<string, Set<string>>();
  /** Resolution depends on other files (and on files appearing): rebuilt per snapshot, when needed. */
  private importers: Importers | undefined;
  private program: Sync.Program | undefined;
  private api: Sync.API | undefined;

  /** Brings the index up to date with a program's project files. */
  refresh(program: Sync.Program, api: Sync.API): void {
    this.program = program;
    this.api = api;
    this.importers = undefined;
    const names = program.getSourceFileNames().filter((name) => !name.includes('/node_modules/'));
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

  /** Every project file. */
  allFiles(): Iterable<string> {
    return this.files.keys();
  }

  /** Project files whose text contains a token. */
  filesWith(token: string): Iterable<string> {
    return this.byToken.get(token) ?? NONE;
  }

  /** Project files that import a module directly (statically, dynamically, or in a type). */
  importersOf(file: string): Iterable<string> {
    const importers = this.resolveImporters();
    return importers ? importers.byFile.get(file) ?? NONE : this.files.keys();
  }

  /** Project files that import a specifier, for ambient modules. */
  importersOfSpecifier(specifier: string): Iterable<string> {
    const importers = this.resolveImporters();
    return importers ? importers.bySpecifier.get(specifier) ?? NONE : this.files.keys();
  }

  /** Undefined when resolution failed: then every file is an importer. */
  private resolveImporters(): Importers | undefined {
    if (this.importers) return this.importers;
    const program = this.program!;
    const pairs: [Ast.SourceFile, Ast.StringLiteral][] = [];
    for (const { source } of this.files.values()) for (const specifier of source.imports) pairs.push([source, specifier as Ast.StringLiteral]);
    let resolved: (Sync.ResolvedModule | undefined)[];
    try {
      resolved = this.api!.batch(...pairs.map(([source, specifier]) => program.getResolvedModuleFromModuleSpecifier.gen(specifier, source.fileName))) as (Sync.ResolvedModule | undefined)[];
    } catch {
      return undefined;
    }
    const importers: Importers = { byFile: new Map(), bySpecifier: new Map() };
    const add = (map: Map<string, Set<string>>, key: string, file: string) => {
      let files = map.get(key);
      if (!files) map.set(key, (files = new Set()));
      files.add(file);
    };
    // The program's own name for a file, which resolution may spell differently (symlinks).
    const canonical = new Map<string, string | undefined>();
    pairs.forEach(([source, specifier], index) => {
      add(importers.bySpecifier, specifier.text, source.fileName);
      const target = resolved[index]?.resolvedFileName;
      if (!target || target.includes('/node_modules/')) return;
      if (!canonical.has(target)) canonical.set(target, program.getSourceFile(target)?.fileName);
      const file = canonical.get(target);
      if (file) add(importers.byFile, file, source.fileName);
    });
    return (this.importers = importers);
  }
}
