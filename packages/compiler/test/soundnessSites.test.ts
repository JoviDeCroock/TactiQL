/**
 * Holds SOUNDNESS.md to the code: every place in src that takes a call's function from the
 * checker has a row, with its number of sites, and a fixture that a test compiles and that
 * reaches it. What the rows say a value callee does is for the soundness tests they name.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';
import { countRequests } from '../bench/app.ts';
import { withinMeasure } from './measures.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const fixtures = join(here, 'fixtures');

/** A line that asks the checker for a call's signature, or reads the declaration of one. */
const SITE = /getResolvedSignature|calleeFunction\(|signature\.declaration|this\.signatureOf\(|\bsignatureOf\(mod\b/;
/** A member of a class (`CLASS`), at the indentation of one. */
const MEMBER = /^ {2}(?:private |protected |public |static |readonly |async |get |abstract )*([\w$]+)(?:<[^>]*>)?\(/;
/** A member declared `abstract` in a base class: a signature with no body, so never a site. */
const ABSTRACT = /^ {2}(?:private |protected |public )?abstract /;
const CLASS = /^(?:export )?(?:abstract )?class /;
/** A function at the top of a module. */
const FUNCTION = /^(?:export )?(?:async )?function\*? ?([\w$]+)(?:<[^>]*>)?\(/;
/** The primitives every site goes through: not rows. */
const PRIMITIVES = new Set(['signatureOf', 'prefetchSignatures', 'calleeFunction']);

interface Site {
  file: string;
  method: string;
  line: number;
}

/** Every site of a source file, with the method (or function) it is in. */
function sitesOf(file: string): Site[] {
  return sitesIn(file, readFileSync(join(src, file), 'utf8'));
}

/** Every site of the text of `file`, with the method (or function) it is in. */
function sitesIn(file: string, source: string): Site[] {
  const out: Site[] = [];
  let method = '(module)';
  let inClass = false;
  source.split('\n').forEach((text, index) => {
    if (CLASS.test(text)) inClass = true;
    else if (text.startsWith('}')) inClass = false;
    const member = (inClass ? MEMBER.exec(text) : null) ?? FUNCTION.exec(text);
    if (member) method = member[1]!;
    if (SITE.test(text) && !PRIMITIVES.has(method) && !ABSTRACT.test(text)) out.push({ file, method, line: index });
  });
  return out;
}

interface Row {
  file: string;
  method: string;
  sites: number;
  fixture: string;
  why: boolean;
}

/** The table of SOUNDNESS.md: under a heading for each file of src with a site (`### \`analysis/places/aliases.ts\``). */
function rows(): Row[] {
  const out: Row[] = [];
  // (The section "The table": other tables of the file are not rows.)
  const text = readFileSync(join(here, '..', 'SOUNDNESS.md'), 'utf8');
  const section = text.slice(
    text.indexOf('\n## The table\n'),
    text.indexOf('\n## ', text.indexOf('\n## The table\n') + 1),
  );
  let file: string | undefined;
  for (const line of section.split('\n')) {
    const heading = /^### `([\w./-]+\.ts)`$/.exec(line);
    if (heading) file = heading[1]!;
    const cells = line.split(' | ');
    const method = /^\| `(\w+)`$/.exec(cells[0] ?? '')?.[1];
    if (!method) continue;
    const pinned = /^`([^`]+)`( \(tactiql why\))? \|$/.exec(cells.at(-1)!);
    if (!pinned) throw new Error(`SOUNDNESS.md: the row of ${method} names no fixture: ${line}`);
    if (!file) throw new Error(`SOUNDNESS.md: the row of ${method} is under no file's heading: ${line}`);
    out.push({ file, method, sites: Number(cells[1]), fixture: pinned[1]!, why: !!pinned[2] });
  }
  return out;
}

const sources = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith('.ts'));
const table = rows();

describe('SOUNDNESS.md', () => {
  it('has a row for each method that takes a function from the checker, with its number of sites, under its file', () => {
    const counted: Record<string, number> = {};
    for (const site of sources.flatMap(sitesOf))
      counted[`${site.file} ${site.method}`] = (counted[`${site.file} ${site.method}`] ?? 0) + 1;
    const listed = Object.fromEntries(table.map((row) => [`${row.file} ${row.method}`, row.sites]));
    expect(counted).toEqual(listed);
  });

  it('counts no site in an abstract declaration, which ends the member above it', () => {
    // A base class of a chain (`OperationLink`) declares what it calls further up as abstract: `calleeFunction(` there is a signature, not a site of `read`.
    const source = [
      'export abstract class Section {',
      '  protected read(call: CallLike) {',
      '    return this.signatureOf(call);',
      '  }',
      '  protected abstract calleeFunction(node: CallLike): FnNode | undefined;',
      '}',
    ].join('\n');
    expect(sitesIn('section.ts', source).map((site) => `${site.method}:${site.line}`)).toEqual(['read:2']);
  });

  it('names for each row a fixture that a test compiles', () => {
    // (The tests of `compiler.test.ts` and `soundness.test.ts` are a file per subject, in a folder.)
    const tests = [here, join(here, 'compiler'), join(here, 'soundness')].flatMap((folder) =>
      readdirSync(folder)
        .filter(
          (file) =>
            file.endsWith(folder === here ? '.test.ts' : '.ts') && file !== basename(fileURLToPath(import.meta.url)),
        )
        .map((file) => readFileSync(join(folder, file), 'utf8')),
    );
    for (const row of table) {
      expect([row.method, existsSync(join(fixtures, row.fixture))]).toEqual([row.method, true]);
      const name = basename(row.fixture).replace(/\.tsx?$/, '');
      expect([row.method, tests.some((text) => text.includes(name))]).toEqual([row.method, true]);
    }
  });

  // A copy of src with a call before each site, so compiling a row's fixture says which sites it ran.
  const copy = join(here, '.scratch', `sites-src-${process.pid}`);
  afterAll(() => rmSync(copy, { recursive: true, force: true }));

  // Each row's fixture of the soundness project compiled with an instrumented copy of src.
  it("reaches each row's sites from its fixture", { timeout: compileLimit(MEASURES.soundnessSites.cpu) }, async () => {
    rmSync(copy, { recursive: true, force: true });
    mkdirSync(dirname(copy), { recursive: true });
    cpSync(src, copy, { recursive: true });
    for (const file of sources.filter((each) => sitesOf(each).length)) instrument(file, copy);

    const reached = new Set<string>();
    /** The fixture compiling: what a site in no function of the analysis (no `mod`) reports. */
    let compiling = '';
    (
      globalThis as { __tactiqlSite?: (file: string, method: string, analyzed: string | undefined) => void }
    ).__tactiqlSite = (file, method, analyzed) => reached.add(`${file} ${method} ${analyzed ?? compiling}`);
    try {
      const { Compiler, resolveConfig, whyFile } = (await import(
        pathToFileURL(join(copy, 'index.ts')).href
      )) as typeof import('../src/index.ts');
      const projects = [...new Set(table.map((row) => row.fixture.split('/')[0]!))];
      const counted: Map<string, number>[] = [];
      for (const project of projects) {
        const root = join(fixtures, project);
        const compiler = await Compiler.create(
          resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }),
        );
        counted.push(countRequests(compiler as never));
        try {
          for (const row of table.filter((row) => row.fixture.startsWith(`${project}/`))) {
            const file = join(fixtures, row.fixture);
            compiling = file;
            compiler.transform(file);
            if (row.why) whyFile(compiler, file);
          }
        } finally {
          compiler.close();
        }
      }
      withinMeasure('soundnessSites', counted);
    } finally {
      delete (globalThis as { __tactiqlSite?: unknown }).__tactiqlSite;
    }
    const missed = table
      .filter((row) => !reached.has(`${row.file} ${row.method} ${join(fixtures, row.fixture)}`))
      .map((row) => `${row.file} ${row.method}: ${row.fixture}`);
    expect(missed).toEqual([]);
  });
});

/** Writes into `copy` the source file with a call before the statement of each of its sites: the file analyzed is `mod.file` in a function of the analysis. */
function instrument(source: string, copy: string): void {
  const lines = readFileSync(join(src, source), 'utf8').split('\n');
  const before = new Map<number, Set<string>>();
  for (const site of sitesOf(source)) {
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
    const analyzed =
      /\bmod\b/.test(text) ||
      lines
        .slice(0, index)
        .findLast((line) => FUNCTION.test(line))
        ?.includes('mod: ModuleAnalysis')
        ? 'mod.file'
        : 'undefined';
    for (const method of before.get(index) ?? [])
      out.push(
        `${indent}(globalThis as any).__tactiqlSite?.(${JSON.stringify(source)}, ${JSON.stringify(method)}, ${analyzed});`,
      );
    out.push(text);
  });
  writeFileSync(join(copy, source), out.join('\n'));
}
