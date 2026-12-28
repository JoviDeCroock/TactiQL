/**
 * Holds the third part of SOUNDNESS.md ("What a check says of a module it leaves out") to the code: every code a module's
 * own diagnostics can have is in a row that says why a module the check leaves out cannot break it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { codes } from '../src/diagnostics/diagnostics.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');

/** Each code a file names, but where it only compares one (`diagnostic.code === codes.typedAny`) or lists some. */
function reported(text: string): string[] {
  return [...text.matchAll(/(===? |!== )?\bcodes\.(\w+)/g)].flatMap(([, compared, code]) => (compared ? [] : [code!]));
}

/** The codes of the table, each with its reason. */
function rows(): Map<string, string> {
  const text = readFileSync(join(here, '..', 'SOUNDNESS.md'), 'utf8');
  const section = text.slice(text.indexOf('\n# What a check says of a module it leaves out\n'));
  const out = new Map<string, string>();
  for (const line of section.split('\n')) {
    const row = /^\| ((?:`\w+`(?:, )?)+) \| (\w+) \| .+ \|$/.exec(line);
    for (const [, code] of row?.[1]!.matchAll(/`(\w+)`/g) ?? []) {
      if (out.has(code!)) throw new Error(`SOUNDNESS.md: ${code} has two rows`);
      out.set(code!, row![2]!);
    }
  }
  return out;
}

describe('SOUNDNESS.md: what a check says of a module it leaves out', () => {
  const analysis = (readdirSync(join(src, 'analysis'), { recursive: true }) as string[]).filter((file) =>
    file.endsWith('.ts'),
  );
  const files = [...analysis.map((file) => join('analysis', file)), 'compiler/module-diagnostics.ts'];
  const found = new Set(files.flatMap((file) => reported(readFileSync(join(src, file), 'utf8'))));
  const table = rows();

  it('reads the codes the analysis reports', () => {
    expect(found.size).toBeGreaterThan(80);
    expect([...found].filter((code) => !(code in codes))).toEqual([]);
  });

  it('has a row for every code', () => {
    // A new code: can a module that imports nothing of the schema break it? Say in the row why not, or what keeps the module in.
    expect([...found].filter((code) => !table.has(code)).sort()).toEqual([]);
  });

  it('has no row for a code that is reported nowhere, and gives each a reason', () => {
    expect([...table.keys()].filter((code) => !found.has(code)).sort()).toEqual([]);
    expect(new Set(table.values())).toEqual(new Set(['schema', 'data', 'text', 'analysis']));
  });
});
