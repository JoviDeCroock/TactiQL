/** The posts as the REST API sends them. A field the schema names differently is mapped below. */
interface PostJson {
  id: string;
  title: string;
  body: string;
  author_id: string;
}

/** The REST calls of one operation: a path asked for twice (two posts by one author) is fetched once. */
export class Rest {
  #answers = new Map<string, Promise<unknown>>();
  #fetch: typeof globalThis.fetch;

  constructor(fetch: typeof globalThis.fetch) {
    this.#fetch = fetch;
  }

  /** The body of a GET, or null when there is no such thing. */
  get<T>(path: string): Promise<T | null> {
    const asked = this.#answers.get(path) ?? this.send(path);
    this.#answers.set(path, asked);
    return asked as Promise<T | null>;
  }

  async send(path: string, init?: RequestInit): Promise<unknown> {
    const fetch = this.#fetch;
    const response = await fetch(`/api${path}`, init);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${init?.method ?? 'GET'} ${path} answered ${response.status}`);
    return response.json();
  }
}

/** A post's own fields are in its JSON. Its author and comments are functions, called only when a query selects them. */
const toPost = ({ author_id, ...post }: PostJson) => ({
  ...post,
  author: (_args: unknown, rest: Rest) => rest.get(`/users/${author_id}`),
  comments: (_args: unknown, rest: Rest) => rest.get(`/posts/${post.id}/comments`),
});

/** One function per field of Query and Mutation. */
export const rootValue = {
  async posts({ limit }: { limit?: number | null }, rest: Rest) {
    const posts = await rest.get<PostJson[]>(limit == null ? '/posts' : `/posts?limit=${limit}`);
    return posts?.map(toPost);
  },
  async post({ id }: { id: string }, rest: Rest) {
    const post = await rest.get<PostJson>(`/posts/${encodeURIComponent(id)}`);
    return post && toPost(post);
  },
  async renamePost({ id, title }: { id: string; title: string }, rest: Rest) {
    const post = await rest.send(`/posts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    return post && toPost(post as PostJson);
  },
};
