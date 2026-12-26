/**
 * The fixtures' stub runtime types (`fixtures/<name>/src/runtime.d.ts`, which stand for
 * `@tactiql/runtime/react` in the projects the compiler's tests compile) take what the real runtime
 * takes in a mutation's and a subscription's `insert` and `remove`, and nothing else: a stub
 * that drifts makes the compiler's tests pass on code the real types reject (an `into` that may
 * be `null`), or fail on code they accept. Each stub's option types and the runtime's are
 * checked assignable both ways by one `tsc`, the stub's module renamed so both are in one
 * program. A stub's `@tactiql/runtime/signals` declares only what the runtime exports, typed as
 * the runtime types it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { compileLimit, tscDiagnostics } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runtime = join(here, '..', '..', 'runtime', 'src', 'react.ts');
const fixtures = join(here, 'fixtures');
const scratch = join(here, `.stub-types-${process.pid}`);
afterAll(() => {
  for (const dir of [scratch, `${scratch}-signals`]) rmSync(dir, { recursive: true, force: true });
});

/** The options compared: the interface, and its property. */
const OPTIONS = [
  ['MutationOptions', 'insert'],
  ['MutationOptions', 'remove'],
  ['SubscriptionOptions', 'insert'],
  ['SubscriptionOptions', 'remove'],
] as const;

it(
  'declares insert and remove of mutations and subscriptions as the runtime does, in every fixture',
  () => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    const stubs = readdirSync(fixtures)
      .filter((name) => existsSync(join(fixtures, name, 'src', 'runtime.d.ts')))
      .sort();
    expect(stubs.length).toBeGreaterThan(10);
    const lines = [
      `import type { MutationOptions as RealMutation, SubscriptionOptions as RealSubscription } from ${JSON.stringify(relative(scratch, runtime))};`,
    ];
    /** What each line of check.ts compares, for the message. */
    const what = new Map<number, string>();
    for (const [index, name] of stubs.entries()) {
      const source = readFileSync(join(fixtures, name, 'src', 'runtime.d.ts'), 'utf8');
      // The stub's modules under names of their own, beside the real runtime's.
      writeFileSync(
        join(scratch, `stub-${name}.d.ts`),
        source.replace(
          /declare module '@tactiql\/runtime(\/[\w-]+)?'/g,
          (_match, entry: string | undefined) => `declare module 'stub:${name}${entry ?? ''}'`,
        ),
      );
      if (!source.includes("declare module '@tactiql/runtime/react'")) continue;
      lines.push(`import type * as S${index} from 'stub:${name}/react';`);
      for (const [options, option] of OPTIONS) {
        if (!new RegExp(`interface ${options}\\b`).test(source)) continue;
        // Every type parameter the generated module passes: a stub that takes fewer is an error.
        const args =
          options === 'MutationOptions'
            ? `<never, 'Todo', never, { readonly __typename: 'Todo' } | { readonly __typename: 'Todo'; readonly id: string }>`
            : `<'Todo'>`;
        const real = `NonNullable<${options === 'MutationOptions' ? 'RealMutation' : 'RealSubscription'}${args}['${option}']>`;
        const stub = `NonNullable<S${index}.${options}${args}['${option}']>`;
        what.set(lines.length + 1, `${name} ${options}.${option}: the runtime's value, given to the stub's type`);
        lines.push(`export const r${lines.length} = (value: ${real}): ${stub} => value;`);
        what.set(lines.length + 1, `${name} ${options}.${option}: the stub's value, given to the runtime's type`);
        lines.push(`export const s${lines.length} = (value: ${stub}): ${real} => value;`);
      }
    }
    writeFileSync(join(scratch, 'check.ts'), `${lines.join('\n')}\n`);
    writeFileSync(
      join(scratch, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          skipLibCheck: true,
          types: [],
          allowImportingTsExtensions: true,
        },
        include: ['check.ts', 'stub-*.d.ts'],
      }),
    );
    const output = tscDiagnostics(scratch, ['-p', join(scratch, 'tsconfig.json')]);
    // Only check.ts: the runtime's own sources are typechecked by its build.
    const problems = output.split('\n').flatMap((line) => {
      const at = /^check\.ts\((\d+),/.exec(line);
      return at
        ? [`${what.get(Number(at[1])) ?? `line ${at[1]}`}: ${line.replace(/^check\.ts\(\d+,\d+\): /, '')}`]
        : [];
    });
    expect(problems).toEqual([]);
    // Every stub that declares the runtime's options was compared.
    expect(what.size).toBeGreaterThan(20);
  },
  compileLimit(20),
);

