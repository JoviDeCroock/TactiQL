/** The plugin on a stand-in for webpack's compiler: the test calls what it tapped, by the hook's name, and its hooks. */
import { tactiql } from '../src/index.ts';

interface Model {
  buildStart(this: object): Promise<void>;
  watchChange(id: string, change: { event: 'create' | 'update' | 'delete' }): void;
  transform: { handler(this: object, code: string, id: string): { code: string } | undefined };
  webpack(compiler: object): void;
}

export function webpackModel(
  root: string,
  options: Parameters<typeof tactiql.raw>[0],
  { mode = 'development', watchMode = false } = {},
): { plugin: Model; taps: Map<string, () => void> } {
  const plugin = tactiql.raw(options, { framework: 'webpack' } as never) as unknown as Model;
  const taps = new Map<string, () => void>();
  const hook = (name: string) => ({ tap: (_: string, fn: () => void) => void taps.set(name, fn) });
  const names = ['afterEmit', 'done', 'watchRun', 'watchClose'];
  const hooks = Object.fromEntries(names.map((name) => [name, hook(name)]));
  plugin.webpack({ context: root, watchMode, options: { mode }, hooks });
  return { plugin, taps };
}
