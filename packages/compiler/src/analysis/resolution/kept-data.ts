/**
 * Data kept in state, a store, a ref or a class component, or handed to a library's function: one diagnostic at the
 * handoff for all the reads that depend on it.
 */
import { isListType } from 'graphql';
import { type FnNode, type KeptHolder } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { KEPT_CODES } from '../analyze-messages.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { START_PAGES } from '../../schema/codegen.ts';
import { codes, type Diagnostic, type RecipeId } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ObjectMembers } from './object-members.ts';

/** What React and Preact call on a class component with its props or its state (React's `render` takes nothing). */
const CLASS_METHODS: ReadonlySet<string> = new Set(['render', 'shouldComponentUpdate', 'getSnapshotBeforeUpdate', 'componentDidUpdate', 'getDerivedStateFromProps',
  'componentWillReceiveProps', 'componentWillUpdate', 'UNSAFE_componentWillReceiveProps', 'UNSAFE_componentWillUpdate']);

export abstract class KeptData extends ObjectMembers {
  /** The paths a library call names of data the compiler cannot trace (`get(row, 'author.name')`), by the data's start: said with its TACTIQL1001, in the plain rows of the fix (`libraryCallbackMessage`). */
  protected readonly untracedNames = new Map<number, readonly string[]>();
  /** Why the state of a `useState` is not followed, by its holder's key (see `heldState`). */
  protected stateRefusals = new Map<string, string>();

  /** The reads `checkClassMethods` reported, for the diagnostic of their class. */
  private readonly classReads = new Set<string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Why a value that lives across renders is not traced, and what to do instead. */ /** `const [items, setItems] = useState(...)` where the setter appends to the list (`setItems((previous) => [...previous, ...more])`): pages kept in state (in `SettledBindings`). */
  protected abstract accumulates(call: Ast.CallExpression): boolean;
  /** The name of a library hook that keeps a value across renders (`useState`, `useRef`, `useContext`, a store's hook). Hooks that recompute from the current render's values are not among them (in `SettledBindings`). */
  protected abstract stateHook(callee: Ast.Node): string | undefined;

