/**
 * Data kept in state, a store, a ref or a class component, or handed to a library's function: one diagnostic at the
 * handoff for all the reads that depend on it.
 */
import { type FnNode, type KeptHolder } from '../analysis-types.ts';
import { KEPT_CODES } from '../analyze-messages.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { START_PAGES } from '../../schema/codegen.ts';
import { codes, type Diagnostic, type RecipeId } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { pluralOf, withArticle } from '../../shared/nouns.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nodeAt } from '../owners/owner-guards.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { calleeMember, diagnosticAt, isFnNode, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, isListType, rootOf, signatureOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { projectedFrom } from '../contexts/context-shapes.ts';
import { heldTypenames } from './loose-values.ts';
import { readsOf, shortText } from '../provenance.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { usesOf } from '../argument-sites.ts';
import { plainFields } from './traced-values.ts';
import { typeHolds } from '../returns/summaries.ts';
import { originNodeOf } from './untraced-reasons.ts';
import { comparatorWhy } from '../owners/comparators.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { entryOf } from '../owners/entries.ts';
import { isConstName } from '../bindings/assignments.ts';
import { accumulates, calleeTarget, stateHook } from '../returns/settled-bindings.ts';

/** What React and Preact call on a class component with its props or its state (React's `render` takes nothing). */
const CLASS_METHODS: ReadonlySet<string> = new Set(['render', 'shouldComponentUpdate', 'getSnapshotBeforeUpdate', 'componentDidUpdate', 'getDerivedStateFromProps',
  'componentWillReceiveProps', 'componentWillUpdate', 'UNSAFE_componentWillReceiveProps', 'UNSAFE_componentWillUpdate']);

/**
 * TACTIQL1001 once per origin (see `originOf`): the first read in the module says why, and
 * the others are listed with it, so one lost value is one diagnostic however often it
 * is read.
 */
export function groupUntraced(mod: ModuleAnalysis): void {
  const groups = new Map<string, Diagnostic[]>();
  for (const [diagnostic, origin] of mod.untracedOrigins) groups.set(origin, [...(groups.get(origin) ?? []), diagnostic]);
  const dropped = new Set<Diagnostic>();
  for (const [origin, group] of groups) {
    if (group.length < 2) continue;
    const [first, ...rest] = [...group].sort((a, b) => a.start - b.start || a.end - b.end);
    const chosen = origin.startsWith('chosen:');
    const also = rest.map((other) => ({
      file: mod.file, start: other.start, end: other.end, line: other.line, column: other.column,
      message: chosen
        ? `also read here, in the other function chosen: "${mod.sourceFile.text.slice(other.start, other.end)}"`
        : `also read here, from the same data: "${mod.sourceFile.text.slice(other.start, other.end)}"`,
    }));
    first!.related = [...(first!.related ?? []), ...also];
    first!.message += chosen
      ? ' The other function chosen reads it too (listed as related): this fixes both.'
      : ` The same data is read in ${rest.length} other place${rest.length > 1 ? 's' : ''} (listed as related), which this fixes too.`;
    for (const other of rest) dropped.add(other);
  }
  for (const diagnostic of mod.untracedOrigins.keys()) if (handedWithRefused(mod, diagnostic)) dropped.add(diagnostic);
  if (!dropped.size) return;
  const kept = mod.diagnostics.filter((diagnostic) => !dropped.has(diagnostic));
  mod.diagnostics.splice(0, mod.diagnostics.length, ...kept);
}

/**
 * Whether a TACTIQL1001 is of a parameter of a function of this module that is only ever handed to calls beside data they
 * are refused (`group(connection, expenseRow)`, TACTIQL1007 on `connection`): the parameter is what the call gives it of that
 * data, so the refusal of the call is the cause, and advice to take the data as a parameter fits no one who does.
 */
function handedWithRefused(mod: ModuleAnalysis, diagnostic: Diagnostic): boolean {
  const k = mod.kind;
  const node = nodeAt(mod, diagnostic.start, diagnostic.end);
  const root = node && rootOf(mod, node);
  const parameter = root?.kind === k.Identifier ? declarationOf(mod, root) : undefined;
  if (parameter?.kind !== k.Parameter || !isFnNode(mod, parameter.parent)) return false;
  const fn = parameter.parent;
  const name = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : fn.parent.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined;
  const statement = fn.kind === k.FunctionDeclaration ? fn : fn.parent.parent?.parent;
  if (name?.kind !== k.Identifier || (statement as Ast.VariableStatement | undefined)?.modifiers?.length) return false;
  const symbol = symbolAt(mod, name);
  const uses = symbol ? symbolReferences(mod, symbol).map((ref) => ref.resolve()).filter((use) => !!use && !same(use, name)) : [];
  return uses.length > 0 && uses.every((use) => {
    const call = use!.parent as Ast.CallExpression;
    return call?.kind === k.CallExpression && call.arguments.some((argument) => same(argument, use!)) &&
      call.arguments.some((argument) => !same(argument, use!) && mod.diagnostics.some((other) => other.severity === 'error' && other.code === codes.slotNotTraceable &&
        other.start >= argument.pos && other.end <= argument.end));
  });
}

/**
 * One state or store, one diagnostic. Schema data put in `useState` or in a store
 * (`create(...)` of zustand, kept in a module-level `use...` const) is reported where it is
 * read, where it is handed to the setter, and inside the store's own actions: one cause the
 * user fixes in one place. The diagnostics whose subject is the same state or store are
 * folded into one, at the place the query's data is handed to it (`setSelected(todo)`,
 * `useState(todos)`, `add(todo)`), with a message for the kind of holder and the others as
 * related locations. Every one stays an error: folding changes what is said, not whether
 * the module compiles. A store read in another module is reported there, with the same message.
 */
export function groupKept(mod: ModuleAnalysis): void {
  const groups = new Map<string, { holder: KeptHolder; members: Diagnostic[] }>();
  for (const diagnostic of mod.diagnostics) {
    if (diagnostic.severity !== 'error' || !KEPT_CODES.has(diagnostic.code)) continue;
    let node = nodeAt(mod, diagnostic.start, diagnostic.end);
    // `{ columns }`: the value is the name's.
    if (node?.kind === mod.kind.ShorthandPropertyAssignment) node = (node as Ast.ShorthandPropertyAssignment).name;
    const holder = node && keptHolderOf(mod, node);
    if (!holder) continue;
    const group = groups.get(holder.key) ?? { holder, members: [] };
    group.members.push(diagnostic);
    groups.set(holder.key, group);
  }
  const replaced = new Map<Diagnostic, Diagnostic | undefined>();
  for (const { holder, members } of groups.values()) {
    members.sort((a, b) => a.start - b.start || a.end - b.end);
    const handoff = keptHandoff(mod, holder);
    const at = handoff ?? nodeAt(mod, members[0]!.start, members[0]!.end)!;
    const types = [...new Set([...(handoff ? carriedAt(mod, handoff) : []), ...members.flatMap((member) => {
      const node = nodeAt(mod, member.start, member.end);
      return node ? carriedAt(mod, node) : [];
    })])];
    const start = at.getStart(mod.sourceFile);
    const others = members.filter((member) => member.start !== start || member.end !== at.end);
    // A place once: the members by where they start (`fn` and `fn(s.todos)` are one), the
    // places they listed already by their span (`todo` and `todo.author` are two reads).
    const starts = new Set<number>([start]);
    const spans = new Set<string>();
    const related = [
      ...others.filter((other) => !starts.has(other.start) && !!starts.add(other.start)).map((other) => mod.host.locate(mod.file, other.start, other.end,
        `also here, the same ${holder.kind === 'class' ? 'class component' : holder.kind === 'callback' ? `function handed to "${holder.name}"` : dataHandedToHook(mod, holder) ? `result of ${holder.hook}` : holder.kind}: "${mod.sourceFile.text.slice(other.start, other.end)}"`)),
      ...members.flatMap((member) => member.related ?? [])
        .filter((location) => location.file !== mod.file || !starts.has(location.start)),
    ].filter((location) => location.file !== mod.file || !spans.has(`${location.start}:${location.end}`) && !!spans.add(`${location.start}:${location.end}`));
    const count = related.filter((location) => location.message.startsWith('also ')).length;
    // (A function handed to a library: the type of its parameter, the rows, also a part of the data's type, not that of a
    // field read of it.)
    const row = holder.kind === 'callback' ? holder.fn?.parameters[0]?.name : undefined;
    const callbackType = row ? rowsTypename(mod, row) : undefined;
    let message = keptMessage(mod, holder, callbackType ?? types[0] ?? 'schema');
    if (count) message += ` It is ${holder.kind === 'store' ? 'used' : holder.kind === 'class' || holder.kind === 'callback' ? 'read' : 'read or set'} in ${count} other place${count > 1 ? 's' : ''} (listed as related), which this fixes too.`;
    const recipe: RecipeId<'TACTIQL1001'> = holder.kind === 'callback' || handedToHook(mod, holder) ? 'plain-rows' : holder.kind === 'class' ? 'function-component' : holder.kind === 'store' ? 'store-ids-or-rows' :
      holder.list ? (holder.hook === 'useRef' && mod.stateRefusals.has(holder.key) ? 'readonly-ref' : 'keep-the-order') : 'keep-the-id';
    const folded = diagnosticAt(mod, 'error', codes.untraceable, start, at.end, message, { recipe, related: related.length ? related : undefined });
    replaced.set(members[0]!, folded);
    for (const member of members.slice(1)) replaced.set(member, undefined);
  }
  if (!replaced.size) return;
  const kept = mod.diagnostics.flatMap((diagnostic) => replaced.has(diagnostic) ? (replaced.get(diagnostic) ? [replaced.get(diagnostic)!] : []) : [diagnostic]);
  mod.diagnostics.splice(0, mod.diagnostics.length, ...kept);
}

/**
 * For a message: the schema type of the rows a library hands a function, by its parameter (`row`): its own type, or the
 * type some of whose fields it has (`Pick<Repository, 'name' | 'owner'>`, also through an alias, `projectedFrom`). Else a
 * type the rows hold (one of a field's, `heldTypenames`).
 */
function rowsTypename(mod: ModuleAnalysis, row: Ast.Node): string | undefined {
  const type = withoutNullish(mod, typeAt(mod, row));
  return mod.facts.direct(type)[0] ?? projectedFrom(mod, mod.checker.getPropertiesOfType(type)) ??
    heldTypenames(mod, type)[0] ?? carriedAt(mod, row)[0];
}

/**
 * How a state hook keeps `ids` (`todos.map((todo) => todo.id)`) in place of the list, written for the hook's own
 * arguments: the initial value where each takes it, with what else it is given (a reducer, an update) written as
 * a placeholder that says it now keeps ids.
 */
function idsKept(mod: ModuleAnalysis, holder: KeptHolder, ids: string, kept = 'the ids'): string {
  const args = holder.call?.arguments ?? [];
  switch (holder.hook) {
    case 'useState':
      return `useState(() => ${ids})`;
    case 'useRef':
    case 'useDeferredValue':
      return `${holder.hook}(${ids})`;
    case 'useReducer':
      return `useReducer(<reducer of ids>, ${ids}) (in place of <reducer of ids>, a reducer that takes and gives back the ids)`;
    case 'useActionState':
      return `useActionState(<action of ids>, ${ids}) (in place of <action of ids>, an action that takes and gives back ${kept})`;
    case 'useOptimistic':
      return args.length > 1
        ? `useOptimistic(${ids}, <update of ids>) (in place of <update of ids>, an update that takes and gives back ${kept})`
        : `useOptimistic(${ids})`;
    case 'useSyncExternalStore':
      return `put ${ids} in the store, and give them back from its snapshot${args[1] ? ` (${shortText(mod, args[1])})` : ''}`;
    default:
      return `${ids}, in what ${holder.hook} keeps`;
  }
}

/** The field an object of the type is found by, as the config says: `id` where that is none, or several. */
function keyField(mod: ModuleAnalysis, type: string): string {
  const keys = type === 'schema' ? [] : mod.host.identityOf(type);
  return keys.length === 1 ? keys[0]! : 'id';
}

function keptMessage(mod: ModuleAnalysis, holder: KeptHolder, type: string): string {
  if (holder.kind === 'class') return classComponentMessage(mod, holder);
  if (holder.kind === 'callback') return libraryCallbackMessage(mod, holder, type);
  const one = type === 'schema' ? 'row' : type.charAt(0).toLowerCase() + type.slice(1);
  const many = pluralOf(one);
  const key = keyField(mod, type);
  const data = type === 'schema' ? 'schema data' : `${type} data`;
  if (holder.kind === 'store') {
    return `The store "${holder.name}" keeps ${data} outside the component, and the compiler cannot see who reads a store, ` +
      'so it cannot tell which fields to fetch for it. ' +
      `Put ids in the store (${many}.map((${one}) => ${one}.${key})) and look the ${many} up in the query's data where they are read, ` +
      `or put plain objects with the fields that are read: set({ ${many}: ${many}.map((${one}) => ({ ${key}: ${one}.${key}, ... })) }).`;
  }
  const hook = holder.hook;
  const refused = mod.stateRefusals.get(holder.key);
  if (holder.pages) {
    return `"${holder.name}" keeps pages of ${type} appended one after another (${hook}), ` +
      (refused ? `and ${refused}. ` : 'so where they are read the compiler cannot tell which query\'s data they hold, or whether that query has changed since. ') +
      `Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and keeps them all current.`;
  }
  const handed = handedToHook(mod, holder);
  if (handed) {
    return `"${holder.name}" holds ${data} that ${hook} gives back from what it was handed ("${shortText(mod, handed)}"), and the compiler cannot see into ${hook}, ` +
      `so where "${holder.name}" is read it cannot tell which query's data that is. Hand ${hook} plain rows made from the query's data, ` +
      `const rows = ${many}.map((${one}) => ({ ${key}: ${one}.${key}, ... })), and read the fields of those rows instead.`;
  }
  const ref = hook === 'useRef';
  const reduced = hook === 'useReducer';
  const followed = ref
    ? `A ref is followed when this component uses it only as "${holder.name}.current", which it reads and assigns whole with data of a query it starts or of its props; then a read of "${holder.name}.current" is fetched like a read of that data. `
    : reduced
      ? `A reducer's state is followed when its reducer is a function of this module handed to this useReducer alone, and ${holder.setter ?? 'dispatch'} is only called here, with data of a query it starts or of its props; then a read of "${holder.name}" is fetched like a read of that data. `
      : `State is followed when this component is the only place it is set, with data of a query it starts or of its props; then a read of "${holder.name}" is fetched like a read of that data. `;
  const setHere = ref ? `Assign it whole only here (${holder.name}.current = ${one})` : reduced ? `Call ${holder.setter ?? 'dispatch'} only here` : 'Set it only here';
  if (holder.list) {
    return `"${holder.name}" keeps a list of ${type} across renders (${hook}), ` +
      // (A ref that collects rows is followed typed as a list that cannot change, assigned whole: `useRef<Todo[]>` with
      // `seen.current = [...seen.current, todo]` is refused, `useRef<readonly Todo[]>` with it is not.)
      (refused ? `and ${refused}. ${followed}${ref ? `Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly ${type}[]>([]), ` +
        `with ${holder.name}.current = [...${holder.name}.current, ${one}]` : setHere}, or keep` : 'so where it is read the compiler cannot tell which query\'s data it holds, or whether that query has changed since. Keep') +
      ' ' +
      `the order as ids: ${idsKept(mod, holder, `${many}.map((${one}) => ${one}.${key})`)}, and look each ${one} up in the query's current data ` +
      `(${many}.find((${one}) => ${one}.${key} === id)). A ${one} the query brings later is not in the order until its id is added.`;
  }
  const id = `${holder.name}Id`;
  if (refused) {
    return `"${holder.name}" keeps ${type === 'schema' ? 'a schema object' : withArticle(type)} across renders (${hook}), and ${refused}. ${followed}` +
      `${setHere}, or keep the id instead (${reduced ? `${holder.setter ?? 'dispatch'}({ type: 'pick', id: ${one}.${key} })` : holder.setter ? `${holder.setter}(${one}.${key})` : `${hook}(${one}.${key})`}) and look the ${one} up in the query's current data: ` +
      `${many}.find((${one}) => ${one}.${key} === ${id}).`;
  }
  // What these give back is what the action or update returns, not what their second value is called with (a form's data).
  const from = hook === 'useActionState' ? holder.call?.arguments[1] : hook === 'useOptimistic' ? holder.call?.arguments[0] : undefined;
  const first = from && mod.facts.direct(withoutNullish(mod, typeAt(mod, from))).length && !shortText(mod, from).includes('...') ? `${shortText(mod, from)}.${key}` : `${one}.${key}`;
  return `"${holder.name}" keeps ${type === 'schema' ? 'a schema object' : withArticle(type)} across renders (${hook}), so where it is read the compiler cannot tell which query's data it holds, ` +
    'or whether that query has changed since. ' +
    `Keep the id instead (${hook === 'useActionState' || hook === 'useOptimistic' ? idsKept(mod, holder, first, 'the id') : holder.setter ? `${holder.setter}(${one}.${key})` : hook === 'useRef' || hook === 'useState' ? `${hook}(${one}.${key})` : `${one}.${key}, in what ${hook} keeps`}), and look the ${one} up in the query's current data: ` +
    `${many}.find((${one}) => ${one}.${key} === ${id}).`;
}

/** `dataHandedToHook`, except for a ref or a reducer's state the compiler would follow but for the refusal it says: that is the cause. */
function handedToHook(mod: ModuleAnalysis, holder: KeptHolder): Ast.Node | undefined {
  if (holder.kind === 'state' && (holder.hook === 'useRef' || holder.hook === 'useReducer') && mod.stateRefusals.has(holder.key)) return undefined;
  return dataHandedToHook(mod, holder);
}

/**
 * The schema data a hook is handed as a member of an object of options (TanStack's `useReactTable({ data: todos })`,
 * downshift's `useSelect({ items })`), where what it gives back holds it: the data itself, a schema object or a list of
 * them. Not data handed as the argument itself (`useState(todo)`, `useRef(todo)`), which the hook keeps across renders,
 * nor a value that holds it (jotai's `useAtomValue(todoAtom)` gives back what the atom keeps). Decided by the call as
 * written and the types, not by the hook's name.
 */
function dataHandedToHook(mod: ModuleAnalysis, holder: KeptHolder): Ast.Node | undefined {
  const k = mod.kind;
  if (holder.kind !== 'state' || !holder.call) return undefined;
  const data = (node: Ast.Node): boolean => {
    const type = withoutNullish(mod, typeAt(mod, node));
    return mod.facts.direct(type).length > 0 || (mod.facts.isList(type) && listItemTypes(mod, type).some((item) => mod.facts.direct(withoutNullish(mod, item)).length > 0));
  };
  for (const argument of holder.call.arguments) {
    const plain = skipOuter(mod, argument);
    if (plain.kind !== k.ObjectLiteralExpression) continue;
    for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
      if (value && data(skipOuter(mod, value))) return skipOuter(mod, value);
    }
  }
  return undefined;
}

