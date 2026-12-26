/**
 * The cold build a running tool is held to: the modules, manifest and operations snapshot a clean
 * build of the files on disk makes (shared by the tools that run on one backend), and how what a tool
 * serves or writes differs from it.
 */
import {
  BuildSession,
  manifestText,
  renderSnapshot,
  SNAPSHOT_FILE,
  snapshotFile,
  snapshotOf,
  type BuildMode,
  type LinkedOperation,
} from '@tactiql/compiler';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { sources } from './served.ts';

/** What a module was compiled to: its text (the source for one tactiql leaves alone), or `ERROR <codes>`. */
export type Served = ReadonlyMap<string, string>;

export interface Cold {
  /** By module, from the root. */
  readonly modules: Served;
  readonly manifest: string;
  /** The operations snapshot a check of the project makes, when the config keeps one and it has no errors. */
  readonly snapshot?: string | undefined;
}

const errorOf = (codes: readonly string[]) => `ERROR ${[...new Set(codes)].sort().join(',')}`;

/** The diagnostic codes in a build tool's error, as a served module (see `Served`). */
export function errorText(error: unknown): string {
  const codes = String((error as Error)?.message ?? error).match(/TACTIQL\d{4}/g) ?? [];
  return codes.length ? errorOf(codes) : `THROWS ${String((error as Error)?.message ?? error).split('\n')[0]}`;
}

const colds = new Map<string, Cold & { root: string }>();
let copies = 0;

// The scenarios share the same linked dependencies. The config in the digest selects
// the backend. Reuse identical builds across tools, rebasing any absolute paths.
export async function cold(root: string, mode: BuildMode): Promise<Cold> {
  const key = `${JSON.stringify(mode)}:${digestOfTree(root)}`;
  const known = colds.get(key);
  if (known) {
    if (known.root === root) return known;
    const rebase = (text: string) => text.replaceAll(known.root, root);
    return {
      modules: new Map([...known.modules].map(([file, text]) => [file, rebase(text)])),
      manifest: rebase(known.manifest),
      snapshot: known.snapshot && rebase(known.snapshot),
    };
  }
  // A directory of its own each time: the config module is imported by its path, once.
  const copy = `${root}-cold-${++copies}`;
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy, { recursive: true });
  for (const entry of readdirSync(root)) {
    if (['node_modules', 'dist', '.vite', 'persisted-operations.json', SNAPSHOT_FILE].includes(entry)) continue;
    cpSync(join(root, entry), join(copy, entry), { recursive: true, dereference: true });
  }
  rmSync(join(copy, 'src', 'graphql.ts'), { force: true });
  cpSync(join(root, 'node_modules'), join(copy, 'node_modules'), { recursive: true, verbatimSymlinks: true });
  const session = new BuildSession();
  const modules = new Map<string, string>();
  const operations: LinkedOperation[] = [];
  let snapshot: string | undefined;
  try {
    await session.start(copy, mode);
    const real = realpathSync(copy);
    // Compiled code may name files: by the project's root, not the copy's.
    const named = (text: string) => text.replaceAll(real, root);
    for (const file of sources(copy)) {
      const text = readFileSync(join(copy, file), 'utf8');
      const result = session.transform(join(real, file), text);
      if (!result) continue;
      modules.set(
        file,
        result.errors.length ? errorOf(result.errors.map((error) => error.code)) : named(result.code ?? text),
      );
      operations.push(...result.operations);
    }
    // The snapshot `tactiql codegen` would write now (none while the project has errors).
    const compiler = session.compiler;
    if (compiler && snapshotFile(compiler.config)) {
      const checked = compiler.check();
      if (!checked.diagnostics.some((diagnostic) => diagnostic.severity === 'error'))
        snapshot = named(renderSnapshot(snapshotOf(compiler, checked.operations)));
    }
  } catch (error) {
    modules.set('(session)', errorText(error));
  } finally {
    session.close();
    rmSync(copy, { recursive: true, force: true });
  }
  const result = { root, modules, manifest: coldManifest(operations), snapshot };
  colds.set(key, result);
  return result;
}

/** Modification time and size of each file of the project (packages linked in aside). */
export function stamps(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (
        ['dist', '.vite', '.cache', 'persisted-operations.json', SNAPSHOT_FILE].includes(entry.name) ||
        entry.isSymbolicLink()
      )
        continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        const stat = statSync(path);
        out.set(relative(root, path), `${stat.mtimeMs}:${stat.size}`);
      }
    }
  };
  visit(root);
  return out;
}

function digestOfTree(root: string): string {
  const hash = createHash('sha256');
  const visit = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // Packages a scenario writes count; those linked in (React) do not change.
      if (
        ['dist', '.vite', '.cache', 'persisted-operations.json', SNAPSHOT_FILE].includes(entry.name) ||
        entry.isSymbolicLink()
      )
        continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (statSync(path).isFile()) hash.update(`${relative(root, path)}\0${readFileSync(path)}\0`);
    }
  };
  visit(root);
  return hash.digest('hex');
}

