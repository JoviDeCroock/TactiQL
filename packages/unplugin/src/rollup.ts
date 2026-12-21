import type { Plugin } from 'rollup';
import { tactiql } from './index.ts';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { BuildOptions, TactiqlUnpluginOptions } from './options.ts';

/** The tactiql compiler as a Rollup plugin: `plugins: [tactiql()]`. */
const plugin: (options?: TactiqlUnpluginOptions) => Plugin = tactiql.rollup;
export default plugin;