function libraryCallbackMessage(mod: ModuleAnalysis, holder: KeptHolder, type: string): string {
  const k = mod.kind;
  const fn = holder.fn!;
  const parameter = fn.parameters[0]!.name as Ast.Identifier;
  // What it reads of its parameter: the longest paths (`author.name` of `todo.author.name`), and the paths a library call
  // names of it (`get(todo, 'author.name')`).
  const paths: string[] = [];
  for (const use of usesOf(mod, parameter)) {
    for (const path of mod.untracedNames.get(use.getStart(mod.sourceFile)) ?? []) if (!paths.includes(path)) paths.push(path);
    let read: Ast.Node = use;
    const names: string[] = [];
    while (read.parent?.kind === k.PropertyAccessExpression && same((read.parent as Ast.PropertyAccessExpression).expression, read)) {
      read = read.parent;
      names.push((read as Ast.PropertyAccessExpression).name.text);
    }
    if (names.length && !paths.includes(names.join('.'))) paths.push(names.join('.'));
  }
  const one = parameter.text;
  const many = pluralOf(`${type.charAt(0).toLowerCase()}${type.slice(1)}`);
  const key = keyField(mod, type);
  // The plain row keeps each path where it was (see `plainFields`).
  const fields = plainFields(mod, [type], one, paths.filter((path) => path !== key));
  const reads = paths.length ? paths.map((path) => `"${path}"`).join(', ') : 'fields';
  return `The function handed to "${holder.name}" reads ${reads} of ${withArticle(type)}, but the compiler cannot see which query's ${many} the library gives it, ` +
    'so it cannot add those fields to the query. ' +
    `Give the library plain rows made from the query's data, const rows = ${many}.map((${one}) => ({ ${key}: ${one}.${key}${fields.length ? `, ${fields.join(', ')}` : ''} })), ` +
    `and type what reads them by that row instead of ${type}.`;
}