  /**
   * TACTIQL1001 once per origin (see `originOf`): the first read in the module says why, and
   * the others are listed with it, so one lost value is one diagnostic however often it
   * is read.
   */
  protected groupUntraced(): void {
    const groups = new Map<string, Diagnostic[]>();
    for (const [diagnostic, origin] of this.untracedOrigins) groups.set(origin, [...(groups.get(origin) ?? []), diagnostic]);
    const dropped = new Set<Diagnostic>();
    for (const [origin, group] of groups) {
      if (group.length < 2) continue;
      const [first, ...rest] = [...group].sort((a, b) => a.start - b.start || a.end - b.end);
      const chosen = origin.startsWith('chosen:');
      const also = rest.map((other) => ({
        file: this.file, start: other.start, end: other.end, line: other.line, column: other.column,
        message: chosen
          ? `also read here, in the other function chosen: "${this.sourceFile.text.slice(other.start, other.end)}"`
          : `also read here, from the same data: "${this.sourceFile.text.slice(other.start, other.end)}"`,
      }));
      first!.related = [...(first!.related ?? []), ...also];
      first!.message += chosen
        ? ' The other function chosen reads it too (listed as related): this fixes both.'
        : ` The same data is read in ${rest.length} other place${rest.length > 1 ? 's' : ''} (listed as related), which this fixes too.`;
      for (const other of rest) dropped.add(other);
    }
    if (!dropped.size) return;
    const kept = this.diagnostics.filter((diagnostic) => !dropped.has(diagnostic));
    this.diagnostics.splice(0, this.diagnostics.length, ...kept);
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
  protected groupKept(): void {
    const groups = new Map<string, { holder: KeptHolder; members: Diagnostic[] }>();
    for (const diagnostic of this.diagnostics) {
      if (diagnostic.severity !== 'error' || !KEPT_CODES.has(diagnostic.code)) continue;
      let node = this.nodeAt(diagnostic.start, diagnostic.end);
      // `{ columns }`: the value is the name's.
      if (node?.kind === this.kind.ShorthandPropertyAssignment) node = (node as Ast.ShorthandPropertyAssignment).name;
      const holder = node && this.keptHolderOf(node);
      if (!holder) continue;
      const group = groups.get(holder.key) ?? { holder, members: [] };
      group.members.push(diagnostic);
      groups.set(holder.key, group);
    }
    const replaced = new Map<Diagnostic, Diagnostic | undefined>();
    for (const { holder, members } of groups.values()) {
      members.sort((a, b) => a.start - b.start || a.end - b.end);
      const handoff = this.keptHandoff(holder);
      const at = handoff ?? this.nodeAt(members[0]!.start, members[0]!.end)!;
      const types = [...new Set([...(handoff ? this.carriedAt(handoff) : []), ...members.flatMap((member) => {
        const node = this.nodeAt(member.start, member.end);
        return node ? this.carriedAt(node) : [];
      })])];
      const start = at.getStart(this.sourceFile);
      const others = members.filter((member) => member.start !== start || member.end !== at.end);
      // A place once: the members by where they start (`fn` and `fn(s.todos)` are one), the
      // places they listed already by their span (`todo` and `todo.author` are two reads).
      const starts = new Set<number>([start]);
      const spans = new Set<string>();
      const related = [
        ...others.filter((other) => !starts.has(other.start) && !!starts.add(other.start)).map((other) => this.host.locate(this.file, other.start, other.end,
          `also here, the same ${holder.kind === 'class' ? 'class component' : holder.kind === 'callback' ? `function handed to "${holder.name}"` : this.dataHandedToHook(holder) ? `result of ${holder.hook}` : holder.kind}: "${this.sourceFile.text.slice(other.start, other.end)}"`)),
        ...members.flatMap((member) => member.related ?? [])
          .filter((location) => location.file !== this.file || !starts.has(location.start)),
      ].filter((location) => location.file !== this.file || !spans.has(`${location.start}:${location.end}`) && !!spans.add(`${location.start}:${location.end}`));
      const count = related.filter((location) => location.message.startsWith('also ')).length;
      // (A function handed to a library: the type of its parameter, the rows, also a part of the data's type, not that of a
      // field read of it.)
      const row = holder.kind === 'callback' ? holder.fn?.parameters[0]?.name : undefined;
      const callbackType = row ? this.rowsTypename(row) : undefined;
      let message = this.keptMessage(holder, callbackType ?? types[0] ?? 'schema');
      if (count) message += ` It is ${holder.kind === 'store' ? 'used' : holder.kind === 'class' || holder.kind === 'callback' ? 'read' : 'read or set'} in ${count} other place${count > 1 ? 's' : ''} (listed as related), which this fixes too.`;
      const recipe: RecipeId<'TACTIQL1001'> = holder.kind === 'callback' || this.handedToHook(holder) ? 'plain-rows' : holder.kind === 'class' ? 'function-component' : holder.kind === 'store' ? 'store-ids-or-rows' :
        holder.list ? (holder.hook === 'useRef' && this.stateRefusals.has(holder.key) ? 'readonly-ref' : 'keep-the-order') : 'keep-the-id';
      const folded = this.diagnostic('error', codes.untraceable, start, at.end, message, { recipe, related: related.length ? related : undefined });
      replaced.set(members[0]!, folded);
      for (const member of members.slice(1)) replaced.set(member, undefined);
    }
    if (!replaced.size) return;
    const kept = this.diagnostics.flatMap((diagnostic) => replaced.has(diagnostic) ? (replaced.get(diagnostic) ? [replaced.get(diagnostic)!] : []) : [diagnostic]);
    this.diagnostics.splice(0, this.diagnostics.length, ...kept);
  }

  /**
   * For a message: the schema type of the rows a library hands a function, by its parameter (`row`): its own type, or the
   * type some of whose fields it has (`Pick<Repository, 'name' | 'owner'>`, also through an alias, `projectedFrom`). Else a
   * type the rows hold (one of a field's, `heldTypenames`).
   */
  private rowsTypename(row: Ast.Node): string | undefined {
    const type = this.withoutNullish(this.typeAt(row));
    return this.facts.direct(type)[0] ?? this.projectedFrom(this.checker.getPropertiesOfType(type)) ??
      this.heldTypenames(type)[0] ?? this.carriedAt(row)[0];
  }

  /**
   * How a state hook keeps `ids` (`todos.map((todo) => todo.id)`) in place of the list, written for the hook's own
   * arguments: the initial value where each takes it, with what else it is given (a reducer, an update) written as
   * a placeholder that says it now keeps ids.
   */
  private idsKept(holder: KeptHolder, ids: string, kept = 'the ids'): string {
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
        return `put ${ids} in the store, and give them back from its snapshot${args[1] ? ` (${this.shortText(args[1])})` : ''}`;
      default:
        return `${ids}, in what ${holder.hook} keeps`;
    }
  }

