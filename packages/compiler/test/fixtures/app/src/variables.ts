import { startQuery } from './graphql';

const PAGE = 5;

export function filtered(props: { done: boolean; authors: string[]; size: number }) {
  const query = startQuery();
  const todos = query.todos({
    limit: PAGE,
    filter: { done: props.done, authorIds: props.authors },
    status: 'DONE',
  });
  const first = todos[0];
  return {
    avatar: query.viewer?.avatar({ size: props.size }),
    small: query.viewer?.avatar({ size: 16 }),
    comments: first?.comments({ first: 3 }).map((comment) => comment.body),
    all: query.todos().length,
  };
}

const PREFIX = 'todo';
const LAST = PAGE * 2 - 1;

// Variables are named after what they hold, or after where they are written when that
// is not a plain name; arithmetic over constants is folded into literals.
export function named(props: { done: boolean | null; size: number }, status: 'OPEN' | 'DONE') {
  const query = startQuery();
  return [
    query.todos({ offset: PAGE + 1, filter: { done: props.done ?? false } }).length,
    query.todos({ limit: LAST, status }).length,
    query.search({ text: `%${PREFIX}%` }).length,
    query.search({ text: `${PREFIX}-${props.size}` }).length,
    query.viewer?.avatar({ size: -PAGE + 21 }),
  ];
}