function classComponentMessage(mod: ModuleAnalysis, holder: KeptHolder): string {
  const k = mod.kind;
  const owner = holder.store as Ast.ClassLikeDeclaration;
  const names = new Set<string>();
  const elements = (pattern: Ast.ObjectBindingPattern): void => {
    for (const element of pattern.elements) {
      const key = element.propertyName ?? element.name;
      if (key?.kind === k.Identifier) names.add((key as Ast.Identifier).text);
    }
  };
  // The props React or Preact hands a method (`componentDidUpdate(prev)`, Preact's `render(props)`).
  for (const fn of calledByReact(mod, owner)) {
    const given = fn.parameters[0]?.name;
    if (given?.kind === k.ObjectBindingPattern) elements(given as Ast.ObjectBindingPattern);
    if (given?.kind !== k.Identifier || !fn.body) continue;
    const read = (at: Ast.Node): void => {
      if (at.kind === k.PropertyAccessExpression) {
        const inner = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression);
        if (inner.kind === k.Identifier && (inner as Ast.Identifier).text === (given as Ast.Identifier).text) names.add((at as Ast.PropertyAccessExpression).name.text);
      }
      at.forEachChild(read);
    };
    read(fn.body);
  }
  const visit = (at: Ast.Node): void => {
    if (at.kind === k.PropertyAccessExpression) {
      const inner = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression);
      if (inner.kind === k.PropertyAccessExpression && skipOuter(mod, (inner as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
          (inner as Ast.PropertyAccessExpression).name.text === 'props') names.add((at as Ast.PropertyAccessExpression).name.text);
    }
    if (at.kind === k.VariableDeclaration && (at as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern) {
      const initializer = (at as Ast.VariableDeclaration).initializer;
      const plain = initializer && skipOuter(mod, initializer);
      if (plain?.kind === k.PropertyAccessExpression && skipOuter(mod, (plain as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
          (plain as Ast.PropertyAccessExpression).name.text === 'props') elements((at as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern);
    }
    at.forEachChild(visit);
  };
  visit(owner);
  const extended = owner.heritageClauses?.flatMap((clause) => clause.types as readonly Ast.ExpressionWithTypeArguments[]).find((type) => type.typeArguments?.length);
  const props = extended ? shortText(mod, extended.typeArguments![0]!) : 'Props';
  const fields = names.size ? `{ ${[...names].join(', ')} }` : 'props';
  return `"${holder.name}" is a class component, and the compiler follows the props of function components only: it cannot tell which query the props of a class come from, ` +
    'so it cannot add the fields the class reads. ' +
    `Write it as a function component that takes its props as a parameter, function ${holder.name}(${fields}: ${props}) { ... }, with the body of render() ` +
    '(state goes to useState, componentDidMount and componentDidUpdate to useEffect).';
}

/**
 * The first place in this module where the query's data is handed to the holder: the
 * setter or an action called with schema data, or the state hook called with it.
 */
function keptHandoff(mod: ModuleAnalysis, holder: KeptHolder): Ast.Node | undefined {
  const k = mod.kind;
  if (holder.kind === 'class' || holder.kind === 'callback') return undefined;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (holder.store && same(node, holder.store)) return;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const root = keptRoot(mod, call.expression);
      const own = root && holderOfIdentifier(mod, root, 0);
      const self = same(holder.call, call);
      if ((own?.key === holder.key || self) && !(holder.store && isWithin(mod, call, holder.store))) {
        const argument = call.arguments.find((argument) => !isFunctionLiteral(mod, skipOuter(mod, argument)) &&
          (carriedAt(mod, argument).length || typeHolds(mod, typeAt(mod, argument))));
        if (argument && (!self || holder.kind === 'state')) {
          found = argument;
          return;
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return found;
}

export function isWithin(mod: ModuleAnalysis, node: Ast.Node, outer: Ast.Node): boolean {
  for (let at: Ast.Node | undefined = node; at; at = at.parent) if (same(at, outer)) return true;
  return false;
}

/** The identifier a callee or a read starts at: `useStore` of `useStore.getState().add`, `order` of `order.map`. */
function keptRoot(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let node = skipOuter(mod, expression);
  for (let steps = 0; steps < 16; steps++) {
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
      node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
    } else return node.kind === k.Identifier ? node : undefined;
  }
  return undefined;
}

/** The state or store a diagnostic at `node` is about (see `groupKept`). */
export function keptHolderOf(mod: ModuleAnalysis, node: Ast.Node): KeptHolder | undefined {
  const component = classComponentReading(mod, node);
  if (component) return component;
  const kept = stateOrStoreOf(mod, node);
  return kept ?? libraryCallbackReading(mod, node);
}

function stateOrStoreOf(mod: ModuleAnalysis, node: Ast.Node): KeptHolder | undefined {
  const k = mod.kind;
  // Inside a store's own code (its actions, a slice it spreads in), or in what is handed to
  // a setter, an action or a store's own methods (`setSelected(todo)`, `useStore.setState(...)`).
  for (let at: Ast.Node | undefined = node; at && at.kind !== k.SourceFile; at = at.parent) {
    if (at.kind === k.VariableDeclaration) {
      const store = storeDeclaration(mod, at) ?? sliceOf(mod, at);
      if (store) return store;
    }
    if (at.kind === k.CallExpression && at !== node) {
      const call = at as Ast.CallExpression;
      const argument = call.arguments.find((each) => isWithin(mod, node, each));
      const root = argument ? keptRoot(mod, call.expression) : undefined;
      const holder = root && holderOfIdentifier(mod, root, 0);
      // The hook a library made, called with the data as a value (`const useStyles = makeStyles(...)`, `useStyles(props)`), not
      // with a selector or a function it runs: data handed to a library, as to a hook imported (TACTIQL1007 says so), not kept.
      if (holder && holder.kind === 'store' && holder.name === textOf(mod, root!) && same(skipOuter(mod, call.expression), root) &&
        !isFunctionLiteral(mod, skipOuter(mod, argument!)) &&
        !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, argument!))).length) continue;
      if (holder) return holder;
    }
  }
  // Read from what the state or the store holds.
  const origin = originNodeOf(mod, node);
  const direct = origin.kind === k.CallExpression ? holderOfHookCall(mod, origin as Ast.CallExpression)
    : origin.kind === k.BindingElement || origin.kind === k.VariableDeclaration ? holderOfDeclaration(mod, origin, 0) : undefined;
  if (direct) return direct;
  let found: KeptHolder | undefined;
  const visit = (inner: Ast.Node): void => {
    if (found) return;
    if (inner.kind === k.Identifier) found = holderOfIdentifier(mod, inner, 0);
    else inner.forEachChild(visit);
  };
  visit(node);
  return found;
}

/**
 * The class component a diagnostic at `node` is in, when it is about `this.props`: the
 * compiler follows a function component's props parameter, and not the props React
 * gives a class (`class Row extends Component<{ todo: Todo }>`), also as a parameter of a
 * method it calls (`componentDidUpdate(prev)`).
 */
export function classComponentReading(mod: ModuleAnalysis, node: Ast.Node, depth = 0): KeptHolder | undefined {
  const k = mod.kind;
  let owner: Ast.Node | undefined = node;
  while (owner && owner.kind !== k.ClassDeclaration && owner.kind !== k.ClassExpression) owner = owner.parent;
  if (!owner || !isClassComponent(mod, owner as Ast.ClassLikeDeclaration)) return undefined;
  // What React or Preact hands the class: its constructor's parameters, and those of the methods they call.
  const given = new Set<Ast.Node>((owner as Ast.ClassLikeDeclaration).members.filter((member) => member.kind === k.Constructor)
    .concat(calledByReact(mod, owner as Ast.ClassLikeDeclaration) as Ast.Node[] as Ast.ClassElement[])
    .flatMap((member) => [...(member as Ast.ConstructorDeclaration).parameters]));
  const props = (inner: Ast.Node): boolean => {
    let found = false;
    const visit = (at: Ast.Node): void => {
      if (found) return;
      if (at.kind === k.PropertyAccessExpression && skipOuter(mod, (at as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
          (at as Ast.PropertyAccessExpression).name.text === 'props') found = true;
      else at.forEachChild(visit);
    };
    visit(inner);
    return found;
  };
  let reads = props(node) || mod.classReads.has(keyOf(node));
  if (!reads) {
    // `const { todo } = this.props`, then `todo.text`.
    let origin: Ast.Node | undefined = originNodeOf(mod, node);
    for (let at = origin; at && at !== owner && !reads; at = at.parent) reads = given.has(at);
    // An item of a list of the props: `this.props.rows.map((row) => ...)`, `for (const row of this.props.rows)`.
    const declared = origin?.kind === k.Identifier ? declarationOf(mod, origin) ?? origin : origin;
    for (let at = declared?.parent, steps = 0; at && at !== owner && !reads && steps < 4; at = at.parent, steps++) {
      if (at.kind === k.CallExpression) {
        const callee = (at as Ast.CallExpression).expression;
        const member = calleeMember(mod, callee);
        reads = props(callee) || (depth < 2 && !!member && skipOuter(mod, member.receiver).kind === k.Identifier && !!classComponentReading(mod, member.receiver, depth + 1));
      } else if (at.kind === k.ForOfStatement) reads = props((at as Ast.ForOfStatement).expression);
    }
    // A list of the class filled with them: `const list: Todo[] = []; for (const row of this.props.rows) list.push(row)`.
    // (What the read comes from is the list's initializer, `[]`, or the list's name.)
    const variable = origin?.parent?.kind === k.VariableDeclaration && same((origin.parent as Ast.VariableDeclaration).initializer, origin) ? origin.parent
      : skipOuter(mod, node).kind === k.Identifier ? declarationOf(mod, skipOuter(mod, node)) : undefined;
    if (!reads && depth < 2 && variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).name.kind === k.Identifier) {
      const declared = variable;
      const name = ((variable as Ast.VariableDeclaration).name as Ast.Identifier).text;
      const visit = (at: Ast.Node): void => {
        if (reads) return;
        const member = at.kind === k.CallExpression ? calleeMember(mod, (at as Ast.CallExpression).expression) : undefined;
        const receiver = member && skipOuter(mod, member.receiver);
        if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === name && same(declarationOf(mod, receiver), declared) &&
            ['push', 'unshift', 'add', 'set'].includes(member!.name ?? '')) {
          reads = (at as Ast.CallExpression).arguments.some((argument) => !!classComponentReading(mod, argument, depth + 1));
        }
        at.forEachChild(visit);
      };
      visit(owner);
    }
    while (origin && origin.kind !== k.VariableDeclaration && (origin.kind === k.BindingElement || origin.kind === k.ObjectBindingPattern || origin.kind === k.ArrayBindingPattern)) origin = origin.parent;
    const initializer = origin?.kind === k.VariableDeclaration ? (origin as Ast.VariableDeclaration).initializer : undefined;
    reads ||= !!initializer && props(initializer);
  }
  if (!reads) return undefined;
  const name = (owner as Ast.ClassDeclaration).name?.text ?? 'This class';
  return { key: `class:${owner.getStart(mod.sourceFile)}`, kind: 'class', name, store: owner };
}

/**
 * A function handed to a library whose parameter is schema data the library gives it
 * (`helper.accessor((todo) => todo.author.name)` of TanStack Table): the compiler cannot
 * see which query's data the library calls it with. A diagnostic about a read of that
 * parameter, or about the value the function is kept in (`columns`, handed on to the
 * table), is about it.
 */
function libraryCallbackReading(mod: ModuleAnalysis, node: Ast.Node): KeptHolder | undefined {
  const k = mod.kind;
  // The parameter (TACTIQL1018), or a read of it (`todo.author.name`).
  if (node.kind === k.Parameter) return libraryCallbackOf(mod, node.parent);
  const root = keptRoot(mod, node);
  const parameter = root && declarationOf(mod, root);
  if (parameter?.kind === k.Parameter) {
    const holder = libraryCallbackOf(mod, parameter.parent);
    if (holder) return holder;
  }
  const plain = skipOuter(mod, node);
  const declaration = plain.kind === k.Identifier ? declarationOf(mod, plain) : undefined;
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
  let found: KeptHolder | undefined;
  const visit = (inner: Ast.Node): void => {
    if (found) return;
    if (isFunctionLiteral(mod, inner)) found = libraryCallbackOf(mod, inner);
    if (!found) inner.forEachChild(visit);
  };
  visit((declaration as Ast.VariableDeclaration).initializer!);
  return found;
}

function libraryCallbackOf(mod: ModuleAnalysis, fn: Ast.Node | undefined): KeptHolder | undefined {
  const k = mod.kind;
  if (!fn || !isFunctionLiteral(mod, fn)) return undefined;
  // memo's comparator says what to do itself (see `comparatorWhy`).
  if (comparatorWhy(mod, fn as FnNode)) return undefined;
  let argument: Ast.Node = fn;
  while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
  const call = argument.parent;
  if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((each) => same(each, argument))) return undefined;
  const declaration = signatureOf(mod, call as Ast.CallExpression).declaration;
  // The language's own (`todos.map(...)`) are followed.
  if (declaration && /[\\/]lib\.[\w.]*\.d\.ts$/.test(declaration.path)) return undefined;
  // A function of the project with code is followed; a declaration without it is out of sight.
  const external = declaration !== undefined && isExternalPath(declaration.path);
  const target = declaration && !external ? declaration.resolve() : undefined;
  if (target && isFnNode(mod, target) && target.body) return undefined;
  // One the project declares itself, outside a `declare module '...'`, is not a library's: its
  // TACTIQL1018 says how to let the compiler see it.
  if (declaration && !external && !inAmbientModule(mod, target)) return undefined;
  const parameter = fn.parameters[0];
  // (Typed with the data's type or a part of it, `createColumnHelper<Pick<Repository, 'name' | 'owner'>>()`.)
  if (!parameter || parameter.name.kind !== k.Identifier || (!carriedAt(mod, parameter.name).length &&
    !projectedFrom(mod, mod.checker.getPropertiesOfType(withoutNullish(mod, typeAt(mod, parameter.name)))))) return undefined;
  let kept: Ast.Node | undefined = call;
  while (kept && kept.kind !== k.VariableDeclaration && !isFnNode(mod, kept)) kept = kept.parent;
  const at = kept?.kind === k.VariableDeclaration ? kept : call;
  return { key: `callback:${at.getStart(mod.sourceFile)}`, kind: 'callback', name: textOf(mod, (call as Ast.CallExpression).expression), call: call as Ast.CallExpression, fn };
}

/** Whether a declaration is inside a `declare module 'name' { ... }`: a library's types, written in the project. */
function inAmbientModule(mod: ModuleAnalysis, node: Ast.Node | undefined): boolean {
  const k = mod.kind;
  for (let at = node; at; at = at.parent) {
    if (at.kind === k.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === k.StringLiteral) return true;
  }
  return false;
}

/** A class that extends React's or Preact's `Component` or `PureComponent`. */
function isClassComponent(mod: ModuleAnalysis, owner: Ast.ClassLikeDeclaration): boolean {
  const k = mod.kind;
  for (const clause of owner.heritageClauses ?? []) {
    if (clause.token !== k.ExtendsKeyword) continue;
    for (const type of clause.types) {
      const base = skipOuter(mod, (type as Ast.ExpressionWithTypeArguments).expression);
      const name = base.kind === k.Identifier ? (base as Ast.Identifier).text : base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : undefined;
      if (name !== 'Component' && name !== 'PureComponent') continue;
      const declaration = declarationOf(mod, base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name : base);
      if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return true;
    }
    // Under another name, or through a class of the project or a library (`class Base<P> extends Component<P> {}`).
    const base = clause.types[0];
    if (base && ['setState', 'forceUpdate', 'props'].every((name) => mod.facts.propertySymbol(typeAt(mod, base), name))) return true;
  }
  return false;
}

/** The methods of a class component that React or Preact calls with its props or its state, where the class writes them. */
function calledByReact(mod: ModuleAnalysis, owner: Ast.ClassLikeDeclaration): FnNode[] {
  const k = mod.kind;
  return owner.members.flatMap((member): FnNode[] => {
    const named = (member as Ast.MethodDeclaration | Ast.PropertyDeclaration).name as Ast.PropertyName | undefined;
    const name = named && nameOfProperty(mod, named);
    if (!name || !CLASS_METHODS.has(name)) return [];
    if (member.kind === k.MethodDeclaration) return [member as Ast.MethodDeclaration];
    const written = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
    const fn = written && skipOuter(mod, written);
    return fn && isFunctionLiteral(mod, fn) ? [fn as FnNode] : [];
  });
}

/**
 * TACTIQL1001 for a method of a class component that reads schema data React or Preact hands it (the props of
 * `componentDidUpdate(prev)`, of Preact's `render(props)`): no place in the project calls it, so its reads are in no
 * query. Said once for a class, with its reads of `this.props` (`groupKept`).
 */
export function checkClassMethods(mod: ModuleAnalysis): void {
  const k = mod.kind;
  for (const [fragment, fn] of mod.fragmentFns) {
    const member = fn.parent?.kind === k.PropertyDeclaration ? fn.parent : fn;
    const owner = member.parent;
    if (owner?.kind !== k.ClassDeclaration && owner?.kind !== k.ClassExpression || (!fragment.set.fields.size && !fragment.set.spreads.size && !fragment.set.inline.size)) continue;
    if (!calledByReact(mod, owner as Ast.ClassLikeDeclaration).includes(fn) || !isClassComponent(mod, owner as Ast.ClassLikeDeclaration)) continue;
    const slot = entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    const read = readsOf(mod, fragment).sort((a, b) => a.start - b.start || b.end - a.end)[0];
    const at = (read && nodeAt(mod, read.start, read.end)) ?? fn.parameters[slot?.index ?? 0]?.name;
    if (!at) continue;
    mod.classReads.add(keyOf(at));
    reportAt(mod, 'error', codes.untraceable, at, `Cannot tell where "${textOf(mod, at)}" comes from: React calls "${functionName(mod, fn) ?? 'this method'}".`, { recipe: 'function-component' });
  }
}

function holderOfIdentifier(mod: ModuleAnalysis, identifier: Ast.Node, depth: number): KeptHolder | undefined {
  if (depth > 8) return undefined;
  const declaration = declarationOf(mod, identifier);
  return declaration && holderOfDeclaration(mod, declaration, depth);
}

function holderOfDeclaration(mod: ModuleAnalysis, declaration: Ast.Node, depth: number): KeptHolder | undefined {
  const k = mod.kind;
  if (declaration.kind === k.VariableDeclaration) {
    const store = storeDeclaration(mod, declaration);
    if (store) return store;
    const variable = declaration as Ast.VariableDeclaration;
    if (!variable.initializer || !isConstName(mod, variable.name)) return undefined;
    const initializer = skipOuter(mod, variable.initializer);
    if (initializer.kind === k.CallExpression) {
      const holder = holderOfHookCall(mod, initializer as Ast.CallExpression);
      if (holder) return holder;
    }
    const root = keptRoot(mod, initializer);
    return root && root !== initializer ? holderOfIdentifier(mod, root, depth + 1) : undefined;
  }
  if (declaration.kind === k.BindingElement) {
    let pattern: Ast.Node | undefined = declaration.parent;
    while (pattern && pattern.kind !== k.VariableDeclaration && (pattern.kind === k.ArrayBindingPattern || pattern.kind === k.ObjectBindingPattern || pattern.kind === k.BindingElement)) pattern = pattern.parent;
    const initializer = pattern?.kind === k.VariableDeclaration && (pattern as Ast.VariableDeclaration).initializer;
    const call = initializer && skipOuter(mod, initializer);
    return call && call.kind === k.CallExpression ? holderOfHookCall(mod, call as Ast.CallExpression) : undefined;
  }
  return undefined;
}

/**
 * A call of a state hook whose code is out of sight (`useState`, `useReducer`), or of a
 * store (`useStore(selector)`): what it keeps. A hook of the project is followed instead.
 */
/** The name of a store's hook called (`useStore` of `const useStore = create(...)`), else undefined. */
export function storeHookName(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, callee);
  if (node.kind !== k.Identifier || !/^use[A-Z0-9]/.test((node as Ast.Identifier).text)) return undefined;
  const target = declarationOf(mod, node);
  return target?.kind === k.VariableDeclaration && storeDeclaration(mod, target) ? (node as Ast.Identifier).text : undefined;
}

