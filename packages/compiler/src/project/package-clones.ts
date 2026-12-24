/**
 * What installed packages set on elements they are given, read from their JavaScript: the names in the props of each
 * `cloneElement()` (Material UI's `Tabs` sets `selected` on its children), or any name where the props are not written
 * there (Radix UI's `Slot` puts its own props on its child).
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const SCRIPT = /\.[cm]?[jt]sx?$/;
const DECLARATION = /\.d\.([cm]?)ts$/;
/** Directories of a package that no app runs. */
const SKIPPED = new Set(['node_modules', 'test', 'tests', '__tests__', 'umd']);

/** Packages that render what they are given, or hand out `cloneElement`, and set no prop a component of the app reads. */
export const RENDERERS: ReadonlySet<string> = new Set(['react', 'react-dom', 'preact', 'next']);

/** What code sets on elements it is given: these names, or any (`open`). */
export interface ClonedNames {
  readonly names: ReadonlySet<string>;
  readonly open: boolean;
}

/** A script of a package: what its clones set, and what it imports. */
interface Script extends ClonedNames {
  readonly imports: readonly string[];
  readonly stamp: string;
}

/** What was read, by path: read again when the file has changed (an install). */
const scripts = new Map<string, Script>();

/** The package a path under `node_modules` is in, and its directory; `@types/x` is `x`. */
export function packageAt(path: string): { name: string; directory: string; types: boolean } | undefined {
  const found = /^(.*[\\/]node_modules)[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(path);
  if (!found) return undefined;
  const written = found[2]!.replaceAll('\\', '/');
  const types = written.startsWith('@types/');
  return { name: types ? written.slice(7).replace(/^(.+)__/, '@$1/') : written, directory: found[0], types };
}

/**
 * What the code behind these declaration files may set on elements it is given: of each, the script beside it
 * (`Tabs/Tabs.d.ts` and `Tabs/Tabs.js`) and what that imports, or every script of its package when there is none.
 * `root` is the project's, where the code of a package whose types are installed apart is found. With `any`, the names do
 * not matter once a clone may set any.
 */
export function clonesBehind(declarations: Iterable<string>, root: string, any = false): ClonedNames {
  const names = new Set<string>();
  let open = false;
  const seen = new Set<string>();
  const pending: string[] = [];
  const add = (path: string) => {
    if (!seen.has(path)) pending.push(path);
    seen.add(path);
  };
  /** The packages with a declaration file no script is beside, read last. */
  const whole = new Set<string>();
  for (const file of declarations) {
    const beside = scriptBeside(file);
    const at = beside === undefined ? packageAt(file) : undefined;
    if (beside) add(beside);
    else if (at) whole.add(codeOf(at, root));
  }
  for (;;) {
    for (let path = pending.pop(); path !== undefined && !(any && open); path = pending.pop()) {
      const script = readScript(path);
      if (!script) continue;
      for (const name of script.names) names.add(name);
      open ||= script.open;
      for (const specifier of script.imports) for (const each of importedBy(path, specifier)) add(each);
    }
    const [directory] = whole;
    if (directory === undefined || (any && open)) break;
    whole.delete(directory);
    for (const script of scriptsOf(directory)) add(script);
  }
  return { names, open };
}

/** The directory with the code of a package: that of `x` for `@types/x`, beside it or in the project. */
export function codeOf(at: { name: string; directory: string; types: boolean }, root: string): string {
  if (!at.types) return at.directory;
  const beside = join(at.directory, '..', '..', at.name);
  return existsSync(beside) ? beside : join(root, 'node_modules', at.name);
}

/** The script a declaration file declares, by its name. */
function scriptBeside(file: string): string | undefined {
  const declared = DECLARATION.exec(file);
  // A package that ships its source is its own code.
  if (!declared) return file;
  const stem = file.slice(0, declared.index);
  return [`${stem}.${declared[1]}js`, `${stem}.js`, `${stem}.mjs`, `${stem}.cjs`, `${stem}.jsx`].find((path) => existsSync(path));
}

/** Every script of a directory. */
function scriptsOf(directory: string): string[] {
  const out: string[] = [];
  const pending = [directory];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name) && !entry.name.startsWith('.')) pending.push(join(dir, entry.name));
      } else if (SCRIPT.test(entry.name) && !DECLARATION.test(entry.name) && !entry.name.endsWith('.min.js')) out.push(join(dir, entry.name));
    }
  }
  return out;
}

