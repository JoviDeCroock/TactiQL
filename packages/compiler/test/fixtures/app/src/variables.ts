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