function holderOfHookCall(mod: ModuleAnalysis, call: Ast.CallExpression): KeptHolder | undefined {
  const k = mod.kind;
  const hook = stateHook(mod, call.expression);
  // Context is followed (`useContext(Session)`, `use(Session)`).
  if (!hook || hook === 'useContext' || hook === 'use') return undefined;
  const callee = skipOuter(mod, call.expression);
  const target = callee.kind === k.Identifier ? declarationOf(mod, callee) : undefined;
  if (target?.kind === k.VariableDeclaration) {
    const store = storeDeclaration(mod, target);
    if (store) return store;
  }
  // The hook itself, through aliases and namespaces (`const state = R.useState`): one of the project with code is followed.
  const declared = calleeTarget(mod, call.expression)?.symbol?.declarations.find((declaration) => !isExternalPath(declaration.path))?.resolve();
  if (declared && !(isFnNode(mod, declared) && !declared.body)) return undefined;
  let declaration: Ast.Node | undefined = call.parent;
  while (declaration && isWrapper(mod, declaration)) declaration = declaration.parent;
  if (declaration?.kind !== k.VariableDeclaration) return undefined;
  const name = (declaration as Ast.VariableDeclaration).name;
  const elements = name.kind === k.ArrayBindingPattern ? (name as Ast.ArrayBindingPattern).elements : undefined;
  const first = elements?.[0]?.kind === k.BindingElement ? (elements[0] as Ast.BindingElement).name : name.kind === k.Identifier ? name : undefined;
  const second = elements?.[1]?.kind === k.BindingElement ? (elements[1] as Ast.BindingElement).name : undefined;
  const setter = second?.kind === k.Identifier ? (second as Ast.Identifier).text : undefined;
  if (!first || first.kind !== k.Identifier) return undefined;
  // (What a ref holds: the type of its `current`.)
  const held = hook === 'useRef' ? mod.facts.propertyType(typeAt(mod, first), 'current') ?? typeAt(mod, first) : typeAt(mod, first);
  // State of plain values (a count, an id) is not the subject.
  if (!carriedAt(mod, first).length && !typeHolds(mod, held)) return undefined;
  return {
    key: `state:${declaration.getStart(mod.sourceFile)}`, kind: 'state', name: (first as Ast.Identifier).text, hook, setter, call,
    list: isListType(mod, held),
    ...(accumulates(mod, call) ? { pages: true } : {}),
  };
}

