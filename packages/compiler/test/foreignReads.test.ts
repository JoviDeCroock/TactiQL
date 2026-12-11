/**
 * Holds the second part of SOUNDNESS.md ("What one module's analysis reads of other files") to
 * the code: every place in `analyze.ts` that reads a declaration, which may be another file's,
 * has a row with its number of sites, and every member of the host `hostFor` gives an analysis
 * has a row saying what it records. What a row says it reads is the audit's, not this test's.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const soundness = readFileSync(join(here, '..', 'SOUNDNESS.md'), 'utf8');

/** A line that reads a declaration, or takes one through a gateway. */
const SITE = /\.declarations\b|valueDeclaration|\.declaration\b|\bdeclarationOf\(|\bcalleeFunction\(/;
/** The declarations of a `VariableDeclarationList`: the module's own syntax, not a site. */
const SYNTAX = /(declarationList|VariableDeclarationList\))\.declarations/g;
/** A member of a class, at the indentation of `ModuleAnalysis`'s (as `soundnessSites.test.ts` has it). */
const MEMBER = /^ {2}(?:private |protected |public |static |readonly |async |get )*([\w$]+)(?:<[^>]*>)?\(/;
const READS = new Set(['own', 'path', 'identity', 'type', 'host', 'nodes', 'mixed']);

/** The sites of analyze.ts, counted per method. */
function sites(): Record<string, number> {
  const out: Record<string, number> = {};
  let method = '(module)';
  for (const line of readFileSync(join(src, 'analyze.ts'), 'utf8').split('\n')) {
    const member = MEMBER.exec(line);
    if (member) method = member[1]!;
    const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '').replace(SYNTAX, '');
    if (SITE.test(code)) out[method] = (out[method] ?? 0) + 1;
  }
  return out;
}

/** A section of SOUNDNESS.md, from its heading to the next of the same level or above. */
function section(heading: string): string {
  const start = soundness.indexOf(`\n## ${heading}\n`);
  if (start < 0) throw new Error(`SOUNDNESS.md has no section "${heading}"`);
  const next = soundness.slice(start + 1).search(/\n#{1,2} /);
  return next < 0 ? soundness.slice(start) : soundness.slice(start, start + 1 + next);
}

/** The rows of a section's table: the first cell's name, and the other cells. */
function rows(heading: string): { name: string; cells: string[] }[] {
  return section(heading).split('\n').flatMap((line) => {
    const cells = line.replace(/^\| /, '').replace(/ ?\|$/, '').split(' | ');
    const name = /^`([\w$]+)`$/.exec(cells[0] ?? '')?.[1];
    return name ? [{ name, cells: cells.slice(1) }] : [];
  });
}

/** The members of the object `hostFor` returns. */
function hostMembers(): string[] {
  const text = readFileSync(join(src, 'compiler.ts'), 'utf8');
  const start = text.indexOf('    const host: AnalysisHost = {');
  const end = text.indexOf('\n    };', start);
  if (start < 0 || end < 0) throw new Error('compiler.ts: hostFor builds no `const host: AnalysisHost`');
  const out: string[] = [];
  for (const line of text.slice(start, end).split('\n')) {
    const member = /^ {6}(?:get )?([\w$]+)(?:\(\)|:)/.exec(line);
    if (member) out.push(member[1]!);
  }
  return out;
}

describe('SOUNDNESS.md: what one module reads of other files', () => {
  it('has a row for each method that reads a declaration, with its number of sites and what it reads', () => {
    const table = rows('The reads');
    for (const row of table) {
      expect([row.name, READS.has(row.cells[1]!)]).toEqual([row.name, true]);
      // What a site reads of another file's nodes is said, not left for the reader to find.
      if (row.cells[1] === 'nodes' || row.cells[1] === 'mixed') expect([row.name, (row.cells[2] ?? '').length > 0]).toEqual([row.name, true]);
    }
    expect(sites()).toEqual(Object.fromEntries(table.map((row) => [row.name, Number(row.cells[0])])));
  });

  it('has a row for each member of the host an analysis asks, saying what it records', () => {
    const table = rows('The host');
    expect(table.map((row) => row.name).sort()).toEqual(hostMembers().sort());
    for (const row of table) expect([row.name, (row.cells[0] ?? '').length > 0]).toEqual([row.name, true]);
  });
});
