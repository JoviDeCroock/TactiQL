/**
 * Finding a hook's callers: the modules that can call a function are found by the names
 * it is visible under (see src/callers.ts), and each caller's module decides. Missing a
 * caller silently drops what it reads from the hook's query, so the search is compared
 * with brute force: every call of every module, asked about every function.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const FILES: Record<string, string> = {
  'hook.ts': `import { startQuery } from './graphql';
export function useT() { return startQuery().viewer; }
export default function useDef() { return startQuery().viewer; }
export const useArrow = () => startQuery().viewer;
export class Store { useM() { return startQuery().viewer; } 'useQuoted'() { return startQuery().viewer; } ['useComputed']() { return startQuery().viewer; } }
export const store = new Store();
function useLocal() { return startQuery().viewer; }
export { useLocal as useRenamedExport };
`,
  'barrel.ts': `export * from './hook';
export { useT as useBarrelRenamed, default as useDefNamed } from './hook';
export * as ns from './hook';
export { default } from './hook';
`,
  'alias.ts': `import { useT } from './hook';
export const useAliased = useT;
export const hooks = { useT, go: useT };
export default useT;
`,
  'rechain.ts': `import z from './hook';
export { z as useViaZ };
export const useConstZ = z;
export default z;
`,
  'rechain2.ts': `export { default as useTwo } from './rechain';
export { useBarrelRenamed as useThree } from './barrel';
`,
  'script.ts': `function useGlobalFn(s: import('./hook').Store) { return s.useM(); }
const useGlobalAlias = useGlobalFn;
`,
  'globals.d.ts': `declare global { var globalStore: import('./hook').Store; }
export {};
`,
  'augmented.ts': `export interface Slots {}
export declare const slots: Slots;
`,
  'augment.ts': `import type { Store } from './hook';
declare module './augmented' { interface Slots { store: Store } }
export {};
`,
  'provider.ts': `import { store } from './hook';
export const getStore = () => store;
`,
  'c_named.ts': `import { useT } from './hook';\nexport function A() { return useT()?.name; }\n`,
  'c_renamed.ts': `import { useT as useZ } from './hook';\nexport function A() { return useZ()?.name; }\n`,
  'c_default.ts': `import anything from './hook';\nexport function A() { return anything()?.name; }\n`,
  'c_namespace.ts': `import * as H from './hook';\nexport function A() { return [H.useT()?.name, H.default()?.id]; }\n`,
  'c_barrel.ts': `import other, { useT, useBarrelRenamed, useDefNamed, ns, useRenamedExport } from './barrel';
export function A() { return [useT()?.name, useBarrelRenamed()?.id, useDefNamed()?.id, ns.useT()?.id, ns.default()?.id, other()?.id, useRenamedExport()?.id, ns.useArrow()?.id]; }
`,
  'c_alias.ts': `import viaDefault, { useAliased, hooks } from './alias';
export function A() { return [useAliased()?.name, hooks.useT()?.id, hooks.go()?.id, viaDefault()?.id]; }
`,
  'c_rechain.ts': `import q, { useViaZ, useConstZ } from './rechain';
import { useTwo, useThree } from './rechain2';
export function A() { return [q()?.id, useViaZ()?.id, useConstZ()?.id, useTwo()?.id, useThree()?.name]; }
`,
  'c_localalias.ts': `import { useT } from './hook';
const use = useT;
const local = { useT, run: useT };
export function A(p: { f: boolean }) { return [use()?.name, local.run()?.id, (p.f ? use : useT)()?.id]; }
`,
  'c_dynamic.ts': `export async function A() { const m = await import('./hook'); return m.useT()?.name; }
export function B(h: typeof import('./hook')) { return h.useT()?.name; }
export function C(h: import('./hook').Store) { return h.useM()?.name; }
`,
  'c_method.ts': `import { getStore } from './provider';\nexport function A() { return [getStore().useM()?.name, getStore().useQuoted()?.id, getStore().useComputed()?.id]; }\n`,
  'c_global.ts': `export function A() { return globalStore.useM()?.name; }\n`,
  'c_augmented.ts': `import { slots } from './augmented';\nexport function A() { return slots.store.useM()?.name; }\n`,
  'c_importeq.ts': `import H = require('./hook');\nimport useEq = H.useT;\nexport function A() { return useEq()?.name; }\n`,
  'c_escape.ts': `import { useT } from './hook';\nexport function A() { return use\\u0054()?.id; }\n`,
  'c_script.ts': `declare const s: import('./hook').Store;\nexport function A() { return [useGlobalFn(s)?.id, useGlobalAlias(s)?.name]; }\n`,
  'c_comment.ts': `// useT is only mentioned here\nexport function A() { return 'useT'; }\n`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('callers on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const create = async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-callers-')));
    roots.push(root);
    mkdirSync(join(root, 'src'));
    for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(fixture, name), join(root, name));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
    return { root, compiler: await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })) };
  };

  /** Every function with a body in the project's modules. */
  const functionsOf = (compiler: Compiler) => {
    const internal = compiler as unknown as { program: { getSourceFile(file: string): { forEachChild(visit: (node: any) => void): void } } };
    const k = compiler.backend.ast.SyntaxKind;
    const fns: any[] = [];
    for (const file of compiler.sourceFiles()) {
      const walk = (node: any) => {
        if ((node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration || node.kind === k.ArrowFunction || node.kind === k.FunctionExpression) && node.body) fns.push(node);
        node.forEachChild(walk);
      };
      internal.program.getSourceFile(file).forEachChild(walk);
    }
    return fns;
  };

  const found = (compiler: Compiler, root: string, fn: any) =>
    compiler.consumersOf(fn).map((consumer) => `${consumer.file.slice(root.length + 5)}#${consumer.base}`);

  it('finds every call any module accepts, for every function', async () => {
    const { root, compiler } = await create();
    try {
      const fns = functionsOf(compiler);
      for (const fn of fns) {
        const truth = new Set<string>();
        for (const file of compiler.sourceFiles()) {
          const analysis = compiler.analyze(file);
          for (const { base } of analysis?.callersOf(fn) ?? []) truth.add(`${analysis!.file.slice(root.length + 5)}#${base}`);
        }
        const label = `${fn.getSourceFile().fileName.slice(root.length + 5)}:${fn.name?.text ?? fn.pos}`;
        expect(new Set(found(compiler, root, fn)), label).toEqual(truth);
      }
    } finally {
      compiler.close();
    }
  });

  it('follows renames, defaults, barrels, globals and augmentations to the callers of a hook', async () => {
    const { root, compiler } = await create();
    try {
      const fn = functionsOf(compiler).find((node) => node.name?.text === 'useT')!;
      const files = new Set(found(compiler, root, fn).map((consumer) => consumer.split('#')[0]));
      expect([...files].sort()).toEqual([
        'c_alias.ts', 'c_barrel.ts', 'c_dynamic.ts', 'c_escape.ts', 'c_importeq.ts', 'c_localalias.ts', 'c_named.ts',
        'c_namespace.ts', 'c_rechain.ts', 'c_renamed.ts',
      ]);
      const useDef = functionsOf(compiler).find((node) => node.name?.text === 'useDef')!;
      expect(found(compiler, root, useDef).map((consumer) => consumer.split('#')[0]).sort()).toEqual(
        ['c_barrel.ts', 'c_barrel.ts', 'c_barrel.ts', 'c_default.ts', 'c_namespace.ts', 'c_rechain.ts', 'c_rechain.ts', 'c_rechain.ts', 'c_rechain.ts'],
      );
      const useM = functionsOf(compiler).find((node) => node.name?.text === 'useM')!;
      expect([...new Set(found(compiler, root, useM).map((consumer) => consumer.split('#')[0]))].sort()).toEqual(
        ['c_augmented.ts', 'c_dynamic.ts', 'c_global.ts', 'c_method.ts', 'script.ts'],
      );
    } finally {
      compiler.close();
    }
  });

  it('sees callers added and removed by edits', async () => {
    const { root, compiler } = await create();
    try {
      const fnOf = () => functionsOf(compiler).find((node) => node.name?.text === 'useArrow' || node.parent?.name?.text === 'useArrow')!;
      const files = () => new Set(found(compiler, root, fnOf()).map((consumer) => consumer.split('#')[0]));
      expect(files().has('c_new.ts')).toBe(false);
      // A new module calling it through a new re-export name.
      writeFileSync(join(root, 'src', 'reexport.ts'), `export { useArrow as useFresh } from './hook';\n`);
      writeFileSync(join(root, 'src', 'c_new.ts'), `import { useFresh } from './reexport';\nexport function A() { return useFresh()?.name; }\n`);
      compiler.update({ created: [join(root, 'src', 'reexport.ts'), join(root, 'src', 'c_new.ts')] });
      expect(files().has('c_new.ts')).toBe(true);
      // The re-export changes its name: the caller no longer calls it.
      writeFileSync(join(root, 'src', 'reexport.ts'), `export { useT as useFresh } from './hook';\n`);
      compiler.update({ changed: [join(root, 'src', 'reexport.ts')] });
      expect(files().has('c_new.ts')).toBe(false);
    } finally {
      compiler.close();
    }
  });
});
