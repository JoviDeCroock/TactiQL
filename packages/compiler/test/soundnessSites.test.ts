/**
 * Holds SOUNDNESS.md to the code: every place in src that takes a call's function from the
 * checker has a row, with its number of sites, and a fixture that a test compiles and that
 * reaches it. What the rows say a value callee does is for the soundness tests they name.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const fixtures = join(here, 'fixtures');

/** A line that asks the checker for a call's signature, or reads the declaration of one. */
const SITE = /getResolvedSignature|calleeFunction\(|signature\.declaration|this\.signatureOf\(/;
/** A member of a class, at the indentation of `ModuleAnalysis`'s. */
const MEMBER = /^ {2}(?:private |protected |public |static |readonly |async |get )*([\w$]+)(?:<[^>]*>)?\(/;
/** The primitives every site goes through: not rows. */
const PRIMITIVES = new Set(['signatureOf', 'prefetchSignatures', 'calleeFunction']);

interface Site { file: string; method: string; line: number }

/** Every site of a source file, with the method it is in. */
function sitesOf(file: string): Site[] {
  const out: Site[] = [];
  let method = '(module)';
  readFileSync(join(src, file), 'utf8').split('\n').forEach((text, index) => {
    const member = MEMBER.exec(text);
    if (member) method = member[1]!;
    if (SITE.test(text) && !PRIMITIVES.has(method)) out.push({ file, method, line: index });
  });
  return out;
}

interface Row { method: string; sites: number; fixture: string; why: boolean }

/** The table of SOUNDNESS.md. */
function rows(): Row[] {
  const out: Row[] = [];
  // (The section "The table": other tables of the file are not rows.)
  const text = readFileSync(join(here, '..', 'SOUNDNESS.md'), 'utf8');
  const section = text.slice(text.indexOf('\n## The table\n'), text.indexOf('\n## ', text.indexOf('\n## The table\n') + 1));
  for (const line of section.split('\n')) {
    const cells = line.split(' | ');
    const method = /^\| `(\w+)`$/.exec(cells[0] ?? '')?.[1];
    if (!method) continue;
    const pinned = /^`([^`]+)`( \(tactiql why\))? \|$/.exec(cells.at(-1)!);
    if (!pinned) throw new Error(`SOUNDNESS.md: the row of ${method} names no fixture: ${line}`);
    out.push({ method, sites: Number(cells[1]), fixture: pinned[1]!, why: !!pinned[2] });
  }
  return out;
}

const sources = readdirSync(src).filter((file) => file.endsWith('.ts'));
const table = rows();

describe('SOUNDNESS.md', () => {
  it('has a row for each method that takes a function from the checker, with its number of sites', () => {
    const sites = sources.flatMap(sitesOf);
    // (A site elsewhere needs a hook of its own for the reach check below: say so rather than count it.)
    expect(sites.filter((site) => site.file !== 'analyze.ts').map((site) => `${site.file}:${site.line + 1} ${site.method}`)).toEqual([]);
    const counted: Record<string, number> = {};
    for (const site of sites) counted[site.method] = (counted[site.method] ?? 0) + 1;
    const listed = Object.fromEntries(table.map((row) => [row.method, row.sites]));
    expect(counted).toEqual(listed);
  });

  it('names for each row a fixture that a test compiles', () => {
    const tests = readdirSync(here).filter((file) => file.endsWith('.test.ts') && file !== basename(fileURLToPath(import.meta.url)))
      .map((file) => readFileSync(join(here, file), 'utf8'));
    for (const row of table) {
      expect([row.method, existsSync(join(fixtures, row.fixture))]).toEqual([row.method, true]);
      const name = basename(row.fixture).replace(/\.tsx?$/, '');
      expect([row.method, tests.some((text) => text.includes(name))]).toEqual([row.method, true]);
    }
  });

  // A copy of src with a call before each site, so compiling a row's fixture says which sites it ran.
  const copy = join(here, '.scratch', `sites-src-${process.pid}`);
  afterAll(() => rmSync(copy, { recursive: true, force: true }));

  it('reaches each row\'s sites from its fixture', { timeout: compileLimit(15) }, async () => {
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(dirname(copy), { recursive: true });
    cpSync(src, copy, { recursive: true });
    const lines = readFileSync(join(src, 'analyze.ts'), 'utf8').split('\n');
    const before = new Map<number, Set<string>>();
    for (const site of sitesOf('analyze.ts')) {
      // Where the statement the site is in starts: a call inserted there is a statement of its own.
      let start = site.line;
      for (;;) {
        let previous = start - 1;
        while (previous >= 0 && lines[previous]!.trim() === '') previous--;
        const text = lines[previous]!.trim();
        if (/[;{}]$/.test(text) || /^(\/\/|\*|\/\*)/.test(text)) break;
        start = previous;
      }
      (before.get(start) ?? before.set(start, new Set()).get(start)!).add(site.method);
    }
    const out: string[] = [];
    lines.forEach((text, index) => {
      const indent = /^\s*/.exec(text)![0];
      for (const method of before.get(index) ?? []) out.push(`${indent}(globalThis as any).__tactiqlSite?.(${JSON.stringify(method)}, this.file);`);
      out.push(text);
    });
    writeFileSync(join(copy, 'analyze.ts'), out.join('\n'));

    const reached = new Set<string>();
    (globalThis as { __tactiqlSite?: (method: string, file: string) => void }).__tactiqlSite = (method, file) => reached.add(`${method} ${file}`);
    try {
      const { Compiler, resolveConfig, whyFile } = await import(pathToFileURL(join(copy, 'index.ts')).href) as typeof import('../src/index.ts');
      const projects = [...new Set(table.map((row) => row.fixture.split('/')[0]!))];
      for (const project of projects) {
        const root = join(fixtures, project);
        const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
        try {
          for (const row of table.filter((row) => row.fixture.startsWith(`${project}/`))) {
            const file = join(fixtures, row.fixture);
            compiler.transform(file);
            if (row.why) whyFile(compiler, file);
          }
        } finally {
          compiler.close();
        }
      }
    } finally {
      delete (globalThis as { __tactiqlSite?: unknown }).__tactiqlSite;
    }
    const missed = table.filter((row) => !reached.has(`${row.method} ${join(fixtures, row.fixture)}`)).map((row) => `${row.method}: ${row.fixture}`);
    expect(missed).toEqual([]);
  });
});
