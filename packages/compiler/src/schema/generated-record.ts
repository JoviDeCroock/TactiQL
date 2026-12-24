/**
 * Whether the generated module is up to date: a record of what it was generated from, the
 * generator's own modules included.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version as graphqlVersion } from 'graphql';

/** Work that grows with the schema, counted for the tests that hold it down: schema builds and generations of the module. */
export const codegenWork = { schemaBuilds: 0, generations: 0 };

/**
 * What codegen is: the text of the modules whose code writes the generated files (codegen and
 * companions, and every module of the compiler they import), with the versions of the packages
 * that shape their output. Derived, never a number to bump: a change to any of that code is a
 * new fingerprint, so a compiler start generates the files again.
 */
let fingerprint: string | undefined;
export function codegenFingerprint(): string {
  if (fingerprint) return fingerprint;
  const hash = createHash('sha256');
  const here = dirname(fileURLToPath(import.meta.url));
  for (const [file, text] of codegenModules()) hash.update(`${relative(here, file)}\n${text}\n`);
  let introspection = '';
  try {
    introspection = (createRequire(import.meta.url)('@urql/introspection/package.json') as { version: string }).version;
  } catch {
    // Not installed: the companion that uses it is not generated either.
  }
  hash.update(`graphql ${graphqlVersion}\n@urql/introspection ${introspection}\n`);
  fingerprint = hash.digest('hex');
  return fingerprint;
}

/** The modules whose code writes the generated files, each with its text: codegen and companions, and what they import, in the order of the imports. */
export function codegenModules(): Map<string, string> {
  const here = fileURLToPath(import.meta.url);
  const extension = here.slice(here.lastIndexOf('.'));
  const modules = new Map<string, string>();
  const add = (file: string) => {
    if (modules.has(file) || !existsSync(file)) return;
    const text = readFileSync(file, 'utf8');
    modules.set(file, text);
    for (const match of text.matchAll(/^(?:import|export)\s[^;]*?from\s+'(\.\.?\/[\w./-]+)'/gm)) add(join(dirname(file), match[1]!));
  };
  for (const root of ['codegen', 'companions']) add(join(dirname(here), `${root}${extension}`));
  return modules;
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** What a compiler start generated last: a hash of its inputs, and of each file it left on disk. */
interface GeneratedRecord {
  inputs: string;
  files: Record<string, string>;
}

/**
 * Where the record of a generated module is kept: the nearest `node_modules/.cache/tactiql` above
 * the config's root (never next to the module, which apps commit). Undefined without one.
 */
function recordFile(root: string, output: string): string | undefined {
  for (let directory = root; ; directory = dirname(directory)) {
    if (existsSync(join(directory, 'node_modules'))) return join(directory, 'node_modules', '.cache', 'tactiql', `${sha256(output).slice(0, 16)}.json`);
    if (dirname(directory) === directory) return undefined;
  }
}

/** A hash of everything the generated files are made from: codegen itself, the schema's text, and the options codegen is given. */
export function generatedInputs(sdl: string, plan: unknown): string {
  return sha256(JSON.stringify([codegenFingerprint(), sdl, plan]));
}

/**
 * Whether the files generated from these inputs are on disk as they were written: the record has
 * the same inputs, and every file has the contents it was written with (a file edited by hand, or
 * checked out from another branch, is generated again). Reading and hashing the files is a small
 * part of generating them for a large schema.
 */
export function generatedUpToDate(root: string, output: string, inputs: string): boolean {
  const file = recordFile(root, output);
  if (!file || !existsSync(file)) return false;
  let record: GeneratedRecord;
  try {
    record = JSON.parse(readFileSync(file, 'utf8')) as GeneratedRecord;
  } catch {
    return false;
  }
  if (record.inputs !== inputs || !Object.keys(record.files).length) return false;
  return Object.entries(record.files).every(([path, hash]) => existsSync(path) && sha256(readFileSync(path, 'utf8')) === hash);
}

/**
 * Notes what was generated from these inputs, for the next start (best effort: a read-only
 * `node_modules` keeps no record). Drops the records of generated modules that are gone (a
 * project moved or deleted, a test's copy of one), so they do not pile up.
 */
export function recordGenerated(root: string, output: string, inputs: string, files: readonly { path: string; code: string }[]): void {
  const file = recordFile(root, output);
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    for (const name of readdirSync(dirname(file))) {
      const other = join(dirname(file), name);
      if (other === file || !name.endsWith('.json')) continue;
      try {
        const record = JSON.parse(readFileSync(other, 'utf8')) as GeneratedRecord;
        if (!Object.keys(record.files).some((path) => existsSync(path))) rmSync(other, { force: true });
      } catch {
        // Another start writing it.
      }
    }
    writeFileSync(file, JSON.stringify({ inputs, files: Object.fromEntries(files.map(({ path, code }) => [path, sha256(code)])) } satisfies GeneratedRecord));
  } catch {
    // Generated again at the next start.
  }
}
