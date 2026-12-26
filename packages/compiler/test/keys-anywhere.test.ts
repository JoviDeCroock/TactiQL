/**
 * The key of a field whose arguments read a module's constant names that constant, and the document's hash follows: a
 * build on a laptop and one on a server send the same operation, whatever folder each has the project in.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { copyExample } from './example-copy.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const todos = join(import.meta.dirname, '..', '..', '..', 'examples', 'todos');
const SIZES = `export const SMALL = { size: 24 };
`;
const AVATAR = `import { startQuery, type User } from '../graphql';
import { SMALL } from './sizes';
const LARGE = { size: 96 };
const small = (user: User) => user.avatar({ size: SMALL.size });
const large = (user: User) => user.avatar({ size: LARGE.size });
export function Avatars() {
  return startQuery().todos({ limit: 1 }).map((todo) => \`\${small(todo.author!)} \${large(todo.author!)}\`);
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])('the keys of fields that read constants, on %s', (backend) => {
  let base: string;
  const compiled: string[] = [];
  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), `tactiql-keys-anywhere-${backend}-`)));
    // (The second folder is deeper, and has letters of both cases.)
    for (const folder of ['app', join('Work', 'Apps', 'Todos')]) {
      const root = join(base, folder);
      mkdirSync(root, { recursive: true });
      copyExample(todos, root);
      mkdirSync(join(root, 'src', 'avatars'));
      writeFileSync(join(root, 'src', 'avatars', 'sizes.ts'), SIZES);
      const file = join(root, 'src', 'avatars', 'Avatars.tsx');
      writeFileSync(file, AVATAR);
      const compiler = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', output: 'src/graphql.ts', backend }),
      );
      const result = compiler.transform(file, AVATAR)!;
      expect(result.diagnostics).toEqual([]);
      compiled.push(result.code!);
      compiler.close();
    }
  }, compileLimit(8));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('are the same in any folder, and two for two constants', () => {
    expect(new Set(compiled[0]!.match(/avatar_[0-9a-f]{8}/g)).size).toBe(2);
    expect(compiled[1]).toBe(compiled[0]);
  });
});
