/**
 * The codes from TACTIQL1008 to TACTIQL1039: fragment arguments, field names and types the compiler cannot see, and
 * how mutation and subscription calls are written: what each means and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { AVATAR, withViewer } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1008 to TACTIQL1039, in the registry's order (17 codes): what
 * each code means and how to fix it. `entries` in diagnostics.ts joins this file with the other
 * registry-*.ts files.
 */
export const registry1008 = {
  TACTIQL1008: {
    title: 'No GraphQL type for a parameter',
    rule: 'Type a parameter with one schema type, union or interface',
    explanation:
      'A fragment is written "on" one GraphQL type. A parameter whose TypeScript type mixes schema types that share no ' +
      'interface or union cannot become one fragment.',
    recipes: [
      {
        id: 'narrow-by-type',
        when: 'The parameter takes what a field of a union or interface returns, and the function tells its types apart',
        title: 'Tell the types apart in a type guard that takes { __typename: string }, and call it where the data is read',
        before: 'function boardOf(item: Board | Node): Board {\n  if (item.__typename !== \'Board\') throw new Error(`Not a board: ${item.id}`);\n  return item;\n}\n' +
          'export function Page() {\n  const pinned = startQuery().pinned;\n  return pinned && <h1>{boardOf(pinned).name}</h1>;\n}',
        after: "function isBoard(item: { __typename: string }): item is Board {\n  return item.__typename === 'Board';\n}\n" +
          'export function Page() {\n  const pinned = startQuery().pinned;\n  if (!pinned) return null;\n  if (!isBoard(pinned)) throw new Error(`Not a board: ${pinned.id}`);\n  return <h1>{pinned.name}</h1>;\n}',
        reads: ['Board.name', 'Todo.id'],
      },
      {
        id: 'split-parameter',
        when: 'The parameter takes objects of types that no field of the schema returns together',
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
        when: 'The argument is a value computed after the call, or by calling a function of the program',
        title: 'Use values declared before the call',
        before: 'const todo = await mutation.addTodo({ text });\nconst first = Math.max(size, 1);\nreturn todo.comments({ first });',
        after: 'const first = Math.max(size, 1);\nconst todo = await mutation.addTodo({ text });\nreturn todo.comments({ first });',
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
        id: 'second-query',
        when: 'The value is computed from data of the query, or from the index a list\'s method gives each item',
        title: 'Have the child start a query of its own that reads the field, given the value as a prop',
        before: "function Avatar({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={user.name.length} />;\n}',
        after: "function Avatar({ size }: { size: number }) {\n  const user = startQuery().viewer;\n  return user && <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar size={user.name.length} />;\n}',
        setup: '{{recipe}}',
        reads: ['User.avatar', 'User.name'],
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
        id: 'pass-where-written',
        when: 'cloneElement() may give the element the prop after it is written',
        title: 'Pass the value where the element is written, and leave it out of the clone',
        before: 'const avatar = cloneElement(<Avatar user={user} />, { size: 64 });',
        after: 'const avatar = <Avatar user={user} size={64} />;',
        setup: "import { cloneElement } from 'react';\n" + AVATAR + 'export function Page() {\n  const user = startQuery().viewer;\n  if (!user) return null;\n  {{recipe}}\n  return avatar;\n}',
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
        id: 'test-the-type',
        when: 'The code tests whether an object has a field whose name it computes (`key in hit`)',
        title: 'Test the type of the object',
        before: "typeof hit === 'object' && field in hit ? hit.id : null",
        after: "hit.__typename === 'Todo' ? hit.id : null",
        setup: "export function Page({ field }: { field: string }) {\n  const hits = startQuery().search({ text: 'x' });\n  return <p>{hits.map((hit) => {{recipe}})}</p>;\n}",
        reads: ['Todo.id'],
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
        id: 'keys-in-the-call',
        when: 'A package is given its keys in a list the module holds in a const (`keys: searchKeys`)',
        title: 'Write the list of keys in the call',
        before: "const searchKeys = ['author.name', 'text'];\nconst fuse = new Fuse(todos, { keys: searchKeys });",
        after: "const fuse = new Fuse(todos, { keys: ['author.name', 'text'] });",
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
        title: 'Read the value so that it cannot throw, before the query starts, and guard the read with it',
        before: 'const q = startQuery();\nif (!check()) return null;\nreturn <p>{q.todos({ limit: props.filter!.limit }).length}</p>;',
        after: 'const limit = props.filter?.limit;\nconst q = startQuery();\nif (!check()) return null;\nreturn <p>{limit !== undefined && q.todos({ limit }).length}</p>;',
        setup: 'declare function check(): boolean;\n' +
          'export function Page(props: { filter?: { limit: number } }) {\n  {{recipe}}\n}',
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
      {
        id: 'take-the-schema-type',
        when: 'A parameter typed with a Pick<> of a schema type calls a field with arguments',
        title: 'Take the schema type itself, which fetches only what is read of it',
        before: "function picture(user: Pick<User, 'name' | 'avatar'>) {\n  return user.name + user.avatar({ size: 64 });\n}",
        after: 'function picture(user: User) {\n  return user.name + user.avatar({ size: 64 });\n}',
        setup: '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <p>{picture(user)}</p>;\n}',
        reads: ['User.name', 'User.avatar'],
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
  TACTIQL1020: {
    title: 'A function\'s reads land in no query',
    rule: 'Call the function by its name where the data is',
    explanation:
      'A function that reads schema data gets a fragment, which the places that hand it data spread into their query. ' +
      'When the function is handed on in a way the compiler does not follow back to the data (a wrapper that calls it ' +
      'through a rest parameter, a registry or event bus that keeps it and calls it later, an object of callbacks called by ' +
      'key), nothing spreads the fragment: what it reads is in no query and would be undefined at run time. The compiler ' +
      'finds such functions once every query of the project is linked, and says it where the function is written: ' +
      '`tactiql check` of the whole project and `tactiql codegen --snapshot` say it; a module compiled alone (a dev server, ' +
      'the editor) does not.',
    recipes: [
      {
        id: 'call-by-name',
        when: 'Data from a query reaches the function through code the compiler does not follow',
        title: 'Call the function by its name where the data is',
        before: 'const summary = wrap((t: Todo) => t.text);\n  return <p>{summary(todo)}</p>;',
        after: 'const summary = (t: Todo) => t.text;\n  return <p>{summary(todo)}</p>;',
        setup: 'function wrap<A extends unknown[], R>(f: (...a: A) => R) {\n  return (...a: A) => f(...a);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'plain-parameter',
        when: 'The function has to be handed on to a wrapper whose type comes from the function (a debounce, a memo). Not to a bus, ' +
          'registry or object of callbacks that names the data\'s type: there it is read as that data, whatever its parameter says',
        title: 'Type its parameter as the plain values it reads',
        before: 'const summary = wrap((t: Todo) => t.text);',
        after: 'const summary = wrap((t: { text: string }) => t.text);',
        setup: 'function wrap<A extends unknown[], R>(f: (...a: A) => R) {\n  return (...a: A) => f(...a);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n  return <p>{summary(todo)}</p>;\n}",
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
      'option the runtime does not have (`context`, `directives`, `optimistic`, `patch`, `refetch`, `remove` and `insert` are the options), or ' +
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
} as const satisfies Record<string, CodeInfo>;
