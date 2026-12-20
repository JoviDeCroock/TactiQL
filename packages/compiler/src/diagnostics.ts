import { readSourceText, sourceText } from './source-text.ts';
import type { Topic } from './topics.ts';

/**
 * `error`: the code does not do what it reads as; the build fails. `warning`: it works, and
 * does something it likely does not mean to. `note`: it works as written, at a cost a reader
 * does not see (a guard the query cannot keep, say); a build or `check` with notes passes.
 */
export type Severity = 'error' | 'warning' | 'note';

/** A second place a diagnostic points at, such as the first of two conflicting spreads. */
export interface RelatedLocation {
  file: string;
  start: number;
  end: number;
  line: number;
  column: number;
  message: string;
}

export interface TextEdit {
  file: string;
  /** UTF-16 offsets into the file's text; an insertion has `start === end`. */
  start: number;
  end: number;
  text: string;
}

/** A machine-applicable fix: apply every edit and the diagnostic goes away. */
export interface Fix {
  description: string;
  edits: TextEdit[];
  /**
   * A guess, not what the code means (TACTIQL1019's nearest field: `total` for `totals` changes what a chart shows): a
   * person or an agent chooses it. Nothing applies it unasked; `tactiql check --fix` lists it and leaves it.
   */
  suggested?: boolean | undefined;
}

export interface Diagnostic {
  severity: Severity;
  code: string;
  message: string;
  file: string;
  /** UTF-16 offsets into the file's text. */
  start: number;
  end: number;
  line: number;
  column: number;
  /** Short name of the code, from the registry. */
  title?: string | undefined;
  /** How to fix it: the call site's own advice, or the chosen recipe. */
  help?: string | undefined;
  /**
   * The id of the registry's recipe for this cause (`tactiql explain <code>` lists them all):
   * the place that reports a code with several causes names the one that fixes it.
   */
  recipe?: string | undefined;
  /**
   * The recipe's before and after written for this site (and a line after them): the help shows
   * them in place of the registry's, and `--json` gives them as the recipe's, so both show one example.
   */
  example?: { before: string; after: string; note?: string | undefined } | undefined;
  related?: RelatedLocation[] | undefined;
  /** Only where the fix is unambiguous. */
  fix?: Fix | undefined;
}

export const codes = {
  untraceable: 'TACTIQL1001',
  argsNotCalled: 'TACTIQL1002',
  argsNotLiteral: 'TACTIQL1003',
  notHoistable: 'TACTIQL1004',
  dynamicInFragment: 'TACTIQL1005',
  slotNotTraceable: 'TACTIQL1007',
  typeCondition: 'TACTIQL1008',
  notKnownWhenSent: 'TACTIQL1009',
  executorNotCalled: 'TACTIQL1010',
  missingArgument: 'TACTIQL1011',
  unknownArgument: 'TACTIQL1012',
  computedKey: 'TACTIQL1013',
  responseKeyCollision: 'TACTIQL1014',
  guardNotHoistable: 'TACTIQL1015',
  structuralArguments: 'TACTIQL1016',
  structuralDepth: 'TACTIQL1017',
  callbackData: 'TACTIQL1018',
  misspeltField: 'TACTIQL1019',
  tooManyPassedThrough: 'TACTIQL1040',
  callbackUnbound: 'TACTIQL1055',
  callbackReturn: 'TACTIQL1056',
  pagesCallbacks: 'TACTIQL1060',
  startInPages: 'TACTIQL1061',
  queryRootEscapes: 'TACTIQL1062',
  pagesShape: 'TACTIQL1063',
  pageReadsNothing: 'TACTIQL1064',
  pageParameterData: 'TACTIQL1065',
  refetchTarget: 'TACTIQL1066',
  optimisticLiteral: 'TACTIQL1070',
  optimisticKey: 'TACTIQL1071',
  optimisticTypename: 'TACTIQL1072',
  optimisticArguments: 'TACTIQL1073',
  optimisticList: 'TACTIQL1074',
  optimisticTarget: 'TACTIQL1075',
  impossibleType: 'TACTIQL1085',
  definitionPlacement: 'TACTIQL1090',
  definitionShape: 'TACTIQL1091',
  definitionReads: 'TACTIQL1092',
  startInDefinition: 'TACTIQL1093',
  duplicateDefinition: 'TACTIQL1094',
  notADefinition: 'TACTIQL1095',
  serializedData: 'TACTIQL1096',
  adhocCallback: 'TACTIQL1097',
  watchListener: 'TACTIQL1098',
  streamUse: 'TACTIQL1099',
  errorsWithoutPartial: 'TACTIQL1100',
  rootGuardNotDecided: 'TACTIQL1101',
  queryOutsideComponent: 'TACTIQL1102',
  fixtureNeedsMock: 'TACTIQL1110',
  apiMethodNotCalled: 'TACTIQL1120',
  optimisticPatch: 'TACTIQL1125',
  removeTarget: 'TACTIQL1126',
  insertTarget: 'TACTIQL1127',
  insertArguments: 'TACTIQL1128',
  insertValue: 'TACTIQL1129',
  insertFeedUnchecked: 'TACTIQL1276',
  pagesBothWays: 'TACTIQL1295',
  insertAt: 'TACTIQL1296',
  insertAskedAnyway: 'TACTIQL1360',
  eventRead: 'TACTIQL1361',
  eventObject: 'TACTIQL1362',
  insertCounted: 'TACTIQL1363',
  eventCounted: 'TACTIQL1364',
  ambientNotExported: 'TACTIQL1135',
  ambientContext: 'TACTIQL1136',
  ambientProvider: 'TACTIQL1137',
  ambientContextOutsideRender: 'TACTIQL1138',
  contextData: 'TACTIQL1139',
  livePlacement: 'TACTIQL1145',
  liveArgument: 'TACTIQL1146',
  liveOption: 'TACTIQL1147',
  liveHandoff: 'TACTIQL1148',
  liveOwnResult: 'TACTIQL1149',
  feedDefinitionUse: 'TACTIQL1150',
  hookInServerComponent: 'TACTIQL1185',
  connectPerProcess: 'TACTIQL1186',
  visitorWithoutVisitor: 'TACTIQL1270',
  privateCacheNotPrefetched: 'TACTIQL1271',
  helperOnScalar: 'TACTIQL1161',
  typedAny: 'TACTIQL1160',
  nestedNoRefetchPath: 'TACTIQL1165',
  refetchFromType: 'TACTIQL1166',
  nestedCapture: 'TACTIQL1167',
  pageDefault: 'TACTIQL1168',
  pagesSource: 'TACTIQL1169',
  pagesForeignData: 'TACTIQL1170',
  refetchConfig: 'TACTIQL1171',
  nothingRead: 'TACTIQL1175',
  castBack: 'TACTIQL1215',
  pagesSourceNullable: 'TACTIQL1235',
  connectSignalValue: 'TACTIQL1245',
  graphcacheVersion: 'TACTIQL1250',
  importCasing: 'TACTIQL1260',
  stripWithGraphcache: 'TACTIQL1261',
  fileTwoNames: 'TACTIQL1262',
  importLeavesLink: 'TACTIQL1263',
  outsideProgram: 'TACTIQL1265',
  testReadsMore: 'TACTIQL1320',
  snapshotStale: 'TACTIQL1340',
  snapshotMissing: 'TACTIQL1341',
  guardDropped: 'TACTIQL1342',
  wideKey: 'TACTIQL1343',
  laterRead: 'TACTIQL1344',
  laterDefersNothing: 'TACTIQL1345',
  laterNotBuilt: 'TACTIQL1346',
  laterNoDefer: 'TACTIQL1347',
  keyedNotHere: 'TACTIQL1348',
  keyedPerItem: 'TACTIQL1349',
  mutationPromiseMember: 'TACTIQL1350',
  wholeRead: 'TACTIQL1351',
  libraryAny: 'TACTIQL1352',
  unresolvedRuntime: 'TACTIQL1353',
  optimisticValue: 'TACTIQL1370',
  optimisticValueKept: 'TACTIQL1371',
  deprecatedRead: 'TACTIQL1372',
  stableUnderUnread: 'TACTIQL1373',
  duplicateName: 'TACTIQL2001',
  fragmentCycle: 'TACTIQL2002',
  invalidDocument: 'TACTIQL2003',
  missingFragment: 'TACTIQL2004',
  argumentConflict: 'TACTIQL2005',
  untypeableSchema: 'TACTIQL2006',
  incompleteImplementation: 'TACTIQL2007',
  unparsable: 'TACTIQL2008',
  checkerFailed: 'TACTIQL2009',
  executorKey: 'TACTIQL1030',
  reducerNotTraceable: 'TACTIQL1031',
  executorSpread: 'TACTIQL1032',
  overlappingRewrite: 'TACTIQL1033',
} as const;

export interface Recipe {
  /** Stable within its code: what a diagnostic's `recipe` names, so tools can tell causes apart. */
  readonly id: string;
  /** The situation it is for, in one line; `tactiql explain` lists it. Needed where a code has several recipes. */
  readonly when?: string;
  /** What the change does, in a few words. */
  readonly title: string;
  readonly before: string;
  readonly after: string;
  /**
   * For the test that compiles every recipe (recipes.test.ts): the module around
   * `before` and `after`, which stand where it says `{{recipe}}`. The test adds the
   * imports of the generated module. Without it, the program is the module.
   */
  readonly setup?: string;
  /** For that test: `Type.field`s the documents of `after` select, so it still does what `before` meant. */
  readonly reads?: readonly string[];
  /** The topic of the agents' guide about this cause, when it is not its code's. */
  readonly topic?: Topic;
}

export interface CodeInfo {
  readonly title: string;
  /** What to do whatever the cause, in a few words: the agent guide's table row. */
  readonly rule: string;
  /** Why tactiql needs this, in one paragraph. */
  readonly explanation: string;
  readonly recipes: readonly Recipe[];
  /** The topic of the agents' guide (`tactiql agents <topic>`) its causes belong to. */
  readonly topic?: Topic;
}

/**
 * Setups for recipes (see `Recipe.setup`): a page that starts a query and renders the
 * component a recipe is about, so the test sees what the component's fragment selects.
 */
const page = (component: string, prop: string, read: string) =>
  `\nexport function Page() {\n  const ${prop} = startQuery().${read};\n  return ${prop} && <${component} ${prop}={${prop}} />;\n}`;
/** `Item({ todo })`, rendered with a todo of a query. */
const onTodo = (body: string) => `function Item({ todo }: { todo: Todo }) {\n  ${body}\n}` + page('Item', 'todo', "todo({ id: '1' })");
/** `Avatar({ user })`, rendered with the viewer. */
const onUser = (body: string) => `function Avatar({ user }: { user: User }) {\n  ${body}\n}` + page('Avatar', 'user', 'viewer');
/** A component that starts a query: `{{recipe}}` is its body. */
/** `Avatar({ user, size })`, which reads `user.avatar({ size })`: `size` is a fragment argument. */
const AVATAR = "function Avatar({ user, size }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size: size! }) ?? ''} />;\n}\n";
/** `Row({ todo, onSelect })`, which calls `onSelect` with its todo. */
const ROW = 'function Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <li onClick={() => onSelect(todo)}>{todo.text}</li>;\n}\n';
/** A component that renders `{{recipe}}` with a todo of a query; `todo &&` is written by the recipe. */
const withTodo = (setup = '') => `${setup}export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}`;
/** `Row0` to `Row8`, each passing `onSelect` on to the next (`Row4`: the recipe), and `Row9`, which calls it. */
const hops = Array.from({ length: 9 }, (_, i) => i === 4 ? '{{recipe}}\n' :
  `function Row${i}({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row${i + 1} todo={todo} onSelect={onSelect} />;\n}\n`).join('') +
  ROW.replace('function Row(', 'function Row9(');
/** `Feed({ user })`, whose body is `{{recipe}}`, rendered with the viewer: a list read with its parent. */
const FEED = 'export function Feed({ user }: { user: User }) {\n  {{recipe}}\n  return <p>{feed.pages.length}</p>;\n}\n' +
  'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} />;\n}';
/** The next page parameter of a connection page: its end cursor, while there is one. */
const NEXT = '(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null)';
/** A component that renders `{{recipe}}` with the viewer. */
const withViewer = (setup = '') => `${AVATAR}${setup}export function Page() {\n  const user = startQuery().viewer;\n  return user && {{recipe}};\n}`;

/**
 * What every code means and how to fix it, a recipe per cause. Kept apart from `codes`
 * so that call sites only ever pass a code (and, for a code with several causes, the id
 * of the recipe for theirs); a code without an entry still works, with just its message.
 * The agent guide and `tactiql explain` are generated from this.
 */