it(
  "declares the signals runtime's types as the runtime does, in every fixture that declares it",
  () => {
    const dir = `${scratch}-signals`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const signals = join(here, '..', '..', 'runtime', 'src', 'signals.ts');
    const lines = [`import type * as Real from ${JSON.stringify(relative(dir, signals))};`];
    const what = new Map<number, string>();
    const stubs = readdirSync(fixtures)
      .filter((name) => existsSync(join(fixtures, name, 'src', 'runtime.d.ts')))
      .sort();
    let compared = 0;
    for (const [index, name] of stubs.entries()) {
      const block = /declare module '@tactiql\/runtime\/signals' \{\n([\s\S]*?)\n\}/.exec(
        readFileSync(join(fixtures, name, 'src', 'runtime.d.ts'), 'utf8'),
      )?.[1];
      if (!block) continue;
      compared++;
      writeFileSync(join(dir, `stub-${name}.d.ts`), `declare module 'stub:${name}/signals' {\n${block}\n}\n`);
      lines.push(`import type * as S${index} from 'stub:${name}/signals';`);
      // Each value it declares is one the runtime exports.
      for (const [, value] of block.matchAll(/^ {2}export const (\w+)/gm)) {
        what.set(lines.length + 1, `${name} ${value}: the runtime exports it`);
        lines.push(`export type v${lines.length} = typeof Real.${value};`);
      }
      // Each type: what the runtime gives is what the stub says (options, which the code passes, both ways).
      for (const [, type, params] of block.matchAll(/^ {2}export (?:interface|type) (\w+)(<[^>]*>)?/gm)) {
        const args = params ? '<{ id: string }>' : '';
        what.set(lines.length + 1, `${name} ${type}: the runtime's, given to the stub's`);
        lines.push(`export const r${lines.length} = (value: Real.${type}${args}): S${index}.${type}${args} => value;`);
        if (!type!.endsWith('Options')) continue;
        what.set(lines.length + 1, `${name} ${type}: the stub's, given to the runtime's`);
        lines.push(`export const s${lines.length} = (value: S${index}.${type}${args}): Real.${type}${args} => value;`);
      }
    }
    expect(compared).toBeGreaterThan(0);
    writeFileSync(join(dir, 'check.ts'), `${lines.join('\n')}\n`);
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          noEmit: true,
          skipLibCheck: true,
          types: [],
          allowImportingTsExtensions: true,
          // The stubs' @preact/signals-core is the runtime's.
          paths: {
            '@preact/signals-core': [join(here, '..', '..', 'runtime', 'node_modules', '@preact', 'signals-core')],
          },
        },
        include: ['check.ts', 'stub-*.d.ts'],
      }),
    );
    const output = tscDiagnostics(dir, ['-p', join(dir, 'tsconfig.json')]);
    const problems = output.split('\n').flatMap((line) => {
      const at = /^check\.ts\((\d+),/.exec(line);
      return at
        ? [`${what.get(Number(at[1])) ?? `line ${at[1]}`}: ${line.replace(/^check\.ts\(\d+,\d+\): /, '')}`]
        : [];
    });
    expect(problems).toEqual([]);
    expect(what.size).toBeGreaterThan(5);
  },
  compileLimit(20),
);