  private keptMessage(holder: KeptHolder, type: string): string {
    if (holder.kind === 'class') return this.classComponentMessage(holder);
    if (holder.kind === 'callback') return this.libraryCallbackMessage(holder, type);
    const one = type === 'schema' ? 'row' : type.charAt(0).toLowerCase() + type.slice(1);
    const many = `${one}s`;
    const data = type === 'schema' ? 'schema data' : `${type} data`;
    if (holder.kind === 'store') {
      return `The store "${holder.name}" keeps ${data} outside the component, and the compiler cannot see who reads a store, ` +
        'so it cannot tell which fields to fetch for it. ' +
        `Put ids in the store (${many}.map((${one}) => ${one}.id)) and look the ${many} up in the query's data where they are read, ` +
        `or put plain objects with the fields that are read: set({ ${many}: ${many}.map((${one}) => ({ id: ${one}.id, ... })) }).`;
    }
    const hook = holder.hook;
    const refused = this.stateRefusals.get(holder.key);
    if (holder.pages) {
      return `"${holder.name}" keeps pages of ${type} appended one after another (${hook}), ` +
        (refused ? `and ${refused}. ` : 'so where they are read the compiler cannot tell which query\'s data they hold, or whether that query has changed since. ') +
        `Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and keeps them all current.`;
    }
    const handed = this.handedToHook(holder);
    if (handed) {
      return `"${holder.name}" holds ${data} that ${hook} gives back from what it was handed ("${this.shortText(handed)}"), and the compiler cannot see into ${hook}, ` +
        `so where "${holder.name}" is read it cannot tell which query's data that is. Hand ${hook} plain rows made from the query's data, ` +
        `const rows = ${many}.map((${one}) => ({ id: ${one}.id, ... })), and read the fields of those rows instead.`;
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
        `the order as ids: ${this.idsKept(holder, `${many}.map((${one}) => ${one}.id)`)}, and look each ${one} up in the query's current data ` +
        `(${many}.find((${one}) => ${one}.id === id)). A ${one} the query brings later is not in the order until its id is added.`;
    }
    const id = `${holder.name}Id`;
    if (refused) {
      return `"${holder.name}" keeps a ${type === 'schema' ? 'schema object' : type} across renders (${hook}), and ${refused}. ${followed}` +
        `${setHere}, or keep the id instead (${reduced ? `${holder.setter ?? 'dispatch'}({ type: 'pick', id: ${one}.id })` : holder.setter ? `${holder.setter}(${one}.id)` : `${hook}(${one}.id)`}) and look the ${one} up in the query's current data: ` +
        `${many}.find((${one}) => ${one}.id === ${id}).`;
    }
    // What these give back is what the action or update returns, not what their second value is called with (a form's data).
    const from = hook === 'useActionState' ? holder.call?.arguments[1] : hook === 'useOptimistic' ? holder.call?.arguments[0] : undefined;
    const first = from && this.facts.direct(this.withoutNullish(this.typeAt(from))).length && !this.shortText(from).includes('...') ? `${this.shortText(from)}.id` : `${one}.id`;
    return `"${holder.name}" keeps a ${type === 'schema' ? 'schema object' : type} across renders (${hook}), so where it is read the compiler cannot tell which query's data it holds, ` +
      'or whether that query has changed since. ' +
      `Keep the id instead (${hook === 'useActionState' || hook === 'useOptimistic' ? this.idsKept(holder, first, 'the id') : holder.setter ? `${holder.setter}(${one}.id)` : hook === 'useRef' || hook === 'useState' ? `${hook}(${one}.id)` : `${one}.id, in what ${hook} keeps`}), and look the ${one} up in the query's current data: ` +
      `${many}.find((${one}) => ${one}.id === ${id}).`;
  }

  /** `dataHandedToHook`, except for a ref or a reducer's state the compiler would follow but for the refusal it says: that is the cause. */
  private handedToHook(holder: KeptHolder): Ast.Node | undefined {
    if (holder.kind === 'state' && (holder.hook === 'useRef' || holder.hook === 'useReducer') && this.stateRefusals.has(holder.key)) return undefined;
    return this.dataHandedToHook(holder);
  }

