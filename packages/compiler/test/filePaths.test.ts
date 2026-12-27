/** Paths as Windows and the others write them: which files are a dependency's, and which are below a directory. */
import { expect, it } from 'vitest';
import { inNodeModules, isBelow } from '../src/shared/file-paths.ts';

it('tells a file of a dependency with either separator', () => {
  expect(inNodeModules('/app/node_modules/react/index.js')).toBe(true);
  expect(inNodeModules('C:\\app\\node_modules\\react\\index.js')).toBe(true);
  expect(inNodeModules('C:/app/node_modules/react/index.js')).toBe(true);
  expect(inNodeModules('C:\\app\\src\\node_modules.ts')).toBe(false);
  expect(inNodeModules('C:\\app\\my_node_modules\\index.ts')).toBe(false);
});

it('tells a file below a directory, whichever separator each has', () => {
  expect(isBelow('/app', '/app/src/list.tsx')).toBe(true);
  expect(isBelow('C:\\app', 'C:\\app\\src\\list.tsx')).toBe(true);
  expect(isBelow('C:\\app', 'C:/app/src/list.tsx')).toBe(true);
  expect(isBelow('C:\\', 'C:\\app\\list.tsx')).toBe(true);
  expect(isBelow('C:\\app', 'C:\\app-two\\list.tsx')).toBe(false);
  expect(isBelow('/app', '/app')).toBe(false);
});