/**
 * A store: a module-level `const useTodos = create(...)(...)`, a hook made by a call rather
 * than declared with code of its own.
 */
function storeDeclaration(mod: ModuleAnalysis, declaration: Ast.Node): KeptHolder | undefined {
  const k = mod.kind;
  const variable = declaration as Ast.VariableDeclaration;
  if (declaration.kind !== k.VariableDeclaration || variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
  const name = (variable.name as Ast.Identifier).text;
  if (!/^use[A-Z0-9]/.test(name) || skipOuter(mod, variable.initializer).kind !== k.CallExpression) return undefined;
  const statement = declaration.parent?.parent;
  if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
  return { key: `store:${declaration.getSourceFile().fileName}:${declaration.pos}`, kind: 'store', name, store: declaration };
}

/** A module-level function a store of this module is made with (`createTodoSlice(...a)`): that store. */
function sliceOf(mod: ModuleAnalysis, declaration: Ast.Node): KeptHolder | undefined {
  const k = mod.kind;
  const statement = declaration.parent?.parent;
  if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
  for (const other of (statement.parent as Ast.SourceFile).statements) {
    if (other.kind !== k.VariableStatement) continue;
    for (const variable of (other as Ast.VariableStatement).declarationList.declarations) {
      const store = storeDeclaration(mod, variable);
      if (!store) continue;
      let uses = false;
      const visit = (inner: Ast.Node): void => {
        if (uses) return;
        if (inner.kind === k.Identifier && same(declarationOf(mod, inner), declaration)) uses = true;
        else inner.forEachChild(visit);
      };
      visit(variable.initializer!);
      if (uses) return store;
    }
  }
  return undefined;
}

