/**
 * Go to definition in `tactiql lsp --stdio`: from a read, and from a field's member in the generated module, the line of
 * the schema file that defines the field (`schemaAt`), after an edit that moves the read, with byte order marks and
 * CR LF line ends in the module and in the schema file; nothing for a schema read from an introspection result, whose
 * definition is the editor's own (the generated member). On a copy of the todos example.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendName } from '@tactiql/compiler';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyTodos, LspClient, positionAt, textAt, todos, uriOf, type Range } from './lspClient.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-lsp-definition-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MARK = '﻿';
const ITEM = readFileSync(join(todos, 'src', 'TodoItem.tsx'), 'utf8');
/** TodoItem moved: CR LF line ends, a line above, and an astral character before the read of `user.name` on its line. */
const MOVED = `// a line above\r\n${ITEM.replace('alt={user.name}', 'title="🎉" alt={user.name}').replace(/\r?\n/g, '\r\n')}`;
const read = (text: string) => text.indexOf('user.name') + 'user.'.length;

type Location = { uri: string; range: Range };

describe.each(['typescript', 'tsrs'])('go to definition in tactiql lsp on %s', (backend) => {
  /**
   * The backend each test runs on: one, alternating. The compiler's schemaAt, which finds the field, is tested on both;
   * here the server places it in the texts, the same whatever checker answers.
   */
  const backendOf = {
    moves: 'typescript',
    marks: 'tsrs',
    introspection: 'typescript',
    otherCase: 'tsrs',
  } as const satisfies Record<string, BackendName>;
  const on = (test: keyof typeof backendOf) => backendOf[test] === backend;
  const project = (name: string) => copyTodos(join(scratch, `${backend}-${name}`), backend);
  const definition = (client: LspClient, file: string, text: string, offset: number) =>
    client.request<Location[] | null>('textDocument/definition', {
      textDocument: { uri: uriOf(file) },
      position: positionAt(text, offset),
    });

  it.runIf(on('moves'))(
    'goes from a read and from its generated member to the field in the schema file, also after an edit that moves the read',
    { timeout: compileLimit(12) },
    async () => {
      const root = project('moves');
      const item = join(root, 'src', 'TodoItem.tsx');
      const generated = join(root, 'src', 'graphql.ts');
      const types = readFileSync(generated, 'utf8');
      const schemaFile = join(root, 'schema.graphql');
      const schema = readFileSync(schemaFile, 'utf8');
      const member = types.indexOf('  readonly name', types.indexOf('export type User = {')) + '  readonly '.length;
      const field = schema.indexOf('name', schema.indexOf('type User '));
      const expected = [
        {
          uri: uriOf(schemaFile),
          range: { start: positionAt(schema, field), end: positionAt(schema, field + 'name'.length) },
        },
      ];
      const client = new LspClient(root);
      try {
        const { capabilities } = await client.initialize({ debounce: 600_000, idle: 600_000 });
        expect(capabilities.definitionProvider).toBe(true);
        const mark = client.mark;
        client.open(item);
        client.open(generated);
        await client.covered('file', uriOf(item), mark);
        expect(await definition(client, item, ITEM, read(ITEM))).toEqual(expected);
        expect(await definition(client, generated, types, member)).toEqual(expected);
        client.change(item, 2, MOVED);
        expect(await definition(client, item, MOVED, read(MOVED))).toEqual(expected);
        // Where nothing is read: nothing (the editor's own definition).
        expect(await definition(client, item, MOVED, MOVED.indexOf('a line above'))).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('otherCase'))(
    'names the schema file the config spells in another case as it is on disk, the file the editor opens',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('other-case');
      const schemaFile = join(root, 'schema.graphql');
      // Only where the volume ignores case: elsewhere the config names no file.
      if (!existsSync(join(root, 'Schema.GraphQL'))) return;
      writeFileSync(
        join(root, 'tactiql.config.json'),
        JSON.stringify({
          ...JSON.parse(readFileSync(join(root, 'tactiql.config.json'), 'utf8')),
          schema: 'Schema.GraphQL',
        }),
      );
      const item = join(root, 'src', 'TodoItem.tsx');
      const schema = readFileSync(schemaFile, 'utf8');
      const field = schema.indexOf('name', schema.indexOf('type User '));
      const client = new LspClient(root);
      try {
        await client.initialize();
        const mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        expect(await definition(client, item, ITEM, read(ITEM))).toEqual([
          {
            uri: uriOf(schemaFile),
            range: { start: positionAt(schema, field), end: positionAt(schema, field + 'name'.length) },
          },
        ]);
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('marks'))(
    'places the field in a schema file and reads a module that start with a byte order mark (CR LF line ends)',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('marks');
      const item = join(root, 'src', 'TodoItem.tsx');
      const file = join(root, 'schema.graphql');
      const schema = MARK + readFileSync(file, 'utf8').replace(/\r?\n/g, '\r\n');
      writeFileSync(file, schema);
      const marked = MARK + MOVED;
      const client = new LspClient(root);
      try {
        await client.initialize();
        const mark = client.mark;
        client.open(item, marked);
        await client.covered('file', uriOf(item), mark);
        // Just before the read: nothing, so an offset not taken past the module's mark fails.
        expect(await definition(client, item, marked, marked.indexOf('{user.name'))).toBeNull();
        const found = await definition(client, item, marked, read(marked));
        expect(found!.map((location) => [location.uri, textAt(schema, location.range)])).toEqual([
          [uriOf(file), 'name'],
        ]);
        expect(found![0]!.range.start).toEqual(
          positionAt(schema, schema.indexOf('name', schema.indexOf('type User '))),
        );
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );

  it.runIf(on('introspection'))(
    'answers nothing for a schema read from an introspection result, which has no line of the field',
    { timeout: compileLimit(10) },
    async () => {
      const root = project('introspection');
      const item = join(root, 'src', 'TodoItem.tsx');
      const graphql = createRequire(join(todos, 'package.json'))('graphql') as {
        buildSchema(sdl: string): unknown;
        introspectionFromSchema(schema: unknown): unknown;
      };
      const sdl = readFileSync(join(root, 'schema.graphql'), 'utf8');
      writeFileSync(
        join(root, 'schema.json'),
        JSON.stringify({ data: graphql.introspectionFromSchema(graphql.buildSchema(sdl)) }),
      );
      const config = join(root, 'tactiql.config.json');
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), schema: 'schema.json' }));
      const client = new LspClient(root);
      try {
        await client.initialize();
        const mark = client.mark;
        client.open(item);
        await client.covered('file', uriOf(item), mark);
        // The server knows the read (its hover), and has no place in the schema for it.
        expect(
          await client.request('textDocument/hover', {
            textDocument: { uri: uriOf(item) },
            position: positionAt(ITEM, read(ITEM)),
          }),
        ).not.toBeNull();
        expect(await definition(client, item, ITEM, read(ITEM))).toBeNull();
      } finally {
        expect(await client.stop()).toBe(0);
      }
    },
  );
});
