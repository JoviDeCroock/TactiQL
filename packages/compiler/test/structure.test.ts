/**
 * How long a file and a function may be, in every package's `src`. The ones that were longer when
 * this was written are listed with the length they may have: they may get shorter, not longer, and
 * a row goes once its file or function is within the limit.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const packages = join(import.meta.dirname, '../..');
const FILE = 1000;
const FUNCTION = 250;

const LONG_FILES: Readonly<Record<string, number>> = {
  'cli/src/index.ts': 2400,
  'compiler/src/analysis/callbacks/library-keys.ts': 1550,
  'compiler/src/analysis/generic-effects.ts': 1150,
  'compiler/src/analysis/optimistic.ts': 1750,
  'compiler/src/build.ts': 1300,
  'compiler/src/diagnostics/registry-1000.ts': 2408,
  'compiler/src/diagnostics/registry-1100.ts': 1550,
  'compiler/src/link/orphan-reads.ts': 1100,
  'compiler/src/link/refetch-rule.ts': 1700,
  'compiler/src/project/server.ts': 1300,
  'compiler/src/reports/fixture.ts': 1100,
  'compiler/src/reports/snapshot.ts': 1200,
  'compiler/src/reports/why.ts': 1600,
  'runtime/src/bindings.ts': 1850,
  'runtime/src/client.ts': 1450,
  'runtime/src/hydration.ts': 1950,
  'runtime/src/list-overlays.ts': 1450,
  'runtime/src/optimistic.ts': 3600,
  'runtime/src/pages.ts': 2400,
  'runtime/src/reasons.ts': 1300,
  'runtime/src/signals.ts': 1450,
};

const LONG_FUNCTIONS: Readonly<Record<string, number>> = {
  'cli/src/index.ts run': 300,
  'cli/src/index.ts print': 300,
  'compiler/src/analysis/bindings/list-fills.ts fillsOf': 400,
  'compiler/src/analysis/callbacks/library-keys.ts libraryKeys': 1500,
  'compiler/src/analysis/callbacks/library-keys.ts walk': 350,
  'compiler/src/analysis/generic-effects.ts checkBody': 950,
  'compiler/src/analysis/hoisting/quiet-code.ts codeMayThrow': 350,
  'compiler/src/analysis/resolution/resolved-calls.ts resolveCall': 300,
  'compiler/src/analysis/spreads/list-writes.ts unreadUse': 300,
  'compiler/src/compiler/insert-plans.ts insertDiagnostics': 350,
  'compiler/src/compiler/linking.ts linkOnce': 450,
  'compiler/src/project/server.ts serverRun': 350,
  'compiler/src/schema/codegen.ts generateSchemaModule': 700,
  'runtime/src/bindings.ts createBindings': 1250,
  'runtime/src/list-overlays.ts pass': 400,
  'runtime/src/pages.ts createPages': 1800,
  'runtime/src/signals.ts live': 600,
  'runtime/src/testing.ts requestLog': 400,
  'vite-plugin/src/index.ts tactiql': 300,
};

const sources = readdirSync(packages).filter((name) => existsSync(join(packages, name, 'src'))).flatMap((name) =>
  (readdirSync(join(packages, name, 'src'), { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file)).map((file) => `${name}/src/${file}`)).sort();
const linesOf = (file: string) => readFileSync(join(packages, file), 'utf8').replace(/\n$/, '').split('\n');

/**
 * The functions and methods of a file with their lines, told by the indentation the code is
 * written with: a line that names one, up to the brace that closes it at the same indent.
 */
function functionsOf(lines: readonly string[]): { name: string; length: number }[] {
  const out: { name: string; length: number }[] = [];
  lines.forEach((line, start) => {
    const [, indent, ...names] = /^( *)(?:(?:export )?(?:default )?(?:async )?function\*? ?([\w$]+)|(?:export )?const ([\w$]+)(?::[^=]*)? = (?:async )?(?:<.*>)?\(.*(?:=>|\()|(?:(?:private|protected|public|static|override|async|get|set) )*\*?([\w$]+)(?:<.*>)?\()/.exec(line) ?? [];
    const name = names.find(Boolean);
    if (indent === undefined || !name || /^(if|for|while|switch|catch|return|function)$/.test(name) || /[;,]$/.test(line)) return;
    // Its body opens at the end of that line, or of the one that closes a parameter list over several lines.
    const opens = line.endsWith('{') ? start : line.endsWith('(') ? lines.findIndex((each, index) => index > start && each.startsWith(`${indent})`)) : -1;
    if (opens < 0 || !lines[opens]!.endsWith('{')) return;
    const end = lines.findIndex((each, index) => index > opens && each.startsWith(`${indent}}`));
    if (end > 0) out.push({ name, length: end - start + 1 });
  });
  return out;
}

describe('the length of files and functions', () => {
  it('no file is over the limit but the listed ones, within what each may have', () => {
    const long = Object.fromEntries(sources.map((file) => [file, linesOf(file).length] as const).filter(([, length]) => length > FILE));
    expect(Object.entries(long).filter(([file, length]) => length > (LONG_FILES[file] ?? FILE)), `split it by subject: a file has at most ${FILE} lines`).toEqual([]);
    expect(Object.keys(LONG_FILES).filter((file) => !long[file]), 'within the limit now: take its row out').toEqual([]);
  });

  it('no function is over the limit but the listed ones, within what each may have', () => {
    const long: Record<string, number> = {};
    for (const file of sources) for (const { name, length } of functionsOf(linesOf(file))) if (length > FUNCTION) long[`${file} ${name}`] = Math.max(length, long[`${file} ${name}`] ?? 0);
    expect(Object.entries(long).filter(([name, length]) => length > (LONG_FUNCTIONS[name] ?? FUNCTION)), `take parts of it out under names of their own: a function has at most ${FUNCTION} lines`).toEqual([]);
    expect(Object.keys(LONG_FUNCTIONS).filter((name) => !long[name]), 'within the limit now: take its row out').toEqual([]);
  });

  it('counts a method, a function and an arrow function, nested ones too', () => {
    const lines = ['export class A {', '  private read(', '    a: string,', '  ): void {', '    const inner = (b: string) => {', '      b;', '    };', '    if (a) {', '    }', '  }', '}', 'const c = (d: string) =>', '  d;', 'function b() {', '}'];
    expect(functionsOf(lines)).toEqual([{ name: 'read', length: 9 }, { name: 'inner', length: 3 }, { name: 'b', length: 2 }]);
  });
});
