import type { Plugin } from 'rolldown';
import { tactiql } from './index.ts';
import type { TactiqlUnpluginOptions } from './options.ts';

export type { BuildOptions, TactiqlUnpluginOptions } from './options.ts';

/** The tactiql compiler as a Rolldown plugin: `plugins: [tactiql()]`. */
const plugin: (options?: TactiqlUnpluginOptions) => Plugin = tactiql.rolldown;
export default plugin;
