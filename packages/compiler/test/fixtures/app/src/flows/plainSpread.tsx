import { startPages, startQuery, type Todo } from '../graphql';

declare function useSearchParams(): [URLSearchParams, (next: URLSearchParams) => void];

declare function readFilters(params: URLSearchParams): { status: string; search: string };

function useFilters(key: string) {
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  return {
    ...filters,
    onStatus: (next: string) => setParams(new URLSearchParams({ [`${key}.status`]: next })),
    key,
    reset: () => setParams(new URLSearchParams()),
  };
}

function FilterChoices({ status, onStatus }: { status: string; search: string; onStatus: (next: string) => void; reset: () => void }) {
  return <button onClick={() => onStatus(status === 'all' ? 'open' : 'all')}>{status}</button>;
}

export function Board({ projectKey }: { projectKey: string }) {
  const view = useFilters(projectKey);
  const todos = startQuery().todos({});
  return (
    <div>
      <FilterChoices {...view} />
      {todos.map((todo) => todo.text)}
    </div>
  );
}

export function Feed() {
  const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), (page) => page.pageInfo.endCursor ?? undefined);
  const query = startQuery();
  const todos = query.todos({});
  useEffect(() => {
    if (feed.hasMore) void feed.loadMore();
  }, [feed]);
  const count = useMemo(() => todos.length, [query, todos]);
  const more = useCallback(() => feed.loadMore(), [feed]);
  return [feed.pages.map((page) => page.edges.map((edge) => edge.node.text)), count, more];
}

export function Item({ todo }: { todo: Todo }) {
  useEffect(() => {}, [todo, todo.author]);
  return todo.text;
}
