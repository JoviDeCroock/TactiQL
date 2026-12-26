/**
 * `TransformResult.namesInCode` against an oracle: every module of a project compiled with
 * `verify` on, and in each output every name the project's analyses gave an operation, a fragment
 * or a `<Later>` part. Where one is in the code, the base name of the module it is named after must
 * be in the result's `namesInCode`, or a file of that base name coming or going leaves the module
 * stale on webpack, Rspack and Next (see `SessionResult.watchesEveryFile`). The compiler records
 * each place it writes a name (`Analysis.namesWritten`, the snapshot edits, the artifacts); a new
 * place that forgets to fails here.
 *
 * A name the module's own source holds (a string of the app's that looks like one) is no
 * emitter's: it is skipped. Each name is checked by itself, but writers often name the same
 * module: `rowsA.tsx` (fixtures/later) writes its part's label and its own fragment, so it fails
 * here only when neither the label nor the checked read records it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BuildSession, type BackendName } from '../src/index.ts';
import { compileLimit, MEASURES } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const SOURCE = /\.[cm]?[jt]sx?$/;

/** The modules whose code holds a name of a module that their `namesInCode` leaves out. */
async function missing(root: string, backend: BackendName, config?: object): Promise<string[]> {
  const session = new BuildSession({ ...(config ? { config: { ...config, backend } } : {}), verify: true } as never);
  await session.start(root, { serve: false, production: false });
  try {
    const compiler = session.compiler!;
    const files = compiler.projectFiles().filter((file) => SOURCE.test(file) && !file.includes('/node_modules/'));
    // Every name an analysis gave, by the module it is named after.
    const owners = new Map<string, string>();
    for (const file of files) {
      const analysis = compiler.analyze(file);
      if (!analysis) continue;
      for (const operation of analysis.operations) owners.set(operation.name, operation.file);
      for (const fragment of analysis.fragments.values()) owners.set(fragment.name, fragment.file);
      for (const site of analysis.laterSites) owners.set(site.label, analysis.file);
    }
    const out: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      const result = session.transform(file, source);
      if (!result?.code) continue;
      const code = result.code;
      const listed = new Set(result.namesInCode);
      for (const [name, owner] of owners) {
        if (!code.includes(name) || source.includes(name)) continue;
        if (!new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(code)) continue;
        const base = compiler.baseNameKey(owner);
        if (!listed.has(base))
          out.push(`${file.slice(root.length + 1)}: ${name} (of ${owner.slice(root.length + 1)}) without "${base}"`);
      }
    }
    return out.sort();
  } finally {
    session.close();
  }
}

// Where the compiler writes a name, and what it records, is its own code, the same on either backend (the soundness tests
// hold the analyses the names come from to both): the soundness project on one. The smaller projects run on both.
describe("the names a module's code holds, on typescript", () => {
  it(
    "are listed for every operation, fragment and part name in the soundness project's outputs",
    async () => {
      expect(await missing(join(here, 'fixtures', 'soundness'), 'typescript', { schema: 'schema.graphql' })).toEqual(
        [],
      );
    },
    compileLimit(MEASURES.namesInCodeSoundness.cpu),
  );
});

describe.each<BackendName>(['typescript', 'tsrs'])("the names a module's code holds, on %s", (backend) => {
  // A `<Later>` part's label in a module that spreads its fragment and runs no operation.
  it(
    "are listed for every part label in the later project's outputs",
    async () => {
      expect(await missing(join(here, 'fixtures', 'later'), backend, { schema: 'schema.graphql' })).toEqual([]);
    },
    compileLimit(1),
  );

  // Server components: a client component's fragment is checked again in its code (the snapshot edits).
  it(
    'are listed in the outputs of the Next example',
    async () => {
      expect(await missing(join(here, '..', '..', '..', 'examples', 'next'), backend)).toEqual([]);
    },
    compileLimit(5),
  );
});
