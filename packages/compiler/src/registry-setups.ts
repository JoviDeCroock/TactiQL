/**
 * The setups the registry's recipes are compiled in (see `Recipe.setup` in diagnostics.ts),
 * shared by the files that hold the registry's entries.
 */

/** A setup for a recipe that is a component's body: one that starts its own query. */
export const RECIPE = 'export function Recipe() {\n  {{recipe}}\n}';

/**
 * Setups for recipes (see `Recipe.setup`): a page that starts a query and renders the
 * component a recipe is about, so the test sees what the component's fragment selects.
 */
export const page = (component: string, prop: string, read: string) =>
  `\nexport function Page() {\n  const ${prop} = startQuery().${read};\n  return ${prop} && <${component} ${prop}={${prop}} />;\n}`;
/** `Item({ todo })`, rendered with a todo of a query. */
export const onTodo = (body: string) => `function Item({ todo }: { todo: Todo }) {\n  ${body}\n}` + page('Item', 'todo', "todo({ id: '1' })");
/** `Avatar({ user })`, rendered with the viewer. */
export const onUser = (body: string) => `function Avatar({ user }: { user: User }) {\n  ${body}\n}` + page('Avatar', 'user', 'viewer');
/** A component that starts a query: `{{recipe}}` is its body. */
/** `Avatar({ user, size })`, which reads `user.avatar({ size })`: `size` is a fragment argument. */
export const AVATAR = "function Avatar({ user, size }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size: size! }) ?? ''} />;\n}\n";
/** `Row({ todo, onSelect })`, which calls `onSelect` with its todo. */
export const ROW = 'function Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <li onClick={() => onSelect(todo)}>{todo.text}</li>;\n}\n';
/** A component that renders `{{recipe}}` with a todo of a query; `todo &&` is written by the recipe. */
export const withTodo = (setup = '') => `${setup}export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}`;
/** `Row0` to `Row8`, each passing `onSelect` on to the next (`Row4`: the recipe), and `Row9`, which calls it. */
export const hops = Array.from({ length: 9 }, (_, i) => i === 4 ? '{{recipe}}\n' :
  `function Row${i}({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row${i + 1} todo={todo} onSelect={onSelect} />;\n}\n`).join('') +
  ROW.replace('function Row(', 'function Row9(');
/** `Feed({ user })`, whose body is `{{recipe}}`, rendered with the viewer: a list read with its parent. */
export const FEED = 'export function Feed({ user }: { user: User }) {\n  {{recipe}}\n  return <p>{feed.pages.length}</p>;\n}\n' +
  'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} />;\n}';
/** The next page parameter of a connection page: its end cursor, while there is one. */
export const NEXT = '(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)';
/** A component that renders `{{recipe}}` with the viewer. */
export const withViewer = (setup = '') => `${AVATAR}${setup}export function Page() {\n  const user = startQuery().viewer;\n  return user && {{recipe}};\n}`;
