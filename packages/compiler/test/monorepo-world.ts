/**
 * A monorepo the size of a test: an app (apps/web, with the tactiql config) whose generated module is
 * in a shared package (packages/graphql), and three UI packages it reaches through tsconfig `paths`:
 * packages/ui as source, packages/ui-built built to dist/ (a .d.ts whose props are a schema type), and
 * packages/ui-typed built too, with props that list the fields they read. No dependency: JSX is the
 * fixture app's shim.
 */
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const SCHEMA = `type Query {
  todos(limit: Int): [Todo!]!
}

type Todo {
  id: ID!
  text: String!
  done: Boolean!
  author: User!
}

type User {
  id: ID!
  name: String!
}
`;

const FILES: Record<string, string> = {
  'packages/graphql/schema.graphql': SCHEMA,
  'packages/ui/src/index.ts': "export { TodoCard } from './TodoCard';\n",
  'packages/ui/src/TodoCard.tsx':
    "import type { Todo } from '@acme/graphql';\n\nexport function TodoCard({ todo }: { todo: Todo }) {\n  return <article><h2>{todo.text}</h2><p>by {todo.author.name}</p></article>;\n}\n",
  'packages/ui-built/dist/index.d.ts': "export { BuiltCard } from './BuiltCard';\n",
  'packages/ui-built/dist/BuiltCard.d.ts':
    "import type { Todo } from '@acme/graphql';\nexport declare function BuiltCard({ todo }: {\n    todo: Todo;\n}): JSX.Element;\n",
  'packages/ui-typed/dist/index.d.ts':
    "import type { Todo, User } from '@acme/graphql';\nexport declare function TypedCard({ todo }: {\n    todo: Pick<Todo, 'id' | 'text'> & {\n        author: Pick<User, 'name'>;\n    };\n}): JSX.Element;\n",
  'apps/web/tsconfig.json': JSON.stringify(
    {
      compilerOptions: {
        strict: true,
        target: 'esnext',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
        noEmit: true,
        skipLibCheck: true,
        types: [],
        paths: {
          '@acme/graphql': ['../../packages/graphql/src/graphql.ts'],
          '@acme/ui': ['../../packages/ui/src/index.ts'],
          '@acme/ui-built': ['../../packages/ui-built/dist/index.d.ts'],
          '@acme/ui-typed': ['../../packages/ui-typed/dist/index.d.ts'],
        },
      },
      include: ['src'],
    },
    null,
    2,
  ),
  'apps/web/tactiql.config.json': JSON.stringify({
    schema: '../../packages/graphql/schema.graphql',
    output: '../../packages/graphql/src/graphql.ts',
    backend: 'typescript',
  }),
  'apps/web/src/Shared.tsx':
    "import { startQuery } from '@acme/graphql';\nimport { TodoCard } from '@acme/ui';\n\nexport function Shared() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <TodoCard todo={todo} />);\n}\n",
  'apps/web/src/Typed.tsx':
    "import { startQuery } from '@acme/graphql';\nimport { TypedCard } from '@acme/ui-typed';\n\nexport function Typed() {\n  return startQuery().todos({ limit: 4 }).map((todo) => <TypedCard todo={todo} />);\n}\n",
};

/** The prebuilt package's component, given schema data: TACTIQL1007. Written by `monorepo({ built: true })`. */
export const BUILT =
  "import { startQuery } from '@acme/graphql';\nimport { BuiltCard } from '@acme/ui-built';\n\nexport function Built() {\n  return startQuery().todos({ limit: 5 }).map((todo) => <BuiltCard todo={todo} />);\n}\n";

/** Writes the monorepo in a new directory; returns it. The app is `apps/web`. */
export function monorepo(options: { built?: boolean } = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-monorepo-')));
  const files = { ...FILES, ...(options.built ? { 'apps/web/src/Built.tsx': BUILT } : {}) };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  cpSync(join(fixture, 'src', 'jsx.d.ts'), join(root, 'apps', 'web', 'src', 'jsx.d.ts'));
  cpSync(runtimeStub, join(root, 'apps', 'web', 'src', 'runtime.d.ts'));
  return root;
}
