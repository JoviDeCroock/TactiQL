import { readFileSync } from 'node:fs';

export type Severity = 'error' | 'warning';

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
  /** How to fix it: the call site's own advice, or the registry's recipes. */
  help?: string | undefined;
  related?: RelatedLocation[] | undefined;
  /** Only where the fix is unambiguous. */
  fix?: Fix | undefined;
}

export const codes = {
  untraceable: 'NOGQL1001',
  argsNotCalled: 'NOGQL1002',
  argsNotLiteral: 'NOGQL1003',
  notHoistable: 'NOGQL1004',
  dynamicInFragment: 'NOGQL1005',
  anonymousFragment: 'NOGQL1006',
  slotNotTraceable: 'NOGQL1007',
  typeCondition: 'NOGQL1008',
  notKnownWhenSent: 'NOGQL1009',
  executorNotCalled: 'NOGQL1010',
  missingArgument: 'NOGQL1011',
  unknownArgument: 'NOGQL1012',
  computedKey: 'NOGQL1013',
  responseKeyCollision: 'NOGQL1014',
  guardNotHoistable: 'NOGQL1015',
  structuralArguments: 'NOGQL1016',
  structuralDepth: 'NOGQL1017',
  callbackData: 'NOGQL1018',
  tooManyPassedThrough: 'NOGQL1040',
  callbackUnbound: 'NOGQL1055',
  callbackReturn: 'NOGQL1056',
  pagesCallbacks: 'NOGQL1060',
  startInPages: 'NOGQL1061',
  queryRootEscapes: 'NOGQL1062',
  pagesShape: 'NOGQL1063',
  pageReadsNothing: 'NOGQL1064',
  pageParameterData: 'NOGQL1065',
  refetchTarget: 'NOGQL1066',
  optimisticLiteral: 'NOGQL1070',
  optimisticKey: 'NOGQL1071',
  optimisticTypename: 'NOGQL1072',
  optimisticArguments: 'NOGQL1073',
  optimisticList: 'NOGQL1074',
  optimisticTarget: 'NOGQL1075',
  impossibleType: 'NOGQL1085',
  definitionPlacement: 'NOGQL1090',
  definitionShape: 'NOGQL1091',
  definitionReads: 'NOGQL1092',
  startInDefinition: 'NOGQL1093',
  duplicateDefinition: 'NOGQL1094',
  notADefinition: 'NOGQL1095',
  serializedData: 'NOGQL1096',
  adhocCallback: 'NOGQL1097',
  watchListener: 'NOGQL1098',
  streamUse: 'NOGQL1099',
  errorsWithoutPartial: 'NOGQL1100',
  rootGuardNotDecided: 'NOGQL1101',
  queryOutsideComponent: 'NOGQL1102',
  fixtureNeedsMock: 'NOGQL1110',
  apiMethodNotCalled: 'NOGQL1120',
  optimisticPatch: 'NOGQL1125',
  removeTarget: 'NOGQL1126',
  insertTarget: 'NOGQL1127',
  insertArguments: 'NOGQL1128',
  insertValue: 'NOGQL1129',
  insertFeedUnchecked: 'NOGQL1276',
  ambientNotExported: 'NOGQL1135',
  ambientContext: 'NOGQL1136',
  ambientProvider: 'NOGQL1137',
  ambientContextOutsideRender: 'NOGQL1138',
  contextData: 'NOGQL1139',
  livePlacement: 'NOGQL1145',
  liveArgument: 'NOGQL1146',
  liveOption: 'NOGQL1147',
  liveHandoff: 'NOGQL1148',
  liveOwnResult: 'NOGQL1149',
  feedDefinitionUse: 'NOGQL1150',
  hookInServerComponent: 'NOGQL1185',
  connectPerProcess: 'NOGQL1186',
  visitorWithoutVisitor: 'NOGQL1270',
  helperOnScalar: 'NOGQL1161',
  typedAny: 'NOGQL1160',
  nestedNoRefetchPath: 'NOGQL1165',
  refetchFromType: 'NOGQL1166',
  nestedCapture: 'NOGQL1167',
  pageDefault: 'NOGQL1168',
  pagesSource: 'NOGQL1169',
  pagesForeignData: 'NOGQL1170',
  refetchConfig: 'NOGQL1171',
  nothingRead: 'NOGQL1175',
  castBack: 'NOGQL1215',
  pagesSourceNullable: 'NOGQL1235',
  connectSignalValue: 'NOGQL1245',
  graphcacheVersion: 'NOGQL1250',
  duplicateName: 'NOGQL2001',
  fragmentCycle: 'NOGQL2002',
  invalidDocument: 'NOGQL2003',
  missingFragment: 'NOGQL2004',
  argumentConflict: 'NOGQL2005',
  executorKey: 'NOGQL1030',
  reducerNotTraceable: 'NOGQL1031',
  executorSpread: 'NOGQL1032',
  overlappingRewrite: 'NOGQL1033',
} as const;

export interface Recipe {
  /** What the change does, in a few words. */
  title: string;
  before: string;
  after: string;
  /**
   * Which of the code's causes it fixes, where a code has several: a diagnostic of that
   * cause shows only its recipes (see `helpFor`), `nogql explain` shows them all.
   */
  cause?: string;
}

export interface CodeInfo {
  title: string;
  /** Why nogql needs this, in one paragraph. */
  explanation: string;
  recipes: Recipe[];
}

/**
 * What every code means and how to fix it. Kept apart from `codes` so that call sites
 * only ever pass a code; a code without an entry still works, with just its message.
 * The agent guide and `nogql explain` are generated from this.
 */
