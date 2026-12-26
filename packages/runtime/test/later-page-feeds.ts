/**
 * One feed per way later pages are asked, as the files of a project beside its `Row.tsx`: the query root, a project
 * by key (`node(id:)`), a board without key fields by its path, and the same board through a union. `list` writes
 * `Todos.tsx` from its parent's type and what its pages read; `exported` is what `Page.tsx` hands the test.
 */
export const feedsOf = (list: (props: string, start: string) => string, exported: string) =>
  ({
    root: {
      'Todos.tsx': list('', '(query, after: string | null = null) => query.todos({ first: 1, after })'),
      'Page.tsx': `import { Todos } from './Todos';
${exported}
export function Page() {
  return <Todos />;
}
`,
    },
    key: {
      'Todos.tsx': list(
        'Project',
        'parent,\n    (project, after: string | null = null) => project.todos({ first: 1, after })',
      ),
      'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const project = startQuery().project({ id: 'p1' });
  return project ? <Todos parent={project} /> : null;
}
`,
    },
    path: {
      'Todos.tsx': list(
        'Board',
        'parent,\n    (board, after: string | null = null) => board.todos({ first: 1, after })',
      ),
      'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const board = startQuery().board({ name: 'main' });
  return board ? <Todos parent={board} /> : null;
}
`,
    },
    union: {
      'Todos.tsx': list(
        'Board',
        'parent,\n    (board, after: string | null = null) => board.todos({ first: 1, after })',
      ),
      'Page.tsx': `import { startQuery } from './graphql';
import { Todos } from './Todos';
${exported}
export function Page() {
  const pinned = startQuery().pinned;
  return pinned?.__typename === 'Board' ? <Todos parent={pinned} /> : null;
}
`,
    },
  }) as const;
