import type { Plugin } from 'esbuild';
import { tactiql } from './index.ts';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { BuildOptions, TactiqlUnpluginOptions } from './options.ts';

/** The tactiql compiler as an esbuild plugin: `plugins: [tactiql()]`. */
const plugin: (options?: TactiqlUnpluginOptions) => Plugin = tactiql.esbuild;
export default plugin;