  /**
   * The schema data a hook is handed as a member of an object of options (TanStack's `useReactTable({ data: todos })`,
   * downshift's `useSelect({ items })`), where what it gives back holds it: the data itself, a schema object or a list of
   * them. Not data handed as the argument itself (`useState(todo)`, `useRef(todo)`), which the hook keeps across renders,
   * nor a value that holds it (jotai's `useAtomValue(todoAtom)` gives back what the atom keeps). Decided by the call as
   * written and the types, not by the hook's name.
   */
  private dataHandedToHook(holder: KeptHolder): Ast.Node | undefined {
    const k = this.kind;
    if (holder.kind !== 'state' || !holder.call) return undefined;
    const data = (node: Ast.Node): boolean => {
      const type = this.withoutNullish(this.typeAt(node));
      return this.facts.direct(type).length > 0 || (this.facts.isList(type) && this.listItemTypes(type).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0));
    };
    for (const argument of holder.call.arguments) {
      const plain = this.skipOuter(argument);
      if (plain.kind !== k.ObjectLiteralExpression) continue;
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        if (value && data(this.skipOuter(value))) return this.skipOuter(value);
      }
    }
    return undefined;
  }

  private libraryCallbackMessage(holder: KeptHolder, type: string): string {
    const k = this.kind;
    const fn = holder.fn!;
    const parameter = fn.parameters[0]!.name as Ast.Identifier;
    // What it reads of its parameter: the longest paths (`author.name` of `todo.author.name`), and the paths a library call
    // names of it (`get(todo, 'author.name')`).
    const paths: string[] = [];
    for (const use of this.usesOf(parameter)) {
      for (const path of this.untracedNames.get(use.getStart(this.sourceFile)) ?? []) if (!paths.includes(path)) paths.push(path);
      let read: Ast.Node = use;
      const names: string[] = [];
      while (read.parent?.kind === k.PropertyAccessExpression && same((read.parent as Ast.PropertyAccessExpression).expression, read)) {
        read = read.parent;
        names.push((read as Ast.PropertyAccessExpression).name.text);
      }
      if (names.length && !paths.includes(names.join('.'))) paths.push(names.join('.'));
    }
    const one = parameter.text;
    const many = `${type.charAt(0).toLowerCase()}${type.slice(1)}`.replace(/([^aeiou])y$/, '$1ie').replace(/(s|x|ch|sh)$/, '$1e') + 's';
    // The plain row keeps each path where it was (see `plainFields`).
    const fields = this.plainFields([type], one, paths.filter((path) => path !== 'id'));
    const reads = paths.length ? paths.map((path) => `"${path}"`).join(', ') : 'fields';
    return `The function handed to "${holder.name}" reads ${reads} of ${/^[AEIOU]/.test(type) ? 'an' : 'a'} ${type}, but the compiler cannot see which query's ${many} the library gives it, ` +
      'so it cannot add those fields to the query. ' +
      `Give the library plain rows made from the query's data, const rows = ${many}.map((${one}) => ({ id: ${one}.id${fields.length ? `, ${fields.join(', ')}` : ''} })), ` +
      `and type what reads them by that row instead of ${type}.`;
  }

  private classComponentMessage(holder: KeptHolder): string {
    const k = this.kind;
    const owner = holder.store as Ast.ClassLikeDeclaration;
    const names = new Set<string>();
    const elements = (pattern: Ast.ObjectBindingPattern): void => {
      for (const element of pattern.elements) {
        const key = element.propertyName ?? element.name;
        if (key?.kind === k.Identifier) names.add((key as Ast.Identifier).text);
      }
    };
    // The props React or Preact hands a method (`componentDidUpdate(prev)`, Preact's `render(props)`).
    for (const fn of this.calledByReact(owner)) {
      const given = fn.parameters[0]?.name;
      if (given?.kind === k.ObjectBindingPattern) elements(given as Ast.ObjectBindingPattern);
      if (given?.kind !== k.Identifier || !fn.body) continue;
      const read = (at: Ast.Node): void => {
        if (at.kind === k.PropertyAccessExpression) {
          const inner = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
          if (inner.kind === k.Identifier && (inner as Ast.Identifier).text === (given as Ast.Identifier).text) names.add((at as Ast.PropertyAccessExpression).name.text);
        }
        at.forEachChild(read);
      };
      read(fn.body);
    }
    const visit = (at: Ast.Node): void => {
      if (at.kind === k.PropertyAccessExpression) {
        const inner = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
        if (inner.kind === k.PropertyAccessExpression && this.skipOuter((inner as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (inner as Ast.PropertyAccessExpression).name.text === 'props') names.add((at as Ast.PropertyAccessExpression).name.text);
      }
      if (at.kind === k.VariableDeclaration && (at as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern) {
        const initializer = (at as Ast.VariableDeclaration).initializer;
        const plain = initializer && this.skipOuter(initializer);
        if (plain?.kind === k.PropertyAccessExpression && this.skipOuter((plain as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (plain as Ast.PropertyAccessExpression).name.text === 'props') elements((at as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern);
      }
      at.forEachChild(visit);
    };
    visit(owner);
    const extended = owner.heritageClauses?.flatMap((clause) => clause.types as readonly Ast.ExpressionWithTypeArguments[]).find((type) => type.typeArguments?.length);
    const props = extended ? this.shortText(extended.typeArguments![0]!) : 'Props';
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
  private keptHandoff(holder: KeptHolder): Ast.Node | undefined {
    const k = this.kind;
    if (holder.kind === 'class' || holder.kind === 'callback') return undefined;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (holder.store && same(node, holder.store)) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const root = this.keptRoot(call.expression);
        const own = root && this.holderOfIdentifier(root, 0);
        const self = same(holder.call, call);
        if ((own?.key === holder.key || self) && !(holder.store && this.within(call, holder.store))) {
          const argument = call.arguments.find((argument) => !this.isFunctionLiteral(this.skipOuter(argument)) &&
            (this.carriedAt(argument).length || this.typeHolds(this.typeAt(argument))));
          if (argument && (!self || holder.kind === 'state')) {
            found = argument;
            return;
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return found;
  }

  protected within(node: Ast.Node, outer: Ast.Node): boolean {
    for (let at: Ast.Node | undefined = node; at; at = at.parent) if (same(at, outer)) return true;
    return false;
  }

  /** The identifier a callee or a read starts at: `useStore` of `useStore.getState().add`, `order` of `order.map`. */
  private keptRoot(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    for (let steps = 0; steps < 16; steps++) {
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else return node.kind === k.Identifier ? node : undefined;
    }
    return undefined;
  }

  /** The state or store a diagnostic at `node` is about (see `groupKept`). */
  protected keptHolderOf(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const component = this.classComponentReading(node);
    if (component) return component;
    const kept = this.stateOrStoreOf(node);
    return kept ?? this.libraryCallbackReading(node);
  }

  private stateOrStoreOf(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    // Inside a store's own code (its actions, a slice it spreads in), or in what is handed to
    // a setter, an action or a store's own methods (`setSelected(todo)`, `useStore.setState(...)`).
    for (let at: Ast.Node | undefined = node; at && at.kind !== k.SourceFile; at = at.parent) {
      if (at.kind === k.VariableDeclaration) {
        const store = this.storeDeclaration(at) ?? this.sliceOf(at);
        if (store) return store;
      }
      if (at.kind === k.CallExpression && at !== node) {
        const call = at as Ast.CallExpression;
        const argument = call.arguments.find((each) => this.within(node, each));
        const root = argument ? this.keptRoot(call.expression) : undefined;
        const holder = root && this.holderOfIdentifier(root, 0);
        // The hook a library made, called with the data as a value (`const useStyles = makeStyles(...)`, `useStyles(props)`), not
        // with a selector or a function it runs: data handed to a library, as to a hook imported (TACTIQL1007 says so), not kept.
        if (holder && holder.kind === 'store' && holder.name === this.text(root!) && same(this.skipOuter(call.expression), root) &&
          !this.isFunctionLiteral(this.skipOuter(argument!)) &&
          !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument!))).length) continue;
        if (holder) return holder;
      }
    }
    // Read from what the state or the store holds.
    const origin = this.originNodeOf(node);
    const direct = origin.kind === k.CallExpression ? this.holderOfHookCall(origin as Ast.CallExpression)
      : origin.kind === k.BindingElement || origin.kind === k.VariableDeclaration ? this.holderOfDeclaration(origin, 0) : undefined;
    if (direct) return direct;
    let found: KeptHolder | undefined;
    const visit = (inner: Ast.Node): void => {
      if (found) return;
      if (inner.kind === k.Identifier) found = this.holderOfIdentifier(inner, 0);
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
  protected classComponentReading(node: Ast.Node, depth = 0): KeptHolder | undefined {
    const k = this.kind;
    let owner: Ast.Node | undefined = node;
    while (owner && owner.kind !== k.ClassDeclaration && owner.kind !== k.ClassExpression) owner = owner.parent;
    if (!owner || !this.isClassComponent(owner as Ast.ClassLikeDeclaration)) return undefined;
    // What React or Preact hands the class: its constructor's parameters, and those of the methods they call.
    const given = new Set<Ast.Node>((owner as Ast.ClassLikeDeclaration).members.filter((member) => member.kind === k.Constructor)
      .concat(this.calledByReact(owner as Ast.ClassLikeDeclaration) as Ast.Node[] as Ast.ClassElement[])
      .flatMap((member) => [...(member as Ast.ConstructorDeclaration).parameters]));
    const props = (inner: Ast.Node): boolean => {
      let found = false;
      const visit = (at: Ast.Node): void => {
        if (found) return;
        if (at.kind === k.PropertyAccessExpression && this.skipOuter((at as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (at as Ast.PropertyAccessExpression).name.text === 'props') found = true;
        else at.forEachChild(visit);
      };
      visit(inner);
      return found;
    };
    let reads = props(node) || this.classReads.has(keyOf(node));
    if (!reads) {
      // `const { todo } = this.props`, then `todo.text`.
      let origin: Ast.Node | undefined = this.originNodeOf(node);
      for (let at = origin; at && at !== owner && !reads; at = at.parent) reads = given.has(at);
      // An item of a list of the props: `this.props.rows.map((row) => ...)`, `for (const row of this.props.rows)`.
      const declared = origin?.kind === k.Identifier ? this.declarationOf(origin) ?? origin : origin;
      for (let at = declared?.parent, steps = 0; at && at !== owner && !reads && steps < 4; at = at.parent, steps++) {
        if (at.kind === k.CallExpression) {
          const callee = (at as Ast.CallExpression).expression;
          const member = this.calleeMember(callee);
          reads = props(callee) || (depth < 2 && !!member && this.skipOuter(member.receiver).kind === k.Identifier && !!this.classComponentReading(member.receiver, depth + 1));
        } else if (at.kind === k.ForOfStatement) reads = props((at as Ast.ForOfStatement).expression);
      }
      // A list of the class filled with them: `const list: Todo[] = []; for (const row of this.props.rows) list.push(row)`.
      // (What the read comes from is the list's initializer, `[]`, or the list's name.)
      const variable = origin?.parent?.kind === k.VariableDeclaration && same((origin.parent as Ast.VariableDeclaration).initializer, origin) ? origin.parent
        : this.skipOuter(node).kind === k.Identifier ? this.declarationOf(this.skipOuter(node)) : undefined;
      if (!reads && depth < 2 && variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).name.kind === k.Identifier) {
        const declared = variable;
        const name = ((variable as Ast.VariableDeclaration).name as Ast.Identifier).text;
        const visit = (at: Ast.Node): void => {
          if (reads) return;
          const member = at.kind === k.CallExpression ? this.calleeMember((at as Ast.CallExpression).expression) : undefined;
          const receiver = member && this.skipOuter(member.receiver);
          if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === name && same(this.declarationOf(receiver), declared) &&
              ['push', 'unshift', 'add', 'set'].includes(member!.name ?? '')) {
            reads = (at as Ast.CallExpression).arguments.some((argument) => !!this.classComponentReading(argument, depth + 1));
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
    return { key: `class:${owner.getStart(this.sourceFile)}`, kind: 'class', name, store: owner };
  }

  /**
   * A function handed to a library whose parameter is schema data the library gives it
   * (`helper.accessor((todo) => todo.author.name)` of TanStack Table): the compiler cannot
   * see which query's data the library calls it with. A diagnostic about a read of that
   * parameter, or about the value the function is kept in (`columns`, handed on to the
   * table), is about it.
   */
  private libraryCallbackReading(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    // The parameter (TACTIQL1018), or a read of it (`todo.author.name`).
    if (node.kind === k.Parameter) return this.libraryCallbackOf(node.parent);
    const root = this.keptRoot(node);
    const parameter = root && this.declarationOf(root);
    if (parameter?.kind === k.Parameter) {
      const holder = this.libraryCallbackOf(parameter.parent);
      if (holder) return holder;
    }
    const plain = this.skipOuter(node);
    const declaration = plain.kind === k.Identifier ? this.declarationOf(plain) : undefined;
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
    let found: KeptHolder | undefined;
    const visit = (inner: Ast.Node): void => {
      if (found) return;
      if (this.isFunctionLiteral(inner)) found = this.libraryCallbackOf(inner);
      if (!found) inner.forEachChild(visit);
    };
    visit((declaration as Ast.VariableDeclaration).initializer!);
    return found;
  }

  private libraryCallbackOf(fn: Ast.Node | undefined): KeptHolder | undefined {
    const k = this.kind;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    // memo's comparator says what to do itself (see `comparatorWhy`).
    if (this.comparatorWhy(fn as FnNode)) return undefined;
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((each) => same(each, argument))) return undefined;
    const declaration = this.signatureOf(call as Ast.CallExpression).declaration;
    // The language's own (`todos.map(...)`) are followed.
    if (declaration && /[\\/]lib\.[\w.]*\.d\.ts$/.test(declaration.path)) return undefined;
    // A function of the project with code is followed; a declaration without it is out of sight.
    const external = declaration !== undefined && isExternalPath(declaration.path);
    const target = declaration && !external ? declaration.resolve() : undefined;
    if (target && this.isFnNode(target) && target.body) return undefined;
    // One the project declares itself, outside a `declare module '...'`, is not a library's: its
    // TACTIQL1018 says how to let the compiler see it.
    if (declaration && !external && !this.inAmbientModule(target)) return undefined;
    const parameter = fn.parameters[0];
    // (Typed with the data's type or a part of it, `createColumnHelper<Pick<Repository, 'name' | 'owner'>>()`.)
    if (!parameter || parameter.name.kind !== k.Identifier || (!this.carriedAt(parameter.name).length &&
      !this.projectedFrom(this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(parameter.name)))))) return undefined;
    let kept: Ast.Node | undefined = call;
    while (kept && kept.kind !== k.VariableDeclaration && !this.isFnNode(kept)) kept = kept.parent;
    const at = kept?.kind === k.VariableDeclaration ? kept : call;
    return { key: `callback:${at.getStart(this.sourceFile)}`, kind: 'callback', name: this.text((call as Ast.CallExpression).expression), call: call as Ast.CallExpression, fn };
  }

  /** Whether a declaration is inside a `declare module 'name' { ... }`: a library's types, written in the project. */
  private inAmbientModule(node: Ast.Node | undefined): boolean {
    const k = this.kind;
    for (let at = node; at; at = at.parent) {
      if (at.kind === k.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === k.StringLiteral) return true;
    }
    return false;
  }

  /** A class that extends React's or Preact's `Component` or `PureComponent`. */
  private isClassComponent(owner: Ast.ClassLikeDeclaration): boolean {
    const k = this.kind;
    for (const clause of owner.heritageClauses ?? []) {
      if (clause.token !== k.ExtendsKeyword) continue;
      for (const type of clause.types) {
        const base = this.skipOuter((type as Ast.ExpressionWithTypeArguments).expression);
        const name = base.kind === k.Identifier ? (base as Ast.Identifier).text : base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : undefined;
        if (name !== 'Component' && name !== 'PureComponent') continue;
        const declaration = this.declarationOf(base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name : base);
        if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return true;
      }
      // Under another name, or through a class of the project or a library (`class Base<P> extends Component<P> {}`).
      const base = clause.types[0];
      if (base && ['setState', 'forceUpdate', 'props'].every((name) => this.facts.propertySymbol(this.typeAt(base), name))) return true;
    }
    return false;
  }

  /** The methods of a class component that React or Preact calls with its props or its state, where the class writes them. */
  private calledByReact(owner: Ast.ClassLikeDeclaration): FnNode[] {
    const k = this.kind;
    return owner.members.flatMap((member): FnNode[] => {
      const named = (member as Ast.MethodDeclaration | Ast.PropertyDeclaration).name as Ast.PropertyName | undefined;
      const name = named && this.nameOfProperty(named);
      if (!name || !CLASS_METHODS.has(name)) return [];
      if (member.kind === k.MethodDeclaration) return [member as Ast.MethodDeclaration];
      const written = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
      const fn = written && this.skipOuter(written);
      return fn && this.isFunctionLiteral(fn) ? [fn as FnNode] : [];
    });
  }

  /**
   * TACTIQL1001 for a method of a class component that reads schema data React or Preact hands it (the props of
   * `componentDidUpdate(prev)`, of Preact's `render(props)`): no place in the project calls it, so its reads are in no
   * query. Said once for a class, with its reads of `this.props` (`groupKept`).
   */
  protected checkClassMethods(): void {
    const k = this.kind;
    for (const [fragment, fn] of this.fragmentFns) {
      const member = fn.parent?.kind === k.PropertyDeclaration ? fn.parent : fn;
      const owner = member.parent;
      if (owner?.kind !== k.ClassDeclaration && owner?.kind !== k.ClassExpression || (!fragment.set.fields.size && !fragment.set.spreads.size && !fragment.set.inline.size)) continue;
      if (!this.calledByReact(owner as Ast.ClassLikeDeclaration).includes(fn) || !this.isClassComponent(owner as Ast.ClassLikeDeclaration)) continue;
      const slot = this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
      const read = this.readsOf(fragment).sort((a, b) => a.start - b.start || b.end - a.end)[0];
      const at = (read && this.nodeAt(read.start, read.end)) ?? fn.parameters[slot?.index ?? 0]?.name;
      if (!at) continue;
      this.classReads.add(keyOf(at));
      this.report('error', codes.untraceable, at, `Cannot tell where "${this.text(at)}" comes from: React calls "${this.functionName(fn) ?? 'this method'}".`, { recipe: 'function-component' });
    }
  }

  private holderOfIdentifier(identifier: Ast.Node, depth: number): KeptHolder | undefined {
    if (depth > 8) return undefined;
    const declaration = this.declarationOf(identifier);
    return declaration && this.holderOfDeclaration(declaration, depth);
  }

  private holderOfDeclaration(declaration: Ast.Node, depth: number): KeptHolder | undefined {
    const k = this.kind;
    if (declaration.kind === k.VariableDeclaration) {
      const store = this.storeDeclaration(declaration);
      if (store) return store;
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
      const initializer = this.skipOuter(variable.initializer);
      if (initializer.kind === k.CallExpression) {
        const holder = this.holderOfHookCall(initializer as Ast.CallExpression);
        if (holder) return holder;
      }
      const root = this.keptRoot(initializer);
      return root && root !== initializer ? this.holderOfIdentifier(root, depth + 1) : undefined;
    }
    if (declaration.kind === k.BindingElement) {
      let pattern: Ast.Node | undefined = declaration.parent;
      while (pattern && pattern.kind !== k.VariableDeclaration && (pattern.kind === k.ArrayBindingPattern || pattern.kind === k.ObjectBindingPattern || pattern.kind === k.BindingElement)) pattern = pattern.parent;
      const initializer = pattern?.kind === k.VariableDeclaration && (pattern as Ast.VariableDeclaration).initializer;
      const call = initializer && this.skipOuter(initializer);
      return call && call.kind === k.CallExpression ? this.holderOfHookCall(call as Ast.CallExpression) : undefined;
    }
    return undefined;
  }

  /**
   * A call of a state hook whose code is out of sight (`useState`, `useReducer`), or of a
   * store (`useStore(selector)`): what it keeps. A hook of the project is followed instead.
   */
  /** The name of a store's hook called (`useStore` of `const useStore = create(...)`), else undefined. */
  protected storeHookName(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(callee);
    if (node.kind !== k.Identifier || !/^use[A-Z0-9]/.test((node as Ast.Identifier).text)) return undefined;
    const target = this.declarationOf(node);
    return target?.kind === k.VariableDeclaration && this.storeDeclaration(target) ? (node as Ast.Identifier).text : undefined;
  }

  private holderOfHookCall(call: Ast.CallExpression): KeptHolder | undefined {
    const k = this.kind;
    const hook = this.stateHook(call.expression);
    // Context is followed (`useContext(Session)`, `use(Session)`).
    if (!hook || hook === 'useContext' || hook === 'use') return undefined;
    const callee = this.skipOuter(call.expression);
    const target = callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
    if (target?.kind === k.VariableDeclaration) {
      const store = this.storeDeclaration(target);
      if (store) return store;
    }
    // The hook itself, through aliases and namespaces (`const state = R.useState`): one of the project with code is followed.
    const declared = this.calleeTarget(call.expression)?.symbol?.declarations.find((declaration) => !isExternalPath(declaration.path))?.resolve();
    if (declared && !(this.isFnNode(declared) && !declared.body)) return undefined;
    let declaration: Ast.Node | undefined = call.parent;
    while (declaration && this.isWrapper(declaration)) declaration = declaration.parent;
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    const elements = name.kind === k.ArrayBindingPattern ? (name as Ast.ArrayBindingPattern).elements : undefined;
    const first = elements?.[0]?.kind === k.BindingElement ? (elements[0] as Ast.BindingElement).name : name.kind === k.Identifier ? name : undefined;
    const second = elements?.[1]?.kind === k.BindingElement ? (elements[1] as Ast.BindingElement).name : undefined;
    const setter = second?.kind === k.Identifier ? (second as Ast.Identifier).text : undefined;
    if (!first || first.kind !== k.Identifier) return undefined;
    // (What a ref holds: the type of its `current`.)
    const held = hook === 'useRef' ? this.facts.propertyType(this.typeAt(first), 'current') ?? this.typeAt(first) : this.typeAt(first);
    // State of plain values (a count, an id) is not the subject.
    if (!this.carriedAt(first).length && !this.typeHolds(held)) return undefined;
    return {
      key: `state:${declaration.getStart(this.sourceFile)}`, kind: 'state', name: (first as Ast.Identifier).text, hook, setter, call,
      list: this.isListType(held),
      ...(this.accumulates(call) ? { pages: true } : {}),
    };
  }

  /**
   * A store: a module-level `const useTodos = create(...)(...)`, a hook made by a call rather
   * than declared with code of its own.
   */
  private storeDeclaration(declaration: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const variable = declaration as Ast.VariableDeclaration;
    if (declaration.kind !== k.VariableDeclaration || variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
    const name = (variable.name as Ast.Identifier).text;
    if (!/^use[A-Z0-9]/.test(name) || this.skipOuter(variable.initializer).kind !== k.CallExpression) return undefined;
    const statement = declaration.parent?.parent;
    if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
    return { key: `store:${declaration.getSourceFile().fileName}:${declaration.pos}`, kind: 'store', name, store: declaration };
  }

  /** A module-level function a store of this module is made with (`createTodoSlice(...a)`): that store. */
  private sliceOf(declaration: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const statement = declaration.parent?.parent;
    if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
    for (const other of (statement.parent as Ast.SourceFile).statements) {
      if (other.kind !== k.VariableStatement) continue;
      for (const variable of (other as Ast.VariableStatement).declarationList.declarations) {
        const store = this.storeDeclaration(variable);
        if (!store) continue;
        let uses = false;
        const visit = (inner: Ast.Node): void => {
          if (uses) return;
          if (inner.kind === k.Identifier && same(this.declarationOf(inner), declaration)) uses = true;
          else inner.forEachChild(visit);
        };
        visit(variable.initializer!);
        if (uses) return store;
      }
    }
    return undefined;
  }
}
