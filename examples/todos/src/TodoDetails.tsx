import { useContext } from 'react';
import { todoDetails } from './details';
import { startPages, startQuery, type User } from './graphql';
import { ViewerContext } from './viewer';

export function TodoDetails({ id }: { id: string }) {
  const todo = startQuery(todoDetails, id);
  const viewer = useContext(ViewerContext);
  if (!todo) return <p>This todo is gone.</p>;
  return (
    <aside>
      <h3>{todo.text}</h3>
      <p>
        By {todo.author.id === viewer?.id ? 'you' : todo.author.name}, {todo.status === 'DONE' ? 'done' : 'open'}
      </p>
      <ul>
        {todo.comments({ first: 5 }).map((comment) => (
          <li key={comment.id}>{comment.body}</li>
        ))}
      </ul>
      <AuthorTodos author={todo.author} />
    </aside>
  );
}

/**
 * A list that belongs to the author: its first page comes with the todo's details (and
 * their preload), and "More" reads the author again through node(id:) for the next page.
 */
function AuthorTodos({ author }: { author: User }) {
  const feed = startPages(
    author,
    (author, after: string | null = null) => author.todoPages({ first: 2, after }),
    (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
  );
  return (
    <>
      <ol>
        {feed.pages.flatMap((page) => page.edges).map((edge) => (
          <li key={edge.node.id}>{edge.node.text}</li>
        ))}
      </ol>
      {feed.hasMore && <button onClick={() => feed.loadMore()}>More by {author.name}</button>}
    </>
  );
}
