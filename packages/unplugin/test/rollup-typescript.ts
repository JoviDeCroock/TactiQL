/** What Rollup needs to bundle a project's sources: it reads neither TypeScript nor imports without extensions. */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import type { Plugin } from 'rollup';

/** In TypeScript's order, as the compiler resolves an import. */
const ENDS = ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];

export const typescript: Plugin = {
  name: 'typescript',
  resolveId(source, importer) {
    if (!importer || !source.startsWith('.')) return null;
    const base = join(dirname(importer), source);
    return ENDS.map((end) => base + end).find((file) => existsSync(file)) ?? null;
  },
  transform(code, id) {
    if (!/\.tsx?$/.test(id)) return null;
    const result = esbuild.transformSync(code, {
      loader: id.endsWith('.tsx') ? 'tsx' : 'ts',
      jsx: 'automatic',
      format: 'esm',
      sourcemap: true,
    });
    return { code: result.code, map: result.map };
  },
};

export const external = (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0');
