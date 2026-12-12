// A webpack loader that strips TypeScript's types (esbuild), after tactiql's loader, which runs first (`enforce: 'pre'`).
const { transformSync } = require('esbuild');

module.exports = function stripTypes(code) {
  return transformSync(code, { loader: 'ts', format: 'esm', sourcefile: this.resourcePath }).code;
};
