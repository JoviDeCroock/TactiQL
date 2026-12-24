/**
 * Holds the second part of SOUNDNESS.md ("What one module's analysis reads of other files") to
 * the code: every place in `analysis/analyze.ts` that reads a declaration, which may be another file's, or
 * resolves a declaration's handle to its node, has a row with its number of sites, and every
 * member of the host `hostFor` gives an analysis has a row saying what it records. What a row
 * says it reads is the audit's, not this test's.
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
/** A handle resolved to its node: a helper handed a declaration reads it here, with no site of its own otherwise. */
const RESOLVED = /([\w$]+)\??\.resolve\(\)/g;
/**
 * A call that answers the references to a symbol in a file (`referencesTo`, `getReferencesToSymbolInFile`): the module's
 * own, or the file of a binding it starts from, which may be another module's (SOUNDNESS.md, "The reads").
 */
const OWN_REFERENCES = /\b(?:referencesTo|getReferencesToSymbolInFile)\(/;
/** The declarations of a `VariableDeclarationList`: the module's own syntax, not a site. */
const SYNTAX = /(declarationList|VariableDeclarationList\))\.declarations/g;
/** A member of a class, at the indentation of `ModuleAnalysis`'s (as `soundnessSites.test.ts` has it). */
const MEMBER = /^ {2}(?:private |protected |public |static |readonly |async |get |abstract )*([\w$]+)(?:<[^>]*>)?\(/;
/** A member declared `abstract` in a base class: a signature with no body, so never a site. */
const ABSTRACT = /^ {2}(?:private |protected |public )?abstract /;
/** A function at the top of a module (`copyOf` in builtins.ts, `declarationKeys` in provenance.ts): its sites count as a member's. */
const FUNCTION = /^(?:export )?(?:(?:async )?function\*? ?([\w$]+)(?:<[^>]*>)?\(|const ([\w$]+) = (?:async )?\()/;
/** The files of the analysis: analyze.ts and the modules moved out of it. */
const FILES = ['analysis/analyze.ts', 'analysis/builtins.ts', 'analysis/checker-access.ts', 'analysis/analysis-surface.ts', 'analysis/ambient-values.ts', 'analysis/fragment-arguments.ts', 'analysis/queries-as-signals.ts', 'analysis/places.ts', 'analysis/write-rule.ts', 'analysis/hoisting.ts', 'analysis/operations.ts', 'analysis/selections.ts', 'analysis/module-syntax.ts', 'analysis/argument-sites.ts', 'analysis/provenance.ts', 'analysis/fragment-owners.ts', 'analysis/typed-positions.ts', 'analysis/context-data.ts', 'analysis/resolution.ts', 'analysis/binding-writes.ts', 'analysis/return-summaries.ts', 'analysis/package-forms.ts', 'analysis/callbacks.ts', 'analysis/fragment-spreads.ts'];
const READS = new Set(['own', 'path', 'identity', 'type', 'host', 'nodes', 'mixed']);

/**
 * Whether the handle `name` resolved at line `at` is one of the module's own references: the
 * nearest line above it (in its method) that binds the name takes it from `referencesTo` or
 * `getReferencesToSymbolInFile`, itself or as the head of the chain it continues.
 */
function ownReference(lines: readonly string[], at: number, start: number, name: string): boolean {
  const binds = new RegExp(`\\(${name}\\) =>|\\b(?:const|let) ${name}\\b|[(,] ?${name}\\??:`);
  for (let index = at; index >= start; index--) {
    if (!binds.test(lines[index]!)) continue;
    const continued = /^\s*\./.test(lines[index]!) && index > start ? lines[index - 1]! : '';
    return OWN_REFERENCES.test(lines[index]!) || OWN_REFERENCES.test(continued);
  }
  return false;
}

/** The sites of the analysis's files, counted per method (or function). */
function sites(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const file of FILES) count(file, readFileSync(join(src, file), 'utf8').split('\n'), out);
  return out;
}

function count(file: string, lines: readonly string[], out: Record<string, number>): void {
  let method = '(module)';
  let start = 0;
  lines.forEach((line, index) => {
    const member = MEMBER.exec(line) ?? FUNCTION.exec(line);
    if (member) [method, start] = [(member[1] ?? member[2])!, index];
    const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '').replace(SYNTAX, '');
    const resolved = [...code.matchAll(RESOLVED)].some(([, name]) => !ownReference(lines, index, start, name!));
    if ((SITE.test(code) || resolved) && !ABSTRACT.test(line)) out[method] = (out[method] ?? 0) + 1;
  });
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

  it('counts no site in an abstract declaration, which ends the member above it', () => {
    // A base class declares what it calls in `ModuleAnalysis` as abstract: `calleeFunction(` there is a signature, not a site of `read`.
    const lines = [
      'export abstract class Section {',
      '  protected read(node: Ast.Node) {',
      '    return this.declarationOf(node);',
      '  }',
      '  protected abstract calleeFunction(node: CallLike): FnNode | undefined;',
      '}',
    ];
    const out: Record<string, number> = {};
    count('section.ts', lines, out);
    expect(out).toEqual({ read: 1 });
  });

  it('has a row for each member of the host an analysis asks, saying what it records', () => {
    const table = rows('The host');
    expect(table.map((row) => row.name).sort()).toEqual(hostMembers().sort());
    for (const row of table) expect([row.name, (row.cells[0] ?? '').length > 0]).toEqual([row.name, true]);
  });
});
