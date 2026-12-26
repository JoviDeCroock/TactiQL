/**
 * `generatedMember`: where the generated module declares a field, the member's name in the declaration of its type, which
 * an editor's "find references" lists as the declaration. For every field of every object type of a schema (with
 * arguments, deprecated, on an interface's implementations, the root types), it is the place `readsAt` answers for that
 * field, and only that one; also in a module generated with interfaces, as codegen wrote before.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isObjectType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, generatedMember, readsAt, resolveConfig, type BackendName } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'deprecated');

describe.each<BackendName>(['typescript', 'tsrs'])('the generated member of a field, on %s', (backend) => {
  it(
    'is, for every field of every object type, the member readsAt answers on; nothing for a field or type the module has no member of',
    { timeout: compileLimit(4) },
    async () => {
      const compiler = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', keys: { User: ['login'] }, backend }),
        undefined,
        { writes: false },
      );
      try {
        const fields = Object.values(compiler.schema.schema.getTypeMap())
          .filter((type) => isObjectType(type) && !type.name.startsWith('__'))
          .flatMap((type) =>
            Object.keys((type as { getFields(): Record<string, unknown> }).getFields()).map(
              (field) => `${type.name}.${field}`,
            ),
          );
        expect(fields).toContain('Todo.avatar');
        expect(fields).toContain('Query.todos');
        const members = fields.map((field) => generatedMember(compiler, field));
        for (const [index, field] of fields.entries()) {
          expect(members[index], field).toMatchObject({ file: compiler.config.output });
          expect(readsAt(compiler, members[index]!.file, members[index]!.start)?.fields, field).toEqual([field]);
        }
        expect(generatedMember(compiler, 'Todo.nothing')).toBeUndefined();
        expect(generatedMember(compiler, 'Nothing.title')).toBeUndefined();
        expect(generatedMember(compiler, 'Todo')).toBeUndefined();
        expect(generatedMember(compiler, 'Todo|User.title')).toBeUndefined();
        // What it read, it read in a frame.
        expect([...compiler.textReads().unattributed.keys()]).toEqual([]);
        // The member's name, in the module's text.
        const text = compiler.sourceTextOf(compiler.config.output)!;
        for (const [index, field] of fields.entries())
          expect(text.slice(members[index]!.start, members[index]!.end), field).toBe(field.split('.')[1]);

        // As the generated module declares them (`export type Todo = { … };`); and as interfaces, in a module generated before
        // codegen wrote aliases: the same members, where that text has them.
        expect(text).toContain('export type Todo = {');
        const aliased = text.replace(/^export type (\w+) = \{$/gm, 'export interface $1 {').replace(/^\};$/gm, '}');
        expect(aliased).toContain('export interface Todo {');
        compiler.update({ overlay: { [compiler.config.output]: aliased } });
        for (const field of fields) {
          const found = generatedMember(compiler, field);
          expect(found && aliased.slice(found.start, found.end), field).toBe(field.split('.')[1]);
        }
      } finally {
        compiler.close();
      }
    },
  );
});