const entries = {
  TACTIQL1001: {
    title: 'Read cannot be traced to a query',
    rule: 'Read data from startQuery() or a parameter, through code the compiler follows',
    explanation:
      'Every field you read must be added to some query, so the compiler follows each value back to where it came from: ' +
      'a startQuery() call, a mutation or subscription result, or a parameter of the function the read is in (which makes ' +
      'that parameter a fragment its callers spread). A value from anywhere else, such as a function the compiler cannot ' +
      'see into, a module-level variable or a cast, would be read without being fetched and be undefined at runtime.',
    recipes: [
      {
        id: 'pass-as-parameter',
        when: 'The data comes from code the compiler does not see into, or from anywhere but a query or a parameter',
        title: 'Receive the data as a parameter instead of loading it some other way',
        before: 'function Title() {\n  const todo = loadTodo();\n  return <h1>{todo.text}</h1>;\n}',
        after: 'function Title({ todo }: { todo: Todo }) {\n  return <h1>{todo.text}</h1>;\n}',
        setup: 'declare function loadTodo(): Todo;\n{{recipe}}' + page('Title', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text'],
      },
      {
        id: 'type-the-parameter',
        when: 'A parameter holds the data inside a type the project writes out, a schema object as one of its members',
        title: 'Type the parameter by the schema type, or by some of its fields',
        before: 'function Item({ todo }: { todo: { text: string; author: User | null } }) {\n  return <li>{todo.text} {todo.author?.name}</li>;\n}',
        after: "function Item({ todo }: { todo: Pick<Todo, 'text' | 'author'> }) {\n  return <li>{todo.text} {todo.author?.name}</li>;\n}",
        setup: '{{recipe}}' + page('Item', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'pass-by-itself',
        when: 'The compiler followed the value to data of a type it cannot be, with nothing in the code saying it is',
        title: 'Pass each value on by itself, as a property of its own',
        before: 'const [todo, author] = pairOf(first, viewer);\nreturn <p>{author.name}</p>;',
        after: 'const { todo, author } = { todo: first, author: viewer };\nreturn <p>{author.name}</p>;',
      },
      {
        id: 'keep-the-id',
        when: 'State set outside its component or from data the compiler cannot trace, a ref or a store keeps an object across renders',
        title: 'Keep the id, and look the object up in the current data',
        before: 'const [selected, select] = useState(todos[0]);\nreturn <Picker items={todos} onPick={select}>{selected?.text}</Picker>;',
        after: 'const [selectedId, select] = useState(todos[0]?.id);\nconst selected = todos.find((todo) => todo.id === selectedId);\n' +
          'return <Picker items={todos.map((todo) => todo.id)} onPick={select}>{selected?.text}</Picker>;',
        setup: 'declare function Picker<T>(props: { items: readonly T[]; onPick: (item: T) => void; children?: unknown }): null;\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'keep-the-order',
        when: 'State set outside its component or from data the compiler cannot trace keeps a list of objects, to reorder or filter it',
        title: 'Keep the order as ids, and look each row up in the current data',
        before: 'const [order, setOrder] = useState(todos);\nconst rows = order;',
        after: 'const [order, setOrder] = useState(() => todos.map((todo) => todo.id));\n' +
          'const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));',
        setup: 'declare function useState<S>(initial: S | (() => S)): [S, (value: S) => void];\n' +
          'declare function Sortable<T>(props: { items: readonly T[]; onSort: (items: T[]) => void }): null;\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n' +
          '  return <ul>{rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}<Sortable items={order} onSort={setOrder} /></ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'store-ids-or-rows',
        when: 'A store (zustand, or any hook made by a call) is given schema objects',
        title: 'Put ids or plain objects in the store, not the query\'s objects',
        before: 'type Row = Todo;\nexport function Loader() {\n  const todos = startQuery().todos({ limit: 3 });\n' +
          '  useRows((state) => state.setRows)(todos);\n  return null;\n}',
        after: 'type Row = { id: string; text: string };\nexport function Loader() {\n  const todos = startQuery().todos({ limit: 3 });\n' +
          '  useRows((state) => state.setRows)(todos.map((todo) => ({ id: todo.id, text: todo.text })));\n  return null;\n}',
        setup: 'declare function create<T>(init: (set: (partial: Partial<T>) => void) => T): <U>(select: (state: T) => U) => U;\n' +
          'const useRows = create<{ rows: readonly Row[]; setRows: (rows: readonly Row[]) => void }>((set) => ({ rows: [], setRows: (rows) => set({ rows }) }));\n' +
          '{{recipe}}\nexport function List() {\n  return <ul>{useRows((state) => state.rows).map((row) => <li key={row.id}>{row.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'plain-rows',
        when: 'A library gives back schema data it was handed: to a function handed to it (a table\'s column, a chart\'s accessor), or from a hook given the rows (a table\'s rows)',
        title: 'Give the library plain rows made from the query\'s data, typed by that row',
        before: 'const helper = createColumnHelper<Todo>();\nconst columns = [helper.accessor((todo) => todo.author.name, { id: \'author\' })];\nconst rows = todos;',
        after: 'type Row = { id: string; author: string };\nconst helper = createColumnHelper<Row>();\nconst columns = [helper.accessor((row) => row.author, { id: \'author\' })];\n' +
          'const rows = todos.map((todo): Row => ({ id: todo.id, author: todo.author.name }));',
        setup: "import { createColumnHelper, useReactTable } from '@tanstack/react-table';\n" +
          'export function Table() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n  return <p>{useReactTable({ data: rows, columns }).rows.length}</p>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'function-component',
        when: 'A class component reads this.props',
        title: 'Write the class as a function component that takes its props as a parameter',
        before: 'class Title extends Component<{ todo: Todo }> {\n  render() {\n    return <h1>{this.props.todo.text}</h1>;\n  }\n}',
        after: 'function Title({ todo }: { todo: Todo }) {\n  return <h1>{todo.text}</h1>;\n}',
        setup: "import { Component } from 'react';\n{{recipe}}" + page('Title', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text'],
      },
      {
        id: 'drop-the-cast',
        when: 'A cast, or a round trip through unknown, hides where the value comes from',
        title: 'Use the value itself, typed with the generated types',
        before: 'const todos = startQuery().todos({ limit: 3 }) as unknown as { text: string }[];',
        after: 'const todos = startQuery().todos({ limit: 3 });',
        setup: 'export function List() {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'return-what-it-is-given',
        when: 'A function of the project returns data it does not get from its parameters or its own query',
        title: 'Return the data the function is given, or reads from its own query',
        before: 'function latest(todos: readonly Todo[]) {\n  return saved ?? todos[0];\n}',
        after: 'function latest(todos: readonly Todo[]) {\n  return todos.find((todo) => todo.id === savedId) ?? todos[0];\n}',
        setup: 'declare const saved: Todo | undefined;\ndeclare const savedId: string;\n{{recipe}}\n' +
          'export function Latest() {\n  return <p>{latest(startQuery().todos({ limit: 3 }))?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'fill-where-read',
        when: 'A list, map or set is handed to code that fills it where the compiler does not follow',
        title: 'Fill it where it is read, with what is put in',
        before: 'groups.forEach(addPinned);',
        after: "const pinned = startQuery().todo({ id: '3' })!;\ngroups.forEach((list) => list.push(pinned));",
        setup: "function addPinned(list: Todo[]) {\n  list.push(startQuery().todo({ id: '3' })!);\n}\n" +
          "export function List() {\n  const groups = new Map<string, Todo[]>([['pinned', []]]);\n  {{recipe}}\n  return [...groups.values()].flat().map((todo) => <li>{todo.text}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'return-what-is-read',
        when: "A package's object that holds query data is returned, and where it goes its methods may put other data into it",
        title: "Return what is read of it, not the package's object",
        before: 'return { first: todos.head(), todos };',
        after: 'return { first: todos.head() };',
        setup: "import _ from 'lodash';\nfunction useTodos() {\n  const todos = _(startQuery().todos({ limit: 3 }));\n  {{recipe}}\n}\n" +
          'export function First() {\n  const { first } = useTodos();\n  return <p>{first?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'call-it-by-name',
        when: 'A function is run through a value the compiler does not follow to it: a `let`, what .bind() made, a tag, or one of ' +
          'two functions chosen with ?: (then each branch calls its own by name)',
        title: 'Call the function by its name where its result is read',
        before: 'let load = firstTodo;\nconst todo = load();',
        after: 'const todo = firstTodo();',
        setup: 'function firstTodo() {\n  return startQuery().todos({ limit: 1 })[0];\n}\n' +
          'export function Title() {\n  {{recipe}}\n  return <p>{todo?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'write-the-function-inline',
        when: 'What a function whose code the compiler cannot see returns (a declared function, a function-typed value) is passed ' +
          'on, or holds something other than schema data (columns it makes)',
        title: 'Write the function where the compiler sees its code',
        before: 'const todo = render(loadTodo);',
        after: "const todo = render(() => startQuery().todo({ id: '1' })!);",
        setup: 'declare function loadTodo(): Todo;\nfunction render<T>(make: () => T) {\n  return make();\n}\n' +
          'export function Title() {\n  {{recipe}}\n  return <p>{todo.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'local-list',
        when: 'A list is kept in a class field or at module level, and filled elsewhere',
        title: 'Make the list in the function that reads it',
        before: 'for (const todo of startQuery().todos({ limit: 3 })) store.add(todo);\nreturn store.list.map((todo) => <li>{todo.text}</li>);',
        after: 'const list: Todo[] = [];\nfor (const todo of startQuery().todos({ limit: 3 })) list.push(todo);\nreturn list.map((todo) => <li>{todo.text}</li>);',
        setup: 'class Store {\n  list: Todo[] = [];\n  add(todo: Todo) {\n    this.list.push(todo);\n  }\n}\nconst store = new Store();\nexport function List() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'use-followed-code',
        when: 'Data goes through a function the compiler does not see into (a library\'s), and is read from what it returns',
        title: 'Transform the data with code the compiler follows, or hand the function plain values',
        before: "const sorted = sortBy(todos, 'text');",
        after: 'const sorted = todos.toSorted((a, b) => a.text.localeCompare(b.text));',
        setup: 'declare function sortBy(todos: readonly Todo[], key: string): Todo[];\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n  return sorted.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-by-name',
        when: 'A computed key does not name the property the compiler should follow',
        title: 'Read the property by name, or type the key as the names it can be',
        before: 'const people = todo as unknown as Record<string, User | null>;\nconst person = people[role];',
        after: "const person = role === 'author' ? todo.author : null;",
        setup: "export function Page({ role }: { role: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n" +
          '  {{recipe}}\n  return <li>{person?.name}</li>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'write-in-the-list',
        when: 'A function is put in a list or a Map after it is made (push, unshift, set), and what it holds is called with the data',
        title: 'Write the function where the list or Map is declared',
        before: 'const renders: ((todo: Todo) => string)[] = [];\nrenders.push((todo) => todo.text);',
        after: 'const renders: ((todo: Todo) => string)[] = [(todo) => todo.text];',
        setup: '{{recipe}}\nexport function Item() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <p>{renders.map((render) => render(todo)).join(\', \')}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1002: {
    title: 'Field with arguments read without calling it',
    rule: 'Call fields that take arguments',
    explanation:
      'Fields with arguments are methods in the generated types, because the arguments are part of what is fetched. The ' +
      'compiler aliases each call by its arguments, so the same field can be read with different arguments in one query. ' +
      'A field that cannot be null and whose arguments are all optional is also a plain property (read with no arguments); ' +
      'one that can be null is only a method: call it with no arguments, `todo.note()`.',
    recipes: [
      {
        id: 'pass-arguments',
        when: 'The field has an argument it requires',
        title: 'Call the field with its arguments',
        before: 'user.avatar',
        after: 'user.avatar({ size: 64 })',
        setup: onUser('return <img src={{{recipe}}} />;'),
        reads: ['User.avatar'],
      },
      {
        id: 'call-with-none',
        when: 'Its arguments are all optional, but it can be null',
        title: 'Call it with no arguments',
        before: 'todo.note',
        after: 'todo.note()',
        setup: onTodo('return <p>{{{recipe}}}</p>;'),
        reads: ['Todo.note'],
      },
    ],
  },
  TACTIQL1003: {
    title: 'Arguments are not an object literal',
    rule: 'Pass arguments as an object literal the compiler can read',
    explanation:
      'The compiler writes each argument into the document, so it has to see them one by one. A value whose type has only ' +
      'the field\'s arguments as properties, the required ones not optional, is read member by member (`query.todo(args)` ' +
      'with `args: { id: string }`), also spread into a literal or picked with `?:` or `??`; any other value hides which arguments are passed.',
    recipes: [
      {
        id: 'write-out',
        when: 'The arguments are a value whose type has more than the field\'s arguments, or is too loose to tell them',
        title: 'Write the arguments out, each read from the value',
        before: "const args = { limit: size, label: 'Todos' };\nconst todos = startQuery().todos(args);",
        after: "const args = { limit: size, label: 'Todos' };\nconst todos = startQuery().todos({ limit: args.limit });",
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'keep-call-result',
        when: 'The arguments are what a call returns',
        title: 'Keep what the call returns in a const before the query starts, and pass that',
        before: 'const todos = startQuery().todos(make(paging));',
        after: 'const args = make(paging);\nconst todos = startQuery().todos(args);',
        setup: 'const make = (paging: { size: number }) => ({ limit: paging.size + 1 });\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'definition-argument',
        when: 'The arguments are what a call returns, in a definition (defineQuery)',
        title: 'Take them as the definition\'s argument, and compute them where the definition is run',
        before: 'const todosQuery = defineQuery((query, paging: { size: number }) => query.todos(make(paging)));\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  return startQuery(todosQuery, paging).map((todo) => <li>{todo.text}</li>);\n}',
        after: 'const todosQuery = defineQuery((query, args: { limit: number }) => query.todos(args));\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  return startQuery(todosQuery, make(paging)).map((todo) => <li>{todo.text}</li>);\n}',
        setup: 'const make = (paging: { size: number }) => ({ limit: paging.size + 1 });\n{{recipe}}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'compute-in-caller',
        when: 'In a function whose data its callers pass, an argument is written by several members, the later ones spreads that may or may not hold it',
        title: 'Compute the argument where the function is called, and pass it as a parameter',
        before: 'function comments(todo: Todo, p: { more?: More }) {\n  return todo.comments({ first: 1, ...p.more }).map((comment) => comment.id);\n}\n' +
          'export function Fragment(p: { more?: More }) {\n  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, p));\n}',
        after: 'function comments(todo: Todo, first: number | null | undefined) {\n  return todo.comments({ first }).map((comment) => comment.id);\n}\n' +
          'export function Fragment(p: { more?: More }) {\n  const first = typeof p.more === \'object\' && p.more !== null && \'first\' in p.more ? p.more.first : 1;\n' +
          '  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, first));\n}',
        setup: 'type More = { first?: number | null };\n{{recipe}}',
        reads: ['Todo.comments'],
      },
      {
        id: 'name-value',
        when: 'An argument is written as a method, an accessor or a computed name',
        title: 'Write it as name: value',
        before: 'startQuery().todos({ get limit() { return size; } })',
        after: 'startQuery().todos({ limit: size })',
        setup: 'export function List({ size }: { size: number }) {\n  return {{recipe}}.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
    ],
  },
  TACTIQL1004: {
    title: 'Argument is not known when the query starts',
    rule: 'Compute arguments before the query starts, without calls or query data',
    explanation:
      'Arguments that are not literals become variables of the query, and their expressions move into the startQuery() ' +
      'call. They have to be computable at that point: from values declared before startQuery() runs, without calling ' +
      'functions or reading query data (which does not exist yet). Nothing may change what they read before the read: ' +
      'a write the compiler sees land on that value is reported at the write. So is a write, while a function on the way ' +
      'from the query\'s start to the read renders (the starter after the start, a component between or around the reader, ' +
      'a hook\'s caller, a context\'s reader), to a module-level const or signal a fragment reads in an argument or ' +
      'condition, which every query computes where it starts; a write in an event handler or an effect runs after rendering.',
    recipes: [
      {
        id: 'compute-before-call',
        when: 'An argument calls a function',
        title: 'Compute the value before the query starts, and pass the result',
        before: 'return startQuery().todos({ limit: Math.max(size, 1) });',
        after: 'const limit = Math.max(size, 1);\nreturn startQuery().todos({ limit });',
        setup: 'function Todos({ size }: { size: number }) {\n  {{recipe}}\n}\n' +
          'export function List({ size }: { size: number }) {\n  return Todos({ size }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'declare-before',
        when: 'An argument reads a const declared after the query starts',
        title: 'Declare it before the query starts',
        before: 'const query = startQuery();\nconst limit = size + 1;',
        after: 'const limit = size + 1;\nconst query = startQuery();',
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return query.todos({ limit }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'compute-final-value',
        when: 'Code changes what an argument reads after the query starts',
        title: 'Compute the final value before the query starts, or change a copy',
        before: 'const query = startQuery();\nfilter.limit++;\nreturn query.todos({ limit: filter.limit });',
        after: 'const limit = filter.limit + 1;\nconst query = startQuery();\nreturn query.todos({ limit });',
        setup: 'function Todos({ filter }: { filter: { limit: number } }) {\n  {{recipe}}\n}\n' +
          'export function List({ filter }: { filter: { limit: number } }) {\n  return Todos({ filter }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'second-query',
        when: 'An argument is computed from data of the same query',
        title: 'Read the data it depends on, and pass the value to a child that starts its own query',
        before: 'const query = startQuery();\nconst limit = query.viewer?.todos.length ?? 0;\nreturn query.todos({ limit }).map((todo) => <li>{todo.text}</li>);',
        after: 'const query = startQuery();\nreturn <Todos limit={query.viewer?.todos.length ?? 0} />;',
        setup: 'function Todos({ limit }: { limit: number }) {\n  return startQuery().todos({ limit }).map((todo) => <li>{todo.text}</li>);\n}\n' +
          'export function List() {\n  {{recipe}}\n}',
        reads: ['Query.todos', 'Todo.text', 'User.todos'],
      },
      {
        id: 'declare-before-pages',
        when: 'An argument of a page is computed in the page function',
        title: 'Compute it before startPages(), and use it in the page function',
        before: 'const feed = startPages((query, after: string | null = null) => {\n  const first = size * 2;\n  return query.todoPages({ first, after });\n}, (page) => page.pageInfo.endCursor);',
        after: 'const first = size * 2;\nconst feed = startPages((query, after: string | null = null) => query.todoPages({ first, after }), (page) => page.pageInfo.endCursor);',
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return feed.pages.map((page) => page.edges.map((edge) => <li>{edge.node.text}</li>));\n}',
        reads: ['Query.todoPages', 'Todo.text'],
      },
      {
        id: 'read-into-const',
        when: 'An argument of api.query() reads what the call does not copy (this, a value the function uses whole)',
        title: 'Read the value into a const before api.query(), and pass that',
        before: 'return api.query((query) => query.todos({ limit: filter.limit }).filter((todo) => matches(todo.text, filter)));',
        after: 'const limit = filter.limit;\nreturn api.query((query) => query.todos({ limit }).filter((todo) => matches(todo.text, filter)));',
        setup: "import type { Client } from '@tactiql/runtime/react';\ndeclare function matches(text: string, filter: { limit: number; text: string }): boolean;\n" +
          'export function load(client: Client, filter: { limit: number; text: string }) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
    ],
  },
  TACTIQL1005: {
    title: 'Value in a fragment is not a fragment argument',
    rule: 'Use literals, props, or values every query computes',
    explanation:
      'A function that receives schema data is a fragment. Values it uses in field arguments become fragment arguments: ' +
      'they must be literals, the function\'s own parameters (props), with literal defaults if any, or operators over those ' +
      '(n * 2, big ? 64 : 32) that run none of the program\'s code, so that whoever spreads the fragment can compute them when the query starts.',
    recipes: [
      {
        id: 'take-as-prop',
        when: 'A field argument is a local or a call of the component',
        title: 'Take the value as a prop',
        before: 'function Comments({ todo }: { todo: Todo }) {\n  const first = pageSize();\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        after: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        setup: 'declare function pageSize(): number;\n{{recipe}}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={2} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'literal-default',
        when: 'The prop\'s default is not a literal (or not one of the argument\'s type)',
        title: 'Give the prop a literal default',
        before: 'function Comments({ todo, first = PAGE * 2 }: { todo: Todo; first?: number }) {',
        after: 'function Comments({ todo, first = 10 }: { todo: Todo; first?: number }) {',
        setup: "const PAGE = 5;\n{{recipe}}\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'compute-in-parent',
        when: 'The argument is computed from props with a call, or from a prop holding an object',
        title: 'Compute the value in the parent, and pass the result as a prop',
        before: 'function Comments({ todo, sizes }: { todo: Todo; sizes: { first: number } }) {\n' +
          '  return todo.comments({ first: Math.max(sizes.first, 1) }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page({ sizes }: { sizes: { first: number } }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} sizes={sizes} />;\n}",
        after: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n' +
          '  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page({ sizes }: { sizes: { first: number } }) {\n  const first = Math.max(sizes.first, 1);\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={first} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'unchanged-parameter',
        when: 'The component assigns to the prop the argument reads',
        title: 'Read the prop without changing it, and write the change in the argument',
        before: 'first = first + 1;\nreturn todo.comments({ first }).map((comment) => <p>{comment.body}</p>);',
        after: 'return todo.comments({ first: first + 1 }).map((comment) => <p>{comment.body}</p>);',
        setup: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n  {{recipe}}\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={2} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'move-into-hook',
        when: 'The data comes from a hook that starts the query',
        title: 'Read the field in the hook, with the value as its parameter',
        before: "function useTodo() {\n  return startQuery().todo({ id: '1' });\n}\nexport function Comments({ first }: { first: number }) {\n  return useTodo()?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}",
        after: "function useComments(first: number) {\n  return startQuery().todo({ id: '1' })?.comments({ first });\n}\nexport function Comments({ first }: { first: number }) {\n  return useComments(first)?.map((comment) => <p>{comment.body}</p>);\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'definition-argument',
        when: 'The data comes from a definition (defineQuery)',
        title: 'Make the value part of the definition\'s argument, and read the field there',
        before: 'const todoQuery = defineQuery((query, id: string) => query.todo({ id }));\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery(todoQuery, id)?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        after: 'const commentsQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery(commentsQuery, { id, first })?.map((comment) => <p>{comment.body}</p>);\n}',
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'into-context-value',
        when: 'The data comes from a context, which every provider\'s query reads',
        title: 'Read the field where the provided data comes from, and provide the result',
        before: 'const TodoContext = createContext<Todo | null>(null);\nfunction Comments({ first }: { first: number }) {\n' +
          '  return useContext(TodoContext)?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <TodoContext value={todo}><Comments first={2} /></TodoContext>;\n}",
        after: 'const CommentsContext = createContext<readonly Comment[]>([]);\nfunction Comments() {\n' +
          '  return useContext(CommentsContext).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <CommentsContext value={todo?.comments({ first: 2 }) ?? []}><Comments /></CommentsContext>;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}",
        reads: ['Todo.comments', 'Comment.body'],
      },
    ],
  },
  TACTIQL1007: {
    title: 'Cannot see what is passed to a fragment prop, or what reads it',
    rule: 'Hand data to code the compiler sees, or type it',
    explanation:
      'When a function takes schema data inside an object parameter, callers spread its fragment where they build that ' +
      'object. If the object is built elsewhere, the compiler cannot tell which data is passed, so the child\'s fields ' +
      'are not added to the caller\'s query. The same goes the other way: schema data handed to code the compiler cannot ' +
      'see (a function without a body, a callback kept in a ref or a variable and called later, a component held in a ' +
      'variable, a property of an object stored for later, a component of a package built to dist/, whose .d.ts gives the ' +
      'compiler its types and not its code) is typed with the full schema type, so whatever that code reads ' +
      'would not be fetched. A callback prop called where it is passed in is followed to every function passed for it. A ' +
      'parameter typed with only some fields (`Pick<Todo, \'id\' | \'done\'>`) selects exactly those fields where the data is passed.',
    recipes: [
      {
        id: 'type-with-fields',
        when: 'Data goes to a function the compiler cannot pick out (a declared function, a function-typed value from a map or a variable)',
        title: 'Type the parameter with only the fields it reads',
        before: 'declare function save(todo: Todo): void;',
        after: "declare function save(todo: Pick<Todo, 'id' | 'text'>): void;",
        setup: "{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <li onClick={() => save(todo)}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'type-each-type',
        when: 'Data of a union or an interface goes to a function the compiler cannot pick out',
        title: 'Type the parameter with the fields it reads of each type the data can be',
        before: 'declare function keep(result: SearchResult): void;',
        after: "declare function keep(result: Pick<Todo, 'text'> | Pick<User, 'name'>): void;",
        setup: "{{recipe}}\nexport function Results() {\n  return startQuery().search({ text: 'a' }).map((result) => <li onClick={() => keep(result)}>{result.__typename}</li>);\n}",
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'function-not-added-member',
        when: 'Data is read through a member the project adds to a library type with an interface (declare global { interface ReadonlyArray<T> { ... } }), whose code is a patched prototype',
        title: 'Write the member as a function of the project that takes the data, and call it',
        before: 'return <li>{todos.firstDone()?.text}</li>;',
        after: 'return <li>{firstDone(todos)?.text}</li>;',
        setup: 'declare global {\n  interface ReadonlyArray<T> {\n    firstDone(): T | undefined;\n  }\n}\n' +
          'function firstDone(list: readonly Todo[]) {\n  return list.find((todo) => todo.done);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'consume-as-source',
        when: 'A component or function of a package built to dist/ (its .d.ts), whose code is not in the program',
        title: 'Consume the package as source, or have its parameter list the fields it reads',
        before: '{ "name": "@acme/ui", "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } } }',
        after: '{ "name": "@acme/ui", "exports": { ".": "./src/index.ts" } }',
      },
      {
        id: 'type-the-callee',
        when: 'Data goes to a value typed Function, or (...args: any[]) => any, which says nothing of the function that runs',
        title: 'Give the value the type of the function it holds, with the fields it reads',
        before: 'declare const save: Function;',
        after: "declare const save: (todo: Pick<Todo, 'id' | 'text'>) => void;",
        setup: "{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <li onClick={() => save(todo)}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'pass-data-itself',
        when: 'A copy of schema data passed where a function takes the whole parameter also holds other schema data',
        title: 'Pass the data itself, and what was written over it as a parameter of its own',
        before: 'function authorName(t: Todo) {\n  return t.author?.name;\n}\n' +
          'export function Other() {\n  const [first, second] = startQuery().todos({ limit: 2 });\n  return authorName({ ...first!, author: second!.author });\n}',
        after: 'function authorName(t: Todo, author: User | null = t.author) {\n  return author?.name;\n}\n' +
          'export function Other() {\n  const [first, second] = startQuery().todos({ limit: 2 });\n  return authorName(first!, second!.author);\n}',
        setup: '{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'keep-in-caller',
        when: 'A generic function of the project stores the data it is given outside itself (module state, a container the caller passes), where nothing the compiler follows reads it',
        title: "Return the data, and keep it where the call's result goes",
        before: 'export let last: unknown;\nfunction remember<T>(row: T): T {\n  last = row;\n  return row;\n}',
        after: 'function remember<T>(row: T): T {\n  return row;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{remember(todo).text}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'callback-of-type-parameter',
        when: 'A generic function of the project calls a function the caller passes with the data, and that function\'s parameter is not typed with the type parameter',
        title: 'Type the callback\'s parameter with the type parameter, so the function each call passes is followed',
        before: 'function each<T extends object>(rows: readonly T[], visit: (row: object) => void) {\n  for (const row of rows) visit(row);\n}',
        after: 'function each<T extends object>(rows: readonly T[], visit: (row: T) => void) {\n  for (const row of rows) visit(row);\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  each(todos, (row) => console.log((row as Todo).text));\n  return <p>{todos.length}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'call-where-passed',
        // (A `const` ref is followed to what it is made with and every value assigned to `.current`.)
        when: 'A callback prop is kept in a ref the compiler does not follow (one held in a let, say) and called later',
        title: 'Call the callback where it is passed in, instead of a copy kept for later',
        before: 'let ref = useRef(onSelect);\nreturn <li onClick={() => ref.current(todo)}>{todo.text}</li>;',
        after: 'return <li onClick={() => onSelect(todo)}>{todo.text}</li>;',
        setup: 'function Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  {{recipe}}\n}\n' +
          'export function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <Row todo={todo} onSelect={(picked) => console.log(picked.done)} />);\n}',
        reads: ['Todo.done'],
      },
      {
        id: 'pass-explicitly',
        when: 'An object the compiler cannot see into is spread into a component\'s props',
        title: 'Pass the prop explicitly, after the spread',
        before: '<Item {...getProps()} />',
        after: '<Item {...getProps()} todo={todo} />',
        setup: 'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\ndeclare function getProps(): { todo: Todo; className: string };\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'arguments-one-by-one',
        when: 'A list the compiler cannot see into is spread as the arguments of a function of a package (sortBy(...args))',
        title: 'Pass the arguments one by one',
        before: 'return sortBy(...args);',
        after: 'return sortBy(args[0], args[1]);',
        setup: "import { sortBy } from 'lodash';\nfunction sorted(args: [readonly Todo[], 'text']) {\n  {{recipe}}\n}\n" +
          "export function List() {\n  return sorted([startQuery().todos({ limit: 3 }), 'text']).map((todo) => <li key={todo.id}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'keep-the-id',
        when: 'Data is assigned to a property of an object kept elsewhere',
        title: 'Keep the id, and look the object up in the current data',
        before: 'selection.todo = todo;',
        after: 'selection.todoId = todo.id;',
        setup: 'const selection: { todo?: Todo; todoId?: string } = {};\n' +
          "export function Page() {\n  const todo = startQuery().todos({ limit: 3 })[0]!;\n  {{recipe}}\n  return <li>{todo.text}</li>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'render-wrapped',
        when: 'Data is passed to what a higher-order component returns, which the compiler cannot see through',
        title: 'Render the wrapped component where the data is passed to it',
        before: 'const Themed = withTheme(Item);\nfunction Page() {\n  return <Themed todo={todo} />;\n}',
        after: 'function Page() {\n  return <Theme><Item todo={todo} /></Theme>;\n}',
        setup: 'declare function withTheme<P>(component: (props: P) => JSX.Element): (props: P & { theme?: string }) => JSX.Element;\n' +
          'declare function Theme(props: { children: unknown }): JSX.Element;\n' +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n' +
          "const todo = startQuery().todo({ id: '1' })!;\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'destructure-run',
        when: 'Data is passed to a useAction() run function the compiler cannot follow back to its call',
        title: 'Destructure run where useAction() is called, and call it from there',
        before: 'const chosen = pick([run]);\nreturn todo && <button onClick={() => chosen(todo)}>{todo.text}</button>;',
        after: 'return todo && <button onClick={() => run(todo)}>{todo.text}</button>;',
        setup: 'declare const pick: <T>(list: T[]) => T;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  const [run] = useAction(async (picked: Todo) => picked.done);\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'write-out-action',
        // (A function, and a method bound to the object it is taken from, `actions.run.bind(actions)`, are followed.)
        when: 'useAction() is given a binding that changes the call (arguments bound too, a method bound to another object) or a value the compiler cannot tell the function of',
        title: 'Give useAction() a function written out that makes the call',
        before: "const [run] = useAction(actions.run.bind(actions, 'urgent'));\nreturn todo && <button onClick={() => run(todo)}>{todo.text}</button>;",
        after: "const [run] = useAction((todo: Todo) => actions.run('urgent', todo));\nreturn todo && <button onClick={() => run(todo)}>{todo.text}</button>;",
        setup: 'class Actions {\n  async run(tag: string, todo: Todo) {\n    return `${tag} ${todo.done}`;\n  }\n}\nconst actions = new Actions();\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'narrow-with-typeof',
        when: 'Data is passed to a type guard',
        title: 'Narrow the value with typeof, which the compiler follows',
        before: 'return <i>{isSession(status) && status.viewer?.name}</i>;',
        after: "return <i>{typeof status === 'object' && status.viewer?.name}</i>;",
        setup: "import { createContext, useContext } from 'react';\n" +
          "type Session = { viewer: User | null };\nconst Status = createContext<Session | string>('signed out');\n" +
          "function isSession(value: Session | string): value is Session {\n  return typeof value === 'object';\n}\n" +
          'function Badge() {\n  const status = useContext(Status);\n  {{recipe}}\n}\n' +
          'export function Page() {\n  const query = startQuery();\n  return <Status value={{ viewer: query.viewer }}><Badge /></Status>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1008: {
    title: 'No GraphQL type for a parameter',
    rule: 'Type a parameter with one schema type, union or interface',
    explanation:
      'A fragment is written "on" one GraphQL type. A parameter whose TypeScript type mixes schema types that share no ' +
      'interface or union cannot become one fragment.',
    recipes: [
      {
        id: 'split-parameter',
        title: 'Split the parameter into one per schema type, or use a union or interface the schema has',
        before: "function Label({ todo }: { todo: Todo | PageInfo }) {\n  return <b>{'text' in todo ? todo.text : todo.endCursor}</b>;\n}",
        after: 'function Label({ todo, page }: { todo?: Todo; page?: PageInfo }) {\n  return <b>{todo ? todo.text : page?.endCursor}</b>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Label todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1009: {
    title: 'Argument is not known when the mutation or subscription is sent',
    topic: 'mutations',
    rule: 'Compute the arguments before the call',
    explanation:
      'Fields read from the result of a mutation or subscription are part of the same request. Their arguments must be ' +
      'known when it is sent, so they cannot depend on the result itself.',
    recipes: [
      {
        id: 'values-before-call',
        when: 'The argument is a value computed after the call, or by calling a function',
        title: 'Use values declared before the call, without calling functions',
        before: 'const todo = await mutation.addTodo({ text });\nconst first = Math.max(size, 1);\nreturn todo.comments({ first });',
        after: 'const first = size < 1 ? 1 : size;\nconst todo = await mutation.addTodo({ text });\nreturn todo.comments({ first });',
        setup: 'export async function add(text: string, size: number) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Todo.comments'],
      },
      {
        id: 'follow-up-query',
        when: 'The argument is read from the result itself',
        title: 'Read the field in a follow-up query, in a component that receives the id',
        before: 'const todo = await mutation.addTodo({ text });\nreturn todo.comments({ first: todo.text.length });',
        after: 'const todo = await mutation.addTodo({ text });\nreturn todo.id;',
        setup: 'export async function add(text: string) {\n  const mutation = startMutation();\n  {{recipe}}\n}\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery().todo({ id })?.comments({ first }).map((comment) => comment.body);\n}',
        reads: ['Mutation.addTodo', 'Todo.comments'],
      },
    ],
  },
  TACTIQL1010: {
    title: 'Mutation or subscription field is not called directly',
    topic: 'mutations',
    rule: 'Call mutation and subscription fields where they are used',
    explanation:
      'Each call of a mutation or subscription field compiles into its own operation at that call site. A field that is ' +
      'stored, passed around or picked at runtime cannot be tied to a call site.',
    recipes: [
      {
        id: 'wrap-call',
        title: 'Call the field where it is used; wrap the call in a function to pass it around',
        before: 'const add = mutation.addTodo;\nreturn add({ text });',
        after: 'const add = (value: string) => mutation.addTodo({ text: value });\nreturn add(text);',
        setup: 'export async function add(text: string) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Mutation.addTodo'],
      },
    ],
  },
  TACTIQL1011: {
    title: 'Required fragment argument is not passed',
    rule: 'Pass the prop, or give it a literal default',
    explanation:
      'A component uses one of its props in a field argument that is required (non-null) in the schema. Every place that ' +
      'renders the component has to pass that prop, or the component has to give it a literal default.',
    recipes: [
      {
        id: 'pass-prop',
        when: 'A component that reads a required field argument from a prop is rendered without that prop',
        title: 'Pass the prop where the component is rendered',
        before: '<Avatar user={user} />',
        after: '<Avatar user={user} size={32} />',
        setup: withViewer(),
        reads: ['User.avatar'],
      },
      {
        id: 'literal-default',
        when: 'The prop may be left out wherever the component is rendered',
        title: 'Give the prop a literal default where it is destructured',
        before: "function Sized({ user, size }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size: size! }) ?? ''} />;\n}",
        after: "function Sized({ user, size = 32 }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}",
        setup: '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Sized user={user} />;\n}',
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1012: {
    title: 'Fragment argument value is not known when the query starts',
    rule: 'Pass a literal, a prop, or a value known at the start',
    explanation:
      'A prop used in a child\'s field argument becomes a fragment argument, bound where the child is rendered. Its value ' +
      'must be known when the query starts: a literal, a value the query can hoist (props or state of the component that ' +
      'starts the query), a prop of the parent passed straight through, or a value every query can compute for itself (a ' +
      'module-level const or signal, a context). Query data, a component\'s own state, values computed in loops and ' +
      'spread attributes are not; such a value read in the child itself, where the child can compute it, needs no prop. Data read from a definition (`startQuery(todoQuery, id)`) comes from a query that starts ' +
      'with the definition\'s argument alone: a value the reader has is not known there.',
    recipes: [
      {
        id: 'pass-literal-or-prop',
        when: 'The value is query data or the passing component\'s own state, which no query can compute when it starts',
        title: 'Pass a literal or one of the component\'s own props',
        before: 'function Card({ user }: { user: User }) {\n  const [size] = useState(32);\n  return <Avatar user={user} size={size} />;\n}',
        after: 'function Card({ user }: { user: User }) {\n  return <Avatar user={user} size={32} />;\n}',
        setup: "import { useState } from 'react';\n" + AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Card user={user} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'start-in-component',
        when: 'The data comes from a function of the module that starts the query, where the passing component\'s props are not known',
        title: 'Start the query in the component that passes the value',
        before: 'const viewer = () => startQuery().viewer;\nexport function Page({ size }: { size: number }) {\n  const user = viewer();\n  return user && <Avatar user={user} size={size} />;\n}',
        after: 'export function Page({ size }: { size: number }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={size} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
      {
        id: 'declare-before',
        when: 'The value is declared after the query starts, or calls a function',
        title: 'Compute the value from values declared before startQuery(), without calls',
        before: 'const q = startQuery();\nconst size = Math.max(props.size, 16);\nconst user = q.viewer;',
        after: 'const size = props.size < 16 ? 16 : props.size;\nconst q = startQuery();\nconst user = q.viewer;',
        setup: AVATAR + 'export function Page(props: { size: number }) {\n  {{recipe}}\n  return user && <Avatar user={user} size={size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'never-reassigned',
        when: 'The value is a variable assigned to after it is declared',
        title: 'Pass a value that is never reassigned',
        before: 'let size = 32;\nif (props.large) size = 64;',
        after: 'const size = props.large ? 64 : 32;',
        setup: AVATAR + 'export function Page(props: { large: boolean }) {\n  {{recipe}}\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'guard-or-property-reads',
        when: 'The value may throw where the query starts, before the guards around the call run',
        title: 'Compute the value with property reads, guarded by values known when the query starts',
        before: "<Sized user={user} size={'large' in props.opts ? 64 : 32} />",
        after: '<Sized user={user} size={props.large ? 64 : 32} />',
        setup: "import { useState } from 'react';\nfunction Sized({ user, size = 32 }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page(props: { opts: unknown; large: boolean }) {\n  const user = startQuery().viewer;\n  const [open] = useState(false);\n' +
          "  return user && open && typeof props.opts === 'object' && props.opts !== null && {{recipe}};\n}",
        reads: ['User.avatar'],
      },
      {
        id: 'pass-after-spread',
        when: 'A spread attribute after the prop may override it',
        title: 'Pass the prop after the spread, so the spread cannot override it',
        before: 'export function Page({ rest }: { rest: { className?: string } }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={32} {...rest} />;\n}',
        after: 'export function Page({ rest }: { rest: { className?: string } }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} {...rest} size={32} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
      {
        id: 'pass-by-name',
        when: 'The props are handed on whole with a spread attribute, and the child needs a value of them',
        title: 'Destructure the props the component uses, and pass the value by name',
        before: 'function Outer(props: { user: User; size: number }) {\n  return <Avatar {...props} />;\n}',
        after: 'function Outer({ user, size }: { user: User; size: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        setup: AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Outer user={user} size={32} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'plain-key',
        when: 'A computed key in the object passed after the property may override it',
        title: 'Use plain property names, or pass the property after the computed key',
        before: 'Comments({ todo, n: 1, [key]: 2 })',
        after: 'Comments({ todo, [key]: 2, n: 1 })',
        setup: 'function Comments({ todo, n }: { todo: Todo; n?: number }) {\n  return todo.comments({ first: n }).length;\n}\n' +
          "export function Page({ key }: { key: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.comments'],
      },
      {
        id: 'call-directly',
        when: 'The value is passed in a way the compiler cannot see (spread into the arguments, the props object as a whole)',
        title: 'Call the child directly, with the value as a literal or a prop',
        before: 'avatar(user, ...sizes)',
        after: 'avatar(user, sizes[0])',
        setup: 'function avatar(user: User, size: number) {\n  return user.avatar({ size });\n}\n' +
          "export function Page({ sizes }: { sizes: [number] }) {\n  const user = startQuery().viewer;\n  return user && <img src={{{recipe}} ?? ''} />;\n}",
        reads: ['User.avatar'],
      },
      {
        id: 'literal-default',
        when: 'Nothing is passed, and the default that applies is not a literal',
        title: 'Use a literal default, or compute the value where the query starts and pass it',
        before: 'function Card({ user, size = defaultSize() }: { user: User; size?: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        after: 'function Card({ user, size = 32 }: { user: User; size?: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        setup: 'declare function defaultSize(): number;\n' + AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Card user={user} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'valid-value',
        when: 'The value passed, or the value the child computes from it, is not valid for the argument\'s type',
        title: 'Pass a value of the argument\'s type',
        before: '<Avatar user={user} size={1.5} />',
        after: '<Avatar user={user} size={2} />',
        setup: withViewer(),
        reads: ['User.avatar'],
      },
      {
        id: 'always-defined',
        when: 'A required argument is passed only behind a condition the query cannot evaluate when it starts',
        title: 'Give the prop a literal default, which the query sends where the call is not reached',
        before: 'function Sized({ todo, size }: { todo: Todo; size: number }) {\n  return todo.author?.avatar({ size });\n}',
        after: 'function Sized({ todo, size = 32 }: { todo: Todo; size?: number }) {\n  return todo.author?.avatar({ size });\n}',
        setup: "{{recipe}}\nexport function Page(props?: { size: number }) {\n  const todo = startQuery().todo({ id: '1' });\n  const ready = props !== undefined;\n" +
          '  return ready && todo && <Sized todo={todo} size={props!.size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'ambient-or-prop',
        when: 'A child computes the argument from a prop and from a value every query computes for itself',
        title: 'Read the module-level value in the component that starts the query and pass it, or read the prop where the child is rendered',
        before: 'function Row({ todo, extra }: { todo: Todo; extra: number }) {\n  return todo.author && <Sum user={todo.author} a={extra} b={SIZES.avatar} />;\n}\n' +
          'export function Page() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} extra={4} />);\n}',
        after: 'function Row({ todo, extra, base }: { todo: Todo; extra: number; base: number }) {\n  return todo.author && <Sum user={todo.author} a={extra} b={base} />;\n}\n' +
          'export function Page() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} extra={4} base={SIZES.avatar} />);\n}',
        setup: "import { SIZES } from '../ambient/passed/settings';\nfunction Sum({ user, a, b }: { user: User; a: number; b: number }) {\n  return <i>{user.avatar({ size: a + b })}</i>;\n}\n{{recipe}}",
        reads: ['User.avatar'],
      },
      {
        id: 'read-in-reader',
        when: 'A reader of a live query passes on a value only the reader knows',
        title: 'Keep the value in a module-level signal, which the live query follows, or pass a literal',
        before: 'function Header({ size }: { size: number }) {\n  return <Avatar user={me.data.value!} size={size} />;\n}',
        after: 'export const size = signal(24);\nfunction Header() {\n  return <Avatar user={me.data.value!} size={size.value} />;\n}',
      },
      {
        id: 'definition-argument',
        when: 'The data comes from a definition, whose query starts with its argument alone',
        title: 'Make the value part of the definition\'s argument and read the field in the definition',
        before: 'const viewerQuery = defineQuery((query) => query.viewer);\nexport function Page({ size }: { size: number }) {\n  const user = startQuery(viewerQuery);\n  return user && <Avatar user={user} size={size} />;\n}',
        after: 'const viewerQuery = defineQuery((query, size: number) => query.viewer?.avatar({ size }));\nexport function Page({ size }: { size: number }) {\n  const src = startQuery(viewerQuery, size);\n  return <img src={src ?? \'\'} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1013: {
    title: 'Computed key on schema data does not name a field',
    rule: 'Read fields by name, or type the key',
    explanation:
      'The compiler selects the field a read names. A computed key (`todo[key]`) works when the key is a literal or is ' +
      'typed as a string literal or a union of them, and then every field it can be is selected. Any other key (a ' +
      '`string`, a number) could read any field at runtime, and only the ones selected are in the response. A helper that reads ' +
      'its input by key can use scalar field names supplied by the caller. For an unbounded record, pass an object with the fields it needs.',
    recipes: [
      {
        id: 'type-key',
        when: 'The key is a parameter typed as any string',
        title: 'Type the key as the field names it can be',
        before: 'function cell(todo: Todo, key: string) {\n  return todo[key];\n}',
        after: "function cell(todo: Todo, key: 'text' | 'done') {\n  return todo[key];\n}",
        // (The key a component passes, typed as the function takes it: a call passing 'text' gives the key itself.)
        setup: "{{recipe}}\nexport function Page({ field }: { field: Parameters<typeof cell>[1] }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{String(cell(todo, field))}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'read-by-name',
        when: 'The key is read from other data (a column, a setting)',
        title: 'Read the field by name',
        before: 'String(todo[column.key])',
        after: "String(column.key === 'text' ? todo.text : todo.done)",
        setup: "const columns: { key: string }[] = [{ key: 'text' }];\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{columns.map((column) => {{recipe}})}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'index-with-parameter',
        when: 'A generic function of the project reads each item by a key it makes from its key parameter (a copy kept in a list, a key it computes)',
        title: 'Read each item with the key parameter itself',
        before: 'function column<T, K extends keyof T>(rows: readonly T[], key: K) {\n  const keys = [key];\n  return rows.map((row) => row[keys[0]!]);\n}',
        after: 'function column<T, K extends keyof T>(rows: readonly T[], key: K) {\n  return rows.map((row) => row[key]);\n}',
        setup: "{{recipe}}\nexport function Page() {\n  return <p>{column(startQuery().todos({ limit: 3 }), 'text').join(', ')}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'key-beside-the-data',
        when: "A composition (lodash/fp's flow) names keys of data it gets only when it runs",
        title: 'Hand each step the key and the data in one call',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return flow(sortBy<Todo>('text'), take(5))(todos).length;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return take(5, sortBy('text', todos)).length;",
        setup: "import { flow, sortBy, take } from 'lodash/fp';\nexport function handler() {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'curry-beside-the-data',
        when: 'A curried function (lodash/fp) made in another module is called with the data',
        title: 'Make the function beside the data',
        before: "import { byText } from './sorters';\n\nexport function handler() {\n  return byText(startQuery().todos({ limit: 10 })).length;\n}",
        after: "import { sortBy } from 'lodash/fp';\n\nexport function handler() {\n  return sortBy<Todo>('text')(startQuery().todos({ limit: 10 })).length;\n}",
      },
    ],
  },
  TACTIQL1014: {
    title: 'Two field reads get the same response key',
    rule: 'Read one of the two fields from its own query',
    explanation:
      'Each call of a field with arguments is aliased by a short hash of its arguments, so one selection can read the same ' +
      'field with different arguments. When two different argument sets hash to the same alias, one response would ' +
      'overwrite the other. This is rare and depends on the exact values.',
    recipes: [
      {
        id: 'own-query',
        title: 'Read one of them from its own query, in a child component',
        before: 'const a = q.todos({ limit: 67493 });\nconst b = q.todos({ limit: 48275 });\nreturn <p>{a.length}{b.length}</p>;',
        after: 'const a = q.todos({ limit: 67493 });\nreturn <p>{a.length}<Count limit={48275} /></p>;',
        setup: 'function Count({ limit }: { limit: number }) {\n  return <>{startQuery().todos({ limit }).length}</>;\n}\n' +
          'export function Page() {\n  const q = startQuery();\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1015: {
    title: 'Query argument is guarded by something not known when the query starts',
    rule: 'Guard arguments with values known before the query starts',
    explanation:
      'A non-literal argument becomes a variable, computed where the query starts. An expression that is only safe under a ' +
      'guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`) is evaluated under the same guard there. When the guard ' +
      'itself is not known at that point (it reads query data, or a value computed later), the argument cannot be computed ' +
      'safely. A required argument whose type has no placeholder value (an input object with custom scalars, say) cannot be ' +
      'left empty when its guard does not hold either.',
    recipes: [
      {
        id: 'guard-known-values',
        when: 'The argument may throw before its guards run, or is guarded by something the query cannot evaluate when it starts',
        title: 'Guard the argument with values known when the query starts',
        before: 'if (!check()) return null;\nreturn <p>{q.todos({ limit: props.filter!.limit }).length}</p>;',
        after: 'return <p>{props.filter && q.todos({ limit: props.filter.limit }).length}</p>;',
        setup: 'declare function check(): boolean;\n' +
          'export function Page(props: { filter?: { limit: number } }) {\n  const q = startQuery();\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'child-with-value',
        when: 'A required argument is known only when its guard holds, and its type has no value to send otherwise',
        title: 'Pass the value to a child component that starts its own query',
        before: 'return <p>{todo && q.todo({ id: todo.text })?.done}</p>;',
        after: 'return <p>{todo && <Done id={todo.text} />}</p>;',
        setup: 'function Done({ id }: { id: string }) {\n  return <>{String(startQuery().todo({ id })?.done)}</>;\n}\n' +
          "export function Page() {\n  const q = startQuery();\n  const todo = q.todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
    ],
  },
  TACTIQL1016: {
    title: 'Field with arguments read as a plain property through a structural type',
    rule: 'Call the field where the data is; pass the result',
    explanation:
      'Schema data passed where a structural type (`{ avatar: string }`) is expected selects the fields that type ' +
      'names. A field with a required argument, or a nullable one with arguments, has no single value to select without ' +
      'them, so it cannot be read as a property.',
    recipes: [
      {
        id: 'call-and-pass',
        when: 'A structural type written in the project names a field with arguments as a plain property',
        title: 'Call the field where the data is, and pass the result',
        before: "function Avatar({ user }: { user: { avatar: string | null } }) {\n  return <img src={user.avatar ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} />;\n}',
        after: "function Avatar({ src }: { src: string | null }) {\n  return <img src={src ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar src={user.avatar({ size: 64 })} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'pick-what-is-read',
        when: 'A prop typed with some of a schema type\'s fields (Omit<>, Pick<>) includes a field with arguments',
        title: 'Type the prop by the fields the component reads, or leave the field out',
        before: "function Row({ todo }: { todo: Omit<Todo, 'id'> }) {\n  return <li>{todo.text}</li>;\n}\n" +
          "export function Page() {\n  const { id, ...rest } = startQuery().todos({})[0]!;\n  return <Row key={id} todo={rest} />;\n}",
        after: "function Row({ todo }: { todo: Pick<Todo, 'text'> }) {\n  return <li>{todo.text}</li>;\n}\n" +
          "export function Page() {\n  const { id, ...rest } = startQuery().todos({})[0]!;\n  return <Row key={id} todo={rest} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1017: {
    title: 'Structural type nests deeper than the compiler follows',
    rule: 'Take the schema type where a structural type nests without end',
    explanation:
      'Schema data passed where a structural type is expected selects every field the type names, level by level. A type ' +
      'that nests very deep, or refers to itself, would select without end, so the compiler stops and reports it.',
    recipes: [
      {
        id: 'take-schema-type',
        title: 'Take the schema type itself, which becomes a fragment of what is read',
        before: 'type Deep = { text: string; author: { todos: Deep[] } | null };\nfunction show(value: Deep): string {',
        after: 'function show(value: Todo): string {',
        setup: "{{recipe}}\n  return value.text;\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{show(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1018: {
    title: 'Callback or component passed by reference could get data from anywhere',
    rule: 'Hand it only to code that passes it your data',
    explanation:
      'A function or component handed to another one (a render prop, a callback, a higher-order component) is called by ' +
      'that code, with whatever data it chooses. When the callee is a function of this project and calls the callback where ' +
      'it is passed in, the compiler adds what every function passed for it reads to the query there. When the callee\'s ' +
      'code is out of sight (a declared function, a library typed with schema types) or it hands the callback to such code, ' +
      'the compiler can only tell which query the data comes from when the callee is generic in it ' +
      '(`<T>(items: T[], render: (item: T) => ...)`): then it can only pass on what is given alongside. A callback that ' +
      'only needs some fields can say so in its type: those fields are then selected where the callee calls it.',
    recipes: [
      {
        id: 'type-callback-parameter',
        when: 'A function written here is called by code out of sight that declares the data it passes',
        title: 'Type the callback\'s parameter with the fields it reads',
        before: 'eachTodo((todo) => out.push(todo.text));',
        after: "eachTodo((todo: Pick<Todo, 'text'>) => out.push(todo.text));",
        setup: 'declare function eachTodo(visit: (todo: Todo) => void): void;\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  const out: string[] = [];\n  {{recipe}}\n  return <p>{todos.length}{out}</p>;\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'make-callee-generic',
        when: 'A function of the project is passed by name to code out of sight that may call it with data from anywhere',
        title: 'Make the callee whose code is out of sight generic in the data it passes on',
        before: 'declare function eachTodo(items: Todo[], visit: (todo: Todo) => void): void;',
        after: 'declare function eachTodo<T>(items: T[], visit: (todo: T) => void): void;',
        setup: '{{recipe}}\nfunction show(todo: Todo) {\n  console.log(todo.text);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  eachTodo(todos, show);\n  return <p>{todos.length}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'render-wrapped',
        when: 'A component is wrapped by a higher-order component, and nothing passed with it carries its data',
        title: 'Render the component where the data is, instead of wrapping it',
        before: 'const Bordered = withBorder(Item);\nexport function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <Bordered todo={todo} />;\n}',
        after: 'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <Border><Item todo={todo} /></Border>;\n}',
        setup: 'declare function withBorder<P>(component: (props: P) => JSX.Element): (props: P) => JSX.Element;\n' +
          'declare function Border(props: { children: unknown }): JSX.Element;\n' +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n{{recipe}}',
        reads: ['Todo.text'],
      },
      {
        id: 'call-where-data',
        when: 'A function is kept by an object, or handed on with nothing that carries its data, to be called later',
        title: 'Call the function where the data is',
        before: 'const runner = new Runner(show);\nreturn <p>{todos.length}{String(!!runner)}</p>;',
        after: 'todos.forEach(show);\nreturn <p>{todos.length}</p>;',
        setup: 'class Runner {\n  constructor(public visit: (todo: Todo) => void) {}\n}\nfunction show(todo: Todo) {\n  console.log(todo.text);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1019: {
    title: 'A string where a field name goes names no field, and is near one',
    rule: 'Write the field name as the schema spells it',
    explanation:
      'A library that reads rows by key (lodash\'s `sortBy(todos, \'text\')`, a chart\'s `dataKey="text"`) reads the field ' +
      'the string names, and the compiler selects it. A string there that names no field of the rows is fetched as nothing: ' +
      'the library reads undefined at run time. When a field differs from it only by case or by a letter or two, it is ' +
      'most likely a misspelling of that field, and the diagnostic names it, with a suggested fix that writes it. The fix ' +
      'is a guess, so `tactiql check --fix` lists it and leaves it to you. A string that names a property the code gave ' +
      'the rows itself, or that may be a value rather than a name (the value of lodash\'s `[key, value]` pair), is not said.',
    recipes: [
      {
        id: 'nearest-field',
        when: 'A string at a key of the rows is one or two letters off a field of their type',
        title: 'Write the field it is near',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{sortBy(todos, 'txet').length}</p>;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{sortBy(todos, 'text').length}</p>;",
        setup: 'type Iteratee<T> = ((row: T) => unknown) | string;\n' +
          'declare function sortBy<T>(rows: readonly T[], iteratee: Iteratee<T>): T[];\n' +
          'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1030: {
    title: 'Mutation or subscription field is picked by a key the compiler cannot read',
    topic: 'mutations',
    rule: 'Call the field by name',
    explanation:
      'The field after `mutation` / `subscription` decides which operation is compiled at that call. A computed key only ' +
      'works when its type is one string literal; anything else could name a different field at runtime than the one compiled.',
    recipes: [
      {
        id: 'call-by-name',
        title: 'Call each field by its name, and choose between the calls',
        before: "const field: string = pickField();\nreturn mutation[field as 'deleteTodo']({ id });",
        after: 'return archive ? mutation.pin({ id }) : mutation.deleteTodo({ id });',
        setup: "declare function pickField(): 'deleteTodo' | 'pin';\n" +
          'export async function remove(id: string, archive: boolean) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Mutation.deleteTodo'],
      },
    ],
  },
  TACTIQL1031: {
    title: 'Subscription reducer cannot be followed',
    rule: 'Pass a subscription one reducer, inline or declared in the project',
    explanation:
      'What a reducer reads from each event decides which fields the subscription selects. The compiler has to see the ' +
      'reducer function itself: written inline, or a function declared in the project and passed by name.',
    recipes: [
      {
        id: 'one-reducer',
        title: 'Pass one reducer function, not an expression that picks one',
        before: 'startSubscription().todoAdded({}, reducers[kind]!)',
        after: "startSubscription().todoAdded({}, (all: string[] = [], todo) => (kind === 'first' ? [todo.text, ...all] : [...all, todo.text]))",
        setup: 'declare const reducers: Record<string, (all: string[] | undefined, todo: Todo) => string[]>;\n' +
          'export function Feed({ kind }: { kind: string }) {\n  const texts = {{recipe}};\n  return <p>{texts?.join()}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1032: {
    title: 'A mutation or subscription call does not have its arguments and options where they go',
    topic: 'mutations',
    rule: 'Pass the arguments object, then one options object',
    explanation:
      'The compiler rewrites the call: a mutation takes its arguments object (when the field has arguments) and then its ' +
      'options, `addTodo({ text }, { optimistic })`; a mutation without arguments takes only the options, ' +
      '`markAllRead({ optimistic })`; a subscription takes its arguments, a reducer and options. The compiler reads the ' +
      'options where the runtime does, so a call with more values than that, options written where the arguments go, an ' +
      'option the runtime does not have (`context`, `optimistic`, `patch`, `refetch`, `remove` and `insert` are the options), or ' +
      'spread arguments, whose values could go anywhere, is an error.',
    recipes: [
      {
        id: 'spread',
        when: 'The arguments are spread from an array or tuple',
        title: 'Pass the arguments object and the options explicitly',
        before: 'const args = [{ text }, { refetch: false }] as const;\nmutation.addTodo(...args)',
        after: 'mutation.addTodo({ text }, { refetch: false })',
      },
      {
        id: 'none',
        when: 'A mutation without arguments is given an arguments object before its options',
        title: 'Pass only the options to a mutation without arguments',
        before: "mutation.markAllRead({}, { optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
      {
        id: 'arity',
        when: 'The call has more values than the arguments object and one options object',
        title: 'Pass the arguments object, then one options object',
        before: 'mutation.addTodo({ text }, { refetch: false }, { context: {} })',
        after: 'mutation.addTodo({ text }, { refetch: false, context: {} })',
      },
      {
        id: 'order',
        when: 'Options are written into the arguments object',
        title: 'Pass the options second, after the arguments',
        before: 'mutation.toggleTodo({ id: todo.id, optimistic: { id: todo.id, done: !todo.done } })',
        after: 'mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })',
      },
      {
        id: 'option',
        when: 'An option the runtime does not have',
        title: 'Use the options the runtime has',
        before: "mutation.addTodo({ text }, { refetchQueries: ['Todo'] })",
        after: "mutation.addTodo({ text }, { refetch: ['Todo'] })",
      },
    ],
  },
  TACTIQL1033: {
    title: 'Two rewrites of the same code overlap',
    rule: 'Give each call its own statement',
    explanation:
      'The compiler rewrites calls of fields with arguments, startQuery() and mutation/subscription calls in place. Two ' +
      'rewrites that only partly overlap cannot both be applied. Rewrites are made inside out, so this is a bug in the ' +
      'compiler: please report it with the code. Until it is fixed, moving the inner call into a statement of its own ' +
      'gives each call a rewrite of its own.',
    recipes: [
      {
        id: 'report-it',
        title: 'Report it with the code, and meanwhile give the inner call a statement of its own',
        before: 'const text = (await mutation.addTodo({ text: query.todos({ limit })[0].text })).text;',
        after: 'const first = query.todos({ limit })[0];\nconst added = await mutation.addTodo({ text: first.text });',
      },
    ],
  },
  TACTIQL1040: {
    title: 'Component passes too many props on for the query to follow',
    rule: 'Pass a child\'s argument from the component that starts the query',
    explanation:
      'A prop that a child uses in a field argument is followed through every component that passes it on. A component ' +
      'that hands many different parts of its props to the components it renders multiplies the combinations, so past a ' +
      'limit they are no longer followed: conditions are then fetched regardless, but an argument value has to be known.',
    recipes: [
      {
        id: 'pass-from-start',
        title: 'Compute the value in the component that starts the query, and render the child that reads it from there',
        before: 'function Many({ todo, p }: Props) {\n  // ...32 other parts of p passed on\n  return <Comments todo={todo} first={p.first} />;\n}',
        after: 'export function Page(props: Props) {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <>{<Many todo={todo} p={props} />}<Comments todo={todo} first={props.first} /></>;\n}',
      },
    ],
  },
  TACTIQL1055: {
    title: 'Cannot see which function is passed for a callback that gets schema data',
    rule: 'Pass a function written here or declared in the project',
    explanation:
      'A function passed to a project component or function that calls it with schema data (`onSelect={(todo) => ...}`, ' +
      '`renderItem={renderRow}`) reads fields the query must fetch: the compiler finds those functions from where the ' +
      'callback is called, through every call of the component and every component that passes the callback on. A ' +
      'function picked at runtime (`props.handlers[kind]`), handed over in a spread the compiler cannot follow, passed to a ' +
      'component called through a variable or a wrapper written in the project, or passed on through too many components ' +
      'cannot be found that way, so what it reads would not be fetched. Nor can a function in the items of a list the code ' +
      'calls with schema data (`columns.map((column) => column.cell(todo))`) when the list is not a `const` holding a list ' +
      'written out that nothing adds to, or a list of another module handed to a table that calls its functions. A call with ' +
      'schema data of a function that may be one of several (`cells[key](todo)`) selects what each reads; one whose functions ' +
      'the compiler cannot follow (returned by a call, held in a `Map`, given to a callback by a function of the project) is ' +
      'this error, rather than a call of the first of them. A function of the project run through `.call()`, `.apply()` with ' +
      'a list written out, or `.bind()` whose result is only called is followed as the call it is; schema data handed as ' +
      '`this`, an `.apply()` list whose items cannot be seen, or what `.bind()` returns handed on is this error.',
    recipes: [
      {
        id: 'write-loader-in-place',
        when: 'A component lazy() or dynamic() makes is given schema data, and the compiler cannot read its loader',
        title: 'Write the loader with the path written out',
        before: "const path = '../soundness/pickedLazy';\nconst Widget = lazy(() => import(path).then((module) => ({ default: module.LazyWidget })));",
        after: "const Widget = lazy(() => import('../soundness/pickedLazy').then((module) => ({ default: module.LazyWidget })));",
        setup: "import { lazy } from 'react';\n{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Widget key={todo.id} todo={todo} />);\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'pass-function-written',
        when: 'The function passed is picked at runtime, or returned by a call',
        title: 'Pass a function written here, which calls the one picked with what it needs',
        before: '<Row todo={todo} onSelect={handlers[kind]!} />',
        after: '<Row todo={todo} onSelect={(picked) => handlers[kind]!(picked.id)} />',
        setup: ROW + 'export function Page({ handlers, kind }: { handlers: Record<string, (id: string) => void>; kind: string }) {\n' +
          "  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.id'],
      },
      {
        id: 'pass-callback-explicitly',
        when: 'The callback is in an object spread into the props that the compiler cannot see into',
        title: 'Pass the callback explicitly after the spread',
        before: '<Row todo={todo} {...getHandlers()} />',
        after: '<Row todo={todo} {...getHandlers()} onSelect={(picked) => select(picked.id)} />',
        setup: ROW + 'declare function getHandlers(): { onSelect: (todo: Todo) => void };\ndeclare function select(id: string): void;\n' + withTodo(),
        reads: ['Todo.id'],
      },
      {
        id: 'render-component-name',
        when: 'The component that calls the callback is rendered through a variable or a wrapper',
        title: 'Render the component by its name',
        before: '<Alias todo={todo} onSelect={(picked) => select(picked.id)} />',
        after: '<Row todo={todo} onSelect={(picked) => select(picked.id)} />',
        setup: ROW + 'const Alias = Row;\ndeclare function select(id: string): void;\n' + withTodo(),
        reads: ['Todo.id'],
      },
      {
        id: 'call-function-list',
        when: 'The function called with the data is returned by a library call',
        title: 'Call the function where its list or object is, by its key',
        before: 'String(pickFrom(cells, key)(todo))',
        after: 'String(cells[key](todo))',
        setup: 'const cells = { text: (todo: Todo) => todo.text, done: (todo: Todo) => todo.done };\n' +
          'declare function pickFrom<T>(holder: Record<string, T>, key: string): T;\n' +
          "export function Page({ key }: { key: keyof typeof cells }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'keep-a-key',
        when: 'The function is kept in state, a ref or a Map that is changed or handed on',
        title: 'Keep a key, and pick the function from an object written out',
        before: 'const ref = useRef(renders.text);\n  useEffect(() => keep(ref), []);\n  return todo && <p>{ref.current(todo)}</p>;',
        after: "const kind = useRef<keyof typeof renders>('text');\n  useEffect(() => keep(kind), []);\n  return todo && <p>{renders[kind.current](todo)}</p>;",
        setup: 'const renders = { text: (todo: Todo) => todo.text, done: (todo: Todo) => String(todo.done) };\n' +
          'declare function keep(ref: { current: unknown }): void;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'render-each-by-name',
        when: 'A JSX tag may be one of several components (picked at runtime, made by lazy() or another library function)',
        title: 'Render each component by its name where it is picked',
        before: 'const Widget = pick(widgets, kind);\nreturn <Widget todo={todo} />;',
        after: "return kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />;",
        setup: 'function DoneWidget({ todo }: { todo: Todo }) {\n  return <p>{String(todo.done)}</p>;\n}\n' +
          'function TextWidget({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n' +
          "const widgets = new Map([['done', DoneWidget], ['text', TextWidget]]);\ndeclare function pick<T>(from: Map<string, T>, key: string): T;\n" +
          "export function Page({ kind }: { kind: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n}",
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'render-typed-component',
        when: 'A JSX tag is what a function typed any returns (an import that does not resolve, a module without types)',
        title: 'Render each component by its name, or give the function a type',
        before: 'const Widget = choose(flag ? TextWidget : DoneWidget);\nreturn <Widget todo={todo} />;',
        after: 'return flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />;',
        setup: 'function DoneWidget({ todo }: { todo: Todo }) {\n  return <p>{String(todo.done)}</p>;\n}\n' +
          'function TextWidget({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n' +
          'const choose: any = (component: unknown) => component;\n' +
          "export function Page({ flag }: { flag: boolean }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n}",
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'bind-in-function',
        when: 'Schema data is bound to a function with .bind(), and what it returns is handed on rather than called there',
        title: 'Call the function with the data in a function written there',
        before: 'const run = show.bind(null, todo);',
        after: 'const run = () => show(todo);',
        setup: 'function show(todo: Todo) {\n  return todo.text;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n  return <button onClick={run}>Show</button>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'call-directly',
        when: 'The function is called through .apply() with a list whose items the compiler cannot see',
        title: 'Call the function directly',
        before: 'cells.text.apply(undefined, [todo].slice(0, 1) as [Todo])',
        after: 'cells.text(todo)',
        setup: 'const cells = { text: (todo: Todo) => todo.text };\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'write-holder-out',
        when: 'The list or object holding the functions is added to or changed after it is declared',
        title: 'Write every function where the list or object is declared, and make another one to add more',
        before: 'const columns = [{ cell: (todo: Todo) => todo.text as unknown }];\ncolumns.push({ cell: (todo: Todo) => todo.done });',
        after: 'const base = [{ cell: (todo: Todo) => todo.text as unknown }];\nconst columns = [...base, { cell: (todo: Todo) => todo.done as unknown }];',
        setup: '{{recipe}}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{columns.map((column) => String(column.cell(todo)))}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'declare-method-in-class',
        when: 'The method called is put on the value after it is made, by a prototype, a getter or a function written there that the compiler does not follow',
        title: 'Declare the method in a class and make an instance of it',
        before: 'const r = new Base();\nObject.setPrototypeOf(r, loadPrototype());',
        after: 'class Done extends Base {\n    override render(todo: Todo) {\n      return todo.done;\n    }\n  }\n  const r = new Done();',
        setup: 'class Base {\n  render(todo: Todo): unknown {\n    return todo.text;\n  }\n}\ndeclare function loadPrototype(): Base;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n  return <p>{String(r.render(todo))}</p>;\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'const-written-list',
        when: 'The list holding the functions is not a const of the project with its items written out',
        title: 'Hold the functions in a const list written out, or pass one written here',
        before: '<Table todo={todo} columns={getColumns()} />',
        after: '<Table todo={todo} columns={[{ cell: (t) => t.text }]} />',
        setup: 'type Column = { cell: (todo: Todo) => unknown };\n' +
          'function Table({ todo, columns }: { todo: Todo; columns: readonly Column[] }) {\n' +
          '  return <tr>{columns.map((column) => <td>{String(column.cell(todo))}</td>)}</tr>;\n}\n' +
          'declare function getColumns(): Column[];\n' + withTodo(),
        reads: ['Todo.text'],
      },
      {
        id: 'pass-fewer-times',
        when: 'The callback is passed on through more than 8 components or functions before it is called',
        title: 'Pass the callback on fewer times: render the component that calls it nearer to where it is written',
        before: 'function Row4({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row5 todo={todo} onSelect={onSelect} />;\n}',
        after: 'function Row4({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row9 todo={todo} onSelect={onSelect} />;\n}',
        setup: hops + 'declare function select(id: string): void;\n' + withTodo().replace('{{recipe}}', '<Row0 todo={todo} onSelect={(picked) => select(picked.id)} />'),
        reads: ['Todo.id', 'Todo.text'],
      },
      {
        id: 'call-items-here',
        when: 'A list of another module is handed to a function out of sight that calls its functions with the data',
        title: 'Call the functions of its items here, where the data is, and hand on the results',
        before: 'renderTable(todos, columns)',
        after: 'renderRows(todos.map((todo) => columns.map((column) => column.cell(todo))))',
        setup: "import { columns } from './columns';\n" +
          'declare function renderTable<T>(rows: T[], columns: { title: string; cell: (row: T) => unknown }[]): string;\n' +
          'declare function renderRows(rows: unknown[][]): string;\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  return {{recipe}};\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
    ],
  },
  TACTIQL1056: {
    title: 'A callback returns data it does not get through its parameters',
    rule: 'A callback returns data from its parameters',
    explanation:
      'When a component calls a callback and reads the result (`props.pick(todos).text`), those reads are added to what ' +
      'the component passed to the callback, which works when every function passed for it returns data it was called ' +
      'with (`(todos) => todos[0]`). A function that returns other data (from its own query, a variable around it, a ' +
      'function out of sight) returns something the component\'s reads cannot be added to.',
    recipes: [
      {
        id: 'return-from-parameters',
        when: 'A callback returns data it does not get through its parameters, and its result is read where it is called',
        title: 'Return data from what the callback is called with',
        before: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'export function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected} />;\n}',
        after: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'export function Page({ selectedId }: { selectedId: string }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={(all) => all.find((todo) => todo.id === selectedId)} />;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-in-callback',
        when: 'The callback has the data it means to return, and the caller only shows what it reads of it',
        title: 'Read the fields in the callback, and return what it reads',
        before: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected} />;\n}\n' +
          "export function Root() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Page selected={todo} />;\n}",
        after: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => string | undefined }) {\n  return <b>{pick(todos)}</b>;\n}\n" +
          'function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected.text} />;\n}\n' +
          "export function Root() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Page selected={todo} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1060: {
    title: 'startPages() is not given two inline functions',
    topic: 'pagination',
    rule: 'Write both functions inline',
    explanation:
      'The compiler builds the query of a paginated list from the page function, and computes its variables per page from ' +
      'the page parameter, so it has to see the function itself. The second function says which page comes next; the runtime ' +
      'runs it on every page it loads.',
    recipes: [
      {
        id: 'write-both-inline',
        title: 'Write both functions inline',
        before: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), next)',
        after: 'startPages(\n  (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n' +
          '  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n)',
        setup: 'declare const next: (page: { pageInfo: { endCursor: string | null } }) => string | null;\n' +
          'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1061: {
    title: 'An operation is started inside a startPages() function',
    topic: 'pagination',
    rule: 'Start other operations in the component',
    explanation:
      'The functions of startPages() run once per page, while rendering. Every page is read from the one query the page ' +
      'function is given, so starting another query, a mutation or a subscription there would start one per page.',
    recipes: [
      {
        id: 'start-in-component',
        title: 'Start the other operation in the component, and read the page from the query the page function is given',
        before: 'const feed = startPages((query, after: string | null = null) => {\n  const viewer = startQuery().viewer;\n  return { list: query.todoPages({ first: 10, after }), name: viewer?.name };\n}, (page) => (page.list.pageInfo.hasNextPage ? page.list.pageInfo.endCursor : null));\nreturn <p>{feed.pages.length}</p>;',
        after: 'const viewer = startQuery().viewer;\nconst feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));\nreturn <p>{viewer?.name}{feed.pages.length}</p>;',
        setup: 'export function Feed() {\n  {{recipe}}\n}',
        reads: ['User.name', 'PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1062: {
    title: 'The query root of a page is used other than to read from it',
    topic: 'pagination',
    rule: 'Read fields from a query root where it is given',
    explanation:
      'The page function is given the query root of one page. What it returns is the page, and the fields read from the root ' +
      'are what gets fetched; the root itself handed on or kept elsewhere would be the data of one page, read where the compiler ' +
      'does not follow it.',
    recipes: [
      {
        id: 'read-from-root',
        title: 'Read the fields in the page function, and return them',
        before: '(query, after: string | null = null) => ({ query, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1063: {
    title: 'A startPages() function has a shape the runtime cannot call',
    topic: 'pagination',
    rule: 'Page functions are plain, synchronous, of at most two parameters',
    explanation:
      'The page function is called as (query, pageParameter) and the second function as (page, pageParameter), once per page, ' +
      'while rendering. Rest parameters, more parameters, async functions and generators do not fit that.',
    recipes: [
      {
        id: 'plain-function',
        title: 'Take the query and the page parameter, and return synchronously',
        before: 'async (query, after: string | null = null) => query.todoPages({ first: 10, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1064: {
    title: 'The page function reads nothing from its query',
    topic: 'pagination',
    rule: 'Return from a page function what it reads',
    explanation:
      'Each page is one run of the query the page function reads from. A page function that returns nothing read from its ' +
      'query leaves nothing to fetch.',
    recipes: [
      {
        id: 'return-page-reads',
        title: 'Return what the page reads from the query',
        before: '(query, offset = 0) => offset',
        after: '(query, offset = 0) => query.todos({ limit: 10, offset })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1065: {
    title: 'The page parameter holds schema data',
    topic: 'pagination',
    rule: 'Make the page parameter a cursor, an offset or an id',
    explanation:
      'The page parameter becomes variables of the query that fetches each page, so it has to be something the server takes ' +
      'to find a page: a cursor, an offset or an id. Schema data cannot be sent as a variable.',
    recipes: [
      {
        id: 'pass-cursor',
        title: 'Pass the cursor or the id instead of the object',
        before: 'startPages((query, after: Todo | null = null) => query.todoPages({ first: 10, after: after?.id }), (page) => page.edges.at(-1)?.node)',
        after: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null))',
        setup: 'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1066: {
    title: 'refetch(), errorsOf(), isStale() or isRefreshing() is not given what startQuery() or startPages() returned',
    topic: 'pagination',
    rule: 'Give the helpers what startQuery() or startPages() returned',
    explanation:
      'refetch() runs the query that returned its argument again, and errorsOf(), isStale() and isRefreshing() tell of that ' +
      'query. The runtime knows which one only for the value startQuery() or startPages() returned (or a hook returned of it). ' +
      'Data read from a query, or received by a component, cannot tell which query it came from.',
    recipes: [
      {
        id: 'refetch-query',
        title: 'Refetch the query where it starts, and pass a callback down to a child that refreshes it',
        before: 'const todo = startQuery().todo({ id: \'1\' });\nreturn <button onClick={() => todo && refetch(todo)}>{todo?.text}</button>;',
        after: 'const query = startQuery();\nconst todo = query.todo({ id: \'1\' });\nreturn <button onClick={() => refetch(query)}>{todo?.text}</button>;',
        setup: 'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1070: {
    title: 'The optimistic value, remove or insert is not written where the compiler can read it',
    topic: 'mutations',
    rule: 'Write the value and options as literals in the call',
    explanation:
      'Every field written in an optimistic value is selected by the mutation, so the server answers with its own value for ' +
      'each of them, and the runtime finds each object written in it by its key fields. The compiler has to see the fields: ' +
      'a variable, a spread or a computed key hides them. A spread would also show everything else the object has. The same ' +
      'goes for the options around it, for `optimistic`, `remove` and `insert` alike (the compiler selects the key fields of ' +
      'the objects remove takes, and resolves the list insert names): options in a variable, a spread or a computed name ' +
      'whose type allows one of them could hide it, or replace the one written in the call after the compiler read it. One ' +
      'diagnostic names every option such a place may hold. A computed name the checker types as exactly one name ' +
      "(`const key = 'remove'`) is read as that name. Options whose type has none of them, like { context }, can be spread. " +
      'A value that depends on a condition is written as one: `c ? { ... } : { ... }`, `c ? { ... } : null` or `c && { ... }`, ' +
      'for the whole value, a nested object or an item of a list, each arm a literal the compiler checks alone.',
    recipes: [
      {
        id: 'literal',
        when: 'The optimistic value is a variable or an expression, not an object literal',
        title: "Write the value as a literal, or a condition between literals",
        before: "const patch = todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic: patch })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true } })",
      },
      {
        id: 'nested-literal',
        when: 'A nested object of the value is a variable, not a literal',
        title: "Write a nested object as a literal, or null",
        before: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user } })",
        after: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user ? { id: user.id, name: user.name } : null } })",
      },
      {
        id: 'spread',
        when: 'The value spreads an object',
        title: "Write the fields that change, and the id",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { ...todo, done: !todo.done } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })",
      },
      {
        id: 'variable',
        when: 'The value is held in a variable or a computed name',
        title: "Write the literal in the call instead of a variable",
        before: "const optimistic = { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'spread-options',
        when: 'The options spread an object whose type may hold optimistic, remove or insert',
        title: "Spread only options without an optimistic value",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true }, ...options })",
        after: "mutation.toggleTodo({ id: todo.id }, { context: options.context, optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'options',
        when: 'The options are a variable or have a computed name',
        title: "Write the options in the call, with plain names",
        before: "const options = { remove: todo };\nmutation.deleteTodo({ id: todo.id }, options)",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
    ],
  },
  TACTIQL1071: {
    title: 'An object in the optimistic value has no key fields',
    topic: 'mutations',
    rule: 'Write the key of the object that changes',
    explanation:
      'An optimistic value changes objects that are already on screen, found by their key fields (the keyFields config, `id` ' +
      'by default). An object of a type with key fields changes nothing without them. An object of a type without key ' +
      'fields, like a payload wrapper (`{ issue: Issue }`), is only the way to the keyed objects inside it: it can lead to ' +
      'them, but its own scalar fields are shown nowhere. An object that is being created has no id yet: show it in a list ' +
      'with `insert: { into, value }`.',
    recipes: [
      {
        id: 'key',
        when: 'The object changes one that exists: the mutation takes its key',
        title: "Write the id of the object that changes",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { text } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        id: 'insert-created',
        when: 'The mutation creates the object, which has no id yet',
        title: "Insert an object that is being created",
        before: "mutation.addTodo({ text }, { optimistic: { text, done: false } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'payload',
        when: 'The object is of a type without key fields (a payload wrapper)',
        title: "Write a payload wrapper as the path to the object inside it",
        before: "mutation.updateIssue({ id, title }, { optimistic: { clientMutationId: '1', issue: { title } } })",
        after: "mutation.updateIssue({ id, title }, { optimistic: { issue: { id, title } } })",
      },
    ],
  },
  TACTIQL1072: {
    title: 'The optimistic value does not say which type its object is',
    topic: 'mutations',
    rule: 'Write the __typename as a literal the field can return',
    explanation:
      'When the mutation returns an interface or a union, the object could be any of its types, and two types can share an ' +
      'id. The runtime finds the objects to change by typename and key fields, so a value for an abstract type writes its ' +
      '`__typename`: a string literal of one of the possible types, or the `__typename` of query data (`subject.__typename`), ' +
      'whose type is the names it can be: the compiler selects the fields for each and checks the value for each. A value ' +
      'typed `string` does not tell it which. A mutation that returns a scalar names the type of each object it changes with a ' +
      'string literal.',
    recipes: [
      {
        id: 'missing',
        when: 'The value of an interface or union has no __typename',
        title: "Write the __typename",
        before: "mutation.pin({ id: item.id }, { optimistic: { id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        id: 'literal',
        when: 'The __typename is not a string literal',
        title: "Write the __typename as a string literal",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: text, id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        id: 'wrong',
        when: 'The __typename names a type the field cannot return',
        title: "Write a type the field can return",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Label', id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
    ],
  },
  TACTIQL1073: {
    title: 'A field with arguments that returns objects with key fields, or one in a patch, is in the optimistic value',
    topic: 'mutations',
    rule: 'Leave the field out',
    explanation:
      'A field that takes arguments has a value per set of arguments. In an optimistic value, one that returns a scalar or an ' +
      'object without key fields can be written: `reactors: { totalCount: n }`, one value for every set of arguments, or ' +
      '`reactors: (args) => ({ totalCount: n })`, a value per set (TACTIQL1370 says which). One that returns objects with key ' +
      'fields returns other objects per set of arguments, which a value cannot pick; in a `patch`, none can be written. ' +
      'The field shows its new value when the mutation returns.',
    recipes: [
      {
        id: 'arguments',
        title: "Leave the field out",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true, comments: [] } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
    ],
  },
  TACTIQL1074: {
    title: 'The optimistic value writes a list of objects',
    topic: 'mutations',
    rule: 'Leave the list out, or change the objects in it',
    explanation:
      'An optimistic value changes objects on screen, found by their key fields. A list of objects in it is taken when it is ' +
      'written from the list itself, keeping some of its objects or putting them in another order (`todo.labels.filter(...)`, ' +
      '`.slice(...)`, `.toSorted(...)`, `.toReversed()`, `[...todo.labels].sort(...)`): those are references to objects already ' +
      'on screen, and each query shows the list from its own objects, found by their key fields (a `null` item keeps its ' +
      'place). A list with an object that is not in it is an insert: `insert: { into, value }` names the list and writes the ' +
      'new object. A list a mutation returns refreshes when it does. A list of objects without key fields under an object ' +
      'with them (`reactionGroups`) is a value of that object: it is written whole, as a list literal (spreading lists, ' +
      '`...(c ? [] : [{ ... }])`) or `xs.map((x) => ({ ... }))`, and replaces the list each query shows, so the compiler has ' +
      'to see its items (TACTIQL1370 checks them). ' +
      "A list of scalars, like tags: ['urgent'], is a plain value: it can be written, and replaces the list whole.",
    recipes: [
      {
        id: 'result',
        when: 'The mutation returns a list',
        title: "Leave the value out: the list refreshes when the mutation returns",
        before: "mutation.addTodos({ texts: [text] }, { optimistic: [{ id: temporaryId(), text }] })",
        after: "mutation.addTodos({ texts: [text] })",
      },
      {
        id: 'from-the-list',
        when: 'The list is written with objects that are not its own (copies of them, or new ones)',
        title: "Remove or reorder objects already in the list: write it from the list itself",
        before: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.map((label) => ({ id: label.id, name: label.name })).filter((label) => label.id !== id) } })",
        after: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.filter((label) => label.id !== id) } })",
      },
      {
        id: 'insert',
        when: 'An object is added to the list',
        title: "Add an object: insert it into the list",
        before: "mutation.labelTodo({ id: todo.id, name: text }, { optimistic: { id: todo.id, labels: [...todo.labels, { id: temporaryId(), name: text }] } })",
        after: "mutation.labelTodo({ id: todo.id, name: text }, { insert: { into: todo.labels, value: { id: temporaryId(), name: text } } })",
      },
      {
        id: 'field',
        when: 'A field of the value is a list of objects',
        title: "Or leave the list out: it shows what the mutation returns",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, labels: [] } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        id: 'keyless',
        when: 'The list is written from the list itself, and some of the types its objects can be have no key fields',
        title: "Objects without key fields cannot be found in each query's list: leave the list out",
        before: "mutation.reorderPins({ id: todo.id }, { optimistic: { id: todo.id, pins: todo.pins.toReversed() } })",
        after: "mutation.reorderPins({ id: todo.id })",
      },
      {
        id: 'whole',
        when: 'A list of objects without key fields is written some way the compiler cannot see the items of',
        title: 'Write the list as a list literal or xs.map((x) => ({ ... })): it replaces the list whole',
        before: "mutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: Array.from(todo.steps) } })",
        after: "mutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: todo.steps.map((step) => ({ text: step.text })).toReversed() } })",
      },
    ],
  },
  TACTIQL1075: {
    title: 'The optimistic value names a field the result does not have',
    topic: 'mutations',
    rule: 'Optimistic values hold only fields of the result type',
    explanation:
      'An optimistic value is shaped like the mutation\'s result: the object it returns, with the fields that change. A ' +
      'mutation that returns a scalar has no object to show, and a field its type does not have cannot be shown either. ' +
      'A patch of the root (`patch: { __typename: \'Query\', openCount: n }`) writes the root\'s own values: an object a ' +
      'root field returns is patched by its own type and key fields.',
    recipes: [
      {
        id: 'field',
        when: 'An optimistic value or patch names a field its type does not have',
        title: "Write fields of the type the mutation returns",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, isDone: true } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'root-object',
        when: 'A patch of the root writes a field whose value is an object',
        title: 'Patch the object by its own type and key fields',
        before: "mutation.archiveTodo({ id: todo.id }, { patch: { __typename: 'Query', viewer: { id: user!.id, name: 'Ada' } } })",
        after: "mutation.archiveTodo({ id: todo.id }, { patch: { __typename: 'User', id: user!.id, name: 'Ada' } })",
      },
    ],
  },
  TACTIQL1085: {
    title: 'A field is read on schema data that cannot have it',
    rule: 'Narrow data by __typename, to a type it can be',
    explanation:
      'The compiler selects a field on the schema types the value can be. A type predicate or assertion ' +
      '(`function isUser(x: unknown): x is User`), a cast or an intersection can give schema data a type it cannot be: ' +
      'a Todo is never a User, so `todo.name` after `if (isUser(todo))` reads a field no selection of a Todo can ' +
      'hold. The value would be undefined at runtime, so the read is an error rather than a field fetched for nothing. ' +
      'Narrowing a value of an abstract type to one of its members (`node` of type Node to User) is selected through an ' +
      'inline fragment and is fine.',
    recipes: [
      {
        id: 'check-typename',
        when: 'The data can be several schema types, and a type guard or cast gives it one it cannot be',
        title: 'Check __typename to tell which of its types it is, and read the fields that type has',
        before: 'result && isComment(result) ? result.body : null',
        after: "result && (result.__typename === 'Todo' ? result.text : result.name)",
        setup: 'declare function isComment(value: unknown): value is Comment;\n' +
          "export function Page() {\n  const result = startQuery().search({ text: 'a' })[0];\n  return <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'read-where-schema-has-it',
        when: 'The data is one schema type, and a type guard or cast gives it another',
        title: 'Read the field where the schema has it, through a field that leads to that type',
        before: 'if (todo && isUser(todo)) return <p>{todo.name}</p>;\nreturn null;',
        after: 'return <p>{todo?.author?.name}</p>;',
        setup: 'declare function isUser(value: unknown): value is User;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1090: {
    title: 'A definition is not a module-level const with an inline callback',
    rule: 'Define it as a module-level const, function inline',
    explanation:
      'defineQuery() is compiled into plain data: the operation built from the callback, and a function computing its ' +
      'variables from the argument. The compiler has to see the callback, and the definition has to be one value with one ' +
      'name: readers anywhere in the project find it by that name and add what they read to its operation. One made inside ' +
      'a function, a component or a factory would be a new definition, and a new cache entry, each time it runs.',
    recipes: [
      {
        id: 'define-top-level',
        when: 'A definition is made inside a function, a component or a factory',
        title: 'Define it at the top level of a module, and pass what changes as its argument',
        before: "export function Page({ id }: { id: string }) {\n  const one = defineQuery((query) => query.todo({ id }));\n  return <p>{startQuery(one)?.text}</p>;\n}",
        after: "const one = defineQuery((query, id: string) => query.todo({ id }));\nexport function Page({ id }: { id: string }) {\n  return <p>{startQuery(one, id)?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'write-inline',
        when: 'defineQuery() is given a function by name, or a function made by a call',
        title: 'Write the function inline in defineQuery()',
        before: "const read = (query: Query, id: string) => query.todo({ id });\nconst one = defineQuery(read);",
        after: 'const one = defineQuery((query, id: string) => query.todo({ id }));',
        setup: "{{recipe}}\nexport function Page({ id }: { id: string }) {\n  return <p>{startQuery(one, id)?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1091: {
    title: 'A definition takes more than one argument',
    rule: 'Pass several values as one object',
    explanation:
      'Every way of running a definition passes one argument after the definition: startQuery(issue, arg), ' +
      'api.preload(issue, arg), api.fetch(issue, arg). The callback is called as (query, arg) and returns synchronously.',
    recipes: [
      {
        id: 'one-object',
        title: 'Pass several values as one object',
        before: 'const page = defineQuery((query, limit: number, offset: number) => query.todos({ limit, offset }));',
        after: 'const page = defineQuery((query, { limit, offset }: { limit: number; offset: number }) => query.todos({ limit, offset }));',
        setup: '{{recipe}}\nexport function Page() {\n  return <p>{startQuery(page, { limit: 2, offset: 0 }).map((todo) => todo.text)}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1092: {
    title: 'A definition reads something other than its argument and module constants',
    rule: 'Read only the argument and module constants',
    explanation:
      'A definition runs outside components: in a loader, a hover handler, a Worker. The values its query is sent with are ' +
      'computed from its argument alone (and module constants and their members, `page.limit`), so that preloading and ' +
      'rendering with the same argument send the same request. State, signals, stores and properties of other objects are ' +
      'not known there, and could change without the definition knowing.',
    recipes: [
      {
        id: 'make-argument',
        title: 'Make the value the argument, and pass it where the definition runs',
        before: 'const list = defineQuery((query) => query.todos({ limit: limit.value }));\nexport function Page() {\n  return <p>{startQuery(list).length}</p>;\n}',
        after: 'const list = defineQuery((query, limit: number) => query.todos({ limit }));\nexport function Page() {\n  return <p>{startQuery(list, limit.value).length}</p>;\n}',
        setup: "import { signal } from '@preact/signals';\nconst limit = signal(3);\n{{recipe}}",
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1093: {
    title: 'An operation is started inside a definition or api.query()',
    rule: 'Read from the query root the definition is given',
    explanation:
      'The callback of defineQuery() or api.query() is the body of one operation, read from the query root it is given. ' +
      'startQuery(), startPages() or another definition inside it would be a second operation, started every time the ' +
      'data is read.',
    recipes: [
      {
        id: 'read-from-query',
        title: 'Read the data from the query root the definition is given',
        before: "const page = defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: startQuery().viewer }));",
        after: "const page = defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: query.viewer }));",
        setup: "{{recipe}}\nexport function Page() {\n  const data = startQuery(page, '1');\n  return <p>{data.todo?.text}{data.viewer?.name}</p>;\n}",
        reads: ['Todo.text', 'User.name'],
      },
    ],
  },
  TACTIQL1094: {
    title: 'Two definitions are the same query',
    rule: 'Run the definition that already asks for the same fields',
    explanation:
      'Every reader of a definition adds its fields to the definition\'s one operation, so one definition serves every ' +
      'component, loader and script that needs that data. A second definition that asks for the same root fields with ' +
      'the same arguments, computed the same way from its argument, is a second request and a second cache entry: a ' +
      'preload of one does not help a render of the other. Definitions whose arguments or conditions differ are different ' +
      'queries and are not reported, nor are two whose readers each read something the other\'s do not (a page and a ' +
      'hovercard on `node(id)`): separate definitions keep each from fetching the other\'s fields. Running the one that is kept and computing from its result what the other returned ' +
      'changes no result. (The compiler cannot tell when a component\'s own startQuery() repeats a definition: never ' +
      'write the query twice.)',
    recipes: [
      {
        id: 'run-existing',
        title: 'Import the definition that exists and run it',
        before: "const byId = defineQuery((query, id: string) => query.todo({ id }));\nexport function Page() {\n  return <p>{startQuery(byId, '1')?.text}</p>;\n}",
        after: "import { todo } from '../definitions/queries';\nexport function Page() {\n  return <p>{startQuery(todo, '1')?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1095: {
    title: 'A definition is run without its name',
    rule: 'Run a definition by its declared name',
    explanation:
      'startQuery(definition, arg), api.fetch() and api.watch() return what the definition\'s callback returns, and what ' +
      'is read from it is added to that definition\'s operation. The compiler finds the definition by its name: a const ' +
      'initialized with defineQuery(), imported or not. A definition passed in as a parameter or picked from an object at ' +
      'runtime could be any of them. api.preload() reads nothing and takes any definition.',
    recipes: [
      {
        id: 'run-by-name',
        title: 'Run the definition where it is named',
        before: "async function load(api: Api, definition: QueryDefinition<Todo | null, [string]>) {\n  return (await api.fetch(definition, '1'))?.text;\n}\nexport const loaded = (api: Api) => load(api, todo);",
        after: "async function load(api: Api) {\n  return (await api.fetch(todo, '1'))?.text;\n}\nexport const loaded = (api: Api) => load(api);",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\n{{recipe}}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1096: {
    title: 'Schema data is serialized without reading its fields',
    rule: 'Read the fields you send',
    explanation:
      'The compiler selects the fields code reads. console.log() prints every field the object has at runtime ' +
      '(JSON.stringify() and Response.json() are TACTIQL1351, and a library typed to take any value, postMessage() ' +
      'included, is TACTIQL1352: errors whatever else reads the data). When nothing else reads a ' +
      'field of the data, only its key fields are fetched, and the output silently lacks the rest. This is a warning, and ' +
      'only when this module selects nothing on the data, so logging data that is read anyway stays quiet. The data of a ' +
      'definition is fetched with what all its readers read, so there what is sent depends on the other readers.',
    recipes: [
      {
        id: 'send-fields',
        when: 'Data is logged or handed on whole, and nothing reads its fields',
        title: 'Send the fields you mean',
        before: 'console.log(startQuery().todos({ limit: 3 }));',
        after: 'console.log(startQuery().todos({ limit: 3 }).map((todo) => ({ text: todo.text })));',
        setup: 'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'pass-typed',
        when: 'The data is logged whole, where a function typed with its fields can take it',
        title: 'Pass it where it is typed with the fields it needs',
        before: 'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return <button onClick={() => console.log(todo)}>Log</button>;\n}',
        after: 'function logTodo(todo: { id: string; text: string }) {\n  console.log(todo);\n}\n' +
          'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return <button onClick={() => todo && logTodo(todo)}>Log</button>;\n}',
        setup: '{{recipe}}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1097: {
    title: 'api.query() is not given an inline function of the query root',
    rule: 'Give api.query() an inline function of the query root alone',
    explanation:
      'Each api.query() call is an operation of its own, built from what its function reads from the query root. The ' +
      'compiler has to see the function, which takes the query root only: values it needs come from around the call, ' +
      'where they are evaluated when the call runs.',
    recipes: [
      {
        id: 'write-inline',
        when: 'api.query() is given a function by name',
        title: 'Write the function inline, and capture the values it needs',
        before: 'const read = (query: Query) => query.todos({ limit });\nreturn api.query(read);',
        after: 'return api.query((query) => query.todos({ limit }));',
        setup: 'export async function load(client: Client, limit: number) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'query-root-only',
        when: 'The function takes more than the query root, or is async',
        title: 'Take the query root only and return what it reads; capture other values from around the call',
        before: 'return api.query(async (query) => query.todos({ limit }));',
        after: 'return api.query((query) => query.todos({ limit }));',
        setup: 'export async function load(client: Client, limit: number) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1098: {
    title: 'The listener of api.watch() is not written inline',
    rule: 'Write the listener of api.watch() inline',
    explanation:
      'What the listener reads from state.data is added to the definition\'s operation, as it is for any reader of a ' +
      'definition. The compiler follows an inline function; a listener passed by name could read anything.',
    recipes: [
      {
        id: 'write-inline',
        title: 'Write the listener inline, and hand on the values it reads',
        before: "return connect(client).watch(todo, 'a', listener);",
        after: "return connect(client).watch(todo, 'a', (state) => show(state.data?.text));",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\ndeclare function show(text: string | undefined): void;\n" +
          'function listener(state: WatchState<Todo | null>) {\n  show(state.data?.text);\n}\n' +
          'export function Watched(client: Client) {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1099: {
    title: 'A subscription of connect(client) is not read with for await',
    rule: 'Loop over the events with for await',
    explanation:
      'api.subscription.field(args) returns an async iterable of the events. The compiler selects what the body of a ' +
      'for await loop reads from each event; an iterator driven by hand, or a stream passed to another function or ' +
      'returned, could read anything. Breaking out of the loop (or returning from it) unsubscribes.',
    recipes: [
      {
        id: 'for-await',
        title: 'Loop over the events with for await',
        before: 'const events = api.subscription.todoAdded({})[Symbol.asyncIterator]();\nconst { value } = await events.next();\nreturn value?.text;',
        after: 'for await (const todo of api.subscription.todoAdded({})) {\n  return todo.text;\n}',
        setup: 'export async function first(client: Client) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1100: {
    title: '`errorsOf()` is given a query not started with `partial: true`',
    rule: 'Start the query with { partial: true }',
    explanation:
      'A query whose result has errors throws to the error boundary on its first load, also when the result carries ' +
      'partial data, and a later result with errors never replaces the data on screen. So the data of a query is never ' +
      'data with errors, and errorsOf() would always return nothing. Only a query started with { partial: true } shows ' +
      'data that came with errors (the fields that failed are null); errorsOf() returns those errors, by field names.',
    recipes: [
      {
        id: 'start-partial',
        when: 'The component means to show partial data and its errors',
        title: 'Start the query with { partial: true }',
        before: 'const query = startQuery();',
        after: 'const query = startQuery({ partial: true });',
        setup: 'export function Page() {\n  {{recipe}}\n  const viewer = query.viewer;\n  return <p>{viewer?.name}{errorsOf(query).length}</p>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'handle-in-boundary',
        when: 'The component only means to show that the query failed',
        title: 'Drop errorsOf(), and handle the error in the error boundary',
        before: 'export function Page() {\n  const query = startQuery();\n  return <p>{query.viewer?.name}{errorsOf(query).length}</p>;\n}',
        after: 'export function Page() {\n  const query = startQuery();\n  return <p>{query.viewer?.name}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1101: {
    title: 'A guard around a root field cannot be decided when the query starts (warning)',
    rule: 'Compute the condition before the query starts',
    explanation:
      'A query whose every root field is excluded by its conditions sends no request. A condition is evaluated where the ' +
      'query starts; one that cannot be (a function call, a value computed after the query starts) is left out, so the ' +
      'field is fetched regardless: the data is there whenever the read happens, but the request is sent even when the ' +
      'condition is false. This is a warning, not an error: the code works, it only sends more than it needs to.',
    recipes: [
      {
        id: 'compute-before',
        title: 'Compute the condition before the query starts',
        before: 'const query = startQuery();\nconst viewer = isTokenValid() ? query.viewer : null;',
        after: 'const signedIn = isTokenValid();\nconst query = startQuery();\nconst viewer = signedIn ? query.viewer : null;',
        setup: 'declare function isTokenValid(): boolean;\nexport function Page() {\n  {{recipe}}\n  return <p>{viewer?.name}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1102: {
    title: '`startQuery()` is called in a function that is neither a component nor a hook (warning)',
    rule: 'Start queries in components and hooks',
    explanation:
      'startQuery() and startPages() are hooks: they run while a component renders and follow the rules of hooks. Called in ' +
      'a plain function (an event handler, a loader, a helper whose name does not start with use), they compile, and then ' +
      'fail at runtime with an invalid hook call. To load data outside of rendering, define the query with defineQuery() and ' +
      'run it with connect(client) (api.fetch, api.preload); to share a query between components, put it in a hook whose name starts with use.',
    recipes: [
      {
        id: 'name-as-hook',
        title: 'Name the function as a hook, and call it while rendering',
        before: 'function loadViewer() {\n  return startQuery().viewer;\n}\nexport function Page() {\n  return <button onClick={() => show(loadViewer()?.name)}>Show</button>;\n}',
        after: 'function useViewer() {\n  return startQuery().viewer;\n}\nexport function Page() {\n  const viewer = useViewer();\n  return <button onClick={() => show(viewer?.name)}>Show</button>;\n}',
        setup: 'declare function show(name: string | undefined): void;\n{{recipe}}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1110: {
    title: 'A plain object passed to a component that reads fields with arguments',
    topic: 'testing',
    rule: 'Wrap the fixture in mock()',
    explanation:
      'Data made in the code (an object literal, a const holding one) may be passed to a component that receives ' +
      'schema data, in a test say: it selects nothing. But the compiled component reads a field with arguments by its ' +
      'response key (`todo.comments({ first: 3 })` compiles to `todo.comments_253c1bf9`), which a plain object does not ' +
      'have. `mock()` from @tactiql/runtime/testing answers those reads from the field it names: `{ comments: [...] }`, or ' +
      'a function of the arguments. `tactiql print --fixture <Component>` prints the object to start from.',
    recipes: [
      {
        id: 'wrap-in-mock',
        title: 'Wrap the fixture in mock()',
        before: "export const fixture = <Item todo={{ id: '1', text: 'Write tests', comments: [] } as unknown as Todo} />;",
        after: "export const fixture = <Item todo={mock<Todo>({ id: '1', text: 'Write tests', comments: [] })} />;",
        setup: "import { mock } from '@tactiql/runtime/testing';\n" +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}{todo.comments({ first: 2 }).length}</li>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Item todo={todo} />;\n}\n{{recipe}}",
        reads: ['Todo.comments'],
      },
    ],
  },
  TACTIQL1120: {
    title: 'A method of connect(client) is not called on it',
    rule: 'Call methods on what connect(client) returned',
    explanation:
      'The compiler finds the definition a call runs, and the callback of an ad-hoc query, at calls written as ' +
      'api.fetch(definition, arg), api.preload(...), api.watch(...) and api.query(...). A method taken off the object ' +
      '(const { fetch } = api, const load = api.fetch) and called later is a call the compiler does not see as one of ' +
      'these, so what is read from its result would not be fetched.',
    recipes: [
      {
        id: 'call-on-api',
        title: 'Call the method on what connect(client) returned',
        before: "const { fetch } = connect(client);\nreturn (await fetch(todo, '1'))?.text;",
        after: "const api = connect(client);\nreturn (await api.fetch(todo, '1'))?.text;",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\nexport async function load(client: Client) {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1125: {
    title: 'The optimistic value of a mutation that returns no object is not a typed patch',
    topic: 'mutations',
    rule: 'Name the object with __typename and its key fields',
    explanation:
      'A mutation that returns a scalar, like `deleteProject: Boolean`, has no object to show. Its optimistic value names ' +
      'the objects it changes instead: an object literal with a `__typename` (a string literal of an object type), its key ' +
      'fields and the fields to show, a list of them, or a list made with `xs.map((x) => ({ ... }))` (`flatMap`, after ' +
      '`filter` too) whose callback returns one such literal: every object of the list is patched, an empty list patches ' +
      'nothing, and an object named twice gets the fields of the last. The patch is held until the mutation settles; on ' +
      'success the queries that show those objects refetch, on failure the whole patch is taken back.',
    recipes: [
      {
        id: 'typename',
        when: 'An object of the patch has no __typename of an object type',
        title: 'Name the object with __typename and its key fields',
        before: "mutation.archiveTodo({ id: todo.id }, { optimistic: { done: true } })",
        after: "mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, done: true } })",
      },
      {
        id: 'literal',
        when: 'The patch, or an item of it, is not a literal or a map that returns one',
        title: 'Write each object as a literal, or map a list to one',
        before: "const read = (n: Notification) => ({ __typename: 'Notification' as const, id: n.id, read: true });\nmutation.markAllRead({ optimistic: unread.map(read) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
      {
        id: 'both',
        when: 'A mutation that returns no object is given both optimistic and patch',
        title: 'Keep patch, with every object in it',
        before: "mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, done: true }, patch: { __typename: 'User', id: user!.id, name: 'Ada' } })",
        after: "mutation.archiveTodo({ id: todo.id }, { patch: [{ __typename: 'Todo', id: todo.id, done: true }, { __typename: 'User', id: user!.id, name: 'Ada' }] })",
      },
    ],
  },
  TACTIQL1126: {
    title: 'remove does not name an object, or remove.from is not a list of a query or a feed',
    topic: 'mutations',
    rule: 'Remove query data, or a literal with __typename and key',
    explanation:
      '`remove` hides objects from every list on screen until the mutation settles and the lists have their new data. It ' +
      'finds them by typename and key fields, so it takes schema data read from a query (an object with a `__typename` the ' +
      'compiler knows), an object literal with a `__typename` string literal and the key fields, or an array of those. ' +
      '`remove: { from, value }` hides them from one list only: `from` is a list read from query data ' +
      '(`issue.labels({ first: 10 })`, a connection\'s `nodes` or `edges`) or what `startPages()` returned, resolved at ' +
      'compile time like `insert.into`.',
    recipes: [
      {
        id: 'feed',
        when: 'remove.from is not a list read from query data, nor a feed of startPages()',
        title: "Hide the object from every list, or name the list where it is read",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { from: todos.filter((each) => each.done), value: todo } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        id: 'object',
        when: 'The removed value has the key of query data, but no type',
        title: "Pass the object from the query",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { id: todo.id } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        id: 'typename-and-id',
        when: 'The removed value names no type, and no query data is at hand',
        title: "Or write its typename and id",
        before: "mutation.deleteTodo({ id }, { remove: { id } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        id: 'key',
        when: 'The removed object literal has a __typename but not its key fields',
        title: "Write the key fields of the object",
        before: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo' } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        id: 'keyless',
        when: 'The removed type has no key fields',
        title: "Leave remove out: the lists refresh when the mutation returns",
        before: "mutation.dismiss({ text }, { remove: { __typename: 'Banner', text } })",
        after: "mutation.dismiss({ text })",
      },
    ],
  },
  TACTIQL1127: {
    title: 'insert.into is not a list of a query',
    topic: 'mutations',
    rule: 'Insert into a list read from a query',
    explanation:
      '`insert.into` is resolved at compile time to the list it names: the parent object (by key), the field and its ' +
      'arguments, or a root field of a query, or a feed. It must be written as a field read of schema data (`list.todos`, ' +
      '`query.todos()`, `project.issues({ first: 10 })`; a connection, or its `nodes` or `edges`, nullable as the schema ' +
      'declares them: `issue.labels({ first: 10 })?.nodes`, found by the object that holds the connection, as the connection ' +
      'and edge types need no key), a feed from `startPages`, or a list a definition returns as ' +
      '`startQuery()` or `api.live()` handed it out (`timeline`, `data.messages`, `current.data.value`; the runtime finds ' +
      'where it shows), inside an object literal written in the call. An array made in code (`todos.filter(...)`, ' +
      '`feed.pages.flatMap(...)`, `list ?? []` written there) is in no query, so it cannot be found again, and a parent ' +
      'object without key fields cannot be found either.',
    recipes: [
      {
        id: 'literal',
        when: 'insert is a variable, not written in the call',
        title: "Write insert in the call",
        before: "const insert = { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } };\nmutation.addTodo({ text }, { insert })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'derived',
        when: 'insert.into is an array made in code',
        title: "Insert into the field read, not a derived array",
        before: "const open = todos.filter((each) => !each.done);\nmutation.addTodo({ text }, { insert: { into: open, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'field',
        when: 'insert.into is not a list of objects',
        title: "Name a list of objects",
        before: "mutation.addTodo({ text }, { insert: { into: query.viewer, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'keyless',
        when: 'The list belongs to an object without key fields',
        title: "Leave insert out: the list refreshes when the mutation returns",
        before: "mutation.addTodo({ text }, { insert: { into: query.board.todos, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text })",
      },
    ],
  },
  TACTIQL1128: {
    title: 'The arguments of insert.into do not trace to a query',
    topic: 'mutations',
    rule: 'Name the list the way the component reads it',
    explanation:
      'A list field with arguments has a list per set of arguments, and the runtime finds the list to insert into by its response key. ' +
      'Literals and constants give that key at compile time; other arguments are read like the query that shows the list reads them, ' +
      'with the same variables, so the read in insert.into has to be one the compiler traces to that query. The values the call ' +
      'passes go along, and the runtime inserts only into the lists whose queries have them (two lists with different limits ' +
      'each get their own inserts). A function call in the arguments is never moved to where a query starts, so no list on ' +
      'screen was read with its value.',
    recipes: [
      {
        id: 'call',
        title: "Pass the arguments the way the list is read: the same values, no call",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: Math.min(limit, 50) }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
    ],
  },
  TACTIQL1129: {
    title: 'insert.value is not an object of the list, or lacks a field the list reads',
    topic: 'mutations',
    rule: 'Insert a literal with every field the list reads',
    explanation:
      '`insert.value` is the object shown in the list while the mutation runs: an object literal with fields of the list\'s ' +
      'item type, its key fields (use `temporaryId()` for an object that has no id yet; a type without key fields cannot be ' +
      'inserted, as nothing tells the object shown from the one the server returns) and a `__typename` when the list ' +
      'holds an interface or union, or query data of the row\'s type (an existing label, read from a query), whose query ' +
      'has to select what the list\'s items read. A nested object is a literal or data from a query, like the current user; a list of ' +
      'objects is `[]`, a list of object literals or `xs.map((x) => ({ ... }))`, each item checked like the value. Fields ' +
      'with arguments cannot be written. The list `insert.into` names shows the value at once, so it has to have every field ' +
      'that list\'s items read (`null` or `[]` where the type allows them): a field left out is an error naming the component ' +
      'that reads it. Other lists of the same type show it where it has every field their items read. Into a connection\'s ' +
      'edges, the value is the edge\'s node: an edge field the page reads besides `node` and `cursor` has no value, and the ' +
      'insert is refused.',
    recipes: [
      {
        id: 'key',
        when: 'The new object has no key fields',
        title: "Give the new object a temporary id",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'fill',
        when: "The new object lacks a field the list's items read",
        title: "Write every field the list's items read: null or [] for what the new object has none of yet",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'data',
        when: 'Query data in the value does not select what the list reads',
        title: "Read what the list shows of query data where it comes from, or write it as a literal",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: viewer, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: { id: viewer.id, name: viewer.name }, labels: [] } } })",
      },
      {
        id: 'list',
        when: 'A list in the value is not [], literals, or a map that returns objects',
        title: "Write a list of objects as [], a list of literals, or a map that returns one",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        id: 'item',
        when: 'An item of an inserted list may be nothing',
        title: "Leave out the items that are not there, before the map",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => (name ? { id: temporaryId(), name } : null)) } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.filter((name) => name).map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        id: 'field',
        when: 'A field of the value is not on the item type',
        title: "Write fields of the list's item type",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, isDone: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'type',
        when: 'An object of an interface or union list names no type',
        title: "Say which type an object of an interface or union is",
        before: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { id: temporaryId(), text } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { __typename: 'Todo', id: temporaryId(), text } } })",
      },
      {
        id: 'literal',
        when: 'The inserted value is not an object literal',
        title: "Write the value as an object literal in the call",
        before: "const value = { id: temporaryId(), text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'keyless',
        when: 'The inserted object is of a type without key fields',
        title: "Leave insert out: the list refreshes when the mutation returns",
        before: "mutation.dismiss({ text }, { insert: { into: query.banners, value: { text } } })",
        after: "mutation.dismiss({ text })",
      },
      {
        id: 'spread',
        when: 'The inserted value spreads an object',
        title: "Write the fields one by one instead of spreading",
        before: "const draft = { text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), ...draft } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'edge',
        when: "The page reads a field of the connection's edges of their own (starredAt), which the value does not have",
        title: "Give the edge's own fields with insert.edge (node is the value, cursor the neighbour's), or leave insert out",
        before: "mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer } })",
        after: "mutation.addStar({ input: { starrableId: repository.id } }, { insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } } })",
      },
    ],
  },
  TACTIQL1271: {
    title: "A private cache's entry stale too soon to be prefetched (note)",
    topic: 'server-components',
    rule: "Give a 'use cache: private' that fetches a stale of 30 seconds or more",
    explanation:
      "A <Link prefetch> to a route with Partial Prefetching (a runtime prefetch) renders it as the visitor ahead of the " +
      "navigation, and holds what cookies and caches give. Next.js leaves a cache entry whose stale is under 30 seconds out " +
      "of every prefetch (MIN_PREFETCHABLE_STALE): a 'use cache: private' function that runs a definition (api.fetch, " +
      "api.preload) with such a cacheLife is asked when the visitor navigates, as if it were not cached. The note says the " +
      "stale where the compiler reads it: a number written in the call, a profile of Next.js or of next.config's cacheLife, " +
      "or, without a cacheLife() call, the default profile (experimental.staleTimes.static). Only a dev server says it, once " +
      "per place.",
    recipes: [
      {
        id: 'stale-30',
        title: 'Keep the entry 30 seconds or more',
        before: "async function Member() {\n  'use cache: private';\n  cacheLife({ stale: 10 });",
        after: "async function Member() {\n  'use cache: private';\n  cacheLife({ stale: 30 });",
      },
    ],
  },
  TACTIQL1295: {
    title: 'A feed is given both { next } and { previous }',
    topic: 'pagination',
    rule: 'A feed pages one way: { next } or { previous }',
    explanation:
      'startPages() and definePages() take, after the page function, the function that gives the parameter of the page after a ' +
      'page (`next`, or `{ next }`), or of the page before one (`{ previous }`, a list read from its end: a chat, a log). A feed ' +
      'that loads both ways around an entry in the middle is not built yet: start two feeds from that entry\'s cursor instead.',
    recipes: [
      {
        id: 'one-direction',
        title: 'Keep one direction; for both, start a second feed from the same cursor',
        before: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), {\n' +
          '  next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n' +
          '  previous: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n})',
        after: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), {\n' +
          '  next: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n})',
        setup: 'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1296: {
    title: 'An insert into a feed read from its end does not say which end',
    topic: 'mutations',
    rule: "Insert into a { previous } feed with at: 'end' (a new item) or at: 'start'",
    explanation:
      'A feed started with { previous } is read from its end (a chat, a log): its start is the oldest item loaded and its ' +
      'end the newest. A message sent belongs at the end, an item found before the oldest at the start, and a default ' +
      "would put one of them in the wrong place without a word, so the insert names it. at: 'end' shows the item at once, " +
      'after the newest, and with cursors asks the feed nothing again: the pages before it keep their boundaries. ' +
      "at: 'start' shows it once hasPrevious is false.",
    recipes: [
      {
        id: 'name-end',
        title: "Name the end: at: 'end' for a new item",
        before: "mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text } } })",
        after: "mutation.addTodo({ text }, { insert: { into: feed, value: { id: temporaryId(), text }, at: 'end' } })",
        setup: 'export function Chat() {\n  const mutation = startMutation();\n  const feed = startPages(\n    (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n    { previous: (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null) },\n  );\n  const send = (text: string) => {\n    {{recipe}};\n  };\n  return <ul>{feed.pages.flatMap((page) => page.edges).map((edge) => <li key={edge.node.id}>{edge.node.text}</li>)}\n    <li><button onClick={() => send(\'hi\')}>Send</button></li></ul>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1360: {
    title: 'An insert with refetch: false whose result has no object to take the row\'s place asks its list anyway (warning)',
    topic: 'mutations',
    rule: 'Insert with refetch: false where the mutation returns the new object, or leave refetch: false out',
    explanation:
      'With refetch: false, an insert asks nothing again: the object the mutation returns takes the inserted value\'s place, ' +
      'and the row stays where insert.at put it until the list is next asked. That object is what the mutation\'s field returns, ' +
      'or a field of it that is not a list (a payload\'s todo). A mutation that returns none of the list\'s type (a Boolean, a ' +
      'count, a list of them) leaves nothing to put there, and a row that would stay as the optimistic value wrote it, with its ' +
      'temporary id, is not shown as the server\'s: so its list is asked again whatever refetch says, and this warning says so. ' +
      'A value that is query data (value: label, an object read from a query) is the server\'s object already and needs none: no warning.',
    recipes: [
      {
        id: 'return-object',
        when: 'The schema has a mutation that returns the new object',
        title: 'Call the mutation that returns the new object',
        before: "mutation.addTodos({ texts: [text] }, { insert: { into: query.todos({ limit: 60 }), value: { id: temporaryId(), text } }, refetch: false })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 60 }), value: { id: temporaryId(), text } }, refetch: false })",
        setup: 'export function Todos() {\n  const query = startQuery();\n  const mutation = startMutation();\n  const todos = query.todos({ limit: 60 });\n  const add = (text: string) => {\n    {{recipe}};\n  };\n  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}\n    <li><button onClick={() => add(\'hi\')}>Add</button></li></ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'leave-refetch',
        when: 'No mutation returns an object of the list\'s type (a count, a Boolean)',
        title: 'Leave refetch: false out: the list is asked once the mutation succeeds',
        before: "mutation.clearCompleted({ insert: { into: todo.comments({ first: 60 }), value: { id: temporaryId(), body } }, refetch: false })",
        after: "mutation.clearCompleted({ insert: { into: todo.comments({ first: 60 }), value: { id: temporaryId(), body } } })",
        setup: 'export function Thread() {\n  const query = startQuery();\n  const mutation = startMutation();\n  const todo = query.todo({ id: \'t1\' });\n  if (!todo) return null;\n  const comment = (body: string) => {\n    {{recipe}};\n  };\n  return <ul>{todo.comments({ first: 60 }).map((each) => <li key={each.id}>{each.body}</li>)}\n    <li><button onClick={() => comment(\'hi\')}>Comment</button></li></ul>;\n}',
        reads: ['Comment.body'],
      },
    ],
  },
  TACTIQL1361: {
    title: 'The items of the list a subscription inserts into read a field with a value of their own query',
    topic: 'mutations',
    rule: 'Read the fields of a list events go into with literals or constants',
    explanation:
      'With `insert`, each event of a subscription goes into the list as the server\'s row, and nothing is asked: so the ' +
      'subscription selects every field the list\'s items read, in every query and fragment that reads the list, and the row ' +
      'shows as the others do. A field read with arguments goes into the subscription with the same arguments. A value of the ' +
      'reader\'s own query (a prop, state, a variable) is not the subscription\'s to ask with: the event would come without the ' +
      'field, and the row would show without it. Read the field with literals or constants, the same wherever it is read, or ' +
      'leave `insert` out and have each event refetch the queries that hold the type (`refetch: [\'Todo\']`).',
    recipes: [
      {
        id: 'constant',
        when: 'Every reader of the list can read the field with the same value',
        title: 'Read the field with a literal or a constant',
        before: 'todo.note({ locale })',
        after: "todo.note({ locale: 'en' })",
        setup: "export function Notes({ locale }: { locale: string }) {\n  const query = startQuery();\n  startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } });\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{{{recipe}}}</li>)}</ul>;\n}",
        reads: ['Todo.note'],
      },
      {
        id: 'refetch',
        when: 'The value is the reader\'s own (a prop, state), different from one screen to another',
        title: 'Or leave insert out: each event refetches the queries that hold the type',
        before: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { refetch: ['Todo'] })",
        setup: 'export function Notes({ locale }: { locale: string }) {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.note({ locale })}</li>)}</ul>;\n}',
        reads: ['Todo.note'],
      },
    ],
  },
  TACTIQL1362: {
    title: 'The events of a subscription have no object for its insert or remove',
    topic: 'mutations',
    rule: 'Insert or remove what each event is',
    explanation:
      '`insert` of a subscription puts each event\'s object into the list, and `remove: true` takes it out of every list on ' +
      'screen. That object is what the subscription\'s field returns, or a field of it that is not a list (a payload\'s ' +
      '`reply`), of the list\'s type, with key fields: the row is told from the rows the list has by its key, the config\'s ' +
      '`keys` for the type where it has one (`keys: { Reply: [\'slug\'] }`), and a type `keys` sets to `null` has none. An ' +
      'event that is a scalar has none either. `remove: \'Reply\'` takes each event as the ID of the Reply to remove, so the ' +
      'field returns a value of the type\'s one key field.',
    recipes: [
      {
        id: 'event-type',
        when: 'The events have no object of the list\'s type',
        title: 'Subscribe to the field whose events are the list\'s objects',
        before: "startSubscription().tick({ insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        setup: 'export function Added() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'event-remove',
        when: 'remove names no object the events are or name',
        title: 'Remove the object each event is, with remove: true',
        before: "startSubscription().tick({ remove: 'Todo' })",
        after: 'startSubscription().todoAdded({}, { remove: true })',
        setup: 'export function Removed() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'event-key',
        when: 'The list\'s type has no key (the config\'s keys sets it to null)',
        title: 'Leave insert out: each event refetches the list',
        before: "startSubscription().todoAdded({}, { insert: { into: query.todos({ limit: 60 }), at: 'end' } })",
        after: "startSubscription().todoAdded({}, { refetch: ['Todo'] })",
        setup: 'export function Added() {\n  const query = startQuery();\n  {{recipe}};\n  return <ul>{query.todos({ limit: 60 }).map((todo, index) => <li key={index}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1363: {
    title: 'An insert or remove with refetch: false into a connection whose count or cursors a page reads asks its list anyway (warning)',
    topic: 'mutations',
    rule: 'Leave refetch: false out where a page reads the count or cursors of the list beside its rows',
    explanation:
      'An insert into a connection writes a row: into `nodes` the object, into `edges` an edge with it as its node. What else ' +
      'the row changes is the server\'s to say: the connection\'s `totalCount` (any field of its own but its lists and ' +
      '`pageInfo`, which is left as the server gave it) and the row\'s cursor (an inserted edge has its neighbour\'s cursor, so ' +
      'a page built from it asks what it would have asked without the row). Where a page reads one of those beside the rows, ' +
      'the list is asked again once the mutation succeeds, whatever refetch says, so the count and the cursor are the ' +
      'server\'s; with refetch: false, this warning says so. A remove from one list (`remove: { from, value }`) is the same.',
    recipes: [
      {
        id: 'leave-refetch',
        when: 'A page reads the connection\'s count or its edges\' cursors beside the rows',
        title: 'Leave refetch: false out: the list is asked once the mutation succeeds',
        before: "mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 }), value: label }, refetch: false })",
        after: "mutation.addLabelsToLabelable({ input: { labelableId: issue.id, labelIds: [label.id] } }, { insert: { into: issue.labels({ first: 10 }), value: label } })",
      },
    ],
  },
  TACTIQL1364: {
    title: 'A subscription inserts into or removes from a connection whose count or cursors a page reads, and asks nothing (warning)',
    topic: 'mutations',
    rule: 'Refetch the list on each event, or read the count where no list the events change shows it',
    explanation:
      'A subscription\'s event goes into a list, or out of it, as the server\'s, and asks nothing again. What else the row changes ' +
      'is the server\'s to say: the connection\'s `totalCount` (any field of its own but its lists and `pageInfo`) and the row\'s ' +
      'cursor. A mutation\'s list is asked again for them once it succeeds (TACTIQL1363); an event has no request to do it, so a page ' +
      'that reads one of them beside the rows shows the count from before the events, and the neighbour\'s cursor, until the ' +
      'list is next asked (a refetch, a poll, new variables). This warning names the field and the page.',
    recipes: [
      {
        id: 'refetch-each-event',
        when: 'The count has to follow the events',
        title: 'Refetch the list on each event: refetch with the type of its rows',
        before: "subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' } })",
        after: "subscription.labelAdded({ labelable: issue.id }, { insert: { into: issue.labels({ first: 20 })?.nodes, at: 'end' }, refetch: ['Label'] })",
      },
      {
        id: 'count-elsewhere',
        when: 'The count can be read where no list the events change shows it',
        title: 'Read the count on a list the events do not change',
        before: "<p>{issue.labels({ first: 20 })?.totalCount} labels</p>",
        after: "<p>{issue.labelCount} labels</p>",
      },
    ],
  },
  TACTIQL1276: {
    title: 'An insert into a feed the compiler cannot follow to its startPages() is not checked (warning)',
    topic: 'mutations',
    rule: 'Provide the context it is read from, hand a feed down as a prop, or start it in a hook',
    explanation:
      'The value of `insert: { into: feed }` has to have every field the feed\'s items read, or the list cannot show it until ' +
      'the server answers (TACTIQL1129). The compiler finds those reads at the feed\'s startPages(): in the same module, through a ' +
      'hook that returns the feed, through the props it is handed down as, to every component that renders the one inserting, ' +
      'and through a context it is provided in, to every provider of the context. A feed it cannot follow there (kept in a ' +
      'store, read from a context no component of the project provides, a prop of a component nothing in the project renders) ' +
      'is inserted into unchecked, and this warning says so.',
    recipes: [
      {
        id: 'provide',
        when: 'The feed is read from a context no component of the project provides',
        title: 'Provide the context with the feed in the component that starts it',
        before: 'const feed = useContext(FeedContext)!;\nmutation.addTodo({ text }, { insert: { into: feed, value } });',
        after: '// where the feed starts:\nconst feed = useFeed();\nreturn <FeedContext value={feed}><Add /></FeedContext>;',
      },
      {
        id: 'hand-down',
        when: 'The feed is kept in a store, or handed to a component nothing in the project renders',
        title: 'Hand the feed down as a prop from the component that starts it',
        before: 'const feed = useStore(feedStore).value;\nmutation.addTodo({ text }, { insert: { into: feed, value } });',
        after: 'function Add({ feed }: { feed: Feed }) {\n  mutation.addTodo({ text }, { insert: { into: feed, value } });\n}\n// where the feed starts:\nconst feed = useFeed();\nreturn <Add feed={feed} />;',
      },
      {
        id: 'start-in-hook',
        when: 'The component inserting can start the feed itself',
        title: 'Or start the feed in a hook the component calls',
        before: 'const feed = useStore(feedStore).value;',
        after: 'const feed = useFeed(); // returns startPages(...)',
      },
    ],
  },
  TACTIQL1135: {
    title: 'A value every query computes for itself is not exported',
    rule: 'Export it',
    explanation:
      'A module-level const, signal or context a fragment reads in a field argument or guard is computed again where each ' +
      'query that includes the fragment starts, in the module of that query, which imports it. A binding its module does ' +
      'not export cannot be imported there.',
    recipes: [
      {
        id: 'export',
        title: 'Export it, so every query that renders the child can compute it',
        before: "const currency = signal<Currency>('USD');",
        after: "export const currency = signal<Currency>('USD');",
      },
    ],
  },
  TACTIQL1136: {
    title: 'A context read is not of a module-level context',
    rule: 'Create contexts once, at the top of a module',
    explanation:
      'A context the compiler follows (a value every query computes for itself, or schema data passed through a provider) ' +
      'is read where the query starts with the same useContext() call, so it must be one object the compiler can name: a ' +
      'module-level const made with createContext(). A context made in a component, passed as a prop or picked at runtime ' +
      'cannot be read there.',
    recipes: [
      {
        id: 'module-level-context',
        title: 'Create the context once, at the top of a module',
        before: "function useSizeContext() {\n  return createContext(32);\n}\nfunction Avatar({ user }: { user: User }) {\n  const Size = useSizeContext();\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}",
        after: "export const Size = createContext(32);\nfunction Avatar({ user }: { user: User }) {\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} />;\n}",
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1137: {
    title: 'A context is provided between the query and a read of it',
    rule: 'Provide the context above the component that starts the query',
    explanation:
      'A context read in a fragment\'s field argument or guard is computed where the query starts, from the context there. ' +
      'A provider of the same context between that component and the reader gives the reader another value, so the ' +
      'response would hold the field for the wrong one. The compiler reports the providers it sees on the way (components ' +
      'between, a hook\'s caller, a function or component the element is handed to as children or another prop, one inside ' +
      'the provider of the data around its reader, however far down and in whichever module; with a `value`, without one or with its props spread); the development ' +
      'check catches the others at the read, naming the context.',
    recipes: [
      {
        id: 'provide-above',
        when: 'A provider of the context is between the component that starts the query and the reader',
        title: 'Provide the context above the component that starts the query',
        before: "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <Locale value=\"fr\">{todo && <Note todo={todo} />}</Locale>;\n}",
        after: "function TodoPage() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Note todo={todo} />;\n}\n" +
          'export function Page() {\n  return <Locale value="fr"><TodoPage /></Locale>;\n}',
        setup: "import { createContext, useContext } from 'react';\nexport const Locale = createContext('en');\n" +
          'function Note({ todo }: { todo: Todo }) {\n  return <i>{todo.note({ locale: useContext(Locale) })}</i>;\n}\n{{recipe}}',
        reads: ['Todo.note'],
      },
      {
        id: 'pass-as-prop',
        when: 'The reader can take the value as a prop instead of reading the context',
        title: 'Or pass the value as a prop',
        before: 'function Note({ todo }: { todo: Todo }) {\n  return <i>{todo.note({ locale: useContext(Locale) })}</i>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <Locale value=\"fr\">{todo && <Note todo={todo} />}</Locale>;\n}",
        after: 'function Note({ todo, locale }: { todo: Todo; locale: string }) {\n  return <i>{todo.note({ locale })}</i>;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Note todo={todo} locale=\"fr\" />;\n}",
        setup: "import { createContext, useContext } from 'react';\nexport const Locale = createContext('en');\n{{recipe}}",
        reads: ['Todo.note'],
      },
    ],
  },
  TACTIQL1138: {
    title: 'A context is read where a query starts outside components',
    rule: 'Pass the value as the definition\'s argument',
    explanation:
      'A value read from a context in a fragment\'s field argument is computed where the query starts. A definition ' +
      '(defineQuery) runs outside components (api.preload, api.fetch, a route loader), and so do api.query(), mutations ' +
      'and subscriptions sent from a handler: no context can be read there. Module-level consts and signals are fine.',
    recipes: [
      {
        id: 'definition-argument',
        title: 'Make the value part of the definition\'s argument, and read the field in the definition',
        before: "const viewer = defineQuery((query) => query.viewer);\nfunction Avatar({ user }: { user: User }) {\n  return <img src={user.avatar({ size: useContext(Size) }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery(viewer);\n  return user && <Avatar user={user} />;\n}',
        after: 'const avatar = defineQuery((query, size: number) => query.viewer?.avatar({ size }));\n' +
          "export function Page() {\n  const size = useContext(Size);\n  const src = startQuery(avatar, size);\n  return <img src={src ?? ''} />;\n}",
        setup: "import { createContext, useContext } from 'react';\nconst Size = createContext(32);\n{{recipe}}",
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1139: {
    title: 'Schema data passed through a context cannot be followed',
    rule: 'Provide query data from a module-level context',
    explanation:
      'What components read from a context holding schema data is added to the query of every provider of that context. ' +
      'That needs every provider in sight with a value the compiler can trace (query data, an object literal or useMemo ' +
      'holding it, a fragment prop), and a default that holds no data (null or undefined): a reader with no provider above ' +
      'it gets the default. A context used as a value (passed on, put in a list, given to createElement) may be provided ' +
      'where the compiler cannot see it.',
    recipes: [
      {
        id: 'provide-query-data',
        when: 'A provider\'s value is not query data the compiler can follow (state, a call, a prop that is not a fragment)',
        title: 'Provide query data, or an object literal or useMemo holding it',
        before: 'const [viewer] = useState<User | null>(null);',
        after: 'const viewer = startQuery().viewer;',
        setup: "import { createContext, useContext, useState } from 'react';\n" +
          'const Session = createContext<{ viewer: User | null } | null>(null);\n' +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n' +
          'export function Page() {\n  {{recipe}}\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'give-context-default',
        when: 'The context\'s default value holds schema data, which a reader outside every provider would read',
        title: 'Give the context a default without data: null or undefined',
        before: 'const Session = createContext<{ viewer: User | null }>({ viewer: guest });',
        after: 'const Session = createContext<{ viewer: User | null } | null>(null);',
        setup: "import { createContext, useContext } from 'react';\ndeclare const guest: User;\n{{recipe}}\n" +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'provide-read-context',
        when: 'The context is used as a value (put in a list, passed on, given to createElement), so it may be provided out of sight',
        title: 'Provide the context in JSX and read it with useContext, by its name',
        before: 'const providers = [Session];\nexport function Page() {\n  const viewer = startQuery().viewer;\n  const [Provider] = providers;\n  return <Provider value={{ viewer }}><Name /></Provider>;\n}',
        after: 'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Session value={{ viewer }}><Name /></Session>;\n}',
        setup: "import { createContext, useContext } from 'react';\n" +
          'const Session = createContext<{ viewer: User | null } | null>(null);\n' +
          'function Name() {\n  return <b>{useContext(Session)?.viewer?.name}</b>;\n}\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'import-by-name',
        when: 'The context is reached through a namespace import, where its providers and readers are not looked for',
        title: 'Import the context by its name',
        before: "import * as Contexts from '../context/viewer';\nexport function Page() {\n  const viewer = startQuery().viewer;\n  return <Contexts.ViewerContext value={{ viewer, signOut() {} }}><Name /></Contexts.ViewerContext>;\n}",
        after: "import { ViewerContext } from '../context/viewer';\nexport function Page() {\n  const viewer = startQuery().viewer;\n  return <ViewerContext value={{ viewer, signOut() {} }}><Name /></ViewerContext>;\n}",
        setup: "import { useContext } from 'react';\nimport { ViewerContext as Viewer } from '../context/viewer';\n" +
          'function Name() {\n  return <b>{useContext(Viewer)?.viewer?.name}</b>;\n}\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'write-consumer-function',
        when: 'The child of a <Context.Consumer> is a function the compiler cannot follow to its code',
        title: 'Write the function in place, or read the context with useContext',
        before: '<Author.Consumer>{renderers[kind]!}</Author.Consumer>',
        after: '<Author.Consumer>{(user) => user?.name}</Author.Consumer>',
        setup: "import { createContext } from 'react';\nconst Author = createContext<User | null>(null);\n" +
          'declare const renderers: Record<string, (user: User | null) => string | undefined>;\n' +
          'function Byline({ kind }: { kind: string }) {\n  return {{recipe}};\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return <Author value={viewer}><Byline kind="short" /></Author>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1145: {
    title: 'A live query is not bound to a module-level const',
    rule: 'Bind a live query to a module-level const',
    explanation:
      'What is read from a live query is added to its definition\'s operation, so the compiler finds every reader by the name ' +
      'that holds it: a module-level const, followed into every module that imports it. A live query made in a component, a ' +
      'function or a list has no such name, and what is read from it would not be fetched. With a client per request (a ' +
      'server render), the query belongs in that request: api.fetch(), api.watch(), or startQuery() in a component.',
    recipes: [
      {
        id: 'module-level-const',
        title: 'Bind it to a module-level const, with the argument as a signal',
        before: 'function Detail({ id }: { id: string }) {\n  const todo = api.live(todoQuery, id);\n}',
        after: 'export const selected = signal(\'1\');\nexport const todo = api.live(todoQuery, selected);',
      },
    ],
  },
  TACTIQL1146: {
    title: 'The argument of a live query is neither a value nor a signal',
    rule: 'Pass a value or the signal itself',
    explanation:
      'api.live() runs the definition again when a signal argument changes. Reading the signal (selected.value) when the module ' +
      'loads passes the value it has then, and the query never follows it; a function is not called for its value.',
    recipes: [
      {
        id: 'pass-signal',
        when: 'The argument reads a signal\'s value when the module loads',
        title: 'Pass the signal itself',
        before: 'export const todo = api.live(todoQuery, selected.value);',
        after: 'export const todo = api.live(todoQuery, selected);',
      },
      {
        id: 'computed-argument',
        when: 'The argument is a function, or computes a value from signals once',
        title: 'Derive the argument in computed()',
        before: 'export const todo = api.live(todoQuery, () => ({ id: selected.value }));',
        after: 'export const todo = api.live(todoQuery, computed(() => ({ id: selected.value })));',
      },
    ],
  },
  TACTIQL1147: {
    title: 'api.live() needs signals: true',
    rule: 'Turn the option on',
    explanation:
      'Live queries are signals of @preact/signals-core. Only with signals: true in tactiql.config.ts does the generated module take ' +
      'connect from @tactiql/runtime/signals, whose api has live(); without it, an app that does not use signals never loads them.',
    recipes: [
      {
        id: 'turn-option',
        title: 'Turn the option on',
        before: 'export default defineConfig({ schema: \'./schema.graphql\' });',
        after: 'export default defineConfig({ schema: \'./schema.graphql\', signals: true });',
      },
    ],
  },
  TACTIQL1148: {
    title: 'A live query is handed somewhere the compiler cannot follow',
    rule: 'Read it in a component, an effect or a computed',
    explanation:
      'Every read of a live query\'s data is added to its definition\'s operation. The compiler follows its data into components, ' +
      'hooks, effects, computed signals and functions of the project, in any module; a live query put in an object, stored in a ' +
      'variable that can change, returned, read under a computed key or passed to a function of a package is out of its sight, ' +
      'and what is read there would not be fetched.',
    recipes: [
      {
        id: 'read-where-followed',
        when: 'The live query is handed whole to code the compiler cannot follow',
        title: 'Read the data where it is used',
        before: 'register({ todo });',
        after: 'effect(() => register({ text: todo.data.value?.text }));',
      },
      {
        id: 'hand-on-needed',
        when: 'Other code needs some of its data',
        title: 'Hand on only what is needed, in a computed',
        before: 'export const current = { todo };',
        after: 'export const author = computed(() => ({ name: todo.data.value?.author?.name }));',
      },
    ],
  },
  TACTIQL1149: {
    title: 'A field argument computed from the live query that fetches it',
    rule: 'Read it with a second definition',
    explanation:
      'A live query computes its variables before it sends its request, and again when a signal they read changes. A field ' +
      'argument read from its own data (or its loading and error signals) would be needed before the data is there, and would ' +
      'change the request each time the answer changes it: a query cannot depend on its own result. Fetch the field in a second ' +
      'query that takes the value as its argument, run on the first one\'s data. (A condition on them is not an error: the field ' +
      'is fetched whatever it says.)',
    recipes: [
      {
        id: 'second-definition',
        title: 'A second definition, run on the first one\'s data',
        before: 'current.data.value?.comments({ first: current.data.value?.tags.length })',
        after:
          'export const commentsQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n' +
          'export const comments = api.live(commentsQuery, computed(() => ({ id: selected.value, first: current.data.value?.tags.length ?? 0 })));',
      },
    ],
  },
  TACTIQL1150: {
    title: 'A feed definition is run for one result, or a definition read page by page',
    rule: 'Read a feed definition with startPages(), api.pages(), api.preload() or api.live(), and a definition of one result with the others',
    explanation:
      'definePages() defines a list read page by page: startPages(definition, arg) reads it in a component, api.pages() in a ' +
      'loop, api.preload() its first page and api.live() as signals. startQuery(), api.fetch() and api.watch() run a definition ' +
      'of defineQuery() for one result, and its callback has no next page. Each takes the kind it reads.',
    recipes: [
      {
        id: 'start-pages',
        when: 'A component runs a feed definition with startQuery()',
        title: 'Read a feed definition page by page',
        before: 'const feed = startQuery(todoFeed, filter);',
        after: 'const feed = startPages(todoFeed, filter);',
        setup: "const todoFeed = definePages((query, after: string | null = null, status: Status | null = null) => query.todoPages({ first: 10, after, status }), " + NEXT + ');\n' +
          'export function Feed({ filter }: { filter: Status | null }) {\n  {{recipe}}\n  return <p>{feed.loading ? "Loading" : "Loaded"}</p>;\n}',
      },
      {
        id: 'pages-loop',
        when: 'Code outside components runs a feed definition with api.fetch() or api.watch()',
        title: 'Read every page outside components',
        before: 'const page = await api.fetch(todoFeed, filter);',
        after: 'for await (const page of api.pages(todoFeed, filter)) {\n  for (const edge of page.edges) console.log(edge.node.text);\n}',
        setup: "const todoFeed = definePages((query, after: string | null = null, status: Status | null = null) => query.todoPages({ first: 10, after, status }), " + NEXT + ');\n' +
          'export async function load(client: Client, filter: Status | null) {\n  const api = connect(client);\n  {{recipe}}\n}',
      },
    ],
  },
  TACTIQL1185: {
    title: 'A hook in a server component',
    topic: 'server-components',
    rule: 'Await data in server components; start queries in client ones',
    explanation:
      'With serverComponents on, a module is a server component unless it, or a module on every import path to it, ' +
      "starts with 'use client' (React's rule). Server components run once per request and have no hooks or state: " +
      'startQuery(), startPages(), startMutation(), startSubscription() and useAction() cannot run there. The check is by ' +
      'function: one a route exports or re-exports, a server action (the exports of a \'use server\' module, or a function ' +
      'whose body starts with \'use server\', whoever imports it), or one a server component calls or renders through the ' +
      'project\'s functions and components. In a Next.js project the routes are the route files by their place (page, layout, route, proxy, ' +
      'instrumentation, ..., under app/ with the pageExtensions and distDir of next.config.*), whoever else imports them; ' +
      'elsewhere, the modules nothing in the project imports but tests, and the files serverComponents.entries names. ' +
      'Values on the way are followed: a constant object\'s member (tabs.a, tabs[key]), cond ? A : B, a component passed as ' +
      'a prop or an argument and rendered where it is received, what a higher-order function returns or renders, memo(A), ' +
      'forwardRef(A), createElement(A), what a library function is handed (items.map(Row)), and lazy loading (await import(), ' +
      'lazy(() => import()), next/dynamic without ssr: false). Not followed: a component ' +
      'kept where only the run decides (a let assigned later, an array or a Map filled at run time); React reports that one.',
    recipes: [
      {
        id: 'await-in-server',
        when: 'The server component only shows the data',
        title: 'Await the definition in the server component, and pass the data on as props',
        before: 'export default function Page({ id }) {\n  const todo = startQuery(todoById, id);',
        after: 'export default async function Page({ params }) {\n  const todo = await getApi().fetch(todoById, (await params).id);',
      },
      {
        id: 'use-client',
        when: 'The component needs live data, mutations or state',
        title: 'Make the module a client component',
        before: "import { startQuery } from './graphql';",
        after: "'use client';\nimport { startQuery } from './graphql';",
      },
    ],
  },
  TACTIQL1186: {
    title: 'A client made once for every request of a server',
    topic: 'server-components',
    rule: 'Make the client per request, with cache()',
    explanation:
      'A server module is loaded once per process, so a client made at its top level serves every request: its cache ' +
      'hands one user\'s data to the next, and <Hydrate> sends it to every browser. Make a client per request with ' +
      "React's cache(), which keeps one per request.",
    recipes: [
      {
        id: 'cache-per-request',
        title: "Wrap it in React's cache()",
        before: 'export const api = connect({ url: process.env.API_URL! });',
        after: "import { cache } from 'react';\nexport const getApi = cache(() => connect({ url: process.env.API_URL! }));",
      },
    ],
  },
  TACTIQL1270: {
    title: "A client flagged as the visitor's made where no visitor is known",
    topic: 'auth',
    rule: "Flag only a client made per request from the visitor's cookies or headers",
    explanation:
      "connect({ ..., clientComponentsAsVisitor: true }) says the client's options (fetchOptions, fetch, exchanges) are the " +
      "signed-in visitor's of this request: <Hydrate> lends them to the server's HTML pass, which sends client components' " +
      'queries with them. A client made at a module\'s top level serves every request, and one made in a function that ' +
      'neither reads cookies() or headers() nor takes a request rarely holds a visitor\'s credentials: often the server\'s ' +
      'own token, which must never be lent to what a browser asked for. At run time <Hydrate> refuses such a client when it ' +
      'sees it in two requests or in a prerender; this finds it before. Read the visitor where the client is made, or drop ' +
      'the flag (an api with the server\'s own token never has it).',
    recipes: [
      {
        id: 'per-request',
        when: 'The client is made once, when the module loads, for every request',
        title: 'Make it per request, from the request\'s cookies',
        before: "export const api = connect({\n  url,\n  fetchOptions: { headers: { authorization: `Bearer ${token}` } },\n  clientComponentsAsVisitor: true,\n});",
        after:
          "import { cache } from 'react';\nimport { cookies } from 'next/headers';\n\nexport const getApi = cache(async () => {\n" +
          "  const token = (await cookies()).get('session')?.value;\n  return connect({\n    url,\n" +
          "    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },\n    clientComponentsAsVisitor: true,\n  });\n});",
      },
      {
        id: 'drop-flag',
        when: 'The client is made in a function that reads no request: often one with the server\'s own token',
        title: "An api with the server's own token: no flag",
        before: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } }, clientComponentsAsVisitor: true }),\n);",
        after: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),\n);",
      },
    ],
  },
  TACTIQL1160: {
    title: 'Schema data typed any',
    rule: 'Never type schema data any',
    explanation:
      'The compiler fetches the fields code reads from schema data, which it knows by its type. Typed any (an annotation on ' +
      'the const that holds it, a cast, a parameter typed any that gets it), a value is no longer schema data to the type ' +
      'checker: the fields read from it after that cannot be followed back to the query, and only its key fields are ' +
      'fetched. Keep the type the generated module gives it, or leave the annotation out and let it be inferred. The same ' +
      'holds for what a function typed any returns where it is handed schema data (directly, or as what a function it is ' +
      'given returns): an import that does not resolve, a name its module does not export, a package declared without ' +
      'types, a value annotated any. A JSX element is a call of its component: a tag typed so that is given schema data ' +
      'is the same, and so is data handed as a prop its component\'s props do not have (or a property of an object an ' +
      'argument\'s type does not have), which inside the component is not schema data to the type checker. A parameter or prop is typed any when the checker types it so: written `any`, with no type (implicit ' +
      'any), or typed by a name that does not resolve. Any inside the type counts as any: a list of any (any[], [any]), Promise<any>, a type ' +
      'argument (useState<any[]>), a narrowing to one (Array.isArray makes a readonly list of the generated module any[]). ' +
      'Data handed to code out of sight that takes any or unknown and whose result is not ' +
      'used (JSON.stringify, a library) is another matter: TACTIQL1096.',
    recipes: [
      {
        id: 'remove-any',
        when: 'Schema data is cast to any or to a type with any in it (any[], [any], Promise<any>), or a variable that holds it is annotated so',
        title: 'Leave out the annotation or the cast',
        before: 'const todos: any = startQuery().todos({ limit: 10 });',
        after: 'const todos = startQuery().todos({ limit: 10 });',
        setup: 'export function Page() {\n  {{recipe}}\n  return <ul>{todos.map((todo: Todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'remove-never-cast',
        when: 'Schema data is cast to never on its way into a library function',
        title: 'Pass the data without the cast',
        before: 'const groups: Partial<Record<string, Todo[]>> = Object.groupBy(todos as never, (todo: Todo) => String(todo.done));',
        after: 'const groups: Partial<Record<string, Todo[]>> = Object.groupBy(todos, (todo) => String(todo.done));',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n  return <ul>{(groups.true ?? []).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'type-callee',
        when: 'A function typed any is handed schema data and what it returns is used',
        title: 'Give the function a type that says what it returns',
        before: 'const keep: any = (make: () => unknown) => make();\nconst first = keep(() => todos[0]);',
        after: 'const keep = <T,>(make: () => T): T => make();\nconst first = keep(() => todos[0]);',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n  return <p>{first?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'type-component',
        when: 'A component typed any (an import that does not resolve, a name its module does not export, a package declared without types) is given schema data',
        title: 'Render a component with a type',
        before: 'declare const Row: any;',
        after: 'function Row({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'declare-prop',
        when: 'Schema data is handed as a prop the component\'s props do not have, or as a property the parameter\'s type does not have',
        title: 'Declare the prop with the generated type',
        before: 'function Row({ label, todo }: { label: string }) {\n  return <li>{label}: {todo.text}</li>;\n}',
        after: 'function Row({ label, todo }: { label: string; todo: Todo }) {\n  return <li>{label}: {todo.text}</li>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row label=\"Todo\" todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'type-parameter',
        when: 'A parameter that gets schema data is typed any',
        title: 'Type the parameter with the generated type',
        before: 'function describe(todo: any) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'annotate-parameter',
        when: 'A parameter with no type (implicit any) gets schema data',
        title: 'Give the parameter the type of what it is handed',
        before: 'function describe(todo) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'fix-type',
        when: 'A parameter that gets schema data is typed with a name that does not resolve (a misspelt type, an import its module does not export), which the checker types any',
        title: 'Fix the name of the type, or its import',
        before: 'function describe(todo: Todos) {\n  return todo.text;\n}',
        after: 'function describe(todo: Todo) {\n  return todo.text;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'narrowed-any',
        when: 'Schema data is narrowed to a type with any in it: Array.isArray on a list of the generated module (readonly), a predicate x is any[]',
        title: 'Read the list as it is typed, without narrowing it',
        before: 'return <ul>{Array.isArray(todos) && todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;',
        after: 'return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;',
        setup: 'export function Page() {\n  const todos = startQuery().todos({ limit: 10 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1215: {
    title: 'Schema data typed unknown is cast or narrowed back',
    rule: 'Type the parameter with what it reads',
    explanation:
      'A parameter or variable typed unknown (or object) says nothing about the fields it holds, so the caller passing schema ' +
      'data selects none of them for it. Casting it back (value as Todo) or narrowing it with a type predicate tells the type ' +
      'checker what it is, but fetches nothing: no query knows which fields are read after the cast, and they are not in the ' +
      'response. Type it with the generated type, or with the fields it reads, so the caller selects them.',
    recipes: [
      {
        id: 'type-with-reads',
        title: 'Type the parameter with the fields it reads',
        before: 'function describe(todo: unknown) {\n  return (todo as Todo).text;\n}',
        after: "function describe(todo: Pick<Todo, 'text'>) {\n  return todo.text;\n}",
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{describe(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1161: {
    title: 'A helper is given a result of a definition that may not be an object, away from where it starts',
    rule: 'Ask about the const startQuery() returned',
    explanation:
      'errorsOf(), isStale(), isRefreshing() and refetch() find what they ask about by the value startQuery() returned. Called on the name a ' +
      'const declares with startQuery(definition, arg), they are compiled against that call, whatever the definition returns. ' +
      'Anywhere else (a prop, what a hook returned, another variable) they get only the value, and a string, a number or null ' +
      'cannot tell which query it came from: the helper would find nothing.',
    recipes: [
      {
        id: 'call-on-const',
        when: 'The helper is given a copy of the result, or a name declared with let',
        title: 'Call the helper on the const declared with startQuery()',
        before: 'export function Page() {\n  let name = startQuery(viewerName, undefined, { partial: true });\n  const shown = name;\n  return <p>{shown}{errorsOf(shown).length}</p>;\n}',
        after: 'export function Page() {\n  const name = startQuery(viewerName, undefined, { partial: true });\n  return <p>{name}{errorsOf(name).length}</p>;\n}',
        setup: 'const viewerName = defineQuery((query) => query.viewer?.name);\n{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'return-object',
        when: 'The result is handed on before the helper is called',
        title: 'Make the definition return an object',
        before: 'const viewerName = defineQuery((query) => query.viewer?.name);\nexport function Page() {\n  let name = startQuery(viewerName, undefined, { partial: true });\n  const shown = name;\n  return <p>{shown}{errorsOf(shown).length}</p>;\n}',
        after: 'const viewerName = defineQuery((query) => ({ name: query.viewer?.name }));\nexport function Page() {\n  let result = startQuery(viewerName, undefined, { partial: true });\n  const shown = result;\n  return <p>{shown.name}{errorsOf(shown).length}</p>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1165: {
    title: 'A list read with its parent has no way to read its entity again',
    topic: 'pagination',
    rule: 'Give a nested list a way to read its parent again',
    explanation:
      'With startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next), the first page is part of the ' +
      "parent's query and later pages are read through a query of their own, which reads the entity again by its key: node(id:) " +
      'when the type implements Node, the Query field the config names for the type, or the refetchFrom the call gives. Without ' +
      "any of them, later pages replay the path each parent's query took to the entity, with the values its request was sent " +
      'with: plain fields from the root, nullable ones too, with literal arguments or variables of the parent, and a type condition ' +
      'only on the entity itself. A parent that reaches it through a list, under @include or @skip, or under an earlier type ' +
      'condition has no path to replay: the error names that step.',
    recipes: [
      {
        id: 'config-refetch',
        when: 'The type has a Query field that takes its key fields as arguments',
        title: 'Name the Query field that reads the type by its key in the config',
        before: "export default defineConfig({ schema: 'schema.graphql' });",
        after: "export default defineConfig({ schema: 'schema.graphql', refetch: { Board: 'board' } });",
      },
      {
        id: 'refetch-from',
        when: 'The parent is read some other way, or the config cannot name one field for every place',
        title: 'Give the call a way to read the parent again: refetchFrom',
        before: 'const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ', {\n' +
          '  refetchFrom: (query) => query.board({ name: board.name }),\n});',
        setup: 'export function Lists({ board }: { board: Board }) {\n  {{recipe}}\n  return <p>{feed.pages.length}</p>;\n}\n' +
          // Through a list: no path to replay (one by a root field with literal arguments has one).
          'export function Page() {\n  return <>{startQuery().boards.map((board) => <Lists key={board.name} board={board} />)}</>;\n}',
        reads: ['Board.todoPages', 'Board.name'],
      },
    ],
  },
  TACTIQL1166: {
    title: 'refetchFrom does not lead to the entity the list belongs to',
    topic: 'pagination',
    rule: 'refetchFrom returns the entity the list belongs to',
    explanation:
      'refetchFrom is a function written in the call, from the query root to the object the list belongs to, of the type startPages() ' +
      'is given: the query of later pages is built from it. Values it captures become variables, known when the list starts.',
    recipes: [
      {
        id: 'return-entity',
        title: 'Return the entity, read by a root field from the query it is given',
        before: 'refetchFrom: (query) => query.viewer as never,',
        after: 'refetchFrom: (query) => query.board({ name: board.name }),',
        setup: 'export function Lists({ board }: { board: Board }) {\n' +
          '  const feed = startPages(board, (board, after: string | null = null) => board.todoPages({ first: 10, after }), ' + NEXT + ', {\n    {{recipe}}\n  });\n' +
          "  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const board = startQuery().board({ name: 'home' });\n  return board && <Lists board={board} />;\n}",
        reads: ['Board.todoPages'],
      },
    ],
  },
  TACTIQL1167: {
    title: 'A list read with its parent captures what the parent cannot know',
    topic: 'pagination',
    rule: 'A nested list captures only what its parent can supply',
    explanation:
      "The first page of a list read with its parent is part of the parent's query, so every value the page function captures is a " +
      'fragment argument: a prop, a literal, or a value every query computes for itself. State of the component is known only after ' +
      'the parent sent its query.',
    recipes: [
      {
        id: 'own-query',
        title: 'Make a list filtered by local state a query of its own',
        before: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after, status }), ' + NEXT + ');',
        after: 'const feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after, status }), ' + NEXT + ');',
        setup: "import { useState } from 'react';\n" + FEED.replace('{{recipe}}', "const [status] = useState<'OPEN' | 'DONE'>('OPEN');\n  {{recipe}}"),
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1168: {
    title: 'The page parameter of a list read with its parent has no constant default',
    topic: 'pagination',
    rule: 'Give a nested list\'s page parameter a literal default',
    explanation:
      "The first page is part of the parent's query with the page parameter at its default, so the default is written into that " +
      'document: it must be a literal.',
    recipes: [
      {
        id: 'literal-default',
        title: 'Give the page parameter a literal default',
        before: 'const feed = startPages(user, (user, after: string | null = start()) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        setup: 'declare function start(): string | null;\n' + FEED,
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1169: {
    title: 'The first argument of startPages() is not schema data the function received',
    topic: 'pagination',
    rule: 'Read it from data the function received',
    explanation:
      "Given schema data first, startPages() reads the list's first page from where that data comes from: a parameter or prop typed " +
      'with a schema type, data from startQuery() in the same function, or the query root. Its key must be known where the call is.',
    recipes: [
      {
        id: 'pass-received',
        title: 'Pass the data the component received',
        before: 'const feed = startPages(current, (other, after: string | null = null) => other.todoPages({ first: 10, after }), ' + NEXT + ');',
        after: 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');',
        setup: 'declare const current: User;\n' + FEED,
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1170: {
    title: 'The page function of a list read with its parent reads other data',
    topic: 'pagination',
    rule: 'Read the page parameter, props and literals',
    explanation:
      "The page function is compiled twice: into the parent's selection of its first parameter, and into the query of later pages " +
      'under that entity. Data from anywhere else is in neither place.',
    recipes: [
      {
        id: 'pass-as-prop',
        when: 'The other data is an argument of its own (first: viewer.todos.length)',
        title: 'Read what it needs of other data outside the page function, and pass the value in as a prop',
        before: 'export function Feed({ user, viewer }: { user: User; viewer: User }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: viewer.todos.length, after }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} viewer={user} />;\n}',
        after: 'export function Feed({ user, first }: { user: User; first: number }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first, after }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} first={10} />;\n}',
        reads: ['User.todoPages'],
      },
      {
        id: 'own-query',
        when: 'It is combined with the page parameter, as where the list starts (after: after ?? viewer.name)',
        title: 'Start the list as a query of its own, with the value as a prop',
        before: 'export function Feed({ user, viewer }: { user: User; viewer: User }) {\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after: after ?? viewer.name }), ' + NEXT + ');\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed user={user} viewer={user} />;\n}',
        after: 'export function Feed({ start }: { start: string }) {\n  const feed = startPages((query, after: string | null = null) => query.viewer?.todoPages({ first: 10, after: after ?? start }),\n' +
          '    (page) => (page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));\n' +
          '  return <p>{feed.pages.length}</p>;\n}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Feed start={user.name} />;\n}',
        reads: ['User.todoPages', 'PageInfo.endCursor', 'User.name'],
      },
    ],
  },
  TACTIQL1171: {
    title: "The config's refetch names a field that does not fit the schema",
    rule: 'Name a Query field that takes the type\'s key fields',
    explanation:
      'Each entry of refetch names, for a type, a Query field that returns it and whose arguments are fields of the type (its key ' +
      'fields), so that an object of the type can be read again from what a query read of it.',
    recipes: [
      {
        id: 'name-key-field',
        title: 'Name a field that takes the key fields as arguments',
        before: "refetch: { Board: 'boards' }",
        after: "refetch: { Board: 'board' }",
      },
    ],
  },
  TACTIQL1175: {
    title: 'Nothing is read from a query (warning)',
    rule: 'Read something from every query you start',
    explanation:
      'The component calls startQuery() but reads no field of what it returns and hands it to nothing the compiler ' +
      'follows, so the query asks the server for nothing ({ __typename }) on every render. A read the compiler cannot ' +
      'trace is an error of its own; this warning is for a query with no reads at all.',
    recipes: [
      {
        id: 'read-fields',
        when: 'The component means to show data of the query',
        title: 'Read the fields the component shows, or hand the data to a component that reads them',
        before: 'const query = startQuery();\nreturn <Header />;',
        after: 'const viewer = startQuery().viewer;\nreturn viewer && <Header viewer={viewer} />;',
        setup: 'function Header({ viewer }: { viewer?: User }) {\n  return <h1>{viewer?.name}</h1>;\n}\nexport function Page() {\n  {{recipe}}\n}',
        reads: ['User.name'],
      },
      {
        id: 'remove-call',
        when: 'The query is not needed',
        title: 'Remove the call',
        before: 'startQuery();\nreturn <p>Hello</p>;',
        after: 'return <p>Hello</p>;',
        setup: 'export function Page() {\n  {{recipe}}\n}',
      },
    ],
  },
  TACTIQL1235: {
    title: 'The source of a nested feed may be null or undefined',
    topic: 'pagination',
    rule: 'Start a nested list where its parent is there',
    explanation:
      "Given schema data first, startPages() reads the list's first page from it and later pages by its key, so it has to be " +
      'there when the feed starts: a list of no object has no first page. A value that may be missing (data of a query whose ' +
      'field is nullable, a prop typed User | null) is narrowed first. startPages() is a hook, so it is not called after an early ' +
      'return: the feed starts in a component rendered once the value is there.',
    recipes: [
      {
        id: 'narrow-in-component',
        title: 'Start the feed in a component that gets the parent once it is there',
        before: 'export function Page() {\n  const user = startQuery().viewer;\n  const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');\n  return <p>{feed.pages.length}</p>;\n}',
        after: FEED.replace('{{recipe}}', 'const feed = startPages(user, (user, after: string | null = null) => user.todoPages({ first: 10, after }), ' + NEXT + ');'),
        reads: ['User.todoPages'],
      },
    ],
  },
  TACTIQL1245: {
    title: 'connect() is given the value of a signal of clients, once',
    topic: 'auth',
    rule: 'Pass connect() the signal, not its value',
    explanation:
      'connect(signal) follows a signal of clients: when it holds another client (sign-in, sign-out, another account), its live ' +
      'queries and watches ask the new one, and its other calls use the client current when called. Reading the signal ' +
      '(session.value) when the module loads passes the client it holds then, and the api never follows it: after a sign-in it ' +
      'still has no client, and after a sign-out it keeps the last user\'s.',
    recipes: [
      {
        id: 'pass-signal',
        title: 'Pass the signal itself',
        before: 'export const api = connect(session.value);',
        after: 'export const api = connect(session);',
        setup: 'import { signal } from \'@preact/signals\';\nconst session = signal<Client | null>(null);\n{{recipe}}',
      },
    ],
  },
  TACTIQL1250: {
    title: 'The installed Graphcache ignores the generated possibleTypes (warning)',
    rule: 'Update Graphcache to 8.1 or later',
    explanation:
      'graphql.cache.ts gives Graphcache each interface and union with its object types (possibleTypes), so it matches ' +
      'fragments by the schema. Graphcache reads that option since 8.1.0; an older one ignores it without a word, keeps ' +
      'guessing which fragments match ("Heuristic Fragment Matching") and can answer a narrowed field as missing.',
    recipes: [
      {
        id: 'update-graphcache',
        when: 'The installed Graphcache predates possibleTypes (8.1.0)',
        title: 'Update Graphcache',
        before: '"@urql/exchange-graphcache": "^7.0.0"',
        after: '"@urql/exchange-graphcache": "^9.0.0"',
      },
      {
        id: 'stop-generating',
        when: 'Graphcache has to stay at a version before 8.1.0',
        title: 'Or stop generating the options (the config)',
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ngraphcache: false,",
      },
    ],
  },
  TACTIQL1260: {
    title: 'An import names a file in other case',
    rule: "Write the file's name as it is on disk",
    explanation:
      'On a case-insensitive volume (macOS, Windows by default) `./todorow` finds `TodoRow.tsx`, and bundlers build it. The type ' +
      'checker then knows the module by whichever spelling it saw first: the names of its fragments, and so the ids of the ' +
      'operations, depend on it (a dev server or watcher starts the checker again when the module with the import changes). ' +
      'On a case-sensitive volume (Linux, CI) the import does not resolve at all. The compiler does not ' +
      'guess which spelling is meant: write the one on disk.',
    recipes: [
      {
        id: 'file-name-case',
        when: 'An import spells the file in another case than the file on disk',
        title: "Write the file's name as it is on disk",
        before: "import { TodoRow } from '../todos/todorow';",
        after: "import { TodoRow } from '../todos/TodoRow';",
      },
    ],
  },
  TACTIQL1261: {
    title: 'Graphcache with persisted.stripDocuments',
    rule: 'Keep the documents for Graphcache; send ids with @urql/exchange-persisted',
    explanation:
      'Graphcache writes a result into its normalized cache by walking the query document of the operation. `stripDocuments` ' +
      'removes the document text from compiled operations (clients send ids only), so Graphcache has nothing to walk. ' +
      "`'production'` strips in production builds only: the app works in development and breaks once deployed. To send ids " +
      'and keep the documents, use @urql/exchange-persisted with generateHash: persistedHash: it sends the id first and the ' +
      'text when the server does not know it.',
    recipes: [
      {
        id: 'persisted-exchange',
        when: 'The client uses Graphcache and the config strips documents',
        title: 'Keep the documents and send ids with @urql/exchange-persisted',
        before: "persisted: { manifest: 'persisted-operations.json', stripDocuments: true }",
        after: "persisted: { manifest: 'persisted-operations.json' }\n// client: persistedExchange({ generateHash: persistedHash }) before fetchExchange",
      },
    ],
  },
  TACTIQL1262: {
    title: 'One file in the program under two names',
    rule: 'Link a folder into the project once',
    explanation:
      "The tsconfig's `include` walks into symlinked folders: a folder linked into the project twice puts each of its files " +
      'in the program twice, once under each name, and the compiler analyzes each copy on its own, with fragments named ' +
      'after it. A bundler takes the module by its real path and runs one copy, whose names and keys need not be the ' +
      "ones the other copy's readers were compiled with. The compiler does not pick one: keep one link, or leave the " +
      "second out of the tsconfig's `include`.",
    recipes: [
      {
        id: 'exclude-link',
        when: 'A folder is linked into the project twice (src/a and src/b both link to vendor/shared)',
        title: "Leave the second link out of the tsconfig's include, and import its modules through the first",
        before: '"include": ["src"]',
        after: '"include": ["src"],\n"exclude": ["src/b"]',
      },
    ],
  },
  TACTIQL1263: {
    title: 'An import leaves a linked folder',
    rule: 'Import it by a path that does not climb out of the linked folder',
    explanation:
      "A module in a folder linked into the project is in the program by the link's path, and the type checker resolves its " +
      'relative imports from there. A bundler takes the module by its real path (Vite, Rolldown, esbuild, webpack and ' +
      'Rspack do by default) and resolves them from the real folder. An import that climbs out of the folder (`../format`) ' +
      'can name a file on each side: the compiler would follow the reads of one and the app run the other. Import it by ' +
      "a path both resolve alike: an alias of the tsconfig's `paths`, or a module inside the linked folder.",
    recipes: [
      {
        id: 'import-by-alias',
        when: 'The file the program means is in the project, under an alias of `paths`',
        title: "Import it through the tsconfig's paths",
        before: "import { format } from '../format';",
        after: "import { format } from '~/format';",
      },
    ],
  },
  TACTIQL1265: {
    title: 'A module that must be compiled is not in the program',
    rule: "Add the module to the tsconfig's include",
    explanation:
      'A bundler handed the compiler a module that imports a name from TactiQL that runs only compiled (`startQuery`, ' +
      '`startMutation`, `startSubscription`, `startPages`, `defineQuery`, `definePages`, `connect` with `.query()` or ' +
      "`.subscription()`), or `mock()`, whose fixtures the compiler checks, and the TypeScript program of the config's " +
      'tsconfig does not hold it: the compiler cannot compile it or follow its reads. Add it to that tsconfig\'s `include`. A ' +
      "module that belongs to another tsconfig (a test's) is compiled when the config's `tsconfig` names one whose " +
      '`include` holds the app and the module. Everything else TactiQL exports (a provider, the fixture client and the ' +
      "testing entry's helpers, `isRefreshing`, the error classes) runs as written, and so does a type import.",
    recipes: [
      {
        id: 'include-module',
        when: "The module is outside the folders the tsconfig's include names",
        title: "Add the module's folder to the tsconfig's include",
        before: '"include": ["src"]',
        after: '"include": ["src", "test"]',
      },
      {
        id: 'config-tsconfig',
        when: 'The module belongs to another tsconfig, one that includes the app too',
        title: "Name that tsconfig in the config's tsconfig",
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ntsconfig: 'tsconfig.test.json',",
      },
    ],
  },
  TACTIQL1320: {
    topic: 'testing',
    title: 'A test reads a field the app does not fetch',
    rule: "Read in a test only what the app reads, or start the test's own query",
    explanation:
      'A test module (the config\'s "tests" globs: *.test.*, test/ and the rest) that reads the data of an operation the app ' +
      'starts, from a definition, a hook or a context, adds nothing to that operation: the document the app sends, and the ' +
      'persisted manifest, are what the app\'s own modules read. Were it otherwise, a field a test reads would be fetched ' +
      'for every user, and the manifest would change with the tests. A read in a test of a field the document does not ' +
      'have, with those arguments, would be undefined; a query the test starts itself selects what the test reads, and ' +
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
        setup: 'function CommentCount({ todo }: { todo: Todo }) {\n  return <>{todo.comments({ first: 20 }).length} comments</>;\n}\n' + 'export function Page({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  if (!todo) return null;\n  return <article><h1>{todo.text}</h1>\n    {{recipe}}\n  </article>;\n}',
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
        when: "A child of a library's element is given a function the library calls with a row and types any, its parameter left untyped (PrimeReact's <Column body={(row) => ...}>)",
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
        title: 'Install @tactiql/runtime in the package of the generated module (the version of tactiql)',
        before: 'pnpm add -D tactiql',
        after: 'pnpm add -D tactiql\npnpm add @tactiql/runtime',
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
        setup: 'export function Recipe() {\n  {{recipe}}\n}',
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'field-of-type',
        when: 'A name is not a field of the list\'s items',
        title: 'Name a field of the list\'s items',
        before: "const query = startQuery({ stableUnder: ['dnoe'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        after: "const query = startQuery({ stableUnder: ['done'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text} {todo.done ? 'x' : 'o'}</li>)}</ul>;",
        setup: 'export function Recipe() {\n  {{recipe}}\n}',
        reads: ['Todo.done'],
      },
      {
        id: 'leave-out',
        when: 'The query has no list it can leave alone',
        title: 'Leave stableUnder out: there is no list for it to leave alone',
        before: "const query = startQuery({ stableUnder: ['done'] });\nconst todo = query.todo({ id: '1' });\nreturn <p>{todo?.text}</p>;",
        after: "const query = startQuery();\nconst todo = query.todo({ id: '1' });\nreturn <p>{todo?.text}</p>;",
        setup: 'export function Recipe() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'selected-field',
        when: 'A field the list does not select (warning)',
        title: 'Check the name: a field the list does not show is right only where its filter and order do not depend on it',
        before: "const query = startQuery({ stableUnder: ['done'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;",
        after: "const query = startQuery({ stableUnder: ['text'] });\nreturn <ul>{query.todos({ limit: 5 }).map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;",
        setup: 'export function Recipe() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL2001: {
    title: 'Two operations or fragments have the same name',
    rule: 'Rename one of the functions',
    explanation:
      'Operation and fragment names come from module and function names, and GraphQL documents need unique names. A ' +
      'module is named by its file, after the directories that tell it apart from other modules of that file name ' +
      '(src/users/List.tsx and src/orders/List.tsx are users_List and orders_List), so two names are the same only when ' +
      'one module names two functions alike (in different scopes), or names joined by `_` meet: the function Page of ' +
      'src/a/list.ts and the function list_Page of src/a.ts are both a_list_Page. So do the labels of the parts of a ' +
      'response (`<Later>`: the function and the component inside it, after the module), which a response tells its ' +
      'parts apart by.',
    recipes: [
      {
        id: 'rename',
        title: 'Rename one of the functions',
        before: 'src/a/list.ts: export function Page()\nsrc/a.ts: export function list_Page()',
        after: 'src/a/list.ts: export function Page()\nsrc/a.ts: export function ListPage()',
      },
    ],
  },
  TACTIQL2002: {
    title: 'Fragment spreads itself',
    rule: 'Start a query per level of a recursive component',
    explanation:
      'GraphQL fragments cannot be recursive, so a component that renders itself with schema data (a tree of comments, ' +
      'say) cannot be one fragment.',
    recipes: [
      {
        id: 'query-per-level',
        title: 'Start a query per level, passing the id down',
        before: "function Item({ todo }: { todo: Todo }): JSX.Element {\n  return <li>{todo.text}<ul>{todo.author?.todos.map((t) => <Item key={t.id} todo={t} />)}</ul></li>;\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Item todo={todo} />;\n}",
        after: "function Item({ id }: { id: string }): JSX.Element {\n  const todo = startQuery().todo({ id });\n  return <li>{todo?.text}<ul>{todo?.author?.todos.map((t) => <Item key={t.id} id={t.id} />)}</ul></li>;\n}\n" +
          'export function Page() {\n  return <Item id="1" />;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL2003: {
    title: 'The generated document is not valid GraphQL',
    rule: 'Read it differently, or report it with tactiql why',
    explanation:
      'The compiler validates every document it builds against the schema. When the invalid part comes from a read in ' +
      'the code (a field two types of a union return with different types, say), the error is at that read and says how ' +
      'to read it instead. At the operation, with no read to point at, it is a compiler bug. Documents are validated ' +
      'against the server\'s schema as it is: what graphql-js says of the schema itself is a note of tactiql check, never this error.',
    recipes: [
      {
        id: 'read-in-own-query',
        when: 'At a read: a field the types of a union return with different types, which one query cannot select under one name',
        title: 'Read it where the value is one type, in a component that starts its own query',
        before: 'return startQuery().attachments.map((attachment) => attachment.size);',
        after: "return startQuery().attachments.map((attachment) =>\n  attachment.__typename === 'Photo' ? <PhotoSize id={attachment.id} /> : <NoteSize id={attachment.id} />);",
      },
      {
        id: 'report-bug',
        when: 'At the operation, with no read to point at: the compiler built a wrong document',
        title: 'Look at the document, and report a bug with it',
        before: 'tactiql check',
        after: 'tactiql print <OperationName>   # report a bug with the document',
      },
    ],
  },
  TACTIQL2004: {
    title: 'Spread fragment was not found',
    rule: 'Include the module in tsconfig.json',
    explanation:
      'An operation spreads a fragment from another module that the analysis of that module did not produce, usually ' +
      'because the module is not part of the TypeScript project. When it is (the message says so), it is a compiler bug: ' +
      'report it with the document tactiql print shows.',
    recipes: [
      {
        id: 'include-module',
        when: 'The module the fragment comes from is not part of the TypeScript project',
        title: 'Include the module in tsconfig.json',
        before: '"include": ["src/app"]',
        after: '"include": ["src"]',
      },
      {
        id: 'report-bug',
        when: 'The module is part of the project, and its analysis made no fragment of that name',
        title: 'Report it with the document; meanwhile read what you need where the data is',
        before: 'tactiql check',
        after: 'tactiql print <OperationName>   # report a bug with the document',
      },
    ],
  },
  TACTIQL2005: {
    title: 'One field read with two sets of arguments on one object',
    rule: 'Read it where both are rendered, or use one set of values',
    explanation:
      'Two sites put the same field of the same object under one response key with different arguments, and a key holds one ' +
      'value. A JSX site that renders its component by name gets keys of its own for such fields, passed in a hidden prop; this ' +
      'site cannot (the message says why: a call, a rest parameter, props passed on whole, a read that is not in a component ' +
      'the value is passed straight on to), or the read is in the component that starts the query itself.',
    recipes: [
      {
        id: 'read-in-parent',
        when: 'One function is called twice on one object with different values for a field it reads (the function is yours to change)',
        title: 'Read the field where both are rendered, and pass the value',
        before: 'function avatar(user: User, size: number) {\n  return <img src={user.avatar({ size }) ?? \'\'} width={size} />;\n}\n' +
          'function Header({ viewer }: { viewer: User }) {\n  return [avatar(viewer, 32), avatar(viewer, 64)];\n}',
        after: 'function avatar(src: string | null, size: number) {\n  return <img src={src ?? \'\'} width={size} />;\n}\n' +
          'function Header({ viewer }: { viewer: User }) {\n  return [avatar(viewer.avatar({ size: 32 }), 32), avatar(viewer.avatar({ size: 64 }), 64)];\n}',
        setup: '{{recipe}}' + page('Header', 'viewer', 'viewer'),
        reads: ['User.avatar'],
      },
      {
        id: 'own-query',
        when: 'The function cannot be changed (it is shared), or two reads of the parent\'s own collide',
        title: 'Render one of them from a component that starts its own query',
        before: '[avatar(viewer, 32), avatar(viewer, 64)]',
        after: '[avatar(viewer, 32), <ViewerAvatar size={64} />]',
        setup: 'function avatar(user: User, size: number) {\n  return <img src={user.avatar({ size }) ?? \'\'} width={size} />;\n}\n' +
          'function ViewerAvatar({ size }: { size: number }) {\n  const viewer = startQuery().viewer;\n  return viewer && avatar(viewer, size);\n}\n' +
          'function Header({ viewer }: { viewer: User }) {\n  return {{recipe}};\n}' + page('Header', 'viewer', 'viewer'),
        reads: ['User.avatar'],
      },
      {
        id: 'same-values',
        when: 'Two functions read one field of the same object with different arguments',
        title: 'Pass the same values, so both read the field with the same arguments',
        before: '[comments(todo, 3), commentCount(todo, 10)]',
        after: '[comments(todo, 10), commentCount(todo, 10)]',
        setup: 'function comments(todo: Todo, first: number) {\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          'function commentCount(todo: Todo, first: number) {\n  return <span>{todo.comments({ first }).length}</span>;\n}\n' +
          'function Item({ todo }: { todo: Todo }) {\n  return {{recipe}};\n}' + page('Item', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.comments', 'Comment.body'],
      },
      // One recipe per reason a site cannot have keys of its own (`KEY_RECIPES` in link-functions.ts), shown in the
      // help with the others: written against one world (argumentRecipes.test.ts), Chip reads user.avatar({ size }).
      {
        id: 'render-by-name',
        when: 'A site of the component is a call, not an element that names it',
        title: 'Render the component by name in JSX, where the compiler can pass it keys of its own',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} />{Chip({ user: viewer, size: 96 })}</>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /></>;\n}',
      },
      {
        id: 'destructure-props',
        when: 'The component hands its props object on as a whole, or takes it as a rest parameter',
        title: 'Destructure the props the component uses instead of handing the object on',
        before: 'function Big(props: { user: User; size: number }) {\n  return <img src={props.user.avatar({ size: props.size }) ?? \'\'} alt={Object.keys(props).join()} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? \'\'} alt="user, size" />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
      },
      {
        id: 'read-in-component',
        when: 'The field is read in a function the component passes the value to',
        title: 'Read the field in the component, not in a function it passes the value to',
        before: 'function avatarOf(user: User, size: number) {\n  return user.avatar({ size });\n}\nfunction Big({ user, size }: { user: User; size: number }) {\n  return <img src={avatarOf(user, size) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
      },
      {
        id: 'one-page-size',
        topic: 'pagination',
        when: 'The field is the page of a feed',
        title: 'Load the feeds of one object with one page size',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Feed user={viewer} size={5} /><Feed user={viewer} size={20} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Feed user={viewer} size={20} /><Feed user={viewer} size={20} /></>;\n}',
      },
      {
        id: 'one-list-arguments',
        topic: 'mutations',
        when: 'The field is a list that insert.into names',
        title: 'Show a list that is inserted into with one set of arguments on one object',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Tasks user={viewer} limit={3} /><Tasks user={viewer} limit={10} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Tasks user={viewer} limit={10} /><Tasks user={viewer} limit={10} /></>;\n}',
      },
      {
        id: 'read-on-each-prop',
        when: 'The field is read on a value that may be either of two props',
        title: 'Read the field on each prop on its own, not on a value that may be either',
        before: 'function Big({ user, other, size }: { user: User; other: User; size: number }) {\n  const who = size > 50 ? user : other;\n  return <img src={who.avatar({ size }) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} other={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, other, size }: { user: User; other: User; size: number }) {\n  return <img src={(size > 50 ? user.avatar({ size }) : other.avatar({ size })) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} other={viewer} size={96} /></>;\n}',
      },
      {
        id: 'one-reader',
        when: 'Two components read the data of one definition',
        title: 'Render both sites from one component that reads the definition',
        before: 'export const profile = defineQuery((query) => query.viewer);\nexport function Small() {\n  const viewer = startQuery(profile);\n  return viewer && <Chip user={viewer} size={24} />;\n}\nexport function Large() {\n  const viewer = startQuery(profile);\n  return viewer && <Chip user={viewer} size={96} />;\n}',
        after: 'export const profile = defineQuery((query) => query.viewer);\nexport function Faces() {\n  const viewer = startQuery(profile);\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /></>;\n}',
      },
      {
        id: 'element-each',
        when: 'One element passes data whose fields would need two keys',
        title: 'Give each object its own element',
        before: 'function Pair({ a, b, size }: { a: User; b: User; size: number }) {\n  return <><Chip user={a} size={size} /><Chip user={b} size={size * 2} /></>;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Pair a={viewer} b={viewer} size={96} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /><Chip user={viewer} size={192} /></>;\n}',
      },
    ],
  },
  TACTIQL2006: {
    title: 'The schema has a field codegen cannot type',
    rule: 'Download the schema again, or add what it is missing',
    explanation:
      'TactiQL compiles against the server\'s schema as it is: a rule of schema validity graphql-js reports that does not concern ' +
      'the documents (an implementation\'s field deprecated where the interface\'s is not) is a note of tactiql check, not an ' +
      'error. A field whose type the schema files do not define, or that returns a union with no member types, has no value ' +
      'the generated module could type, so the compiler does not start; the error names each such type and field, at its ' +
      'place in the schema file. A schema cut by hand, or two files of which one was left out of the config\'s schema, does this.',
    recipes: [
      {
        id: 'download-again',
        when: 'The schema file is old, cut by hand, or one of several files is not in the config',
        title: 'Download the schema again, or list every file of it in the config',
        before: "export default defineConfig({ schema: 'schema/base.graphql' });",
        after: "export default defineConfig({ schema: ['schema/base.graphql', 'schema/users.graphql'] });",
      },
      {
        id: 'add-definition',
        when: 'The server returns the type, and the file is yours to change',
        title: 'Add the missing type, or the union\'s members, to the schema file',
        before: 'type Repository {\n  owner: RepositoryOwner\n}',
        after: 'interface RepositoryOwner {\n  login: String!\n}\n\ntype Repository {\n  owner: RepositoryOwner\n}',
      },
    ],
  },
  TACTIQL2007: {
    title: "A read of an interface's field that a type implementing it does not have",
    rule: 'Read it where the value is narrowed to a type that has it',
    explanation:
      'The schema says a type implements an interface but leaves out one of the interface\'s fields (graphql-js calls such a ' +
      'schema invalid; TactiQL compiles against it as it is and says so in a note of tactiql check). A query can still select the ' +
      'field on the interface, but the server\'s answer for that type has no value for it. The generated types say the same: ' +
      'the field is not on that type. Narrow the value by __typename to the types that have the field, and read it there.',
    recipes: [
      {
        id: 'narrow-to-types',
        when: 'The value can be a type that lacks the field',
        title: 'Narrow to the types that have the field, and read it there',
        before: 'return <p>{owner.name}</p>;',
        after: "return <p>{owner.__typename === 'Team' ? owner.name : null}</p>;",
      },
    ],
  },
  TACTIQL2008: {
    title: 'A module that does not parse',
    rule: 'Fix the syntax error at the place it names',
    explanation:
      'The compiler follows what a module reads from its syntax tree. Where the parser stops, the tree it recovers is a guess: ' +
      'a read the guess leaves out would be fetched by no query, and the build would fail later anyway. So a module with a ' +
      'syntax error is an error of tactiql check, codegen, print and diff, at the first place the parser stopped and with its ' +
      'message, once per module, whether or not the module reads data.',
    recipes: [
      {
        id: 'fix-syntax',
        title: 'Fix the syntax error the parser names',
        before: 'return <p>{todo.text</p>;',
        after: 'return <p>{todo.text}</p>;',
        setup: onTodo('{{recipe}}'),
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL2009: {
    title: 'The TypeScript checker failed on a module',
    rule: 'Report it with the message and the code at that place',
    explanation:
      'The compiler asks the TypeScript checker about each module it analyses. When the checker fails on a request (a ' +
      'panic of the checker), what the analysis learned of the module so far is incomplete, so nothing of the module is ' +
      'compiled: an error at the place the analysis last asked about, once per module. The other modules compile, and the ' +
      'next change analyses the module again from the start. (When the checker process itself ends, the command stops ' +
      'with an error that says so: run it again.)',
    recipes: [
      {
        id: 'report-checker-failure',
        when: 'The checker failed on a request (its message starts with "panic:")',
        title: 'Report it with the message and the code at that place',
        before: 'tactiql check',
        after: 'TACTIQL_DEBUG=1 tactiql check   # report a bug with the message, the checker\'s stack and the code there',
      },
    ],
  },
} as const satisfies Record<string, CodeInfo>;

export const registry: Readonly<Record<string, CodeInfo>> = entries;

type Entries = typeof entries;
/** A code of the registry. */
export type Code = keyof Entries;
/** The ids of a code's recipes. */
export type RecipeId<C extends Code> = Entries[C]['recipes'][number]['id'];

/**
 * What the place that reports a code adds to the diagnostic. A code with several causes
 * has several recipes, and the place names the one for its cause; the types make it.
 */
export type Extra<C extends Code | '', Base = Pick<Diagnostic, 'fix' | 'related' | 'help'>> = Base &
  (C extends Code ? (Single<C> extends true ? { recipe?: RecipeId<C> } : { recipe: RecipeId<C> }) : { recipe?: undefined });

/** `[extra?]` for a code with one recipe (or none, for a position), `[extra]` for one with several. */
export type ExtraArgs<C extends Code | '', Base = Pick<Diagnostic, 'fix' | 'related' | 'help' | 'example'>> = C extends Code
  ? Single<C> extends true ? [extra?: Extra<C, Base>] : [extra: Extra<C, Base>]
  : [extra?: Extra<C, Base>];

/** Whether a code has one recipe, so its call sites need not choose. */
type Single<C extends Code> = Entries[C]['recipes'] extends readonly [Recipe] ? true : false;

/** Lowercase code, so `tactiql explain tactiql1001` works too. */
export function infoOf(code: string): CodeInfo | undefined {
  return registry[code.toUpperCase()];
}

/** The recipe a diagnostic names, or the only one of its code. */
export function recipeOf(diagnostic: Pick<Diagnostic, 'code' | 'recipe'>): Recipe | undefined {
  const recipes = infoOf(diagnostic.code)?.recipes ?? [];
  return diagnostic.recipe !== undefined ? recipes.find((recipe) => recipe.id === diagnostic.recipe) : recipes.length === 1 ? recipes[0] : undefined;
}

/** The topic of the agents' guide a diagnostic's cause belongs to: its recipe's, else its code's. */
export function topicOf(diagnostic: Pick<Diagnostic, 'code' | 'recipe'>): Topic | undefined {
  return recipeOf(diagnostic)?.topic ?? infoOf(diagnostic.code)?.topic;
}

export function formatRecipe(recipe: Recipe): string {
  return `${recipe.title}:\n${indent(recipe.before, '  - ')}\n${indent(recipe.after, '  + ')}`;
}

/** Every recipe of a code, each under the situation it is for. */
export function formatRecipes(info: CodeInfo): string {
  return info.recipes
    .map((recipe) => (recipe.when && info.recipes.length > 1 ? `[${recipe.id}] ${recipe.when}\n` : '') + formatRecipe(recipe))
    .join(info.recipes.length > 1 ? '\n\n' : '\n');
}

const indent = (text: string, prefix: string) =>
  text.split('\n').map((line) => prefix + line).join('\n');

/**
 * Adds what the registry knows about a diagnostic's code: its title, and as help the
 * recipe its place chose (the call site's own advice, when it has some, comes first).
 * A code with several recipes and none chosen gets them all; a test keeps that from
 * happening.
 */
export function enrich(diagnostic: Diagnostic): Diagnostic {
  const info = infoOf(diagnostic.code);
  if (!info) return diagnostic;
  diagnostic.title ??= info.title;
  const recipe = recipeOf(diagnostic);
  if (diagnostic.recipe !== undefined && !recipe) throw new Error(`tactiql: ${diagnostic.code} has no recipe "${diagnostic.recipe}"`);
  if (recipe) diagnostic.recipe = recipe.id;
  const example = recipe && diagnostic.example;
  diagnostic.help ??= example ? `${formatRecipe({ ...recipe, before: example.before, after: example.after })}${example.note ? `\n${example.note}` : ''}`
    : recipe ? formatRecipe(recipe) : formatRecipes(info);
  return diagnostic;
}

export interface FormatOptions {
  /** Paths are printed relative to this directory. */
  cwd?: string | undefined;
  /** The file's text; read from disk when absent. */
  source?: string | undefined;
  color?: boolean | undefined;
  /** Leave out `help:` (the recipes). */
  brief?: boolean | undefined;
}

/** Colors when writing to a terminal, unless `NO_COLOR` is set. */
export function useColor(stream: { isTTY?: boolean } = process.stderr): boolean {
  return !!stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
}

const paint = (on: boolean, code: string, text: string) => (on ? `\x1b[${code}m${text}\x1b[0m` : text);

function relativeTo(file: string, cwd: string | undefined): string {
  if (cwd && file.startsWith(cwd)) return file.slice(cwd.length).replace(/^[\\/]/, '');
  return file;
}

/** The lines a range covers, with a caret line under the exact columns. */
function codeFrame(source: string, start: number, end: number, color: boolean): string {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = source.indexOf('\n', start);
  if (lineEnd === -1) lineEnd = source.length;
  const line = source.slice(lineStart, lineEnd).replace(/\r$/, '');
  const number = source.slice(0, lineStart).split('\n').length;
  const gutter = String(number);
  const pad = ' '.repeat(gutter.length);
  // Ranges spanning lines underline to the end of the first one.
  const width = Math.max(1, Math.min(end, lineStart + line.length) - start);
  const prefix = line.slice(0, start - lineStart).replace(/[^\t]/g, ' ');
  return [
    `${pad} |`,
    `${gutter} | ${line}`,
    `${pad} | ${prefix}${paint(color, '31', '^'.repeat(width))}`,
  ].join('\n');
}

function readSource(file: string): string | undefined {
  try {
    return readSourceText(file);
  } catch {
    return undefined;
  }
}

/**
 * `file:line:col - error CODE: message`, then a code frame, related locations and the
 * help. A string second argument is the `cwd`, as before.
 */
export function formatDiagnostic(diagnostic: Diagnostic, options: string | FormatOptions = {}): string {
  const { cwd, source, color = false, brief = false } = typeof options === 'string' ? { cwd: options } : options;
  const file = relativeTo(diagnostic.file, cwd);
  const severity = paint(color, diagnostic.severity === 'error' ? '1;31' : diagnostic.severity === 'note' ? '1;36' : '1;33', diagnostic.severity);
  const lines = [
    `${paint(color, '36', `${file}:${diagnostic.line}:${diagnostic.column}`)} - ${severity} ${paint(color, '2', diagnostic.code)}: ${diagnostic.message}`,
  ];
  // A module's text as a bundler gives it may start with a byte order mark: offsets are in the text without it.
  const text = source !== undefined ? sourceText(source) : readSource(diagnostic.file);
  if (text !== undefined && diagnostic.start <= text.length) lines.push(codeFrame(text, diagnostic.start, diagnostic.end, color));
  for (const related of diagnostic.related ?? []) {
    lines.push(`  ${paint(color, '36', `${relativeTo(related.file, cwd)}:${related.line}:${related.column}`)}: ${related.message}`);
  }
  if (diagnostic.fix) lines.push(`${paint(color, '1;32', 'fix:')} ${diagnostic.fix.description}`);
  if (!brief && diagnostic.help) {
    lines.push(`${paint(color, '1;34', 'help:')} ${diagnostic.help.split('\n').join('\n      ')}`);
  }
  return lines.join('\n');
}

/** The registry entry for a code, as `tactiql explain` prints it. */
export function formatExplanation(code: string): string | undefined {
  const info = infoOf(code);
  if (!info) return undefined;
  return `${code.toUpperCase()}: ${info.title}\n\n${info.explanation}\n\n${formatRecipes(info)}`;
}

/** Codes listed in `codes` that have no registry entry yet. */
export function undocumentedCodes(): string[] {
  return Object.values(codes).filter((code) => !registry[code]);
}