export const registry: Readonly<Record<string, CodeInfo>> = {
  NOGQL1001: {
    title: 'Read cannot be traced to a query',
    explanation:
      'Every field you read must be added to some query, so the compiler follows each value back to where it came from: ' +
      'a startQuery() call, a mutation or subscription result, or a parameter of the function the read is in (which makes ' +
      'that parameter a fragment its callers spread). A value from anywhere else, such as a function the compiler cannot ' +
      'see into, a module-level variable or a cast, would be read without being fetched and be undefined at runtime.',
    recipes: [
      {
        title: 'Receive the data as a parameter instead of loading it some other way',
        before: 'function Title() {\n  const todo = loadTodo();\n  return todo.text;\n}',
        after: 'function Title({ todo }: { todo: Todo }) {\n  return todo.text;\n}',
      },
      {
        title: 'Read from the query in the component that starts it',
        before: 'const todos = getTodosSomehow();\nreturn todos.length;',
        after: 'const query = startQuery();\nconst todos = query.todos({ limit: 10 });\nreturn todos.length;',
      },
    ],
  },
  NOGQL1002: {
    title: 'Field with arguments read without calling it',
    explanation:
      'Fields with arguments are methods in the generated types, because the arguments are part of what is fetched. The ' +
      'compiler aliases each call by its arguments, so the same field can be read with different arguments in one query. ' +
      'A field that cannot be null and whose arguments are all optional is also a plain property (read with no arguments); ' +
      'one that can be null is only a method: call it with no arguments, `todo.note()`.',
    recipes: [
      {
        title: 'Call the field, with its arguments or none',
        before: 'user.avatar',
        after: 'user.avatar({ size: 64 })',
      },
    ],
  },
  NOGQL1003: {
    title: 'Arguments are not an object literal',
    explanation:
      'The compiler writes each argument into the document, so it has to see them one by one. A value whose type has only ' +
      'the field\'s arguments as properties, the required ones not optional, is read member by member (`query.todo(args)` ' +
      'with `args: { id: string }`), also spread into a literal or picked with `?:` or `??`; any other value hides which arguments are passed.',
    recipes: [
      {
        title: 'Write the arguments as an object literal, or type the value with only the field\'s arguments',
        before: 'const args: Record<string, unknown> = { limit: 10 };\nquery.todos(args);',
        after: 'query.todos({ limit: 10 });',
      },
      {
        title: 'Keep what a call returns in a const before the query starts, and pass that',
        before: 'const q = startQuery();\nq.todos(make(paging));',
        after: 'const args = make(paging);\nconst q = startQuery();\nq.todos(args);',
      },
    ],
  },
  NOGQL1004: {
    title: 'Argument is not known when the query starts',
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
        title: 'Compute the final value before the query starts, or change a copy',
        before: 'const query = startQuery();\nfilter.limit++;\nquery.todos({ limit: filter.limit });',
        after: 'const limit = filter.limit + 1;\nconst query = startQuery();\nquery.todos({ limit });',
      },
      {
        title: 'Compute the value before the query starts, from props or state',
        before: 'const query = startQuery();\nconst limit = Math.random();\nquery.todos({ limit });',
        after: 'function List({ limit }: { limit: number }) {\n  const query = startQuery();\n  return query.todos({ limit });\n}',
      },
      {
        title: 'Read data that depends on other data in a second component with its own query',
        before: 'const user = query.viewer;\nquery.todos({ author: user.id });',
        after: '<TodosBy author={query.viewer.id} />\n// TodosBy calls startQuery() and reads query.todos({ author })',
      },
    ],
  },
  NOGQL1005: {
    title: 'Value in a fragment is not a fragment argument',
    explanation:
      'A function that receives schema data is a fragment. Values it uses in field arguments become fragment arguments: ' +
      'they must be literals, the function\'s own parameters (props), with literal defaults if any, or operators over those ' +
      '(n * 2, big ? 64 : 32) that run none of the program\'s code, so that whoever spreads the fragment can compute them when the query starts.',
    recipes: [
      {
        title: 'Take the value as a prop',
        before: 'function Comments({ todo }: { todo: Todo }) {\n  const first = pageSize();\n  return todo.comments({ first });\n}',
        after: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n  return todo.comments({ first });\n}',
      },
      {
        title: 'Give the prop a literal default',
        before: 'function Comments({ todo, first = PAGE * 2 }: Props)',
        after: 'function Comments({ todo, first = 10 }: Props)',
      },
    ],
  },
  NOGQL1006: {
    title: 'Fragment function has no name',
    explanation:
      'Fragments are named after the module, the function and the parameter (Module_function_param), so documents stay ' +
      'stable and readable. An anonymous function has no name to use. (Today the reads in such a function are ' +
      'reported as NOGQL1001: name the function to make its parameter a fragment.)',
    recipes: [
      {
        title: 'Name the function',
        before: 'export default ({ todo }: { todo: Todo }) => <li>{todo.text}</li>;',
        after: 'export default function TodoItem({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}',
      },
    ],
  },
  NOGQL1007: {
    title: 'Cannot see what is passed to a fragment prop, or what reads it',
    explanation:
      'When a function takes schema data inside an object parameter, callers spread its fragment where they build that ' +
      'object. If the object is built elsewhere, the compiler cannot tell which data is passed, so the child\'s fields ' +
      'are not added to the caller\'s query. The same goes the other way: schema data handed to code the compiler cannot ' +
      'see (a function without a body, a callback kept in a ref or a variable and called later, a component held in a ' +
      'variable, a property of an object stored for later) is typed with the full schema type, so whatever that code reads ' +
      'would not be fetched. A callback prop called where it is passed in is followed to every function passed for it. A ' +
      'parameter typed with only some fields (`Pick<Todo, \'id\' | \'done\'>`) selects exactly those fields where the data is passed.',
    recipes: [
      {
        title: 'Call a callback where it is passed in, instead of keeping it to call later',
        before: 'const ref = useRef(onSelect);\nreturn <li onClick={() => ref.current(todo)} />;',
        after: 'return <li onClick={() => onSelect(todo)} />;',
      },
      {
        title: 'Pass an object literal at the call',
        before: 'const props = { todo };\nrenderItem(props);',
        after: 'renderItem({ todo });',
      },
      {
        title: 'Pass only the values code out of sight needs',
        before: 'declare function save(todo: Todo): void;\nsave(todo);',
        after: 'declare function save(todo: { id: string; text: string }): void;\nsave({ id: todo.id, text: todo.text });',
      },
    ],
  },
  NOGQL1008: {
    title: 'No GraphQL type for a parameter',
    explanation:
      'A fragment is written "on" one GraphQL type. A parameter whose TypeScript type mixes schema types that share no ' +
      'interface or union cannot become one fragment.',
    recipes: [
      {
        title: 'Use a schema union or interface, or split the parameter',
        before: 'function Label({ item }: { item: Todo | Comment })',
        after: 'function Label({ item }: { item: SearchResult })\n// or two parameters: { todo?: Todo; comment?: Comment }',
      },
    ],
  },
  NOGQL1009: {
    title: 'Argument is not known when the mutation or subscription is sent',
    explanation:
      'Fields read from the result of a mutation or subscription are part of the same request. Their arguments must be ' +
      'known when it is sent, so they cannot depend on the result itself.',
    recipes: [
      {
        title: 'Use values from before the call',
        before: 'const todo = await mutation.addTodo({ text });\ntodo.comments({ first: todo.text.length });',
        after: 'const first = 5;\nconst todo = await mutation.addTodo({ text });\ntodo.comments({ first });',
      },
      {
        title: 'Read data that depends on the result in a follow-up query (a component that receives the id)',
        before: 'todo.comments({ first: todo.count })',
        after: '<Comments todoId={todo.id} />',
      },
    ],
  },
  NOGQL1010: {
    title: 'Mutation or subscription field is not called directly',
    explanation:
      'Each call of a mutation or subscription field compiles into its own operation at that call site. A field that is ' +
      'stored, passed around or picked at runtime cannot be tied to a call site.',
    recipes: [
      {
        title: 'Call the field where it is used; wrap it in a function to pass it around',
        before: 'const add = mutation.addTodo;\nawait add({ text });',
        after: 'const add = (text: string) => mutation.addTodo({ text });\nawait add(text);',
      },
    ],
  },
  NOGQL1011: {
    title: 'Required fragment argument is not passed',
    explanation:
      'A component uses one of its props in a field argument that is required (non-null) in the schema. Every place that ' +
      'renders the component has to pass that prop, or the component has to give it a literal default.',
    recipes: [
      {
        title: 'Pass the prop',
        before: '<Avatar user={user} />',
        after: '<Avatar user={user} size={24} />',
      },
      {
        title: 'Or give it a literal default where it is destructured',
        before: 'function Avatar({ user, size }: Props)',
        after: 'function Avatar({ user, size = 24 }: Props)',
      },
    ],
  },
  NOGQL1012: {
    title: 'Fragment argument value is not known when the query starts',
    explanation:
      'A prop used in a child\'s field argument becomes a fragment argument, bound where the child is rendered. Its value ' +
      'must be known when the query starts: a literal, a value the query can hoist (props or state of the component that ' +
      'starts the query), a prop of the parent passed straight through, or a value every query can compute for itself (a ' +
      'module-level const or signal, a context). Query data, a component\'s own state, values computed in loops and ' +
      'spread attributes are not; such a value read in the child itself, where the child can compute it, needs no prop. Data read from a definition (`startQuery(todoQuery, id)`) comes from a query that starts ' +
      'with the definition\'s argument alone: a value the reader has is not known there.',
    recipes: [
      {
        title: 'Pass a literal or a prop, not query data',
        before: '<Avatar user={todo.author} size={todo.text.length} />',
        after: '<Avatar user={todo.author} size={24} />',
      },
      {
        title: 'Pass the prop after a spread attribute, so the spread cannot override it',
        before: '<Item todo={todo} first={1} {...rest} />',
        after: '<Item todo={todo} {...rest} first={1} />',
      },
      {
        title: 'Under a definition, make the value part of its argument and read the field in the definition',
        before: 'const todoQuery = defineQuery((query, id: string) => query.todo({ id }));\n<Comments todo={startQuery(todoQuery, id)} first={first} />',
        after: 'const todoQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n<Comments comments={startQuery(todoQuery, { id, first })} />',
      },
    ],
  },
  NOGQL1013: {
    title: 'Computed key on schema data does not name a field',
    explanation:
      'The compiler selects the field a read names. A computed key (`todo[key]`) works when the key is a literal or is ' +
      'typed as a string literal or a union of them, and then every field it can be is selected. Any other key (a ' +
      '`string`, a number) could read any field at runtime, and only the ones selected are in the response.',
    recipes: [
      {
        title: 'Type the key as the field names it can be',
        before: 'function cell(todo: Todo, key: string) {\n  return todo[key];\n}',
        after: "function cell(todo: Todo, key: 'text' | 'done') {\n  return todo[key];\n}",
      },
      {
        title: 'Or read the field by name',
        before: 'return todo[column.key];',
        after: "return column.key === 'text' ? todo.text : todo.done;",
      },
    ],
  },
  NOGQL1014: {
    title: 'Two field reads get the same response key',
    explanation:
      'Each call of a field with arguments is aliased by a short hash of its arguments, so one selection can read the same ' +
      'field with different arguments. When two different argument sets hash to the same alias, one response would ' +
      'overwrite the other. This is rare and depends on the exact values.',
    recipes: [
      {
        title: 'Read one of them from its own query, in a child component',
        before: 'const a = todo.comments({ first: x });\nconst b = todo.comments({ first: y });',
        after: 'const a = todo.comments({ first: x });\nreturn <OtherComments id={todo.id} first={y} />; // starts its own query',
      },
    ],
  },
  NOGQL1015: {
    title: 'Query argument is guarded by something not known when the query starts',
    explanation:
      'A non-literal argument becomes a variable, computed where the query starts. An expression that is only safe under a ' +
      'guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`) is evaluated under the same guard there. When the guard ' +
      'itself is not known at that point (it reads query data, or a value computed later), the argument cannot be computed ' +
      'safely. A required argument whose type has no placeholder value (an input object with custom scalars, say) cannot be ' +
      'left empty when its guard does not hold either.',
    recipes: [
      {
        title: 'Guard with values known before the query starts',
        before: 'const q = startQuery();\nconst user = q.viewer;\nreturn user && q.todos({ owner: props.filter.owner });',
        after: 'const q = startQuery();\nreturn props.filter && q.todos({ owner: props.filter.owner });',
      },
      {
        title: 'Or pass the value to a child component that starts its own query',
        before: 'return todo.done && q.related({ to: todo.id });',
        after: 'return todo.done && <Related to={todo.id} />;',
      },
    ],
  },
  NOGQL1016: {
    title: 'Field with arguments read as a plain property through a structural type',
    explanation:
      'Schema data passed where a structural type (`{ avatar: string }`) is expected selects the fields that type ' +
      'names. A field with a required argument, or a nullable one with arguments, has no single value to select without ' +
      'them, so it cannot be read as a property.',
    recipes: [
      {
        title: 'Call the field where the data is, and pass the result',
        before: '<Avatar user={user} />\n// function Avatar(props: { user: { avatar: string | null } })',
        after: '<Avatar src={user.avatar({ size: 64 })} />\n// function Avatar(props: { src: string | null })',
      },
    ],
  },
  NOGQL1017: {
    title: 'Structural type nests deeper than the compiler follows',
    explanation:
      'Schema data passed where a structural type is expected selects every field the type names, level by level. A type ' +
      'that nests very deep, or refers to itself, would select without end, so the compiler stops and reports it.',
    recipes: [
      {
        title: 'Take the schema type itself, which becomes a fragment of what is read',
        before: 'type Deep = { author: { todos: Deep[] } | null };\nfunction show(value: Deep) { ... }',
        after: 'function show(value: Todo) { ... }',
      },
    ],
  },
  NOGQL1018: {
    title: 'Callback or component passed by reference could get data from anywhere',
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
        title: 'Make the callee whose code is out of sight generic in the data it passes on',
        before: 'declare function eachTodo(todos: Todo[], visit: (todo: Todo) => void): void;',
        after: 'declare function eachTodo<T>(todos: T[], visit: (todo: T) => void): void;',
      },
      {
        title: 'Type a callback\'s parameter with the fields it reads',
        before: 'declare function subscribe(listener: (todo: Todo) => void): void;',
        after: "declare function subscribe(listener: (todo: Pick<Todo, 'id' | 'text'>) => void): void;",
      },
      {
        title: 'Render the component where the data is, instead of wrapping it',
        before: 'const Bordered = withBorder(TodoItem);\nreturn <Bordered todo={todo} />;',
        after: 'return <Border><TodoItem todo={todo} /></Border>;',
      },
    ],
  },
  NOGQL1030: {
    title: 'Mutation or subscription field is picked by a key the compiler cannot read',
    explanation:
      'The field after `mutation` / `subscription` decides which operation is compiled at that call. A computed key only ' +
      'works when its type is one string literal; anything else could name a different field at runtime than the one compiled.',
    recipes: [
      {
        title: 'Name the field',
        before: 'const field = pickField();\nawait mutation[field]({ id });',
        after: 'await (archive ? mutation.archiveTodo({ id }) : mutation.deleteTodo({ id }));',
      },
    ],
  },
  NOGQL1031: {
    title: 'Subscription reducer cannot be followed',
    explanation:
      'What a reducer reads from each event decides which fields the subscription selects. The compiler has to see the ' +
      'reducer function itself: written inline, or a function declared in the project and passed by name.',
    recipes: [
      {
        title: 'Pass one reducer function, not an expression that picks one',
        before: 'subscription.todoAdded({ listId }, newestFirst ? prepend : append);',
        after:
          'subscription.todoAdded({ listId }, (all: Todo[] = [], todo) =>\n  newestFirst ? [todo, ...all] : [...all, todo],\n);',
      },
    ],
  },
  NOGQL1032: {
    title: 'A mutation or subscription call does not have its arguments and options where they go',
    explanation:
      'The compiler rewrites the call: a mutation takes its arguments object (when the field has arguments) and then its ' +
      'options, `addTodo({ text }, { optimistic })`; a mutation without arguments takes only the options, ' +
      '`markAllRead({ optimistic })`; a subscription takes its arguments, a reducer and options. The compiler reads the ' +
      'options where the runtime does, so a call with more values than that, options written where the arguments go, an ' +
      'option the runtime does not have (`context`, `optimistic`, `refetch`, `remove` and `insert` are the options), or ' +
      'spread arguments, whose values could go anywhere, is an error.',
    recipes: [
      {
        cause: 'spread',
        title: 'Pass the arguments object and the options explicitly',
        before: 'const args = [{ text }, { refetch: false }] as const;\nmutation.addTodo(...args)',
        after: 'mutation.addTodo({ text }, { refetch: false })',
      },
      {
        cause: 'none',
        title: 'Pass only the options to a mutation without arguments',
        before: "mutation.markAllRead({}, { optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
      {
        cause: 'arity',
        title: 'Pass the arguments object, then one options object',
        before: 'mutation.addTodo({ text }, { refetch: false }, { context: {} })',
        after: 'mutation.addTodo({ text }, { refetch: false, context: {} })',
      },
      {
        cause: 'order',
        title: 'Pass the options second, after the arguments',
        before: 'mutation.toggleTodo({ id: todo.id, optimistic: { id: todo.id, done: !todo.done } })',
        after: 'mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })',
      },
      {
        cause: 'option',
        title: 'Use the options the runtime has',
        before: "mutation.addTodo({ text }, { refetchQueries: ['Todo'] })",
        after: "mutation.addTodo({ text }, { refetch: ['Todo'] })",
      },
    ],
  },
  NOGQL1033: {
    title: 'Two rewrites of the same code overlap',
    explanation:
      'The compiler rewrites calls of fields with arguments, startQuery() and mutation/subscription calls in place. Two ' +
      'rewrites that only partly overlap cannot both be applied. This is not expected to happen: please report it with the code.',
    recipes: [
      {
        title: 'Split the expression so each call stands on its own',
        before: 'const text = (await mutation.addTodo({ text: query.todos({ limit })[0].text })).text;',
        after: 'const first = query.todos({ limit })[0];\nconst added = await mutation.addTodo({ text: first.text });',
      },
    ],
  },
  NOGQL1040: {
    title: 'Component passes too many props on for the query to follow',
    explanation:
      'A prop that a child uses in a field argument is followed through every component that passes it on. A component ' +
      'that hands many different parts of its props to the components it renders multiplies the combinations, so past a ' +
      'limit they are no longer followed: conditions are then fetched regardless, but an argument value has to be known.',
    recipes: [
      {
        title: 'Compute the value where the query starts and pass it straight down',
        before: '<Tree todo={todo} options={props.options} />\n// ...many levels each passing options.a, options.b, ... on',
        after: '<Tree todo={todo} comments={props.options.comments} />',
      },
    ],
  },
  NOGQL1055: {
    title: 'Cannot see which function is passed for a callback that gets schema data',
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
      'the compiler cannot follow (returned by a call, held in a `Map`, called through `.call`/`.apply`, given to a callback ' +
      'by a function of the project) is this error, rather than a call of the first of them.',
    recipes: [
      {
        title: 'Pass a function written here, or declared in the project',
        before: '<Row todo={todo} onSelect={handlers[kind]} />',
        after: '<Row todo={todo} onSelect={(picked) => handlers[kind](picked.id)} />',
      },
      {
        title: 'Pass the callback explicitly after a spread',
        before: 'const handlers = { onSelect: (todo: Todo) => select(todo.id) };\nreturn <Row todo={todo} {...handlers} />;',
        after: 'return <Row todo={todo} {...handlers} onSelect={(picked) => select(picked.id)} />;',
      },
      {
        title: 'Render the component by its name',
        before: 'const Item = pickRow(kind);\nreturn <Item todo={todo} onSelect={(t) => select(t.id)} />;',
        after: 'return <Row todo={todo} onSelect={(t) => select(t.id)} />;',
      },
      {
        title: 'Call the function where its list or object is iterated, or by its key',
        before: 'const render = pickCell(key);\nreturn render(todo);',
        after: 'return cells[key](todo);',
      },
    ],
  },
  NOGQL1056: {
    title: 'A callback returns data it does not get through its parameters',
    explanation:
      'When a component calls a callback and reads the result (`props.pick(todos).text`), those reads are added to what ' +
      'the component passed to the callback, which works when every function passed for it returns data it was called ' +
      'with (`(todos) => todos[0]`). A function that returns other data (from its own query, a variable around it, a ' +
      'function out of sight) returns something the component\'s reads cannot be added to.',
    recipes: [
      {
        title: 'Return data from the parameters',
        before: '<Picker todos={todos} pick={() => selected} />',
        after: '<Picker todos={todos} pick={(all) => all.find((todo) => todo.id === selectedId)} />',
      },
      {
        title: 'Read the fields in the callback instead',
        before: 'const picked = props.pick(todos);\nreturn <b>{picked.text}</b>;',
        after: '// pick: (todos: Todo[]) => string, returning the text it reads\nreturn <b>{props.pick(todos)}</b>;',
      },
    ],
  },
  NOGQL1060: {
    title: 'startPages() is not given two inline functions',
    explanation:
      'The compiler builds the query of a paginated list from the page function, and computes its variables per page from ' +
      'the page parameter, so it has to see the function itself. The second function says which page comes next; the runtime ' +
      'runs it on every page it loads.',
    recipes: [
      {
        title: 'Write both functions inline',
        before: 'const feed = startPages(readPage, nextCursor);',
        after:
          'const feed = startPages(\n  (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n' +
          '  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined),\n);',
      },
    ],
  },
  NOGQL1061: {
    title: 'An operation is started inside a startPages() function',
    explanation:
      'The functions of startPages() run once per page, while rendering. Every page is read from the one query the page ' +
      'function is given, so starting another query, a mutation or a subscription there would start one per page.',
    recipes: [
      {
        title: 'Read the data from the page query, or start the operation in the component',
        before: '(query, after = null) => {\n  const viewer = startQuery().viewer;\n  return query.todoPages({ first: 10, after });\n}',
        after: 'const viewer = startQuery().viewer;\nconst feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), next);',
      },
    ],
  },
  NOGQL1062: {
    title: 'The query root of a page is used other than to read from it',
    explanation:
      'The page function is given the query root of one page. What it returns is the page, and the fields read from the root ' +
      'are what gets fetched; the root itself handed on or kept elsewhere would be the data of one page, read where the compiler ' +
      'does not follow it.',
    recipes: [
      {
        title: 'Read the fields in the page function and return them',
        before: '(query, after = null) => ({ query, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
      },
    ],
  },
  NOGQL1063: {
    title: 'A startPages() function has a shape the runtime cannot call',
    explanation:
      'The page function is called as (query, pageParameter) and the second function as (page, pageParameter), once per page, ' +
      'while rendering. Rest parameters, more parameters, async functions and generators do not fit that.',
    recipes: [
      {
        title: 'Take the query and the page parameter, and return synchronously',
        before: 'async (query, after = null) => query.todoPages({ first: 10, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
      },
    ],
  },
  NOGQL1064: {
    title: 'The page function reads nothing from its query',
    explanation:
      'Each page is one run of the query the page function reads from. A page function that returns nothing read from its ' +
      'query leaves nothing to fetch.',
    recipes: [
      {
        title: 'Return what the page reads from the query',
        before: '(query, offset = 0) => offset',
        after: '(query, offset = 0) => query.todos({ limit: 10, offset })',
      },
    ],
  },
  NOGQL1065: {
    title: 'The page parameter holds schema data',
    explanation:
      'The page parameter becomes variables of the query that fetches each page, so it has to be something the server takes ' +
      'to find a page: a cursor, an offset or an id. Schema data cannot be sent as a variable.',
    recipes: [
      {
        title: 'Pass the cursor or the id instead of the object',
        before: '(page) => page.edges.at(-1)?.node',
        after: '(page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined)',
      },
    ],
  },
  NOGQL1066: {
    title: 'refetch() is not given what startQuery() or startPages() returned',
    explanation:
      'refetch() runs the query that returned its argument again, and the runtime knows which one only for the value ' +
      'startQuery() or startPages() returned (or a hook returned of it). Data read from a query, or received by a component, ' +
      'cannot tell which query it came from.',
    recipes: [
      {
        title: 'Refetch where the query starts, and pass a callback down',
        before: 'function TodoList({ todos }: { todos: Todo[] }) {\n  return <button onClick={() => refetch(todos)}>Refresh</button>;\n}',
        after:
          'function TodoList({ todos, onRefresh }: { todos: Todo[]; onRefresh: () => void }) {\n' +
          '  return <button onClick={onRefresh}>Refresh</button>;\n}\n// in the parent: <TodoList todos={query.todos()} onRefresh={() => refetch(query)} />',
      },
    ],
  },
  NOGQL1070: {
    title: 'The optimistic value, remove or insert is not written where the compiler can read it',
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
        cause: "literal",
        title: "Write the value as a literal, or a condition between literals",
        before: "const patch = todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic: patch })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true } })",
      },
      {
        cause: "literal",
        title: "Write a nested object as a literal, or null",
        before: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user } })",
        after: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user ? { id: user.id, name: user.name } : null } })",
      },
      {
        cause: "spread",
        title: "Write the fields that change, and the id",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { ...todo, done: !todo.done } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })",
      },
      {
        cause: "variable",
        title: "Write the literal in the call instead of a variable",
        before: "const optimistic = { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
      {
        cause: "spread-options",
        title: "Spread only options without an optimistic value",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true }, ...options })",
        after: "mutation.toggleTodo({ id: todo.id }, { context: options.context, optimistic: { id: todo.id, done: true } })",
      },
      {
        cause: "options",
        title: "Write the options in the call, with plain names",
        before: "const options = { remove: todo };\nmutation.deleteTodo({ id: todo.id }, options)",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
    ],
  },
  NOGQL1071: {
    title: 'An object in the optimistic value has no key fields',
    explanation:
      'An optimistic value changes objects that are already on screen, found by their key fields (the keyFields config, `id` ' +
      'by default). An object of a type with key fields changes nothing without them. An object of a type without key ' +
      'fields, like a payload wrapper (`{ issue: Issue }`), is only the way to the keyed objects inside it: it can lead to ' +
      'them, but its own scalar fields are shown nowhere. An object that is being created has no id yet: show it in a list ' +
      'with `insert: { into, value }`.',
    recipes: [
      {
        cause: "key",
        title: "Write the id of the object that changes",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { text } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        cause: "key",
        title: "Insert an object that is being created",
        before: "mutation.addTodo({ text }, { optimistic: { text, done: false } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "payload",
        title: "Write a payload wrapper as the path to the object inside it",
        before: "mutation.updateIssue({ id, title }, { optimistic: { clientMutationId: '1', issue: { title } } })",
        after: "mutation.updateIssue({ id, title }, { optimistic: { issue: { id, title } } })",
      },
    ],
  },
  NOGQL1072: {
    title: 'The optimistic value does not say which type its object is',
    explanation:
      'When the mutation returns an interface or a union, the object could be any of its types, and two types can share an ' +
      'id. The runtime finds the objects to change by typename and key fields, so a value for an abstract type writes its ' +
      '`__typename`, as a string literal of one of the possible types: a variable, even one typed as a union of names, does ' +
      'not tell the compiler which fields to select. A mutation that returns a scalar names the type of each object it ' +
      'changes the same way.',
    recipes: [
      {
        cause: "missing",
        title: "Write the __typename",
        before: "mutation.pin({ id: item.id }, { optimistic: { id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        cause: "literal",
        title: "Write the __typename as a string literal",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: item.__typename, id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        cause: "wrong",
        title: "Write a type the field can return",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Label', id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
    ],
  },
  NOGQL1073: {
    title: 'A field with arguments is in the optimistic value',
    explanation:
      'A field that takes arguments has a value per set of arguments, and an optimistic value has no way to say which one it ' +
      'changes. The field shows its new value when the mutation returns.',
    recipes: [
      {
        cause: "arguments",
        title: "Leave the field out",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true, comments: [] } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
    ],
  },
  NOGQL1074: {
    title: 'The optimistic value writes a list of objects',
    explanation:
      'An optimistic value changes objects on screen, found by their key fields. A list of objects in it is taken when it is ' +
      'written from the list itself, keeping some of its objects or putting them in another order (`todo.labels.filter(...)`, ' +
      '`.slice(...)`, `.toSorted(...)`, `.toReversed()`, `[...todo.labels].sort(...)`): those are references to objects already ' +
      'on screen, and each query shows the list from its own objects, found by their key fields (a `null` item keeps its ' +
      'place; objects without key fields cannot be found, and such a list cannot be written). A list with an object that is not in it is an insert: ' +
      '`insert: { into, value }` names the list and writes the new object. A list a mutation returns refreshes when it does. ' +
      "A list of scalars, like tags: ['urgent'], is a plain value: it can be written, and replaces the list whole.",
    recipes: [
      {
        cause: "result",
        title: "Leave the value out: the list refreshes when the mutation returns",
        before: "mutation.addTodos({ texts: [text] }, { optimistic: [{ id: temporaryId(), text }] })",
        after: "mutation.addTodos({ texts: [text] })",
      },
      {
        cause: "field",
        title: "Remove or reorder objects already in the list: write it from the list itself",
        before: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.map((label) => ({ id: label.id, name: label.name })).filter((label) => label.id !== id) } })",
        after: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.filter((label) => label.id !== id) } })",
      },
      {
        cause: "field",
        title: "Add an object: insert it into the list",
        before: "mutation.labelTodo({ id: todo.id, name: text }, { optimistic: { id: todo.id, labels: [...todo.labels, { id: temporaryId(), name: text }] } })",
        after: "mutation.labelTodo({ id: todo.id, name: text }, { insert: { into: todo.labels, value: { id: temporaryId(), name: text } } })",
      },
      {
        cause: "field",
        title: "Or leave the list out: it shows what the mutation returns",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, labels: [] } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        cause: "keyless",
        title: "Objects without key fields cannot be found in each query's list: leave the list out",
        before: "mutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: todo.steps.toReversed() } })",
        after: "mutation.reorderSteps({ id: todo.id })",
      },
    ],
  },
  NOGQL1075: {
    title: 'The optimistic value names a field the result does not have',
    explanation:
      'An optimistic value is shaped like the mutation\'s result: the object it returns, with the fields that change. A ' +
      'mutation that returns a scalar has no object to show, and a field its type does not have cannot be shown either.',
    recipes: [
      {
        cause: "field",
        title: "Write fields of the type the mutation returns",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, isDone: true } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
    ],
  },
  NOGQL1085: {
    title: 'A field is read on schema data that cannot have it',
    explanation:
      'The compiler selects a field on the schema types the value can be. A type predicate or assertion ' +
      '(`function isUser(x: unknown): x is User`), a cast or an intersection can give schema data a type it cannot be: ' +
      'a Todo is never a User, so `todo.name` after `if (isUser(todo))` reads a field no selection of a Todo can ' +
      'hold. The value would be undefined at runtime, so the read is an error rather than a field fetched for nothing. ' +
      'Narrowing a value of an abstract type to one of its members (`node` of type Node to User) is selected through an ' +
      'inline fragment and is fine.',
    recipes: [
      {
        title: 'Check the __typename of a value that can be several types',
        before: 'const todo = query.todos()[0];\nif (isUser(todo)) return todo.name;',
        after: 'const result = query.search({ text })[0];\nif (result.__typename === \'User\') return result.name;',
      },
      {
        title: 'Read the other type where it is in the schema',
        before: 'if (isUser(todo)) return todo.name;',
        after: 'return todo.author?.name;',
      },
    ],
  },
  NOGQL1090: {
    title: 'A definition is not a module-level const with an inline callback',
    explanation:
      'defineQuery() is compiled into plain data: the operation built from the callback, and a function computing its ' +
      'variables from the argument. The compiler has to see the callback, and the definition has to be one value with one ' +
      'name: readers anywhere in the project find it by that name and add what they read to its operation. One made inside ' +
      'a function, a component or a factory would be a new definition, and a new cache entry, each time it runs.',
    recipes: [
      {
        title: 'Define it at the top level of a module and pass what changes as its argument',
        before: 'function IssuePage({ number }: { number: number }) {\n  const issue = defineQuery((query) => query.issue({ number }));\n  return startQuery(issue)?.title;\n}',
        after: 'export const issue = defineQuery((query, number: number) => query.issue({ number }));\n\nfunction IssuePage({ number }: { number: number }) {\n  return startQuery(issue, number)?.title;\n}',
      },
    ],
  },
  NOGQL1091: {
    title: 'A definition takes more than one argument',
    explanation:
      'Every way of running a definition passes one argument after the definition: startQuery(issue, arg), ' +
      'api.preload(issue, arg), api.fetch(issue, arg). The callback is called as (query, arg) and returns synchronously.',
    recipes: [
      {
        title: 'Pass several values as one object',
        before: 'defineQuery((query, owner: string, name: string) => query.repository({ owner, name }))',
        after: 'defineQuery((query, { owner, name }: { owner: string; name: string }) => query.repository({ owner, name }))',
      },
    ],
  },
  NOGQL1092: {
    title: 'A definition reads something other than its argument and module constants',
    explanation:
      'A definition runs outside components: in a loader, a hover handler, a Worker. The values its query is sent with are ' +
      'computed from its argument alone (and module constants and their members, `page.limit`), so that preloading and ' +
      'rendering with the same argument send the same request. State, signals, stores and properties of other objects are ' +
      'not known there, and could change without the definition knowing.',
    recipes: [
      {
        title: 'Make it the argument, and pass it where the definition runs',
        before: 'export const todos = defineQuery((query) => query.todos({ status: filter.value }));',
        after: 'export const todos = defineQuery((query, status: Status | null) => query.todos({ status }));\n// startQuery(todos, filter.value), api.preload(todos, filter.value)',
      },
    ],
  },
  NOGQL1093: {
    title: 'An operation is started inside a definition or api.query()',
    explanation:
      'The callback of defineQuery() or api.query() is the body of one operation, read from the query root it is given. ' +
      'startQuery(), startPages() or another definition inside it would be a second operation, started every time the ' +
      'data is read.',
    recipes: [
      {
        title: 'Read the data from the query root',
        before: 'defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: startQuery().viewer }))',
        after: 'defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: query.viewer }))',
      },
    ],
  },
  NOGQL1094: {
    title: 'Two definitions are the same query',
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
        title: 'Import the definition that exists and run it',
        before: '// IssueHeader.tsx\nconst header = defineQuery((query, number: number) => query.issue({ number }));',
        after: "// IssueHeader.tsx\nimport { issue } from './queries';\nconst data = startQuery(issue, number);",
      },
    ],
  },
  NOGQL1095: {
    title: 'A definition is run without its name',
    explanation:
      'startQuery(definition, arg), api.fetch() and api.watch() return what the definition\'s callback returns, and what ' +
      'is read from it is added to that definition\'s operation. The compiler finds the definition by its name: a const ' +
      'initialized with defineQuery(), imported or not. A definition passed in as a parameter or picked from an object at ' +
      'runtime could be any of them. api.preload() reads nothing and takes any definition.',
    recipes: [
      {
        title: 'Run the definition where it is named',
        before: 'async function load(definition: QueryDefinition<Todo | null, [string]>) {\n  return (await api.fetch(definition, id))?.text;\n}',
        after: "import { todo } from './queries';\nasync function load() {\n  return (await api.fetch(todo, id))?.text;\n}",
      },
    ],
  },
  NOGQL1096: {
    title: 'Schema data is serialized without reading its fields',
    explanation:
      'The compiler selects the fields code reads. JSON.stringify(), Response.json(), postMessage() and console.log() take ' +
      'any value and read every field the object has at runtime, which the compiler cannot see: when nothing else reads a ' +
      'field of the data, only its key fields are fetched, and the output silently lacks the rest. This is a warning, and ' +
      'only when this module selects nothing on the data, so logging data that is read anyway stays quiet. The data of a ' +
      'definition is fetched with what all its readers read, so there what is sent depends on the other readers.',
    recipes: [
      {
        title: 'Send the fields you mean',
        before: 'return Response.json(await api.fetch(issues, repo));',
        after: 'const list = await api.fetch(issues, repo);\nreturn Response.json(list.map((issue) => ({ number: issue.number, title: issue.title })));',
      },
      {
        title: 'Or pass it where it is typed with the fields it needs',
        before: 'send(JSON.stringify(todo));',
        after: 'function send(todo: { id: string; text: string }) { socket.send(JSON.stringify(todo)); }\nsend(todo);',
      },
    ],
  },
  NOGQL1097: {
    title: 'api.query() is not given an inline function of the query root',
    explanation:
      'Each api.query() call is an operation of its own, built from what its function reads from the query root. The ' +
      'compiler has to see the function, which takes the query root only: values it needs come from around the call, ' +
      'where they are evaluated when the call runs.',
    recipes: [
      {
        title: 'Write the function inline and capture the values',
        before: 'const read = (query: Query) => query.todos({ limit });\nawait api.query(read);',
        after: 'await api.query((query) => query.todos({ limit }));',
      },
    ],
  },
  NOGQL1098: {
    title: 'The listener of api.watch() is not written inline',
    explanation:
      'What the listener reads from state.data is added to the definition\'s operation, as it is for any reader of a ' +
      'definition. The compiler follows an inline function; a listener passed by name could read anything.',
    recipes: [
      {
        title: 'Write the listener inline, and hand on the values it reads',
        before: 'api.watch(todo, id, render);',
        after: 'api.watch(todo, id, (state) => render(state.data?.text, state.loading));',
      },
    ],
  },
  NOGQL1099: {
    title: 'A subscription of connect(client) is not read with for await',
    explanation:
      'api.subscription.field(args) returns an async iterable of the events. The compiler selects what the body of a ' +
      'for await loop reads from each event; an iterator driven by hand, or a stream passed to another function or ' +
      'returned, could read anything. Breaking out of the loop (or returning from it) unsubscribes.',
    recipes: [
      {
        title: 'Loop over the events with for await',
        before: 'const events = api.subscription.todoAdded()[Symbol.asyncIterator]();\nconst { value } = await events.next();\nshow(value.text);',
        after: 'for await (const todo of api.subscription.todoAdded()) {\n  show(todo.text);\n  break;\n}',
      },
    ],
  },
  NOGQL1100: {
    title: '`errorsOf()` is given a query not started with `partial: true`',
    explanation:
      'A query whose result has errors throws to the error boundary on its first load, also when the result carries ' +
      'partial data, and a later result with errors never replaces the data on screen. So the data of a query is never ' +
      'data with errors, and errorsOf() would always return nothing. Only a query started with { partial: true } shows ' +
      'data that came with errors (the fields that failed are null); errorsOf() returns those errors, by field names.',
    recipes: [
      {
        title: 'Show partial data, and its errors',
        before: 'const query = startQuery();\nconst failed = errorsOf(query);',
        after: 'const query = startQuery({ partial: true });\nconst failed = errorsOf(query); // [{ message, path: [\'viewer\', \'project\'] }]',
      },
      {
        title: 'Or handle the error in the boundary',
        before: 'const failed = errorsOf(query);',
        after: '<QueryBoundary fallback={(error, retry) => <ErrorCard error={error} onRetry={retry} />}>...</QueryBoundary>',
      },
    ],
  },
  NOGQL1101: {
    title: 'A guard around a root field cannot be decided when the query starts (warning)',
    explanation:
      'A query whose every root field is excluded by its conditions sends no request. A condition is evaluated where the ' +
      'query starts; one that cannot be (a function call, a value computed after the query starts) is left out, so the ' +
      'field is fetched regardless: the data is there whenever the read happens, but the request is sent even when the ' +
      'condition is false. This is a warning, not an error: the code works, it only sends more than it needs to.',
    recipes: [
      {
        title: 'Compute the condition before the query starts',
        before: 'const query = startQuery();\nconst viewer = isTokenValid() ? query.viewer : null;',
        after: 'const signedIn = isTokenValid();\nconst query = startQuery();\nconst viewer = signedIn ? query.viewer : null;',
      },
    ],
  },
  NOGQL1102: {
    title: '`startQuery()` is called in a function that is neither a component nor a hook (warning)',
    explanation:
      'startQuery() and startPages() are hooks: they run while a component renders and follow the rules of hooks. Called in ' +
      'a plain function (an event handler, a loader, a helper whose name does not start with use), they compile, and then ' +
      'fail at runtime with an invalid hook call. To load data outside of rendering, define the query with defineQuery() and ' +
      'run it with connect(client) (api.fetch, api.preload); to share a query between components, put it in a hook whose name starts with use.',
    recipes: [
      {
        title: 'Name the function as a hook, and call it while rendering',
        before: 'function loadViewer() {\n  return startQuery().viewer;\n}',
        after: 'function useViewer() {\n  return startQuery().viewer;\n}',
      },
    ],
  },
  NOGQL1110: {
    title: 'A plain object passed to a component that reads fields with arguments',
    explanation:
      'Data made in the code (an object literal, a const holding one) may be passed to a component that receives ' +
      'schema data, in a test say: it selects nothing. But the compiled component reads a field with arguments by its ' +
      'response key (`todo.comments({ first: 3 })` compiles to `todo.comments_253c1bf9`), which a plain object does not ' +
      'have. `mock()` from @nogql/runtime/testing answers those reads from the field it names: `{ comments: [...] }`, or ' +
      'a function of the arguments. `nogql print --fixture <Component>` prints the object to start from.',
    recipes: [
      {
        title: 'Wrap the fixture in mock()',
        before: "render(<TodoItem todo={{ id: '1', text: 'Write tests', comments: [] }} />);",
        after:
          "import { mock } from '@nogql/runtime/testing';\n" +
          "render(<TodoItem todo={mock<Todo>({ id: '1', text: 'Write tests', comments: [] })} />);",
      },
    ],
  },
  NOGQL1120: {
    title: 'A method of connect(client) is not called on it',
    explanation:
      'The compiler finds the definition a call runs, and the callback of an ad-hoc query, at calls written as ' +
      'api.fetch(definition, arg), api.preload(...), api.watch(...) and api.query(...). A method taken off the object ' +
      '(const { fetch } = api, const load = api.fetch) and called later is a call the compiler does not see as one of ' +
      'these, so what is read from its result would not be fetched.',
    recipes: [
      {
        title: 'Call the method on what connect(client) returned',
        before: 'const { fetch } = connect(client);\nconst todo = await fetch(todoById, id);',
        after: 'const api = connect(client);\nconst todo = await api.fetch(todoById, id);',
      },
    ],
  },
  NOGQL1125: {
    title: 'The optimistic value of a mutation that returns no object is not a typed patch',
    explanation:
      'A mutation that returns a scalar, like `deleteProject: Boolean`, has no object to show. Its optimistic value names ' +
      'the objects it changes instead: an object literal with a `__typename` (a string literal of an object type), its key ' +
      'fields and the fields to show, a list of them, or a list made with `xs.map((x) => ({ ... }))` (`flatMap`, after ' +
      '`filter` too) whose callback returns one such literal: every object of the list is patched, an empty list patches ' +
      'nothing, and an object named twice gets the fields of the last. The patch is held until the mutation settles; on ' +
      'success the queries that show those objects refetch, on failure the whole patch is taken back.',
    recipes: [
      {
        cause: 'typename',
        title: 'Name the object with __typename and its key fields',
        before: "mutation.archiveTodo({ id: todo.id }, { optimistic: { done: true } })",
        after: "mutation.archiveTodo({ id: todo.id }, { optimistic: { __typename: 'Todo', id: todo.id, done: true } })",
      },
      {
        cause: 'literal',
        title: 'Write each object as a literal, or map a list to one',
        before: "const read = (n: Notification) => ({ __typename: 'Notification' as const, id: n.id, read: true });\nmutation.markAllRead({ optimistic: unread.map(read) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
    ],
  },
  NOGQL1126: {
    title: 'remove does not name an object, or remove.from is not a feed',
    explanation:
      '`remove` hides objects from every list on screen until the mutation settles and the lists have their new data. It ' +
      'finds them by typename and key fields, so it takes schema data read from a query (an object with a `__typename` the ' +
      'compiler knows), an object literal with a `__typename` string literal and the key fields, or an array of those. ' +
      '`remove: { from: feed, value }` hides them from one feed only: `from` is what `startPages()` returned, resolved at ' +
      'compile time like `insert.into`.',
    recipes: [
      {
        cause: "feed",
        title: "Hide the object from every list, or name a feed",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { from: todos, value: todo } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        cause: "object",
        title: "Pass the object from the query",
        before: "mutation.deleteTodo({ id: todo.id }, { remove: { id: todo.id } })",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
      {
        cause: "object",
        title: "Or write its typename and id",
        before: "mutation.deleteTodo({ id }, { remove: { id } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        cause: "key",
        title: "Write the key fields of the object",
        before: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo' } })",
        after: "mutation.deleteTodo({ id }, { remove: { __typename: 'Todo', id } })",
      },
      {
        cause: "keyless",
        title: "Leave remove out: the lists refresh when the mutation returns",
        before: "mutation.dismiss({ text }, { remove: { __typename: 'Banner', text } })",
        after: "mutation.dismiss({ text })",
      },
    ],
  },
  NOGQL1127: {
    title: 'insert.into is not a list of a query',
    explanation:
      '`insert.into` is resolved at compile time to the list it names: the parent object (by key), the field and its ' +
      'arguments, or a root field of a query, or a feed. It must be written as a field read of schema data (`list.todos`, ' +
      '`query.todos()`, `project.issues({ first: 10 })`), a feed from `startPages`, or a list a definition returns as ' +
      '`startQuery()` or `api.live()` handed it out (`timeline`, `data.messages`, `current.data.value`; the runtime finds ' +
      'where it shows), inside an object literal written in the call. An array made in code (`todos.filter(...)`, ' +
      '`feed.pages.flatMap(...)`, `list ?? []` written there) is in no query, so it cannot be found again, and a parent ' +
      'object without key fields cannot be found either.',
    recipes: [
      {
        cause: "literal",
        title: "Write insert in the call",
        before: "const insert = { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } };\nmutation.addTodo({ text }, { insert })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "derived",
        title: "Insert into the field read, not a derived array",
        before: "const open = todos.filter((each) => !each.done);\nmutation.addTodo({ text }, { insert: { into: open, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "field",
        title: "Name a list of objects",
        before: "mutation.addTodo({ text }, { insert: { into: query.viewer, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "keyless",
        title: "Leave insert out: the list refreshes when the mutation returns",
        before: "mutation.addTodo({ text }, { insert: { into: query.board.todos, value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text })",
      },
    ],
  },
  NOGQL1128: {
    title: 'The arguments of insert.into do not trace to a query',
    explanation:
      'A list field with arguments has a list per set of arguments, and the runtime finds the list to insert into by its response key. ' +
      'Literals and constants give that key at compile time; other arguments are read like the query that shows the list reads them, ' +
      'with the same variables, so the read in insert.into has to be one the compiler traces to that query. The values the call ' +
      'passes go along, and the runtime inserts only into the lists whose queries have them (two lists with different limits ' +
      'each get their own inserts). A function call in the arguments is never moved to where a query starts, so no list on ' +
      'screen was read with its value.',
    recipes: [
      {
        cause: "call",
        title: "Pass the arguments the way the list is read: the same values, no call",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: Math.min(limit, 50) }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
    ],
  },
  NOGQL1129: {
    title: 'insert.value is not an object of the list, or lacks a field the list reads',
    explanation:
      '`insert.value` is the object shown in the list while the mutation runs: an object literal with fields of the list\'s ' +
      'item type, its key fields (use `temporaryId()` for an object that has no id yet) and a `__typename` when the list ' +
      'holds an interface or union. A nested object is a literal or data from a query, like the current user; a list of ' +
      'objects is `[]`, a list of object literals or `xs.map((x) => ({ ... }))`, each item checked like the value. Fields ' +
      'with arguments cannot be written. The list `insert.into` names shows the value at once, so it has to have every field ' +
      'that list\'s items read (`null` or `[]` where the type allows them): a field left out is an error naming the component ' +
      'that reads it. Other lists of the same type show it where it has every field their items read.',
    recipes: [
      {
        cause: "key",
        title: "Give the new object a temporary id",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { text, done: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "fill",
        title: "Write every field the list's items read: null or [] for what the new object has none of yet",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "data",
        title: "Read what the list shows of query data where it comes from, or write it as a literal",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: viewer, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: { id: viewer.id, name: viewer.name }, labels: [] } } })",
      },
      {
        cause: "list",
        title: "Write a list of objects as [], a list of literals, or a map that returns one",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        cause: "item",
        title: "Leave out the items that are not there, before the map",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.map((name) => (name ? { id: temporaryId(), name } : null)) } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: picked.filter((name) => name).map((name) => ({ id: temporaryId(), name })) } } })",
      },
      {
        cause: "field",
        title: "Write fields of the list's item type",
        before: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, isDone: false, author: null, labels: [] } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "type",
        title: "Say which type an object of an interface or union is",
        before: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { id: temporaryId(), text } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.search({ text }), value: { __typename: 'Todo', id: temporaryId(), text } } })",
      },
      {
        cause: "literal",
        title: "Write the value as an object literal in the call",
        before: "const value = { id: temporaryId(), text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        cause: "spread",
        title: "Write the fields one by one instead of spreading",
        before: "const draft = { text, done: false, author: null, labels: [] };\nmutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), ...draft } } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
    ],
  },
  NOGQL1276: {
    title: 'An insert into a feed the compiler cannot follow to its startPages() is not checked (warning)',
    explanation:
      'The value of `insert: { into: feed }` has to have every field the feed\'s items read, or the list cannot show it until ' +
      'the server answers (NOGQL1129). The compiler finds those reads at the feed\'s startPages(): in the same module, through a ' +
      'hook that returns the feed, and through the props it is handed down as, to every component that renders the one inserting. ' +
      'A feed it cannot follow there (kept in a context or a store, a prop of a component nothing in the project renders) is ' +
      'inserted into unchecked, and this warning says so.',
    recipes: [
      {
        title: 'Hand the feed down as a prop from the component that starts it',
        before: 'const feed = useContext(FeedContext);\nmutation.addTodo({ text }, { insert: { into: feed, value } });',
        after: 'function Add({ feed }: { feed: Feed }) {\n  mutation.addTodo({ text }, { insert: { into: feed, value } });\n}\n// where the feed starts:\nconst feed = useFeed();\nreturn <Add feed={feed} />;',
      },
      {
        title: 'Or start the feed in a hook the component calls',
        before: 'const feed = useContext(FeedContext);',
        after: 'const feed = useFeed(); // returns startPages(...)',
      },
    ],
  },
  NOGQL1135: {
    title: 'A value every query computes for itself is not exported',
    explanation:
      'A module-level const, signal or context a fragment reads in a field argument or guard is computed again where each ' +
      'query that includes the fragment starts, in the module of that query, which imports it. A binding its module does ' +
      'not export cannot be imported there.',
    recipes: [
      {
        title: 'Export it',
        before: "const currency = signal<Currency>('USD');",
        after: "export const currency = signal<Currency>('USD');",
      },
    ],
  },
  NOGQL1136: {
    title: 'A context read is not of a module-level context',
    explanation:
      'A context the compiler follows (a value every query computes for itself, or schema data passed through a provider) ' +
      'is read where the query starts with the same useContext() call, so it must be one object the compiler can name: a ' +
      'module-level const made with createContext(). A context made in a component, passed as a prop or picked at runtime ' +
      'cannot be read there.',
    recipes: [
      {
        title: 'Create the context once, at the top of a module',
        before: "function Shop() {\n  const CurrencyContext = createContext('USD');\n  ...\n}",
        after: "export const CurrencyContext = createContext<Currency>('USD');",
      },
    ],
  },
  NOGQL1137: {
    title: 'A context is provided between the query and a read of it',
    explanation:
      'A context read in a fragment\'s field argument or guard is computed where the query starts, from the context there. ' +
      'A provider of the same context between that component and the reader gives the reader another value, so the ' +
      'response would hold the field for the wrong one. The compiler reports the providers it sees on the way (components ' +
      'between, a hook\'s caller, a function or component the element is handed to as children or another prop, one inside ' +
      'the provider of the data around its reader, however far down and in whichever module; with a `value`, without one or with its props spread); the development ' +
      'check catches the others at the read, naming the context.',
    recipes: [
      {
        title: 'Provide the context above the component that starts the query',
        before: 'const page = startQuery().products();\nreturn <CurrencyContext value="EUR"><ProductList products={page} /></CurrencyContext>;',
        after: '<CurrencyContext value="EUR"><ProductPage /></CurrencyContext>\n// ProductPage starts the query',
      },
      {
        title: 'Or pass the value as a prop',
        before: '<CurrencyContext value="EUR"><Price money={product.price} /></CurrencyContext>',
        after: '<Price money={product.price} currency="EUR" />',
      },
    ],
  },
  NOGQL1138: {
    title: 'A context is read where a query starts outside components',
    explanation:
      'A value read from a context in a fragment\'s field argument is computed where the query starts. A definition ' +
      '(defineQuery) runs outside components (api.preload, api.fetch, a route loader), and so do api.query(), mutations ' +
      'and subscriptions sent from a handler: no context can be read there. Module-level consts and signals are fine.',
    recipes: [
      {
        title: 'Make the value part of the definition\'s argument, and pass it as a prop',
        before: "const product = defineQuery((query, id: string) => query.product({ id }));\n// Price reads useContext(CurrencyContext)",
        after: "const product = defineQuery((query, { id, currency }: { id: string; currency: Currency }) => query.product({ id }));\n// Price takes currency as a prop",
      },
    ],
  },
  NOGQL1139: {
    title: 'Schema data passed through a context cannot be followed',
    explanation:
      'What components read from a context holding schema data is added to the query of every provider of that context. ' +
      'That needs every provider in sight with a value the compiler can trace (query data, an object literal or useMemo ' +
      'holding it, a fragment prop), and a default that holds no data (null or undefined): a reader with no provider above ' +
      'it gets the default. A context used as a value (passed on, put in a list, given to createElement) may be provided ' +
      'where the compiler cannot see it.',
    recipes: [
      {
        title: 'Provide query data, or an object literal holding it',
        before: '<ViewerContext value={load()}>{children}</ViewerContext>',
        after: 'const viewer = startQuery().viewer;\nreturn <ViewerContext value={viewer}>{children}</ViewerContext>;',
      },
      {
        title: 'Give the context a default without data',
        before: 'export const ViewerContext = createContext<User>(guest);',
        after: 'export const ViewerContext = createContext<User | null>(null);',
      },
      {
        title: 'Provide and read the context in JSX and with its hook, not as a value',
        before: 'createElement(ViewerContext.Provider, { value: viewer }, children)',
        after: '<ViewerContext value={viewer}>{children}</ViewerContext>',
      },
    ],
  },
  NOGQL1145: {
    title: 'A live query is not bound to a module-level const',
    explanation:
      'What is read from a live query is added to its definition\'s operation, so the compiler finds every reader by the name ' +
      'that holds it: a module-level const, followed into every module that imports it. A live query made in a component, a ' +
      'function or a list has no such name, and what is read from it would not be fetched. With a client per request (a ' +
      'server render), the query belongs in that request: api.fetch(), api.watch(), or startQuery() in a component.',
    recipes: [
      {
        title: 'Bind it to a module-level const, with the argument as a signal',
        before: 'function Detail({ id }: { id: string }) {\n  const todo = api.live(todoQuery, id);\n}',
        after: 'export const selected = signal(\'1\');\nexport const todo = api.live(todoQuery, selected);',
      },
    ],
  },
  NOGQL1146: {
    title: 'The argument of a live query is neither a value nor a signal',
    explanation:
      'api.live() runs the definition again when a signal argument changes. Reading the signal (selected.value) when the module ' +
      'loads passes the value it has then, and the query never follows it; a function is not called for its value.',
    recipes: [
      {
        title: 'Pass the signal itself',
        before: 'export const todo = api.live(todoQuery, selected.value);',
        after: 'export const todo = api.live(todoQuery, selected);',
      },
      {
        title: 'Derive the argument with computed()',
        before: 'export const todo = api.live(todoQuery, () => ({ id: selected.value }));',
        after: 'export const todo = api.live(todoQuery, computed(() => ({ id: selected.value })));',
      },
    ],
  },
  NOGQL1147: {
    title: 'api.live() needs signals: true',
    explanation:
      'Live queries are signals of @preact/signals-core. Only with signals: true in nogql.config.ts does the generated module take ' +
      'connect from @nogql/runtime/signals, whose api has live(); without it, an app that does not use signals never loads them.',
    recipes: [
      {
        title: 'Turn the option on',
        before: 'export default defineConfig({ schema: \'./schema.graphql\' });',
        after: 'export default defineConfig({ schema: \'./schema.graphql\', signals: true });',
      },
    ],
  },
  NOGQL1148: {
    title: 'A live query is handed somewhere the compiler cannot follow',
    explanation:
      'Every read of a live query\'s data is added to its definition\'s operation. The compiler follows its data into components, ' +
      'hooks, effects, computed signals and functions of the project, in any module; a live query put in an object, stored in a ' +
      'variable that can change, returned, read under a computed key or passed to a function of a package is out of its sight, ' +
      'and what is read there would not be fetched.',
    recipes: [
      {
        title: 'Read the data where it is used',
        before: 'register({ todo });',
        after: 'effect(() => register({ text: todo.data.value?.text }));',
      },
      {
        title: 'Hand on only what is needed, as a computed projection',
        before: 'export const current = { todo };',
        after: 'export const author = computed(() => ({ name: todo.data.value?.author.name }));',
      },
    ],
  },
  NOGQL1149: {
    title: 'A field argument computed from the live query that fetches it',
    explanation:
      'A live query computes its variables before it sends its request, and again when a signal they read changes. A field ' +
      'argument read from its own data (or its loading and error signals) would be needed before the data is there, and would ' +
      'change the request each time the answer changes it: a query cannot depend on its own result. Fetch the field in a second ' +
      'query that takes the value as its argument, run on the first one\'s data. (A condition on them is not an error: the field ' +
      'is fetched whatever it says.)',
    recipes: [
      {
        title: 'A second definition, run on the first one\'s data',
        before: 'current.data.value?.comments({ first: current.data.value?.tags.length })',
        after:
          'export const commentsQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n' +
          'export const comments = api.live(commentsQuery, computed(() => ({ id: selected.value, first: current.data.value?.tags.length ?? 0 })));',
      },
    ],
  },
  NOGQL1150: {
    title: 'A feed definition is run for one result, or a definition read page by page',
    explanation:
      'definePages() defines a list read page by page: startPages(definition, arg) reads it in a component, api.pages() in a ' +
      'loop, api.preload() its first page and api.live() as signals. startQuery(), api.fetch() and api.watch() run a definition ' +
      'of defineQuery() for one result, and its callback has no next page. Each takes the kind it reads.',
    recipes: [
      {
        title: 'Read a feed definition page by page',
        before: 'const feed = startQuery(todoFeed, filter);',
        after: 'const feed = startPages(todoFeed, filter);',
      },
      {
        title: 'Read every page outside components',
        before: 'const page = await api.fetch(todoFeed, filter);',
        after: 'for await (const page of api.pages(todoFeed, filter)) {\n  for (const edge of page.edges) console.log(edge.node.text);\n}',
      },
    ],
  },
  NOGQL1185: {
    title: 'A hook in a server component',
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
        title: 'Await the definition in the server component, pass the data as props',
        before: 'export default function Page({ id }) {\n  const todo = startQuery(todoById, id);',
        after: 'export default async function Page({ params }) {\n  const todo = await getApi().fetch(todoById, (await params).id);',
      },
      {
        title: 'Make the module a client component (live data, mutations)',
        before: "import { startQuery } from './graphql';",
        after: "'use client';\nimport { startQuery } from './graphql';",
      },
    ],
  },
  NOGQL1186: {
    title: 'A client made once for every request of a server',
    explanation:
      'A server module is loaded once per process, so a client made at its top level serves every request: its cache ' +
      'hands one user\'s data to the next, and <Hydrate> sends it to every browser. Make a client per request with ' +
      "React's cache(), which keeps one per request.",
    recipes: [
      {
        title: "Wrap it in React's cache()",
        before: 'export const api = connect({ url: process.env.API_URL! });',
        after: "import { cache } from 'react';\nexport const getApi = cache(() => connect({ url: process.env.API_URL! }));",
      },
    ],
  },
  NOGQL1270: {
    title: "A client flagged as the visitor's made where no visitor is known",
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
        title: 'Make it per request, from the request\'s cookies',
        before: "export const api = connect({\n  url,\n  fetchOptions: { headers: { authorization: `Bearer ${token}` } },\n  clientComponentsAsVisitor: true,\n});",
        after:
          "import { cache } from 'react';\nimport { cookies } from 'next/headers';\n\nexport const getApi = cache(async () => {\n" +
          "  const token = (await cookies()).get('session')?.value;\n  return connect({\n    url,\n" +
          "    fetchOptions: { headers: token ? { authorization: `Bearer ${token}` } : {} },\n    clientComponentsAsVisitor: true,\n  });\n});",
      },
      {
        title: "An api with the server's own token: no flag",
        before: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } }, clientComponentsAsVisitor: true }),\n);",
        after: "export const getServiceApi = cache(() =>\n  connect({ url, fetchOptions: { headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN}` } } }),\n);",
      },
    ],
  },
  NOGQL1160: {
    title: 'Schema data typed any',
    explanation:
      'The compiler fetches the fields code reads from schema data, which it knows by its type. Typed any (an annotation on ' +
      'the const that holds it, a cast, a parameter typed any that gets it), a value is no longer schema data to the type ' +
      'checker: the fields read from it after that cannot be followed back to the query, and only its key fields are ' +
      'fetched. Keep the type the generated module gives it, or leave the annotation out and let it be inferred. Data ' +
      'handed to code out of sight that takes any or unknown (JSON.stringify, a library) is another matter: NOGQL1096.',
    recipes: [
      {
        title: 'Leave out the annotation',
        before: 'const todos: any = startQuery().todos({ limit: 10 });',
        after: 'const todos = startQuery().todos({ limit: 10 });',
      },
      {
        title: 'Type a parameter with the generated type',
        before: 'function describe(todo: any) {\n  return todo.text;\n}',
        after: "import type { Todo } from './graphql';\n\nfunction describe(todo: Todo) {\n  return todo.text;\n}",
      },
    ],
  },
  NOGQL1215: {
    title: 'Schema data typed unknown is cast or narrowed back',
    explanation:
      'A parameter or variable typed unknown (or object) says nothing about the fields it holds, so the caller passing schema ' +
      'data selects none of them for it. Casting it back (value as Todo) or narrowing it with a type predicate tells the type ' +
      'checker what it is, but fetches nothing: no query knows which fields are read after the cast, and they are not in the ' +
      'response. Type it with the generated type, or with the fields it reads, so the caller selects them.',
    recipes: [
      {
        title: 'Type the parameter with what it reads',
        before: 'function describe(todo: unknown) {\n  return (todo as Todo).text;\n}',
        after: "function describe(todo: Pick<Todo, 'text'>) {\n  return todo.text;\n}",
      },
    ],
  },
  NOGQL1161: {
    title: 'A helper is given a result of a definition that may not be an object, away from where it starts',
    explanation:
      'errorsOf(), isStale() and refetch() find what they ask about by the value startQuery() returned. Called on the name a ' +
      'const declares with startQuery(definition, arg), they are compiled against that call, whatever the definition returns. ' +
      'Anywhere else (a prop, what a hook returned, another variable) they get only the value, and a string, a number or null ' +
      'cannot tell which query it came from: the helper would find nothing.',
    recipes: [
      {
        title: 'Call the helper on the name declared with startQuery()',
        before: 'const name = useViewerName();\nconst failed = errorsOf(name);',
        after: 'const name = startQuery(viewerName, { partial: true });\nconst failed = errorsOf(name);',
      },
      {
        title: 'Return an object from the definition',
        before: 'export const viewerName = defineQuery((query) => query.viewer.name);',
        after: 'export const viewerName = defineQuery((query) => ({ name: query.viewer.name }));',
      },
    ],
  },
  NOGQL1165: {
    title: 'A list read with its parent has no way to read its entity again',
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
        title: 'Name the Query field that reads the type by its key in the config',
        before: "export default defineConfig({ schema: 'schema.graphql' });",
        after: "export default defineConfig({ schema: 'schema.graphql', refetch: { Repository: 'repository' } });",
      },
      {
        title: 'Or give the call the way to the entity',
        before: 'startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next)',
        after: 'startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next, {\n' +
          '  refetchFrom: (query) => query.repository({ owner, name })?.issue({ number: issue.number }),\n})',
      },
    ],
  },
  NOGQL1166: {
    title: 'refetchFrom does not lead to the entity the list belongs to',
    explanation:
      'refetchFrom is a function written in the call, from the query root to the object the list belongs to, of the type startPages() ' +
      'is given: the query of later pages is built from it. Values it captures become variables, known when the list starts.',
    recipes: [
      {
        title: 'Return the entity, read from the query it is given',
        before: 'refetchFrom: (query) => query.repository({ owner, name })',
        after: 'refetchFrom: (query) => query.repository({ owner, name })?.issue({ number: issue.number })',
      },
    ],
  },
  NOGQL1167: {
    title: 'A list read with its parent captures what the parent cannot know',
    explanation:
      "The first page of a list read with its parent is part of the parent's query, so every value the page function captures is a " +
      'fragment argument: a prop, a literal, or a value every query computes for itself. State of the component is known only after ' +
      'the parent sent its query.',
    recipes: [
      {
        title: 'A list filtered by local state is its own query',
        before: 'startPages(issue, (issue, after = null) => issue.comments({ first: 10, after, label }), next)',
        after: 'startPages((query, after = null) => query.node({ id: issue.id })?.comments({ first: 10, after, label }), next)',
      },
    ],
  },
  NOGQL1168: {
    title: 'The page parameter of a list read with its parent has no constant default',
    explanation:
      "The first page is part of the parent's query with the page parameter at its default, so the default is written into that " +
      'document: it must be a literal.',
    recipes: [
      {
        title: 'Give the page parameter a literal default',
        before: '(issue, after: string | null = start()) => issue.comments({ first: 10, after })',
        after: '(issue, after: string | null = null) => issue.comments({ first: 10, after })',
      },
    ],
  },
  NOGQL1169: {
    title: 'The first argument of startPages() is not schema data the function received',
    explanation:
      "Given schema data first, startPages() reads the list's first page from where that data comes from: a parameter or prop typed " +
      'with a schema type, data from startQuery() in the same function, or the query root. Its key must be known where the call is.',
    recipes: [
      {
        title: 'Pass the data the component received',
        before: 'startPages(findIssue(id), (issue, after = null) => issue.comments({ first: 10, after }), next)',
        after: 'startPages(issue, (issue, after = null) => issue.comments({ first: 10, after }), next)',
      },
    ],
  },
  NOGQL1170: {
    title: 'The page function of a list read with its parent reads other data',
    explanation:
      "The page function is compiled twice: into the parent's selection of its first parameter, and into the query of later pages " +
      'under that entity. Data from anywhere else is in neither place.',
    recipes: [
      {
        title: 'Read only from the first parameter; pass other values in as props',
        before: '(issue, after = null) => issue.comments({ first: 10, after, author: viewer.id })',
        after: '(issue, after = null) => issue.comments({ first: 10, after, author: viewerId })',
      },
    ],
  },
  NOGQL1171: {
    title: "The config's refetch names a field that does not fit the schema",
    explanation:
      'Each entry of refetch names, for a type, a Query field that returns it and whose arguments are fields of the type (its key ' +
      'fields), so that an object of the type can be read again from what a query read of it.',
    recipes: [
      {
        title: 'Name a field that takes the key fields as arguments',
        before: "refetch: { Issue: 'search' }",
        after: "refetch: { Issue: 'issue' }",
      },
    ],
  },
  NOGQL1175: {
    title: 'Nothing is read from a query (warning)',
    explanation:
      'The component calls startQuery() but reads no field of what it returns and hands it to nothing the compiler ' +
      'follows, so the query asks the server for nothing ({ __typename }) on every render. A read the compiler cannot ' +
      'trace is an error of its own; this warning is for a query with no reads at all.',
    recipes: [
      {
        title: 'Read the fields the component shows, or hand the data to a component that does',
        before: 'const query = startQuery();\nreturn <Header />;',
        after: 'const viewer = startQuery().viewer;\nreturn <Header viewer={viewer} />;',
      },
      {
        title: 'Or remove the call',
        before: 'startQuery();\nreturn <p>Hello</p>;',
        after: 'return <p>Hello</p>;',
      },
    ],
  },
  NOGQL1235: {
    title: 'The source of a nested feed may be null or undefined',
    explanation:
      "Given schema data first, startPages() reads the list's first page from it and later pages by its key, so it has to be " +
      'there when the feed starts: a list of no object has no first page. A value that may be missing (data of a query whose ' +
      'field is nullable, a prop typed User | null) is narrowed first. startPages() is a hook, so it is not called after an early ' +
      'return: the feed starts in a component rendered once the value is there.',
    recipes: [
      {
        title: 'Start the feed in a component that gets the value once it is there',
        before: 'const viewer = startQuery().viewer;\nconst feed = startPages(viewer, (viewer, after = null) => viewer.todoPages({ first: 10, after }), next);',
        after: 'const viewer = startQuery().viewer;\nreturn viewer && <Todos user={viewer} />;\n// in Todos({ user }: { user: User }):\nconst feed = startPages(user, (user, after = null) => user.todoPages({ first: 10, after }), next);',
      },
    ],
  },
  NOGQL1245: {
    title: 'connect() is given the value of a signal of clients, once',
    explanation:
      'connect(signal) follows a signal of clients: when it holds another client (sign-in, sign-out, another account), its live ' +
      'queries and watches ask the new one, and its other calls use the client current when called. Reading the signal ' +
      '(session.value) when the module loads passes the client it holds then, and the api never follows it: after a sign-in it ' +
      'still has no client, and after a sign-out it keeps the last user\'s.',
    recipes: [
      {
        title: 'Pass the signal itself',
        before: 'export const api = connect(session.value);',
        after: 'export const api = connect(session);',
      },
    ],
  },
  NOGQL1250: {
    title: 'The installed Graphcache ignores the generated possibleTypes (warning)',
    explanation:
      'graphql.cache.ts gives Graphcache each interface and union with its object types (possibleTypes), so it matches ' +
      'fragments by the schema. Graphcache reads that option since 8.1.0; an older one ignores it without a word, keeps ' +
      'guessing which fragments match ("Heuristic Fragment Matching") and can answer a narrowed field as missing.',
    recipes: [
      {
        title: 'Update Graphcache',
        before: '"@urql/exchange-graphcache": "^7.0.0"',
        after: '"@urql/exchange-graphcache": "^9.0.0"',
      },
      {
        title: 'Or stop generating the options (the config)',
        before: "schema: 'schema.graphql',",
        after: "schema: 'schema.graphql',\ngraphcache: false,",
      },
    ],
  },
  NOGQL2001: {
    title: 'Two operations or fragments have the same name',
    explanation:
      'Operation and fragment names come from module and function names. Two modules with the same file name exporting ' +
      'functions with the same name produce the same GraphQL name, and GraphQL documents need unique names.',
    recipes: [
      {
        title: 'Rename one of the functions or files',
        before: 'src/a/List.tsx: export function List()\nsrc/b/List.tsx: export function List()',
        after: 'src/a/List.tsx: export function List()\nsrc/b/TodoList.tsx: export function TodoList()',
      },
    ],
  },
  NOGQL2002: {
    title: 'Fragment spreads itself',
    explanation:
      'GraphQL fragments cannot be recursive, so a component that renders itself with schema data (a tree of comments, ' +
      'say) cannot be one fragment.',
    recipes: [
      {
        title: 'Start a query per level, passing the id down',
        before: 'function Thread({ comment }: { comment: Comment }) {\n  return comment.replies.map((reply) => <Thread comment={reply} />);\n}',
        after: 'function Thread({ id }: { id: string }) {\n  const query = startQuery();\n  return query.comment({ id }).replies.map((reply) => <Thread id={reply.id} />);\n}',
      },
    ],
  },
  NOGQL2003: {
    title: 'The generated document is not valid GraphQL',
    explanation:
      'The compiler validates every document it builds against the schema. When the invalid part comes from a read in ' +
      'the code (a field two types of a union return with different types, say), the error is at that read and says how ' +
      'to read it instead. At the operation, with no read to point at, it is a compiler bug.',
    recipes: [
      {
        title: 'At a read: read it differently; at the operation: inspect the document and report it',
        before: 'nogql check',
        after: 'nogql print <OperationName>   # look at the document, then report a bug with it',
      },
    ],
  },
  NOGQL2004: {
    title: 'Spread fragment was not found',
    explanation:
      'An operation spreads a fragment from another module that the analysis of that module did not produce, usually ' +
      'because the module is not part of the TypeScript project. When it is (the message says so), it is a compiler bug: ' +
      'report it with the document nogql print shows.',
    recipes: [
      {
        title: 'Include the module in tsconfig.json',
        before: '"include": ["src/app"]',
        after: '"include": ["src"]',
      },
    ],
  },
  NOGQL2005: {
    title: 'One field read with two sets of arguments on one object',
    explanation:
      'Two sites put the same field of the same object under one response key with different arguments, and a key holds one ' +
      'value. A JSX site that renders its component by name gets keys of its own for such fields, passed in a hidden prop; this ' +
      'site cannot (the message says why: a call, a rest parameter, props passed on whole, a read that is not in a component ' +
      'the value is passed straight on to), or the read is in the component that starts the query itself.',
    recipes: [
      {
        title: 'Read the field where both are rendered, and pass the value',
        before: '<Avatar user={viewer} size={32} />\n<Avatar user={viewer} size={128} />',
        after: '<Avatar user={viewer} src={viewer.avatar({ size: 32 })} />\n<Avatar user={viewer} src={viewer.avatar({ size: 128 })} />',
      },
      {
        title: 'Or render one of them from its own query',
        before: '<Item todo={todo} first={2} />',
        after: '<ItemById id={todo.id} first={2} />  // starts its own query',
      },
      // One cause per reason a site cannot have keys of its own (`KeyRefusalCause` in link.ts),
      // written against one world (argumentRecipes.test.ts): Chip reads user.avatar({ size }).
      {
        cause: 'call',
        title: 'Render the component by name in JSX, where the compiler can pass it keys of its own',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} />{Chip({ user: viewer, size: 96 })}</>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /></>;\n}',
      },
      {
        cause: 'whole',
        title: 'Destructure the props the component uses instead of handing the object on',
        before: 'function Big(props: { user: User; size: number }) {\n  return <img src={props.user.avatar({ size: props.size }) ?? \'\'} alt={Object.keys(props).join()} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? \'\'} alt="user, size" />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
      },
      {
        cause: 'helper',
        title: 'Read the field in the component, not in a function it passes the value to',
        before: 'function avatarOf(user: User, size: number) {\n  return user.avatar({ size });\n}\nfunction Big({ user, size }: { user: User; size: number }) {\n  return <img src={avatarOf(user, size) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} size={96} /></>;\n}',
      },
      {
        cause: 'feed',
        title: 'Load the feeds of one object with one page size',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Feed user={viewer} size={5} /><Feed user={viewer} size={20} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Feed user={viewer} size={20} /><Feed user={viewer} size={20} /></>;\n}',
      },
      {
        cause: 'insert',
        title: 'Show a list that is inserted into with one set of arguments on one object',
        before: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Tasks user={viewer} limit={3} /><Tasks user={viewer} limit={10} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Tasks user={viewer} limit={10} /><Tasks user={viewer} limit={10} /></>;\n}',
      },
      {
        cause: 'shared',
        title: 'Read the field on each prop on its own, not on a value that may be either',
        before: 'function Big({ user, other, size }: { user: User; other: User; size: number }) {\n  const who = size > 50 ? user : other;\n  return <img src={who.avatar({ size }) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} other={viewer} size={96} /></>;\n}',
        after: 'function Big({ user, other, size }: { user: User; other: User; size: number }) {\n  return <img src={(size > 50 ? user.avatar({ size }) : other.avatar({ size })) ?? \'\'} />;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Big user={viewer} other={viewer} size={96} /></>;\n}',
      },
      {
        cause: 'readers',
        title: 'Render both sites from one component that reads the definition',
        before: 'export const profile = defineQuery((query) => query.viewer);\nexport function Small() {\n  const viewer = startQuery(profile);\n  return viewer && <Chip user={viewer} size={24} />;\n}\nexport function Large() {\n  const viewer = startQuery(profile);\n  return viewer && <Chip user={viewer} size={96} />;\n}',
        after: 'export const profile = defineQuery((query) => query.viewer);\nexport function Faces() {\n  const viewer = startQuery(profile);\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /></>;\n}',
      },
      {
        cause: 'element',
        title: 'Give each object its own element',
        before: 'function Pair({ a, b, size }: { a: User; b: User; size: number }) {\n  return <><Chip user={a} size={size} /><Chip user={b} size={size * 2} /></>;\n}\nexport function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Pair a={viewer} b={viewer} size={96} /></>;\n}',
        after: 'export function Profile() {\n  const viewer = startQuery().viewer;\n  return viewer && <><Chip user={viewer} size={24} /><Chip user={viewer} size={96} /><Chip user={viewer} size={192} /></>;\n}',
      },
    ],
  },
};

