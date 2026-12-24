/**
 * An ordinary REST API that knows nothing about GraphQL: `GET /api/posts?limit=`,
 * `GET /api/posts/:id`, `PATCH /api/posts/:id`, `GET /api/posts/:id/comments` and
 * `GET /api/users/:id`. A post names its author by id. The dev server serves it
 * (`vite.config.ts`), and the tests call it in place of `fetch`.
 */
export function createRest(): (request: Request) => Promise<Response> {
  const users = [{ id: 'ada', name: 'Ada' }, { id: 'grace', name: 'Grace' }];
  const posts = [
    { id: '1', title: 'Notes on the engine', body: 'It might compose music.', author_id: 'ada' },
    { id: '2', title: 'A program in a table', body: 'One row per operation.', author_id: 'ada' },
    { id: '3', title: 'The first bug', body: 'A moth, in relay 70.', author_id: 'grace' },
  ];
  const comments = [
    { id: 'c1', post_id: '1', text: 'What about chess?' },
    { id: 'c2', post_id: '3', text: 'Keep the moth.' },
  ];

  return async (request) => {
    const { pathname, searchParams } = new URL(request.url);
    const [, , kind, id, part] = pathname.split('/');
    const post = posts.find((each) => each.id === id);
    const found = (value: unknown) => (value ? Response.json(value) : Response.json({ message: 'Not found' }, { status: 404 }));

    if (kind === 'users') return found(users.find((user) => user.id === id));
    if (kind !== 'posts') return found(undefined);
    if (!id) return found(posts.slice(0, Number(searchParams.get('limit') ?? posts.length)));
    if (!post) return found(undefined);
    if (part === 'comments') return found(comments.filter((comment) => comment.post_id === id));
    if (request.method === 'PATCH') post.title = ((await request.json()) as { title: string }).title;
    return found(post);
  };
}
