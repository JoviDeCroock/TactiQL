import type { RspackPluginInstance } from '@rspack/core';
import { tactiql } from './index.ts';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { BuildOptions, TactiqlUnpluginOptions } from './options.ts';

/** The tactiql compiler as an Rspack plugin: `plugins: [tactiql()]`. */
const plugin: (options?: TactiqlUnpluginOptions) => RspackPluginInstance = tactiql.rspack;
export default plugin;