/** Lowercase code, so `nogql explain nogql1001` works too. */
export function infoOf(code: string): CodeInfo | undefined {
  return registry[code.toUpperCase()];
}

export function formatRecipes(info: CodeInfo): string {
  return info.recipes
    .map((recipe) => `${recipe.title}:\n${indent(recipe.before, '  - ')}\n${indent(recipe.after, '  + ')}`)
    .join('\n');
}

/**
 * The help of a diagnostic whose code has several causes: the recipes of this one. Every
 * cause a call site names has recipes (a test compiles each `before` and `after`).
 */
export function helpFor(code: string, cause: string): string {
  const info = infoOf(code);
  const recipes = info?.recipes.filter((recipe) => recipe.cause === cause) ?? [];
  if (!recipes.length) throw new Error(`nogql: ${code} has no recipe for the cause "${cause}"`);
  return formatRecipes({ ...info!, recipes });
}

const indent = (text: string, prefix: string) =>
  text.split('\n').map((line) => prefix + line).join('\n');

/** Adds what the registry knows about a diagnostic's code: its title and the recipes. */
export function enrich(diagnostic: Diagnostic): Diagnostic {
  const info = infoOf(diagnostic.code);
  if (!info) return diagnostic;
  diagnostic.title ??= info.title;
  diagnostic.help ??= formatRecipes(info);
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
    return readFileSync(file, 'utf8');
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
  const severity = paint(color, diagnostic.severity === 'error' ? '1;31' : '1;33', diagnostic.severity);
  const lines = [
    `${paint(color, '36', `${file}:${diagnostic.line}:${diagnostic.column}`)} - ${severity} ${paint(color, '2', diagnostic.code)}: ${diagnostic.message}`,
  ];
  const text = source ?? readSource(diagnostic.file);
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

/** The registry entry for a code, as `nogql explain` prints it. */
export function formatExplanation(code: string): string | undefined {
  const info = infoOf(code);
  if (!info) return undefined;
  return `${code.toUpperCase()}: ${info.title}\n\n${info.explanation}\n\n${formatRecipes(info)}`;
}

/** Codes listed in `codes` that have no registry entry yet. */
export function undocumentedCodes(): string[] {
  return Object.values(codes).filter((code) => !registry[code]);
}
