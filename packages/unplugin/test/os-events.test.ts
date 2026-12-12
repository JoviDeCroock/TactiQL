/**
 * Rollup's and Rolldown's watch mode with the operating system's file events, as an app
 * runs them: one edit, and a build follows. Every other watch test polls (see the Vite
 * plugin's `watching.ts`); this is the only place the unplugin's tests depend on fseventsd,
 * which other processes on the machine can keep busy for seconds: the edit is saved again
 * each second until a build starts, and the limit is long. esbuild's watch mode polls by
 * design (it uses no OS events), so it has no test here.
 */
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { watch as rolldownWatch } from 'rolldown';
import { watch as rollupWatch } from 'rollup';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import tactiqlRolldown from '../src/rolldown.ts';
import tactiqlRollup from '../src/rollup.ts';
import { depsProject, scratch } from '../../vite-plugin/test/deps.ts';
import { compiler, editTodo, scratch as webpackScratch, until, watch } from './webpack-project.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterAll(() => rmSync(webpackScratch, { recursive: true, force: true }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Watcher {
  on(event: 'event', listener: (event: { code: string; result?: { close(): Promise<void> | void } }) => void): unknown;
  close(): Promise<void> | void;
}

/** Counts the builds that start, and waits for the first to end. */
async function editBuilds(watcher: Watcher, file: string): Promise<void> {
  let starts = 0;
  let ends = 0;
  watcher.on('event', (event) => {
    if (event.code === 'START') starts++;
    if (event.code === 'END' || event.code === 'ERROR') ends++;
    void event.result?.close();
  });
  while (!ends) await sleep(50);
  const before = starts;
  for (let second = 0; starts === before && second < 600; second++) {
    writeFileSync(file, `export const edited = ${second};\n`);
    for (let tick = 0; tick < 20 && starts === before; tick++) await sleep(50);
  }
  expect(starts).toBeGreaterThan(before);
}

describe('watch mode with the OS file events', () => {
  it('Rollup builds after an edit', { timeout: compileLimit(30) }, async () => {
    const root = depsProject('os-events-rollup');
    const file = join(root, 'src', 'edited.ts');
    writeFileSync(file, 'export const edited = -1;\n');
    const watcher = rollupWatch({
      input: file,
      plugins: [tactiqlRollup({ root })],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    try {
      await editBuilds(watcher, file);
    } finally {
      await watcher.close();
    }
  });

  it('Rolldown builds after an edit', { timeout: compileLimit(30) }, async () => {
    const root = depsProject('os-events-rolldown');
    const file = join(root, 'src', 'edited.ts');
    writeFileSync(file, 'export const edited = -1;\n');
    const watcher = rolldownWatch({
      cwd: root,
      input: file,
      plugins: [tactiqlRolldown({ root })],
      output: { dir: join(root, 'dist'), format: 'esm' },
    }) as unknown as Watcher;
    try {
      await editBuilds(watcher, file);
    } finally {
      await watcher.close();
    }
  });

  for (const tool of ['webpack', 'rspack'] as const) {
    it(`${tool} builds after an edit`, { timeout: compileLimit(30) }, async () => {
      const { root, compiler: created } = compiler(tool, `os-events-${tool}`);
      const watching = watch(created, root, { aggregateTimeout: 50 });
      try {
        expect(await until(() => watching.bundles.length > 0), watching.errors.join('\n')).toBe(true);
        const builds = watching.bundles.length;
        for (let second = 0; watching.bundles.length === builds && second < 600; second++) {
          if (second) appendFileSync(join(root, 'src', 'todo.ts'), `// ${second}\n`);
          else editTodo(root);
          await until(() => watching.bundles.length > builds, 1000);
        }
        expect(watching.bundles.length).toBeGreaterThan(builds);
      } finally {
        await watching.close();
      }
    });
  }
});
