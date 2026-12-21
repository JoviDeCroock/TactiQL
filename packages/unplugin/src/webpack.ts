import type { WebpackPluginInstance } from 'webpack';
import { tactiql } from './index.ts';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { BuildOptions, TactiqlUnpluginOptions } from './options.ts';

/** The tactiql compiler as a webpack plugin: `plugins: [tactiql()]`. */
const plugin: (options?: TactiqlUnpluginOptions) => WebpackPluginInstance = tactiql.webpack;
export default plugin;
