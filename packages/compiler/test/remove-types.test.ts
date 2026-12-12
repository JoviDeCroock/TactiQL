/**
 * What `remove` takes, as the generated module types it against the real runtime's types: query
 * data, or an object's typename and key fields written as a literal (`{ __typename: 'Todo', id }`,
 * the form the guide names), alone, in a list, or as `remove: { from, value }`. A literal that names
 * a field the type's key does not have, or a type the schema does not have, is an error.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';
import { generateSchemaModule } from '../src/codegen.ts';
import { SchemaModel } from '../src/schema.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
const tsc = join(here, '..', '..', '..', 'node_modules', 'typescript', 'bin', 'tsc');
const runtime = join(here, '..', '..', 'runtime', 'src');
const scratch = join(here, `.remove-types-${process.pid}`);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SDL = `
type Query { todos: [Todo!]!  users: [User!]!  boards: [Board!]! }
type Todo { id: ID!  text: String! }
type User { login: String!  name: String }
type Board { name: String! }
type Mutation { deleteTodo(id: ID!): Boolean!  leave(login: String!): Boolean! }
`;

const CHECK = `import type { $Mutation } from './graphql.ts';
declare const mutation: $Mutation;
declare const id: string;
declare const todos: readonly { readonly __typename: 'Todo'; readonly id: string; readonly text: string }[];
declare const member: { readonly __typename: 'Todo' | 'User'; readonly name: string | null };

// The literal forms.
mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } });
mutation.deleteTodo({ id }, { remove: [{ __typename: 'Todo', id }, { __typename: 'User', login: 'ada' }] });
mutation.deleteTodo({ id }, { remove: { from: todos, value: { __typename: 'Todo', id } } });
mutation.deleteTodo({ id }, { remove: { from: todos, value: [{ __typename: 'Todo', id }] } });
mutation.leave({ login: 'ada' }, { remove: { __typename: 'User', login: 'ada' } });
// Query data, of one type or of several.
mutation.deleteTodo({ id }, { remove: todos[0]! });
mutation.deleteTodo({ id }, { remove: { from: todos, value: todos.filter((todo) => todo.text === '') } });
mutation.deleteTodo({ id }, { remove: member });

// @ts-expect-error: "uid" is not Todo's key.
mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', uid: id } });
// @ts-expect-error: User's key is login.
mutation.deleteTodo({ id }, { remove: { from: todos, value: { __typename: 'User', id } } });
// @ts-expect-error: Board has no key fields to name it by.
mutation.deleteTodo({ id }, { remove: { __typename: 'Board', name: 'b' } });
// @ts-expect-error: there is no type Nope.
mutation.deleteTodo({ id }, { remove: { __typename: 'Nope', id } });
`;

it('takes query data, or a typename and key fields as a literal, in remove and remove: { from, value }; refuses a field that is no key', () => {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const code = generateSchemaModule(SchemaModel.fromSDL(SDL), { runtime: '@tactiql/runtime/react', keys: { User: ['login'], Board: null } });
  expect(code).toContain(`type $Ref = $EntityRef<$Typename>\n  | { readonly __typename: 'Todo'; readonly id: string }\n  | { readonly __typename: 'User'; readonly login: string };`);
  writeFileSync(join(scratch, 'graphql.ts'), code);
  writeFileSync(join(scratch, 'check.ts'), CHECK);
  const path = (file: string) => [relative(scratch, join(runtime, file)).replaceAll('\\', '/')];
  writeFileSync(join(scratch, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      strict: true, target: 'es2023', lib: ['es2023', 'dom'], module: 'esnext', moduleResolution: 'bundler', jsx: 'react-jsx',
      noEmit: true, skipLibCheck: true, types: [], allowImportingTsExtensions: true,
      paths: { '@tactiql/runtime': path('index.ts'), '@tactiql/runtime/react': path('react.ts') },
    },
    include: ['check.ts', 'graphql.ts'],
  }));
  let output = '';
  try {
    output = execFileSync(process.execPath, [tsc, '-p', join(scratch, 'tsconfig.json')], { cwd: scratch, encoding: 'utf8' });
  } catch (error) {
    output = String((error as { stdout?: string }).stdout ?? error);
  }
  // Ours only: the runtime's sources are checked by its own build.
  expect(output.split('\n').filter((line) => /^(check|graphql)\.ts\(/.test(line))).toEqual([]);
}, compileLimit(15));
