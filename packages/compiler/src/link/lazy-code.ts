/**
 * The code of components a query's data is for, loaded with `lazy()` or `dynamic()`: their imports start as the query is
 * sent instead of when they render, which is after its answer. Found here: the spreads of lazy components a query is certain to
 * render once it has its data, and the imports of their loaders as the query's module writes them.
 */
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import type { FragmentIR, LoadedCode, RootIR, SelectionSet, SpreadNode } from '../ir.ts';

/** A lazy component a query spreads: the way to it, by the spreads as analyzed, and the variables of the `@include`s on it. */
export interface LazySpread {
  readonly way: readonly { readonly spread: SpreadNode; readonly root: RootIR; readonly guarded: boolean }[];
  readonly when: readonly string[];
}

/**
 * What a query starts as it is sent: the import of a specifier from its module, or the loader function that starts at a place of its
 * module, and the Boolean variables that must all be true.
 */
export interface LazyLoad {
  readonly code: string | number;
  readonly when: readonly string[];
}

/** What the link of an operation knows of its spreads (see `OperationLink`). */
export interface SpreadsLinked {
  fragments: ReadonlyMap<string, FragmentIR>;
  originals: ReadonlyMap<SpreadNode, SpreadNode>;
  roots: ReadonlyMap<SpreadNode, RootIR>;
  /** Whether one call reads what the query's definition or hook returns: of several, which one renders is not known. */
  oneReader: boolean;
  /** Whether a field of a type is a list: what each item renders does not render when there is none. */
  isList(type: string, field: string): boolean;
}

/** The lazy components a linked selection leads to with no list and no type condition on the way. */
export function lazySpreads(set: SelectionSet, linked: SpreadsLinked): LazySpread[] {
  const { fragments, originals, roots, oneReader, isList } = linked;
  const out: LazySpread[] = [];
  const walk = (set: SelectionSet, way: LazySpread['way'], when: readonly string[], stack: readonly string[]): void => {
    for (const field of set.fields.values()) {
      if (field.set && !isList(set.type, field.name)) walk(field.set, way, field.include ? [...when, field.include] : when, stack);
    }
    for (const node of set.spreads.values()) {
      const spread = originals.get(node);
      const root = roots.get(node);
      const fragment = fragments.get(node.name);
      if (!spread || !root || !fragment || stack.includes(node.name)) continue;
      if (root.kind === 'fragment' && root.consumer !== undefined && !oneReader) continue;
      // (Its own `@include` became none where a caller passes `true`, or a value the query cannot compute: which one is not known here.)
      if (spread.include !== undefined && node.include === undefined) continue;
      const next = [...way, { spread, root, guarded: node.include !== undefined }];
      const names = node.include ? [...when, node.include] : when;
      if (spread.loads) out.push({ way: next, when: [...new Set(names)].sort() });
      walk(fragment.set, next, names, [...stack, node.name]);
    }
  };
  walk(set, [], [], []);
  return out;
}

/**
 * The imports of the lazy components that render for certain (`renders`, see `rendersAt` in the analysis), each once. A
 * component's import is written in the module of the query as its loader writes it, so a bundler makes the one chunk of both. A loader
 * a bundler may treat apart (`LoadedCode.loader`) is the one that runs, when it is written in the query's module.
 */
export function lazyLoads(file: string, spreads: readonly LazySpread[], renders: (root: RootIR, start: number, end: number) => 'always' | 'guarded' | undefined): LazyLoad[] {
  const out = new Map<string, LazyLoad>();
  for (const { way, when } of spreads) {
    const certain = way.every(({ spread, root, guarded }) => {
      const sites = [spread, ...spread.sites ?? []].map((site) => renders(root, site.start, site.end));
      return sites.includes('always') || (guarded && sites.every((site) => site === 'guarded'));
    });
    const loads = way.at(-1)!.spread.loads!;
    const code = !certain ? undefined : loads.loader === undefined ? specifierFrom(file, loads) : loads.file === file && loads.loader >= 0 ? loads.loader : undefined;
    if (code === undefined) continue;
    const load = { code, when };
    out.set(JSON.stringify(load), load);
  }
  // One that needs nothing says it for the others of the module.
  const always = new Set([...out.values()].filter((load) => !load.when.length).map((load) => load.code));
  return [...out.values()].filter((load) => !load.when.length || !always.has(load.code))
    .sort((a, b) => (a.code === b.code ? a.when.length - b.when.length : String(a.code) < String(b.code) ? -1 : 1));
}

/**
 * A specifier written in one module, for another: as written in the module itself. In another module of the package a relative one is
 * written from there, and an alias is the same. Undefined in another package, whose names and paths a bundler may resolve otherwise.
 */
function specifierFrom(file: string, { specifier, file: writtenIn }: LoadedCode): string | undefined {
  if (file === writtenIn) return specifier;
  if (packageRoot(file) !== packageRoot(writtenIn)) return undefined;
  if (!/^\.\.?(?:\/|$)/.test(specifier)) return specifier;
  const path = posix.relative(posix.dirname(file), posix.join(posix.dirname(writtenIn), specifier));
  return path.startsWith('.') ? path : `./${path}`;
}

/** The directory of the nearest package.json above a module. */
function packageRoot(file: string): string | undefined {
  for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
    if (existsSync(posix.join(dir, 'package.json'))) return dir;
    if (dir === posix.dirname(dir)) return undefined;
  }
}