/** The lines of the operations snapshot a tool wrote that a cold check makes otherwise. */
export function snapshotDifferences(written: string | undefined, expected: string): string[] {
  if (written === expected) return [];
  if (written === undefined) return ['snapshot: none written'];
  const have = new Set(written.split('\n'));
  const want = new Set(expected.split('\n'));
  const lacks = [...want].filter((line) => !have.has(line));
  const extra = [...have].filter((line) => !want.has(line));
  const shown = (lines: string[]) =>
    lines
      .slice(0, 6)
      .map((line) => line.trim())
      .join(' | ') + (lines.length > 6 ? ` (+${lines.length - 6})` : '');
  return [`snapshot (${SNAPSHOT_FILE}) is stale: lacks [${shown(lacks)}], has [${shown(extra)}]`];
}

export const digestOfCold = (reference: Cold) => JSON.stringify([...reference.modules].sort());

function coldManifest(operations: LinkedOperation[]): string {
  try {
    return manifestText(operations);
  } catch (error) {
    return errorText(error);
  }
}

/** Every compiled operation of a module's text, by name. */
function artifacts(code: string): Map<string, { document?: string }> {
  const out = new Map<string, { document?: string }>();
  for (const match of code.matchAll(/= (\{"kind":"(?:query|mutation|subscription)".*?\});/g)) {
    try {
      const artifact = JSON.parse(match[1]!) as { name: string; document?: string };
      out.set(artifact.name, artifact);
    } catch {
      // Not an artifact after all.
    }
  }
  return out;
}

/**
 * How what a tool served differs from the cold build, one line per difference (none when
 * they are the same): only modules the tool has compiled are compared.
 */
export function differences(served: Served, reference: Cold): string[] {
  const lines: string[] = [];
  for (const [file, live] of served) {
    const expected = reference.modules.get(file);
    if (expected === undefined || live === expected) continue;
    // A tool stops at a module's first error: its codes are among the cold build's.
    if (live.startsWith('ERROR ') && expected.startsWith('ERROR ')) {
      const codes = new Set(expected.slice(6).split(','));
      if (
        live
          .slice(6)
          .split(',')
          .every((code) => codes.has(code))
      )
        continue;
    }
    if (/^(ERROR|THROWS)/.test(live) || /^(ERROR|THROWS)/.test(expected)) {
      lines.push(
        `${file}: served ${/^(ERROR|THROWS)/.test(live) ? live : 'code'}, cold ${/^(ERROR|THROWS)/.test(expected) ? expected : 'code'}`,
      );
      continue;
    }
    const a = artifacts(live);
    const b = artifacts(expected);
    let said = false;
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(name)?.document ?? '';
      const y = b.get(name)?.document ?? '';
      if (JSON.stringify(a.get(name)) === JSON.stringify(b.get(name))) continue;
      said = true;
      const xs = new Set(x.split('\n').map((line) => line.trim()));
      const ys = new Set(y.split('\n').map((line) => line.trim()));
      const missing = [...ys].filter((line) => !xs.has(line));
      const surplus = [...xs].filter((line) => !ys.has(line));
      lines.push(
        `${file}: ${name} is stale: lacks [${missing.join(' | ')}]${surplus.length ? `, has [${surplus.join(' | ')}]` : ''}`,
      );
    }
    if (!said) {
      const a = live.split('\n');
      const b = expected.split('\n');
      const at = a.findIndex((line, index) => line !== b[index]);
      lines.push(
        `${file}: compiled code differs (operations equal) at line ${at + 1}: served ${JSON.stringify(a[at]?.slice(0, 160))}, cold ${JSON.stringify(b[at]?.slice(0, 160))}`,
      );
    }
  }
  if (reference.modules.has('(session)')) lines.push(`cold session: ${reference.modules.get('(session)')}`);
  return lines;
}

/** How a manifest a tool wrote differs from the cold build's, by operation id. */
export function manifestDifferences(written: string | undefined, expected: string): string[] {
  if (written === expected) return [];
  if (written === undefined) return ['manifest: not written'];
  let a: Record<string, string>;
  let b: Record<string, string>;
  try {
    a = JSON.parse(written) as Record<string, string>;
    b = JSON.parse(expected) as Record<string, string>;
  } catch {
    return [`manifest: written ${written.slice(0, 80)}, cold ${expected.slice(0, 80)}`];
  }
  const name = (document: string) =>
    /(?:query|mutation|subscription) (\w+)/.exec(document)?.[1] ?? document.slice(0, 40);
  const missing = Object.keys(b)
    .filter((id) => !(id in a))
    .map((id) => name(b[id]!));
  const surplus = Object.keys(a)
    .filter((id) => !(id in b))
    .map((id) => name(a[id]!));
  if (!missing.length && !surplus.length) return ['manifest: same operations, different text (key order or format)'];
  return [`manifest: lacks [${missing.join(', ')}], has [${surplus.join(', ')}]`];
}