/** The scripts an import of one leads to: a file of the package, or another package's entry (none for one that renders). */
function importedBy(from: string, specifier: string): string[] {
  if (specifier.startsWith('.')) {
    const path = resolve(dirname(from), specifier);
    const found = [path, ...['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '/index.js', '/index.mjs', '/index.cjs', '/index.ts'].map((end) => path + end)]
      .find((each) => SCRIPT.test(each) && statSync(each, { throwIfNoEntry: false })?.isFile());
    return found ? [found] : [];
  }
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  if (RENDERERS.has(name) || !/^[@\w]/.test(name) || specifier.startsWith('node:')) return [];
  let real: string;
  try {
    real = realpathSync(from);
  } catch {
    return [];
  }
  const directory = installedAt(real, name);
  if (!directory || !rendersReact(directory)) return [];
  try {
    return [createRequire(real).resolve(specifier)];
  } catch {
    // An entry `require()` may not load (ES modules only).
    return scriptsOf(directory);
  }
}

/** Where a package is installed for a file, as Node.js looks for it. */
function installedAt(file: string, name: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const directory = join(dir, 'node_modules', name);
    if (existsSync(join(directory, 'package.json'))) return directory;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Whether a package depends on React or Preact: any other makes no element. */
export function rendersReact(directory: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { dependencies?: object; peerDependencies?: object };
    const needs = { ...manifest.dependencies, ...manifest.peerDependencies };
    return 'react' in needs || 'preact' in needs;
  } catch {
    return false;
  }
}

function readScript(path: string): Script | undefined {
  const at = statSync(path, { throwIfNoEntry: false });
  if (!at?.isFile()) return undefined;
  const stamp = `${at.mtimeMs}:${at.size}`;
  const known = scripts.get(path);
  if (known?.stamp === stamp) return known;
  const text = readFileSync(path, 'utf8');
  const imports = new Set<string>();
  for (const [, specifier] of text.matchAll(/(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*["']([^"'\n]+)["']/g)) imports.add(specifier!);
  const script = { ...clonesIn(text), imports: [...imports], stamp };
  scripts.set(path, script);
  return script;
}

/** What the `cloneElement()` calls of a file's text set; any name for props not written out there, or a copy made of an element's `type`. */
export function clonesIn(text: string): ClonedNames {
  const names = new Set<string>();
  let open = /\b(?:createElement|jsxs?)\s*\)?\s*\(\s*[\w$.]+\.type\s*,/.test(text);
  if (!text.includes('cloneElement')) return { names, open };
  for (const call of text.matchAll(/(?<!function\s+)\bcloneElement\s*\)?\s*\(/g)) {
    const element = argumentAt(text, call.index + call[0].length);
    let props = text[element.end] === ',' ? argumentAt(text, element.end + 1).text : '';
    // Props made just before (`const childProps = { selected: true }; cloneElement(child, childProps)`).
    if (/^[A-Za-z_$][\w$]*$/.test(props) && !/^(?:null|undefined)$/.test(props)) {
      const name = props.replaceAll('$', '\\$');
      const made = [...text.slice(Math.max(0, call.index - 20_000), call.index).matchAll(new RegExp(`(?<![\\w$.])${name}\\s*=(?![=>])`, 'g'))].at(-1);
      // Written to once it is made: more than its names.
      const after = made && text.slice(Math.max(0, call.index - 20_000) + made.index + made[0].length, call.index);
      if (made && !new RegExp(`(?<![\\w$.])${name}\\s*[.[]`).test(after!)) props = argumentAt(after!, 0).text;
    }
    if (/^(?:|null|undefined|void 0)$/.test(props)) continue;
    const written = keysIn(props);
    for (const name of written.names) if (name !== 'key' && name !== 'ref') names.add(name);
    if (!props.startsWith('{') || written.spread) open = true;
  }
  return { names, open };
}

/** The expression from `start` up to the comma, semicolon or closing bracket that ends it. */
function argumentAt(text: string, start: number): { text: string; end: number } {
  let depth = 0;
  let at = start;
  for (; at < text.length; at++) {
    const char = text[at]!;
    const past = skipped(text, at);
    if (past > at) at = past - 1;
    else if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char) && --depth < 0) break;
    else if (!depth && (char === ',' || char === ';')) break;
  }
  return { text: text.slice(start, at).trim(), end: at };
}

/** Past the string or comment that starts at `at`; `at` itself where none does. */
function skipped(text: string, at: number): number {
  const char = text[at]!;
  const comment = char === '/' ? ({ '*': '*/', '/': '\n' } as Record<string, string>)[text[at + 1] ?? ''] : undefined;
  if (comment) {
    const end = text.indexOf(comment, at + 2);
    return end < 0 ? text.length : end + comment.length;
  }
  if (char !== '"' && char !== "'" && char !== '`') return at;
  for (let end = at + 1; end < text.length; end++) {
    if (text[end] === '\\') end++;
    else if (text[end] === char) return end + 1;
  }
  return text.length;
}

/** The plain names among the keys of the object literals in an expression, but for those in a function's body; and whether there are others. */
function keysIn(text: string): { names: Set<string>; spread: boolean } {
  const names = new Set<string>();
  let spread = false;
  /** For each open bracket, whether it is an object literal's. */
  const open: boolean[] = [];
  let before = '';
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    const past = skipped(text, at);
    if (open.at(-1) && (before === '{' || before === ',')) {
      const key = /^(?:(["'])([\w$-]+)\1(?=\s*:)|([A-Za-z_$][\w$]*)(?=\s*[:,}(]))/.exec(text.slice(at, at + 200));
      if (key) names.add(key[2] ?? key[3]!);
      else if (char === '[' || text.startsWith('...', at)) spread = true;
    }
    if (past > at) {
      if (char !== '/') before = char;
      at = past - 1;
      continue;
    }
    if (/\s/.test(char)) continue;
    if (char === '{') open.push(!/[)>;}]/.test(before));
    else if (char === '(' || char === '[') open.push(false);
    else if (')]}'.includes(char)) open.pop();
    before = char;
  }
  return { names, spread };
}
