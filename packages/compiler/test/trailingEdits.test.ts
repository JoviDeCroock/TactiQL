/**
 * A change after the last token of a file (comments or blank lines at its end) changes nothing another module reads of it
 * (`Compiler.changedOnlyAtEnd`): a build session reports no module for it, and the project's queries are kept. This holds
 * that to a cold compile: a seeded sequence of edits of the bench's app (`bench/app.ts`), at the end of a file and
 * elsewhere, each taken by one build session the way a dev server takes it (the edited module and the modules `changed`
 * reports are compiled again), and after each step every module the session handed out is what a new session compiles
 * it to, on both checkers. `TACTIQL_TRAILING_STEPS` sets the steps (24 by default), `TACTIQL_TRAILING_SEED` the seed.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { countRequests, generate } from '../bench/app.ts';
import { BuildSession, type BackendName } from '../src/index.ts';

const STEPS = Number(process.env.TACTIQL_TRAILING_STEPS ?? 24);
const SEED = Number(process.env.TACTIQL_TRAILING_SEED ?? 20261222);
const FEATURES = 2;

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A small deterministic generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Kind {
  readonly name: string;
  /** Whether the edit changes the file only after its last token. */
  readonly atEnd: boolean;
  readonly apply: (text: string, original: string, file: string, n: number) => string;
}

const declaration = (file: string) => /\.d\.ts$/.test(file);

/** The edits drawn from: at the end of a file (`atEnd`), and the kinds that move or change tokens, for contrast. */
const KINDS: readonly Kind[] = [
  { name: 'a line comment at the end', atEnd: true, apply: (text, _, __, n) => `${text}\n// note ${n}\n` },
  { name: 'a block comment at the end', atEnd: true, apply: (text, _, __, n) => `${text}\n/* note ${n}\n   on two lines */\n` },
  { name: 'blank lines at the end', atEnd: true, apply: (text) => `${text}\n\n` },
  { name: 'the end as it was', atEnd: true, apply: (text, original) => (text.startsWith(original.trimEnd()) && text.endsWith('\n') ? original : text) },
  { name: 'a comment right after the last token', atEnd: false, apply: (text, _, __, n) => `${text.trimEnd()}// glued ${n}\n` },
  { name: 'an unclosed comment at the end', atEnd: false, apply: (text) => `${text}\n/* open\n` },
  { name: 'a comment at the start', atEnd: false, apply: (text, _, __, n) => `// first ${n}\n${text}` },
  {
    name: 'a declaration at the end',
    atEnd: false,
    apply: (text, _, file, n) => `${text}\n${declaration(file) ? `declare const extra${n}: number;` : `export const extra${n} = ${n};`}\n`,
  },
  { name: 'the file as it was', atEnd: false, apply: (_, original) => original },
];

function sourcesOf(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? sourcesOf(path) : /\.tsx?$/.test(name) && !/^graphql\./.test(name) ? [path] : [];
  });
}

/** What a tool keeps of a module's result: its code and each diagnostic, with the root left out. */
const shown = (root: string, result: NonNullable<ReturnType<BuildSession['transform']>> | undefined) =>
  JSON.stringify(result ? { code: result.code, diagnostics: result.diagnostics } : null).split(root).join('<root>');

async function started(root: string, backend: BackendName): Promise<BuildSession> {
  const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend } });
  await session.start(root, { serve: true, production: false });
  return session;
}

describe('a change at the end of a file', () => {
  it.each(['typescript', 'tsrs'] as const)(`on %s: ${STEPS} seeded edits, each compiled as a dev server does, equal a new session`, async (backend) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-trailing-')));
    roots.push(root);
    generate(root, FEATURES);
    const files = sourcesOf(join(root, 'src'));
    const originals = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
    const session = await started(root, backend);
    try {
      const counts = countRequests(session.compiler!);
      const handed = new Map<string, string>();
      for (const file of session.compiler!.sourceFiles()) handed.set(file, shown(root, session.transform(file, readFileSync(file, 'utf8'))));
      const next = random(SEED + (backend === 'tsrs' ? 1 : 0));
      const atEnd = { quiet: 0, reported: 0 };
      for (let step = 0; step < STEPS; step++) {
        const file = files[Math.floor(next() * files.length)]!;
        const kind = KINDS[Math.floor(next() * KINDS.length)]!;
        const before = readFileSync(file, 'utf8');
        const text = kind.apply(before, originals.get(file)!, file, step);
        writeFileSync(file, text);
        const where = `step ${step} (seed ${SEED}): ${kind.name} of ${relative(root, file)}`;
        counts.clear();
        const affected = session.changed([{ file, event: 'update' }]);
        for (const each of [file, ...affected]) if (handed.has(each)) handed.set(each, shown(root, session.transform(each, readFileSync(each, 'utf8'))));
        // An edit at the end of a file, after one that left the file whole: no other module is compiled again, and
        // the checker is asked about as much as the edit record and the edited module's own compile ask.
        if (kind.atEnd && text !== before && session.compiler!.changedOnlyAtEnd(file)) {
          atEnd.quiet++;
          expect(affected, where).toEqual([]);
          expect([...counts.values()].reduce((sum, count) => sum + count, 0), where).toBeLessThan(400);
        } else if (kind.atEnd && text !== before) {
          atEnd.reported++;
        }
        const cold = await started(root, backend);
        try {
          for (const [each, last] of handed) expect(last, `${where}: ${relative(root, each)}`).toBe(shown(root, cold.transform(each, readFileSync(each, 'utf8'))));
        } finally {
          cold.close();
        }
      }
      console.log(`${backend}: ${STEPS} steps, ${atEnd.quiet} edits at the end of a file reported nothing, ${atEnd.reported} were compiled as other edits`);
      // The sequence reaches the cutoff: most edits at the end of a file are taken as such (one after an unclosed
      // comment, or at the end of a file whose end was glued to its last token, is not).
      expect(atEnd.quiet, JSON.stringify(atEnd)).toBeGreaterThan(0);
    } finally {
      session.close();
    }
  }, compileLimit(Math.max(30, STEPS * 1.25))); // 24 steps: 12 s each alone; a step takes about half a second
});
