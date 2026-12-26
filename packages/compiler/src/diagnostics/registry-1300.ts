/**
 * The codes from TACTIQL1300: what each means and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { RECIPE } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1320 to TACTIQL1373 except TACTIQL1360 to TACTIQL1364 (in
 * registry-1100.ts), in the registry's order (19 codes): what each code means and how to fix it.
 * `entries` in diagnostics.ts joins this file with the other registry-*.ts files.
 */
/** A delete button in a list, whose mutation returns `Boolean!`. */
const SCALAR_CALL = "export function Page() {\n  const mutation = startMutation();\n" +
  '  return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} <button onClick={() => void {{recipe}}}>x</button></li>)}</ul>;\n}';

export const registry1300 = {
  TACTIQL1320: {
    topic: 'testing',
    title: 'A test reads a field the app does not fetch',
    rule: "Read in a test only what the app reads, or start the test's own query",
    explanation:
      'A test module (the config\'s "tests" globs: *.test.*, test/ and the rest) that reads the data of an operation the app ' +
      'starts, from a definition, a hook or a context, adds nothing to that operation: the document the app sends, and the ' +
      'persisted manifest, are what the app\'s own modules read. Were it otherwise, a field a test reads would be fetched ' +
      'for every user, and the manifest would change with the tests. A read in a test of a field the document does not ' +
      'have would be undefined, and with other arguments than the app passes there (a component of the app the test renders ' +
      'at another size) it would be what the app fetched; a query the test starts itself selects what the test reads, and ' +
      'is left out of the manifest.',
    recipes: [
      {
        id: 'query-in-test',
        when: 'Only the test needs the field',
        title: "Start a query of the test's own for it",
        before: "const todo = await api.fetch(todoById, '1');\nexpect(todo?.done).toBe(true);",
        after: "const done = await api.query((query) => query.todo({ id: '1' })?.done);\nexpect(done).toBe(true);",
      },
      {
        id: 'read-in-app',
        when: 'The app should show the field too',
        title: 'Read it in the app, where the data is shown',
        before: 'return <h1>{todo.text}</h1>;',
        after: "return <h1>{todo.text}{todo.done ? ' ✓' : ''}</h1>;",
      },
    ],
  },
  TACTIQL1340: {
    topic: 'costs',
    title: 'The operations snapshot is not what the operations are',
    rule: 'Run `tactiql codegen` and commit the snapshot with the change',
    explanation:
      'The operations snapshot (tactiql.operations.graphql, the config\'s "snapshot") lists every request the app sends, field ' +
      'by field, with where each field is read and how many times it is fetched, so that the pull request\'s diff shows what ' +
      'a change costs: a field fetched for every item of a list, a new request, a mutation\'s response grown by a read ' +
      'elsewhere. It is generated, like a lockfile: a file that does not match the code means the diff a reviewer reads is ' +
      'not what the app will send. `tactiql codegen` writes it (after a merge conflict in it too: it never reads the old one), ' +
      'and so do the dev plugins while the dev server runs; `tactiql diff` says what changed against the base branch.',
    recipes: [
      {
        id: 'run-codegen',
        when: 'The code changed (or a merge conflicts in the file) and the snapshot was not written again',
        title: 'Write it again and commit it',
        before: '    text  # per item of todos(limit: 50)',
        after: '    comments(first: 5) {  # list · up to 5 · per item of todos(limit: 50) · at most 250\n    ...\n    text  # per item of todos(limit: 50)',
      },
      {
        id: 'turn-off',
        when: 'The project does not want the snapshot',
        title: 'Or turn it off (the config), and delete the file',
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\nsnapshot: false,",
      },
    ],
  },
  TACTIQL1341: {
    topic: 'costs',
    title: 'The config asks for an operations snapshot that is not there',
    rule: 'Run `tactiql codegen` and commit the file it writes',
    explanation:
      'The config names the operations snapshot (`snapshot: true` or a path), and the file is missing: deleted, or never ' +
      'written. Without it the pull request\'s diff does not show what a change costs, and `tactiql diff` has nothing to ' +
      'compare the next change with. A config that does not name it keeps the snapshot only when the file exists.',
    recipes: [
      {
        id: 'run-codegen',
        when: 'The project keeps the snapshot',
        title: 'Write it and commit it',
        before: '$ git status\nnothing to commit',
        after: '$ tactiql codegen\nWrote tactiql.operations.graphql',
      },
      {
        id: 'turn-off',
        when: 'The project does not want the snapshot',
        title: 'Or turn it off (the config)',
        before: "snapshot: true,",
        after: "snapshot: false,",
      },
    ],
  },
  TACTIQL1342: {
    topic: 'later-parts',
    title: 'What a guard covers is fetched whatever it says (note)',
    rule: 'Decide the guard before the query starts, give the part its own query, or keep it and say so',
    explanation:
      'A query is sent before the component that starts it renders: a guard it can compute there (a prop, state declared ' +
      'before startQuery()) becomes @include, and what it covers is fetched only while it holds (the whole query is asked ' +
      'again when it changes). A guard it cannot compute is left out, and what it covers is fetched whatever it says: query ' +
      'data (a query cannot depend on its own answer), state declared after startQuery(), a call, a child component\'s own ' +
      'state, a value a parent passes for a child\'s prop that is any of these. The code works; this note says what it costs ' +
      'when the guard covers a component, a hook or function given the data, a list, or a field with arguments, for every ' +
      'item of a list it is in (a call that could move before startQuery() says how: const ok = isAdmin();). A guard on whether ' +
      'an object is there, a type check, a module constant and one around a single field are not noted, nor one that would ' +
      'save nothing decided first: around what it reads itself (items.length > 0 && items.map(...)), around the items of a list ' +
      'it tests only for size or presence, a fallback field of the object its left side reads (v.options.join() || v.name), ' +
      'and a field read with no guard too. Notes are made by ' +
      'tactiql check and a dev server, not in compiler.transform\'s diagnostics. Asked on ' +
      'the guard or a read under it, tactiql why says the same; print --fields names it on every field (ignoredGuard). ' +
      'For a component, the part can read its object again by its key, startQuery(todo) in it: a request of its own, sent ' +
      'only where it is shown (the note names the config line when the type needs one, refetch: { Board: \'board\' }; tactiql agents again). A ' +
      'component given only its object\'s key fields is not noted: it fetches nothing the guard would save.',
    recipes: [
      {
        id: 'compute-before',
        when: 'The guard is state, or a call, the component could know before the query starts',
        title: 'Declare it before startQuery(): the part becomes @include, and the query is asked again when it flips',
        before: 'const query = startQuery();\nconst [open, setOpen] = useState(false);\nconst todo = query.todo({ id });',
        after: 'const [open, setOpen] = useState(false);\nconst query = startQuery();\nconst todo = query.todo({ id });',
        setup:
          'declare function useState<S>(initial: S): [S, (value: S) => void];\n' +
          'function Details({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\n' +
          'export function Page({ id }: { id: string }) {\n  {{recipe}}\n  return todo && <div><button onClick={() => setOpen(!open)}>{todo.text}</button>{open && <Details todo={todo} />}</div>;\n}',
        reads: ['Comment.body'],
      },
      {
        id: 'write-if',
        when: 'The guard is a switch on a value the query could compute (a prop, state declared before startQuery())',
        title: 'Test it with if or ?: : the query keeps those as @include, not a switch case',
        before: "switch (mode) {\n    case 'full': return <Details todo={todo} />;\n    default: return null;\n  }",
        after: "return mode === 'full' ? <Details todo={todo} /> : null;",
        setup:
          'function Details({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\n' +
          "export function Page({ mode }: { mode: 'full' | 'short' }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n}",
        reads: ['Comment.body'],
      },
      {
        id: 'own-query',
        when: 'The guard is query data, or the part\'s own state: only some items show it',
        title: 'Have the part read its object again by its key, startQuery(todo): a request of its own, sent only where it is shown',
        before: 'return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;',
        after: 'const more = startQuery(todo);\n  return <ul>{more.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;',
        setup:
          'function Details({ todo }: { todo: Todo }) {\n  {{recipe}}\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 20 });\n  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}\n    {todo.done && <Details todo={todo} />}\n  </li>)}</ul>;\n}',
        reads: ['Comment.body', 'Todo.done'],
      },
      {
        id: 'query-by-id',
        when: 'The type cannot be asked again by its key (no node(id:), no field the config can name)',
        title: 'Give the part its own query by id: a second request, only where it is shown',
        before: '{todo.done && <Details todo={todo} />}',
        after: '{todo.done && <DetailsById id={todo.id} />}',
        setup:
          'function Details({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\n' +
          'function DetailsById({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  return todo && <Details todo={todo} />;\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 20 });\n  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}\n    {{recipe}}\n  </li>)}</ul>;\n}',
        reads: ['Comment.body', 'Todo.done'],
      },
      {
        id: 'fetch-anyway',
        when: 'Showing the part at once is worth fetching it for every item',
        title: 'Keep it, and say so where it is: a tactiql-ignore comment on the line before (or the config\'s diagnostics)',
        before: '{todo.done && <Details todo={todo} />}',
        after: '{/* tactiql-ignore TACTIQL1342: shown at once, fetched with the list */}\n    {todo.done && <Details todo={todo} />}',
        setup:
          'function Details({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 3 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 20 });\n  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}\n    {{recipe}}\n  </li>)}</ul>;\n}',
        reads: ['Comment.body', 'Todo.done'],
      },
    ],
  },
  TACTIQL1343: {
    title: 'A key typed so that it names many fields, or a list or an object, selects each of them',
    rule: 'Type the key as the fields it reads',
    explanation:
      'A computed key (`todo[key]`) typed as a union of field names selects every field it can name, wherever the read is ' +
      'followed: `keyof Todo` selects every field of Todo, a list or an object with its key fields and what is read from it, ' +
      'for every item. It compiles and works; this warning says what it costs when the key can name more than one field and ' +
      'one of them is a list or an object, or more ' +
      'than five fields (a union written by hand names the two or three a column or a sort reads: past five it is most ' +
      'often keyof the type). A key typed `string` is the names the calls of its function pass (or TACTIQL1013), and is not said.',
    recipes: [
      {
        id: 'narrow-key',
        title: 'Type the key as the fields it reads',
        before: 'function Cell({ comment, field }: { comment: Comment; field: keyof Comment }) {\n  return <td>{String(comment[field])}</td>;\n}',
        after: "function Cell({ comment, field }: { comment: Comment; field: 'body' | 'id' }) {\n  return <td>{String(comment[field])}</td>;\n}",
        setup: "{{recipe}}\nexport function Page({ field }: { field: Parameters<typeof Cell>[0]['field'] }) {\n  const todo = startQuery().todo({ id: '1' });\n" +
          "  return todo && <table><tbody>{todo.comments({ first: 3 }).map((comment) => <tr key={comment.id}><Cell comment={comment} field={field} /></tr>)}</tbody></table>;\n}",
        reads: ['Comment.body', 'Comment.id'],
      },
    ],
  },
  TACTIQL1344: {
    topic: 'later-parts',
    title: 'A read inside <Later> runs before the part arrives',
    rule: 'Read it in a component rendered inside <Later>, given the object',
    explanation:
      '<Later> is a QueryBoundary whose children\'s data may arrive after the rest of the response: what the components ' +
      'inside it read is one part of the response (@defer), and <Later> shows `pending` until that part is in. A read ' +
      'written inside <Later> in the parent\'s own code (a child, `{todo.comments().length}`, or a prop, ' +
      '`count={todo.comments().length}`) runs while the parent renders, before the part arrives: the field comes with the ' +
      'first part and nothing waits for it. Reads of key fields (`key={todo.id}`) and the way to what a component is given ' +
      '(`todo={todo.author}`, the list a `.map` inside it renders) are not said.',
    recipes: [
      {
        id: 'component-inside',
        title: 'Read it in a component inside <Later>: it is part of what comes later',
        before: '<Later pending={<p>Loading…</p>}>{todo.comments({ first: 20 }).length} comments</Later>',
        after: '<Later pending={<p>Loading…</p>}><CommentCount todo={todo} /></Later>',
        setup: 'function CommentCount({ todo }: { todo: Todo }) {\n  return <>{todo.comments({ first: 20 }).length} comments</>;\n}\nexport function Page({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  if (!todo) return null;\n  return <article><h1>{todo.text}</h1>\n    {{recipe}}\n  </article>;\n}',
        reads: ['Todo.comments', 'Todo.text'],
      },
    ],
  },
  TACTIQL1345: {
    topic: 'later-parts',
    title: '<Later> defers nothing',
    rule: 'Put the component that reads the slow fields inside <Later>, or use QueryBoundary',
    explanation:
      'A part of the response is what the components rendered inside one <Later> read of the data they are given (a ' +
      'fragment spread with @defer). A <Later> with no such component inside, or whose components read only what is read ' +
      'outside it as well (or only key fields, which the compiler selects with every object, or the key a startQuery(todo) ' +
      'inside asks by, which the first part brings under any keyFields setting), defers nothing: it renders with ' +
      'the rest of the response, a QueryBoundary. The code works; the warning says the part does not come later, and where its ' +
      'fields are read outside it. No @defer is written for a component whose fields all come with the first part, whichever ' +
      '<Later> it is in: a part of its own would cost a payload for nothing. A <Later> with another component that does read ' +
      'something only there defers that one, and says nothing.',
    recipes: [
      {
        id: 'component-inside',
        title: 'Put the component that reads the slow fields inside <Later>',
        before: '<Comments todo={todo} />\n    <Later pending={<p>Loading…</p>}><p>More</p></Later>',
        after: '<Later pending={<p>Loading…</p>}><Comments todo={todo} /></Later>',
        setup: 'function Comments({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\nexport function Page({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  if (!todo) return null;\n  return <article><h1>{todo.text}</h1>\n    {{recipe}}\n  </article>;\n}',
        reads: ['Comment.body', 'Todo.text'],
      },
    ],
  },
  TACTIQL1346: {
    topic: 'later-parts',
    title: "A mutation's or a subscription's result has no part that comes later",
    rule: 'Render it outside <Later>, or give the slow part a query of its own',
    explanation:
      'One response delivered in parts is built for queries: one a component starts (startQuery(), a definition), a ' +
      "feed's pages (startPages: each page's request has the part of every row) and api.live() data. A mutation's " +
      'result is awaited whole (await mutation.addTodo(...) resolves once, with all of it) and each event of a ' +
      'subscription comes whole, so nothing could show a part of either earlier: <Later> around a component given such ' +
      'a result is refused. So is a component given a value computed inside <Later> that <Later> cannot be handed (an ' +
      'item of a list found there). The error says what to write: the component outside <Later> (it comes with the ' +
      'result), or the slow part given a query of its own where it is shown (startQuery(todo) in it), a second request.',
    recipes: [
      {
        id: 'outside-later',
        title: 'Render it outside <Later>: it comes with the result',
        before: '<Later pending={<p>Loading…</p>}><Comments todo={latest} /></Later>',
        after: '<Comments todo={latest} />',
        setup: 'function Comments({ todo }: { todo: Todo }) {\n  return <ul>{todo.comments({ first: 20 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;\n}\nexport function Added() {\n  const latest = startSubscription().todoAdded({});\n  return latest ? {{recipe}} : null;\n}',
        reads: ['Comment.body'],
      },
    ],
  },
  TACTIQL1347: {
    topic: 'later-parts',
    title: 'The schema does not declare @defer',
    rule: "Say `later: 'defer'` in the config if the server answers @defer; else give the slow part its own query",
    explanation:
      '<Later> asks for its part with @defer, which the server must answer: the compiler reads that from the schema. An ' +
      'SDL without `directive @defer` is a server that may not (graphql-js 17 with experimentalExecuteIncrementally, ' +
      'GraphQL Yoga and Apollo Server do; many do not). A server that answers it while its SDL leaves the directive ' +
      "out is said in the config, `later: 'defer'`, and the directive counts as declared (the documents are validated " +
      'with it). Without it, the recipe for a slow part is a query of its own (tactiql agents later-parts).',
    recipes: [
      {
        id: 'config-later',
        title: "The server answers @defer: say so in the config",
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\nlater: 'defer',",
      },
    ],
  },
  TACTIQL1348: {
    topic: 'later-parts',
    title: 'startQuery(object) cannot ask this object again by its key',
    rule: 'Give the type a way to be asked by its key, or read the object where it is given',
    explanation:
      'startQuery(todo), given an object of the schema, reads it again in a request of its own, sent when the component ' +
      'mounts: the component that renders it selects only its key, and what is read from the result is asked by that ' +
      'key, with node(id:) when the type implements Node or the Query field the config names for the type (refetch: ' +
      "{ Board: 'board' }), the way later pages of startPages(board, ...) are; a union, by node(id:) with a fragment per " +
      'member, when every member implements Node. It cannot be compiled when the type has ' +
      'neither (the error names the config line), when a member of a union does not implement Node (the error names it), when the type has no key at all, when the call is in a callback of a ' +
      'list (a hook runs the same number of times on every render: render each item with a component of its own), or ' +
      'when the object is not known where the call is.',
    recipes: [
      {
        id: 'config-refetch',
        when: 'The type has a Query field that takes its key fields as arguments',
        title: 'Name the Query field that reads the type by its key in the config',
        before: "export default defineConfig({ schema: 'schema.graphql' });",
        after: "export default defineConfig({ schema: 'schema.graphql', refetch: { Board: 'board' } });",
      },
      {
        id: 'read-with-parent',
        when: 'The type has no key: nothing says which one to ask for',
        title: 'Read it from the object itself: it comes with the query that renders the component',
        before: 'const more = startQuery(stats);\n  return <p>{more.count}</p>;',
        after: 'return <p>{stats.count}</p>;',
      },
      {
        id: 'row-component',
        when: 'The call is in a callback of a list',
        title: 'Render each item with a component of its own, and read the item again in it',
        before: '{todos.map((todo) => {\n      const more = startQuery(todo);\n      return <li key={todo.id}>{more.text}</li>;\n    })}',
        after: '{todos.map((todo) => <Row key={todo.id} todo={todo} />)}',
        setup:
          'function Row({ todo }: { todo: Todo }) {\n  const more = startQuery(todo);\n  return <li>{more.text}</li>;\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 20 });\n  return <ul>\n    {{recipe}}\n  </ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'given-object',
        when: 'The object is computed where the call is, or comes from somewhere the compiler cannot follow',
        title: 'Pass the object the component is given: a prop typed with a schema type',
        before: 'const more = startQuery(pick(todos));',
        after: 'const more = startQuery(todo);',
      },
    ],
  },
  TACTIQL1349: {
    topic: 'again',
    title: 'startQuery(object) in every row of a list is a request per row (note)',
    rule: 'Show it on demand, read it with the list, or keep it and say so',
    explanation:
      'startQuery(todo) reads the todo again in a request of its own, sent when the component mounts: rendered in every ' +
      'row of a list without a guard, it is one request per row, each sent as the rows mount (a list a definition gives, ' +
      'api.fetch(definition) in a server component, too: the note is where its rows are rendered). The code works; this note ' +
      'says what it costs. Behind a guard (state, a prop, even query data: {todo.done && <Details todo={todo} />}) a row ' +
      'asks only when it shows the part, and the guard is what decides it. Reading todo itself instead of the result asks ' +
      'it with the list, in one request. Notes are made by tactiql check and a dev server; the operations snapshot and tactiql ' +
      'diff say it on the operation: "asked once per item of todos that renders Details". More: tactiql agents again.',
    recipes: [
      {
        id: 'on-demand',
        when: 'The part is shown for some rows, or when asked',
        title: 'Render it behind a guard: a row asks only when it shows the part',
        before: '<Details todo={todo} />',
        after: '{open && <Details todo={todo} />}',
      },
      {
        id: 'with-the-list',
        when: 'Every row shows it',
        title: 'Read todo itself in the component: it comes with the list, in one request',
        before: 'const more = startQuery(todo);\n  return <p>{more.author.name}</p>;',
        after: 'return <p>{todo.author.name}</p>;',
      },
      {
        id: 'fetch-anyway',
        when: 'A request per row is what you want (each row loads on its own)',
        title: "Keep it, and say so where it is: a tactiql-ignore comment on the line before (or the config's diagnostics)",
        before: '<Details todo={todo} />',
        after: '{/* tactiql-ignore TACTIQL1349: each row loads on its own */}\n<Details todo={todo} />',
      },
    ],
  },
  TACTIQL1350: {
    topic: 'mutations',
    title: "A member read off a mutation's promise, not off its result",
    rule: 'Await the call first: (await mutation.addTodo(...)).author',
    explanation:
      'A mutation\'s call returns a promise of its result: mutation.addTodo(...).author reads author of the promise, ' +
      'which is undefined, whatever the mutation selects (TypeScript says it too, TS2339). Nothing of it can be selected, ' +
      'so the compiler refuses it, naming the member, where it would otherwise compile to a mutation that selects nothing ' +
      'under it. The promise is followed where it goes in the module: a const holding it, a function returning it or ' +
      'called on the spot, either side of ?: or ??, Promise.all([...]), Promise.resolve(...), .finally(...), an element of ' +
      'an array it was put in; a field of the result read off what is typed as the promise (a ref, state) is refused too. ' +
      'What every promise has is no mistake: .then, .catch, .finally, toString, a symbol, also by a constant key ' +
      '([\'then\'], [key]). Promise is the library\'s only when it is the global, not a binding of the project\'s. ' +
      'A let set again later may hold the promise or something else: a warning says the compiler cannot tell which. ' +
      'Await the call and read the member of its result, or take it in .then: both select what is read of it, ' +
      'also by the caller of an action that returns it.',
    recipes: [
      {
        id: 'await-first',
        title: 'Await the call, then read the member of its result',
        before: 'const author = mutation.addTodo({ text }).author;',
        after: 'const author = (await mutation.addTodo({ text })).author;',
        setup: "export async function add(text: string) {\n  const mutation = startMutation();\n  {{recipe}}\n  return author?.name;\n}",
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1351: {
    title: 'Schema data is handed whole to a function that reads every field',
    rule: 'Name the fields it gets',
    explanation:
      'The compiler selects the fields code reads by name. JSON.stringify(), Response.json(), ' +
      'Object.keys(), Object.values(), Object.entries() and for...in read or list every field the object has at runtime, ' +
      'and "every field" is no selection: fields take arguments, and objects refer back to each other. Handed schema data, ' +
      'they get only what other code happens to read. So the compiler refuses it, whatever else reads the data: name the ' +
      'fields the function gets. structuredClone() and Object.assign() into an object made there are copies the compiler ' +
      'follows to where they are read; Object.assign() into any other object is refused too. console.log() prints what the ' +
      'query fetched and stays quiet.',
    recipes: [
      {
        id: 'name-the-fields',
        when: 'The data is serialized or copied whole',
        title: 'Name the fields it gets',
        before: "const todo = startQuery().todo({ id: '1' });\n  return todo && JSON.stringify(todo);",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && JSON.stringify({ id: todo.id, text: todo.text });",
        setup: 'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-fields-by-name',
        when: 'Its keys or entries are listed',
        title: 'Read the fields by name',
        before: "const todo = startQuery().todo({ id: '1' });\n  return todo && Object.entries(todo).map(([key, value]) => `${key}: ${value}`);",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && [`text: ${todo.text}`, `done: ${todo.done}`];",
        setup: 'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'check-before-picking',
        when: 'A pick of data that may be null is serialized',
        title: 'Check the data first, so the pick is typed by the fields it names',
        before: "const todo = startQuery().todo({ id: '1' });\n  return JSON.stringify(pick(todo, ['done']));",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && JSON.stringify(pick(todo, ['done']));",
        setup: 'declare function pick<T extends object, K extends keyof T>(object: T, keys: K[]): Pick<T, K>;\n' +
          'declare function pick<T>(object: T | null | undefined, keys: string[]): Partial<T>;\nexport function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.done'],
      },
    ],
  },
  TACTIQL1352: {
    title: 'Schema data is handed to a library typed to read any field',
    rule: 'Hand it the fields it needs as a plain object',
    explanation:
      'The compiler selects the fields code reads, and follows data handed to a library by the library\'s types: a parameter ' +
      'typed with the fields gets those, one typed by a type parameter gets what the same call names in terms of it (a ' +
      'callback, a field name such as sortBy(todos, \'text\') or accessorKey: \'text\'). A parameter typed any, unknown, ' +
      'object, {}, an index signature or a list of those says nothing about which fields the library reads, so none would ' +
      'be fetched for it and a field it reads would be missing at run time. The same holds for data a function handed to it ' +
      'returns where its type lets it read anything (react-virtualized\'s rowGetter). Hand it a plain object of the fields it needs. ' +
      'Built-ins that only compare or keep the reference (Object.is, Array.isArray, Object.freeze, String), console.log() ' +
      'and the dependency lists of React\'s and Preact\'s hooks stay quiet.',
    recipes: [
      {
        id: 'map-to-fields',
        when: 'A list is handed to a library typed any[]',
        title: 'Map the list to plain objects of the fields it needs',
        before: 'const todos = startQuery().todos({ limit: 10 });\n  return plot(todos);',
        after: 'const todos = startQuery().todos({ limit: 10 });\n  return plot(todos.map((todo) => ({ text: todo.text, done: todo.done })));',
        setup: 'declare function plot(rows: any[]): number;\nexport function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'hand-the-fields',
        when: 'One object is handed to a library typed unknown or object',
        title: 'Hand it an object of the fields it needs',
        before: "const todo = startQuery().todo({ id: '1' });\n  return todo && track(todo);",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && track({ id: todo.id, text: todo.text });",
        setup: 'declare function track(event: unknown): number;\nexport function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'copy-the-fields',
        when: 'A library makes a copy of the data typed so that no field of it is tied to the data (a computed type the checker reduces to an index signature)',
        title: 'Hand it an object of the fields that are read of the copy',
        before: "const todo = startQuery().todo({ id: '1' });\n  return todo && merge(todo, { seen: true }).text;",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && merge({ text: todo.text }, { seen: true }).text;",
        setup: 'declare function merge<T extends object, S extends object>(target: T, source: S): Record<string, T[keyof T] | S[keyof S]>;\n' +
          'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'write-the-object',
        when: "A library puts one piece of data into a copy of another under a name it is given (ramda's assoc('author', viewer, todo), remeda's addProp)",
        title: 'Write the object in place of the call',
        before: "const { viewer } = startQuery();\n  const todo = startQuery().todo({ id: '1' });\n  return todo && viewer && assoc('author', viewer, todo).text;",
        after: "const { viewer } = startQuery();\n  const todo = startQuery().todo({ id: '1' });\n  return todo && viewer && { ...todo, author: viewer }.text;",
        setup: 'declare function assoc<K extends PropertyKey, V, T>(prop: K, value: V, data: T): Omit<T, K> & Record<K, V>;\n' +
          'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'call-on-the-data',
        when: "Data is handed to a library's wrapper of it (lodash's _(todo), chain(todo)) whose methods the compiler does not all follow: a path it names, a method on what another one gave back, a wrapper kept in a name",
        title: 'Call the function on the data itself',
        before: "const todo = startQuery().todo({ id: '1' });\n  return todo && _.chain(todo).get('author.name').value();",
        after: "const todo = startQuery().todo({ id: '1' });\n  return todo && _.get(todo, 'author.name');",
        setup: "import _ from 'lodash';\nexport function handler() {\n  {{recipe}}\n}",
        reads: ['User.name'],
      },
      {
        id: 'rows-for-the-children',
        when: "A library's element and its children read its rows where the compiler cannot see: a child's function the library calls with a row (recharts' <Bar dataKey={(row) => ...}>), a key known only when the program runs, a spread, a component of the project among them",
        title: 'Hand the element plain rows of the fields it and its children read',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Chart data={todos}><Series dataKey={(todo) => todo.text} /></Chart>;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Chart data={todos.map((todo) => ({ text: todo.text }))}><Series dataKey={(todo) => todo.text} /></Chart>;",
        setup: 'type Key<T> = keyof T | ((row: T) => unknown);\n' +
          'declare const Chart: <T = any>(props: { data?: readonly T[]; children?: unknown }) => JSX.Element;\n' +
          'declare const Series: <T = any>(props: { dataKey?: Key<T> }) => JSX.Element;\nexport function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'type-the-row',
        when: "A library given the data, or a child of its element, takes a function that it calls with a row and types any, its parameter left untyped (PrimeReact's <Column body={(row) => ...}>, a table's columns: { render(row: any) })",
        title: "Type the function's parameter as a row: what it reads is selected",
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Table value={todos}><Column field=\"text\" /><Column body={(todo) => String(todo.done)} /></Table>;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Table value={todos}><Column field=\"text\" /><Column body={(todo: Todo) => String(todo.done)} /></Table>;",
        setup: 'declare const Table: <T>(props: { value?: readonly T[]; children?: unknown }) => JSX.Element;\n' +
          'declare const Column: (props: { field?: string; body?: (row: any) => unknown }) => JSX.Element;\nexport function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'plain-rows-for-the-library',
        when: 'A component of a package is given the data whole and nothing beside it names a field where the compiler can see it (`field: name`)',
        title: 'Hand it plain rows of the fields it shows',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos} columns={[{ field: name }]} />;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos.map((todo) => ({ id: todo.id, text: todo.text }))} columns={[{ field: name }]} />;",
        setup: 'declare const Grid: <T>(props: { rows: readonly T[]; columns: readonly { field: string; render?: (row: T) => unknown }[] }) => JSX.Element;\n' +
          'export function Page({ name }: { name: string }) {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'return-the-fields',
        when: "A function handed to a library returns the data where its type lets the library read anything (react-virtualized's rowGetter)",
        title: 'Return the fields it needs as a plain object',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Table rowCount={todos.length} rowGetter={({ index }) => todos[index]} />;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Table rowCount={todos.length} rowGetter={({ index }) => ({ text: todos[index]?.text })} />;",
        setup: 'declare const Table: (props: { rowCount: number; rowGetter: (info: { index: number }) => any }) => JSX.Element;\n' +
          'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'plain-rows-that-name-the-fields',
        when: "A package reads the rows by field names in a list of strings in its options (minisearch's `fields: string[]`), and a name there is not known until the program runs or names no field",
        title: 'Hand it plain rows that name the fields',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{new Index(todos, { fields: names }).search('a').length}</p>;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{new Index(todos.map((todo) => ({ id: todo.id, text: todo.text })), { fields: names }).search('a').length}</p>;",
        setup: 'declare class Index<T> { constructor(documents: readonly T[], options: { fields: string[]; extractField?: (document: T, field: string) => unknown }); search(query: string): { id: unknown }[] }\n' +
          'export function Page({ names }: { names: string[] }) {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'label-where-rendered',
        when: "A member typed plain string beside the rows (a column's `headerName`) holds a label known only when the program runs, and the library's type has a member that takes what React renders",
        title: 'Give the label where the library takes what React renders',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos} columns={[{ field: 'text', headerName: t('title') }]} />;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos} columns={[{ field: 'text', renderHeader: () => t('title') }]} />;",
        setup: 'interface Column<T> { field: string; headerName?: string; renderHeader?: () => JSX.Element | string; renderCell?: (row: T) => unknown }\n' +
          'declare const Grid: <T>(props: { rows: readonly T[]; columns: readonly Column<T>[] }) => JSX.Element;\n' +
          'declare function t(key: string): string;\n' +
          'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'functions-in-sight',
        when: "A value the compiler cannot open (a call's result, a prop) may hold functions a library calls with the data (antd's column `render`)",
        title: 'Write the functions where the compiler can follow them',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos} columns={makeColumns()} />;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <Grid rows={todos} columns={[{ render: (todo) => todo.text }]} />;",
        setup: 'interface Column<T> { title?: string; render?: (row: T) => unknown }\n' +
          'declare const Grid: <T>(props: { rows: readonly T[]; columns: readonly Column<T>[] }) => JSX.Element;\n' +
          'declare function makeColumns<T>(): Column<T>[];\nexport function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-the-path-here',
        when: "A package is given a path (lodash's flatMap(rows, 'todo.text')) into data the code put inside objects or lists it made, in a way the compiler does not follow (flatMap, lists of objects nested three deep, a key known only when the program runs)",
        title: 'Read the path in a function written in place of the string',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return flatMap(Object.fromEntries(todos.map((todo) => [todo.id, { todo }])), 'todo.text');",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return flatMap(Object.fromEntries(todos.map((todo) => [todo.id, { todo }])), (item) => item.todo.text);",
        setup: "import { flatMap } from 'lodash';\nexport function handler() {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'const-set-once',
        when: "A package is given a path (lodash's get(state, 'data.list.0.text')) into objects the code made, held in a let the code sets again",
        title: 'Set it once, in a const',
        before: "const todos = startQuery().todos({ limit: 10 });\n  let state = { data: { list: todos } };\n  if (todos.length > 5) state = { data: { list: todos.slice(5) } };\n  return get(state, 'data.list.0.text');",
        after: "const todos = startQuery().todos({ limit: 10 });\n  const state = todos.length > 5 ? { data: { list: todos.slice(5) } } : { data: { list: todos } };\n  return get(state, 'data.list.0.text');",
        setup: "import { get } from 'lodash';\nexport function handler() {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1353: {
    title: 'The generated schema module, or the runtime it imports its types from, does not resolve',
    rule: 'Install @tactiql/runtime, or import the entries from the generated module',
    explanation:
      'The compiler knows startQuery(), startPages() and the other entries by their declarations in the generated schema ' +
      'module (src/graphql.ts by default), and follows what they return by the types that module imports from @tactiql/runtime. ' +
      'An import of an entry from a module that does not resolve is not the generated entry, so no query is compiled from the ' +
      'module; a generated module whose type imports from @tactiql/runtime do not resolve (the package is not installed where ' +
      'it can be found) types what the entries return as any, so reads of it, the items of a feed\'s pages say, are not ' +
      'followed and their fields would be missing at run time. Either way the type checker\'s error names a module and says ' +
      'nothing of fields. (A runtime that resolves without the exports the generated module imports stops the compiler when it starts.)',
    recipes: [
      {
        id: 'install-runtime',
        when: 'The generated module\'s imports of @tactiql/runtime do not resolve',
        title: 'Install @tactiql/runtime in the package of the generated module (the version of @tactiql/cli)',
        before: 'pnpm add -D @tactiql/cli',
        after: 'pnpm add -D @tactiql/cli\npnpm add @tactiql/runtime',
      },
      {
        id: 'import-generated',
        when: 'An entry is imported from a module that does not resolve',
        title: 'Import it from the generated schema module (or map the alias in tsconfig.json)',
        before: "import { startQuery } from '@/graphql';",
        after: "import { startQuery } from './graphql';",
      },
    ],
  },
  TACTIQL1370: {
    title: 'A value written whole in an optimistic value lacks a field the queries read, or is one value for a field read with several sets of arguments',
    topic: 'mutations',
    rule: 'Write every field the queries read in it, and a function of the arguments where they differ',
    explanation:
      'A list of objects without key fields under an object with them (`reactionGroups`), and a field with arguments ' +
      '(`reactors(first: 0)`), are written whole in an optimistic value: each query that shows the object shows the value in ' +
      'place of its own, built to what that query reads there. So the value has every field any query of the project reads ' +
      'below it, on each type the object can be (a type no query reads the field on needs nothing), or the queries that read ' +
      'the missing one cannot show it; query data in it (`g`, an item of the list on screen) has to select those fields too, which it does where it is written ' +
      'into the value\'s type (that selects every field the type names), not once it went through `any`. ' +
      'A field with arguments written as one value (`reactors: { totalCount: n }`) is that value under every set of ' +
      'arguments, which is right while the project reads it with one set; where it reads it with more (`first: 0` here, ' +
      '`first: $n` there), write a function of the arguments, `reactors: (args) => ({ totalCount: n })`, which the runtime ' +
      'calls for each set a query reads (`() => ...` says the value is the same for all). Adding a read of the field with ' +
      'other arguments anywhere in the project makes this diagnostic ask for the function, naming that read.',
    recipes: [
      {
        id: 'fill',
        when: 'An object of the value lacks a field a query reads there',
        title: 'Write the field in each object of the value',
        before: "void todo.steps.map((step) => step.text)\nmutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: [{}] } })",
        after: "void todo.steps.map((step) => step.text)\nmutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: [{ text }] } })",
      },
      {
        id: 'data',
        when: 'Query data in the value, gone through any, does not select a field a query reads there',
        title: 'Write the item as an object literal with what the queries read',
        before: "void todo.steps.map((step) => step.text)\nmutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: (item.steps as any).toReversed() } })",
        after: "void todo.steps.map((step) => step.text)\nmutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: item.steps.map((step) => ({ text: step.text })).toReversed() } })",
      },
      {
        id: 'function',
        when: 'A field with arguments is written as one value, and the project reads it with several sets of arguments',
        title: 'Write a function of the arguments: (args) => value, called for each set a query reads',
        before: "void [todo.size({ unit: 'kb' }), todo.size({ unit: 'mb' })]\nmutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, size: text.length } })",
        after: "void [todo.size({ unit: 'kb' }), todo.size({ unit: 'mb' })]\nmutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, size: (args) => (args.unit === 'mb' ? 0 : text.length) } })",
      },
    ],
  },
  TACTIQL1371: {
    title: 'With refetch: false, a value written whole stays where a query reads it with a variable argument (warning)',
    topic: 'mutations',
    rule: 'Leave refetch: false out, or accept that those queries keep the value until their next answer',
    explanation:
      'The mutation selects a value written whole (a list of objects without key fields, a field with arguments) as the ' +
      'queries of the project read it, so its result carries what they show, and each shows the server\'s value when it ' +
      'returns. A read with a variable argument (`reactors(first: $n)`) cannot be repeated in the mutation: the query that ' +
      'has it is asked again once the mutation succeeds. With refetch: false nothing is asked, so that query keeps showing ' +
      'the written value until its next answer; this warning names the read.',
    recipes: [
      {
        id: 'leave-refetch',
        when: 'The query should show the server\'s value once the mutation succeeds',
        title: 'Leave refetch: false out: the query is asked once, after the mutation',
        before: "void todo.size({ unit: text })\nmutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, size: () => text.length }, refetch: false })",
        after: "void todo.size({ unit: text })\nmutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, size: () => text.length } })",
      },
    ],
  },
  TACTIQL1372: {
    title: 'The code reads a field, or sends an argument, that the schema marks @deprecated (warning)',
    rule: 'Read what the deprecation reason names instead, or keep it with tactiql-ignore while the field is served',
    explanation:
      'The server still answers a deprecated field, so the read works today, but the schema\'s owner has said the field ' +
      'is going away: each read of it is a place to change before it does. The warning is at each read written in the ' +
      'code (`todo.title`, a destructured `{ title }`, an argument `avatar({ px: 24 })`), with the schema\'s reason, on ' +
      'each type that deprecates the field (an interface\'s field can be deprecated on some of the types that implement ' +
      'it). A field the compiler selects without a read in the code (a key field, a field kept for the cache or written ' +
      'by an optimistic value) is not warned of: the operations snapshot shows it. The generated types carry each ' +
      'deprecation as JSDoc `@deprecated`, a field\'s and an argument\'s, so the editor strikes the read or the argument ' +
      'through as it is written. `tactiql why Type.field` lists every ' +
      'read of the field in the project. `diagnostics: { TACTIQL1372: \'error\' }` in the config makes it an error, in ' +
      'the editor, the dev server, the build and `tactiql check`; `\'off\'` leaves it out.',
    recipes: [
      {
        id: 'read-replacement',
        when: 'A read of a deprecated field',
        title: 'Read the field the deprecation reason names',
        before: 'return <span>{todo.title}</span>;',
        after: 'return <span>{todo.text}</span>;',
      },
      {
        id: 'send-replacement',
        when: 'A deprecated argument sent with a field',
        title: 'Send the argument the deprecation reason names',
        before: 'return <img src={todo.avatar({ px: 24 })} />;',
        after: 'return <img src={todo.avatar({ size: 24 })} />;',
      },
    ],
  },
  TACTIQL1373: {
    title: "A query's stableUnder is not written where the compiler can read it, or names a field its list's items do not have (or do not show: warning)",
    topic: 'mutations',
    rule: 'Write stableUnder as an array of strings in the call, naming fields of the list\'s items',
    explanation:
      'With urql\'s document cache, a query with a list of a type is asked again after every mutation that returns an object of ' +
      'that type: an item can have entered, left or moved in the list. `stableUnder`, where the query is written ' +
      "(`startQuery({ stableUnder: ['done'] })`, `defineQuery((query, arg) => ..., { stableUnder: ['done'] })`), says which fields " +
      'of its items the list\'s filter and order do not depend on: a mutation that changes only those of items the list holds ' +
      'patches it and asks nothing. The compiler reads the array in the call and carries it to every reader of the query, so a ' +
      'value it cannot read there (a variable, a spread, options passed whole) would be lost: it is an error, not a list asked as ' +
      'any list without saying so. A field the list\'s items do not have is an error too, since a misspelt name would say nothing ' +
      'and leave the field meant out; and so is stableUnder on a query without a list it can leave alone (a list of objects ' +
      'with key fields at the root, one with arguments, or one under an object without key fields). A field the list does not select is a warning: right where the list does not depend on it, a typo otherwise. In ' +
      'development, the list\'s next answer after a mutation stableUnder left it alone for checks the declaration, and names the ' +
      'field when the list then has other items or another order.',
    recipes: [
      {
        id: 'literal',
        when: 'stableUnder is a variable, a spread or in options passed whole',
        title: 'Write the array of field names in the call',
        before: "const fields = ['done'];\nconst query = startQuery({ stableUnder: fields });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        after: "const query = startQuery({ stableUnder: ['done'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        setup: RECIPE,
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'field-of-type',
        when: 'A name is not a field of the list\'s items',
        title: 'Name a field of the list\'s items',
        before: "const query = startQuery({ stableUnder: ['dnoe'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        after: "const query = startQuery({ stableUnder: ['done'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        setup: RECIPE,
        reads: ['Todo.done'],
      },
      {
        id: 'leave-out',
        when: 'The query has no list it can leave alone',
        title: 'Leave stableUnder out: there is no list for it to leave alone',
        before: "const query = startQuery({ stableUnder: ['done'] });\nconst todo = query.todo({ id: '1' });\nreturn <p>{todo?.text}</p>;",
        after: "const query = startQuery();\nconst todo = query.todo({ id: '1' });\nreturn <p>{todo?.text}</p>;",
        setup: RECIPE,
        reads: ['Todo.text'],
      },
      {
        id: 'selected-field',
        when: 'A field the list does not select (warning)',
        title: 'Check the name: a field the list does not show is right only where its filter and order do not depend on it',
        before: "const query = startQuery({ stableUnder: ['done'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;",
        after: "const query = startQuery({ stableUnder: ['text'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;",
        setup: RECIPE,
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1374: {
    title: 'A mutation that returns no object is called without saying what it changes (warning)',
    topic: 'mutations',
    rule: 'Say what a mutation that returns a scalar changes: remove, optimistic, patch or refetch',
    explanation:
      'A mutation that returns an object updates that object wherever it is shown, and the lists that may hold it are asked again. ' +
      'One that returns a scalar (`deleteTodo: Boolean!`) says nothing of what it changed, so when it succeeds nothing on screen ' +
      'changes and nothing is asked again: a deleted row stays. Say it in the options of the call: `remove` takes the object out of ' +
      'every list, `optimistic` or `patch` write the fields it changes, `refetch` names the types to ask again. `refetch: false` says ' +
      'that it changes nothing the app shows (a mail sent, a visit counted). Nothing is said where the function that calls it also ' +
      'calls a `refetch`, `refresh` or `invalidate` of its own, or on a client used outside components (`connect(client)`).',
    recipes: [
      {
        id: 'removes',
        when: 'The mutation deletes an object',
        title: 'Take it out of the lists with remove',
        before: 'mutation.deleteTodo({ id: todo.id })',
        after: 'mutation.deleteTodo({ id: todo.id }, { remove: todo })',
        setup: SCALAR_CALL,
        reads: ['Todo.text'],
      },
      {
        id: 'refetch-types',
        when: 'The mutation changes objects the code does not name',
        title: 'Name the types to ask again',
        before: 'mutation.clearCompleted()',
        after: "mutation.clearCompleted({ refetch: ['Todo'] })",
        setup: SCALAR_CALL,
        reads: ['Todo.text'],
      },
      {
        id: 'changes-nothing',
        when: 'The mutation changes nothing the app shows',
        title: 'Say so with refetch: false',
        before: 'mutation.deleteTodo({ id: todo.id })',
        after: 'mutation.deleteTodo({ id: todo.id }, { refetch: false })',
        setup: SCALAR_CALL,
        reads: ['Todo.text'],
      },
    ],
  },
} as const satisfies Record<string, CodeInfo>;
