/**
 * What the loader tells webpack a module depends on. Webpack compiles a module again only when
 * one of those files changes, and never asks the session which modules an edit affects. A
 * module whose output a module it does not know of yet can change (one that starts importing
 * the definition it reads, and so becomes another reader) depends on every module of the
 * project and on the project's directories, as a module with operations does. Called as
 * webpack calls the loader, on the Vite plugin's test project.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { LoaderOptions } from '../src/loader.ts';
import { load, project } from './loader-project.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-loader-dependencies-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('next dev: dependencies', { timeout: compileLimit(1) }, () => {
  it('a reader a new module can change depends on every module; one no module can, on what it reads', async () => {
    const root = project(scratch, 'dev');
    const options: LoaderOptions = { root, config: { schema: 'schema.graphql' } };
    const src = (file: string) => join(root, 'src', file);

    // `name.ts` reads the definition in `queries.ts`. Compiled after it, as webpack compiles
    // the module a page imports first, `name.ts` holds what the analysis of the definition
    // found by searching its readers: a module that starts importing `queries.ts` is a reader
    // it is not told of. `badge.ts` is none of its dependencies, and is among its files.
    expect((await load(options, src('queries.ts'))).error).toBeUndefined();
    const reader = await load(options, src('name.ts'));
    expect(reader.error).toBeUndefined();
    expect(reader.files).toContain(src('badge.ts'));
    expect(reader.directories).toContain(join(root, 'src'));
    // `badge.ts` reads nothing any other module decides.
    const plain = await load(options, src('badge.ts'));
    expect(plain.error).toBeUndefined();
    expect(plain.files).not.toContain(src('name.ts'));
    expect(plain.directories).toEqual([]);
  });
});
