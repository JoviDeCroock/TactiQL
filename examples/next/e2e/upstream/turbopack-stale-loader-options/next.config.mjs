import { fileURLToPath } from 'node:url';

// The loader's options: run.mjs rewrites them between its two next dev runs ({ option: 'old' }, then { option: 'new', added: true }).
export default {
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: {
    rules: {
      '*.js': {
        condition: { not: 'foreign' },
        loaders: [{ loader: fileURLToPath(new URL('./loader.cjs', import.meta.url)), options: { option: process.env.LOADER_OPTION } }],
      },
    },
  },
};
