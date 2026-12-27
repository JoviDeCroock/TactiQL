---
'@tactiql/cli': patch
'@tactiql/compiler': patch
'@tactiql/unplugin': patch
'@tactiql/vite-plugin': patch
---

On Windows, `tactiql lsp` no longer takes a dependency's files for the project's, and hears of the project's own files when they change. The webpack, Rspack, esbuild and Rollup plugins leave a dependency's modules out where the bundler writes their paths with backslashes.
