/**
 * Finding a hook's callers: the modules that can call a function are found by the names
 * it is visible under (see src/project/callers.ts), and each caller's module decides. Missing a
 * caller silently drops what it reads from the hook's query, so the search is compared
 * with brute force: every call of every module, asked about every function.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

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
  // Function literals handed to a call or a JSX attribute: no name leads another module to them.
  'inline.tsx': `import { startQuery } from './graphql';
export function run<T>(f: () => T) { return f(); }
export const listed = [1].map(() => () => startQuery().viewer);
export const ran = run(() => startQuery().viewer);
export const made = new Set([() => startQuery().viewer]);
export const box = new Array(() => startQuery().viewer);
declare function Row(props: { render: () => unknown }): null;
export const row = <Row render={() => startQuery().viewer} />;
`,
  'c_inline.ts': `import { listed, box } from './inline';\nexport function A() { return [listed[0]!()?.name, box[0]!()?.id]; }\n`,
};

/**
 * Shapes the search reaches only through something other than a function's own name:
 * exports by strings and `export =`, CommonJS, namespaces, wildcard ambient modules,
 * declaration files in `node_modules`, arrows under assertions and conditionals, and a
 * comment that would not decode.
 */
const EDGE_FILES: Record<string, string> = {
  'hook.ts': `import { startQuery } from './graphql';
function useQ() { return startQuery().viewer; }
export { useQ as 'hook-with-hyphens', useQ as '', useQ as fromEscape };
export function useW() { return startQuery().viewer; }
export const useAsserted = (() => startQuery().viewer)!;
const flag = Math.random() > 0.5;
export const useCond = flag ? (() => startQuery().viewer) : (() => startQuery().viewer);
const hooks = { useInline: () => startQuery().viewer };
export function A() { return hooks.useInline()?.name; }
export namespace N { export const useNs = () => startQuery().viewer; }
export class Store { 'use-it'() { return startQuery().viewer; } }
`,
  'provider.ts': `import type * as H from './hook';\nimport type { Store } from './hook';\nexport declare const hooks: typeof H;\nexport declare const store: Store;\n`,
  'c_element.ts': `import { hooks, store } from './provider';\nexport function A() { return [hooks['hook-with-hyphens']()?.name, hooks['us\\x65W']()?.id, store['use-it']()?.name]; }\n`,
  'eq.ts': `import { startQuery } from './graphql';\nfunction useEq() { return startQuery().viewer; }\nexport = useEq;\n`,
  'relay.js': `const { useW } = require('./hook');\nexports.renamedW = useW;\n`,
  'bridge.ts': `import { N } from './hook';\nexport namespace M { export import renamed = N.useNs; }\n`,
  'virtual.d.ts': `declare module 'virtual:*' { import { useW } from 'hook'; export { useW as default }; }\n`,
  'node_modules/relay/index.d.ts': `export { useW as renamedInPackage } from '../../hook';\n`,
  'node_modules/relay-default/index.d.ts': `import { useW } from '../../hook';\nexport default useW;\n`,
  'c_quoted.ts': `import { 'hook-with-hyphens' as a, '' as b, '\\x66romEscape' as c } from './hook';\nexport function A() { return [a()?.name, b()?.id, c()?.id]; }\n`,
  'c_eq.ts': `import e = require('./eq');\nexport function A() { return e()?.name; }\n`,
  'c_unicode.ts': `// \\u{110000} is not a code point\nimport { useW } from './hook';\nexport function A() { return useW()?.name; }\n`,
  'c_cjs.ts': `import { renamedW } from './relay';\nexport function A() { return renamedW()?.name; }\n`,
  'c_namespace.ts': `import { M } from './bridge';\nexport function A() { return M.renamed()?.name; }\n`,
  'c_wildcard.ts': `import w from 'virtual:chosen';\nexport function A() { return w()?.name; }\n`,
  'c_package.ts': `import { renamedInPackage } from 'relay';\nimport viaDefault from 'relay-default';\nexport function A() { return [renamedInPackage()?.name, viaDefault()?.id]; }\n`,
  'c_arrows.ts': `import { useAsserted, useCond } from './hook';\nexport function A() { return [useAsserted()?.name, useCond()?.id]; }\n`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('callers on %s', (backend) => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const create = async (files = FILES, options: Record<string, unknown> = {}) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-callers-')));
    roots.push(root);
    copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
    const tsconfig = JSON.parse(readFileSync(join(fixture, 'tsconfig.json'), 'utf8'));
    Object.assign(tsconfig.compilerOptions, options);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify(tsconfig));
    mkdirSync(join(root, 'src'));
    copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, 'src', name)), { recursive: true });
      writeFileSync(join(root, 'src', name), text);
    }
    return { root, compiler: await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend })) };
  };

  /** Every function with a body in the project's modules. */
  const functionsOf = (compiler: Compiler) => {
    const internal = compiler as unknown as {
      program: { getSourceFile(file: string): { forEachChild(visit: (node: any) => void): void } };
    };
    const k = compiler.backend.ast.SyntaxKind;
    const fns: any[] = [];
    for (const file of compiler.sourceFiles()) {
      const walk = (node: any) => {
        if (
          (node.kind === k.FunctionDeclaration ||
            node.kind === k.MethodDeclaration ||
            node.kind === k.ArrowFunction ||
            node.kind === k.FunctionExpression) &&
          node.body
        )
          fns.push(node);
        node.forEachChild(walk);
      };
      internal.program.getSourceFile(file).forEachChild(walk);
    }
    return fns;
  };

  const found = (compiler: Compiler, root: string, fn: any) =>
    compiler.consumersOf(fn).map((consumer) => `${consumer.file.slice(root.length + 5)}#${consumer.base}`);

  /** `consumersOf` against every call of every module, asked about every function; the callers found. */
  const compareWithBruteForce = (compiler: Compiler, root: string) => {
    const callers = new Set<string>();
    for (const fn of functionsOf(compiler)) {
      const truth = new Set<string>();
      for (const file of compiler.sourceFiles()) {
        const analysis = compiler.analyze(file);
        for (const { base } of analysis?.callersOf(fn) ?? [])
          truth.add(`${analysis!.file.slice(root.length + 5)}#${base}`);
      }
      const label = `${fn.getSourceFile().fileName.slice(root.length + 5)}:${fn.name?.text ?? fn.pos}`;
      expect(new Set(found(compiler, root, fn)), label).toEqual(truth);
      for (const caller of truth) callers.add(caller.split('#')[0]!);
    }
    return callers;
  };

  it('finds every call any module accepts, for every function', async () => {
    const { root, compiler } = await create();
    try {
      compareWithBruteForce(compiler, root);
    } finally {
      compiler.close();
    }
  });

  it('finds callers through string export names, export =, CommonJS, namespaces and package declarations', async () => {
    const { root, compiler } = await create(EDGE_FILES, { allowJs: true, paths: { hook: ['./src/hook.ts'] } });
    try {
      const callers = compareWithBruteForce(compiler, root);
      // Each consumer module calls through its shape: none of them may be missing from the truth either.
      expect([...callers].filter((file) => file.startsWith('c_')).sort()).toEqual(
        Object.keys(EDGE_FILES)
          .filter((file) => file.startsWith('c_'))
          .sort(),
      );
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
        'c_alias.ts',
        'c_barrel.ts',
        'c_dynamic.ts',
        'c_escape.ts',
        'c_importeq.ts',
        'c_localalias.ts',
        'c_named.ts',
        'c_namespace.ts',
        'c_rechain.ts',
        'c_renamed.ts',
      ]);
      const useDef = functionsOf(compiler).find((node) => node.name?.text === 'useDef')!;
      expect(
        found(compiler, root, useDef)
          .map((consumer) => consumer.split('#')[0])
          .sort(),
      ).toEqual([
        'c_barrel.ts',
        'c_barrel.ts',
        'c_barrel.ts',
        'c_default.ts',
        'c_namespace.ts',
        'c_rechain.ts',
        'c_rechain.ts',
        'c_rechain.ts',
        'c_rechain.ts',
      ]);
      const useM = functionsOf(compiler).find((node) => node.name?.text === 'useM')!;
      expect([...new Set(found(compiler, root, useM).map((consumer) => consumer.split('#')[0]))].sort()).toEqual([
        'c_augmented.ts',
        'c_dynamic.ts',
        'c_global.ts',
        'c_method.ts',
        'script.ts',
      ]);
    } finally {
      compiler.close();
    }
  });

  it('asks only its own module for the callers of a function literal handed to a call or a JSX attribute', async () => {
    const { root, compiler } = await create();
    try {
      const k = compiler.backend.ast.SyntaxKind;
      const handed = functionsOf(compiler).filter(
        (fn) =>
          fn.getSourceFile().fileName.endsWith('inline.tsx') &&
          fn.kind === k.ArrowFunction &&
          (fn.parent.kind === k.CallExpression ||
            fn.parent.kind === k.NewExpression ||
            fn.parent.kind === k.JsxExpression),
      );
      expect(handed).toHaveLength(4);
      const internal = compiler as unknown as { analysisOf(file: string): unknown };
      const analyzed = new Set<string>();
      const analysisOf = internal.analysisOf.bind(compiler);
      internal.analysisOf = (file: string) => (analyzed.add(file.slice(root.length + 5)), analysisOf(file));
      for (const fn of handed) expect(found(compiler, root, fn)).toEqual([]);
      expect([...analyzed]).toEqual(['inline.tsx']);
    } finally {
      compiler.close();
    }
  });

  it('sees callers added and removed by edits', async () => {
    const { root, compiler } = await create();
    try {
      const fnOf = () =>
        functionsOf(compiler).find((node) => node.name?.text === 'useArrow' || node.parent?.name?.text === 'useArrow')!;
      const files = () => new Set(found(compiler, root, fnOf()).map((consumer) => consumer.split('#')[0]));
      expect(files().has('c_new.ts')).toBe(false);
      // A new module calling it through a new re-export name.
      writeFileSync(join(root, 'src', 'reexport.ts'), `export { useArrow as useFresh } from './hook';\n`);
      writeFileSync(
        join(root, 'src', 'c_new.ts'),
        `import { useFresh } from './reexport';\nexport function A() { return useFresh()?.name; }\n`,
      );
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
