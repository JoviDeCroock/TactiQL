import type { CodeInfo } from './diagnostics.ts';
import { onTodo, page } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL2001 to TACTIQL2009, in the registry's order (9 codes): what
 * each code means and how to fix it. `entries` in diagnostics.ts joins this file with the other
 * registry-*.ts files.
 */
export const registry2000 = {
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
        when: 'Two functions or modules are named alike',
        title: 'Rename one of the functions',
        before: 'src/a/list.ts: export function Page()\nsrc/a.ts: export function list_Page()',
        after: 'src/a/list.ts: export function Page()\nsrc/a.ts: export function ListPage()',
      },
      {
        id: 'rename-parameter',
        when: 'The two are functions written in place, each named by where it is and by its parameter',
        title: 'Rename the parameter of one of them',
        before: 'const label = memoize((todo: Todo) => todo.text, (todo: Todo) => todo.id);',
        after: 'const label = memoize((todo: Todo) => todo.text, (row: Todo) => row.id);',
        setup: "import { memoize } from 'lodash';\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n  return todo && <p>{label(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL2002: {
    title: 'Fragment spreads itself',
    rule: 'Start a query per level of a recursive component',
    explanation:
      'GraphQL fragments cannot be recursive, so a component that renders itself with schema data (a tree of comments, ' +
      'say) cannot be one fragment. Nor can a loop go down the data as far as there is any (`while (todo) todo = todo.parent`), ' +
      'or a click (`setTodo(todo.parent)`): ' +
      'a query has a fixed number of levels.',
    recipes: [
      {
        id: 'query-per-level',
        when: 'At a component or function that calls itself with data one level further down',
        title: 'Start a query per level, passing the id down',
        before: "function Item({ todo }: { todo: Todo }): JSX.Element {\n  return <li>{todo.text}<ul>{todo.author?.todos.map((t) => <Item key={t.id} todo={t} />)}</ul></li>;\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Item todo={todo} />;\n}",
        after: "function Item({ id }: { id: string }): JSX.Element {\n  const todo = startQuery().todo({ id });\n  return <li>{todo?.text}<ul>{todo?.author?.todos.map((t) => <Item key={t.id} id={t.id} />)}</ul></li>;\n}\n" +
          'export function Page() {\n  return <Item id="1" />;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-each-level',
        when: 'At a variable a loop sets, or state a click sets, one level further down the data each time',
        title: 'Read each level the code needs by itself',
        before: "export function lastText() {\n  let todo = startQuery().todo({ id: '1' });\n  while (todo?.author?.todos[0]) todo = todo.author.todos[0];\n  return todo?.text;\n}",
        after: "export function lastText() {\n  const todo = startQuery().todo({ id: '1' });\n  const next = todo?.author?.todos[0];\n  return (next ?? todo)?.text;\n}",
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
