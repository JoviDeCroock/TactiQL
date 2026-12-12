import { refetch, startPages, startQuery, type Pages, type Todo } from '../graphql';

const readPage = (query: Parameters<Parameters<typeof startPages>[0]>[0], offset = 0) => query.todos({ limit: 10, offset });

export function NotInline() {
  // TACTIQL1060: the compiler has to see the page function.
  const feed = startPages(readPage, (page, offset) => (page.length ? offset + 10 : undefined));
  return feed.pages.length;
}

export function StartsInside() {
  const feed = startPages(
    (query, offset = 0) => {
      // TACTIQL1061: one query per page.
      const viewer = startQuery().viewer;
      return { todos: query.todos({ limit: 10, offset }), viewer };
    },
    (page, offset) => (page.todos.length ? offset + 10 : undefined),
  );
  return feed.pages.length;
}

let kept: unknown;
export function Escapes() {
  const feed = startPages(
    (query, offset = 0) => {
      // TACTIQL1062: the root of one page, kept elsewhere.
      kept = query;
      return query.todos({ limit: 10, offset });
    },
    (page, offset) => (page.length ? offset + 10 : undefined),
  );
  return [feed.pages.length, kept];
}

export function Shape() {
  // TACTIQL1063: pages are read while rendering.
  const feed = startPages(
    async (query, offset = 0) => query.todos({ limit: 10, offset }),
    (page, offset) => (offset < 100 ? offset + 10 : undefined),
  );
  return feed.pages.length;
}

export function NothingRead() {
  // TACTIQL1064: nothing to fetch.
  const feed = startPages(
    (query, offset = 0) => offset,
    (page, offset) => (offset < 100 ? offset + 10 : undefined),
  );
  return feed.pages.length;
}

export function DataParameter({ first }: { first: Todo }) {
  // TACTIQL1065: the page parameter becomes variables.
  const feed = startPages(
    (query, after: Todo = first) => query.todoPages({ first: 10, after: after.id }),
    (page) => page.edges.at(-1)?.node,
  );
  return feed.pages.length;
}

export function LocalInPage() {
  const feed = startPages(
    (query, offset = 0) => {
      // TACTIQL1004: computed inside the page function.
      const limit = offset * 2;
      return query.todos({ limit, offset });
    },
    (page, offset) => (page.length ? offset + 10 : undefined),
  );
  return feed.pages.length;
}

function List({ todos }: { todos: Todo[] }) {
  // TACTIQL1066: data a component received cannot be refetched.
  return <button onClick={() => refetch(todos as never)}>{todos.length}</button>;
}

export function RefetchData() {
  const query = startQuery();
  const todos = query.todos({ limit: 3 });
  return [<List todos={todos.map((todo) => todo)} />, <button onClick={() => refetch(query.viewer as never)} />];
}

// Pages accumulated in state, starting from pages saved elsewhere: what those hold is out of sight; startPages() is the way.
export function Accumulated({ saved }: { saved: string }) {
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<Todo[]>(() => JSON.parse(saved) as Todo[]);
  const todos = startQuery().todos({ limit: 10, offset });
  useEffect(() => setItems((previous) => [...previous, ...todos]), [todos]);
  return [items[0]?.text, items.map((todo) => todo.text), <button onClick={() => setOffset(offset + 10)} />];
}

function Child({ feed }: { feed: Pages<readonly Todo[]> }) {
  return feed.pages.flat().map((todo) => todo.done);
}

// A feed handed to a child compiles: the child's reads are a fragment of the pages' query (soundness/feedProps.ts runs it).
export function PassesFeed() {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 3, offset }),
    (page, offset) => (page.length === 3 ? offset + 3 : undefined),
  );
  return <Child feed={feed} />;
}
