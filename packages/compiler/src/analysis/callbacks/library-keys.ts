/**
 * The fields a call of a package names by their keys (`libraryKeys`): `sortBy(todos, 'text')`, `<Column
 * dataKey="text">`, an accessor, a path; and whether the call can read others than those it names.
 */
import type { CallLike, FnNode, Input, SinkContext } from '../analysis-types.ts';
import { DEFAULT_KEY_NAMES } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, isLanguageLibPath } from '../builtins.ts';
import { childColumns } from '../children-columns.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { LibraryRoutes, pathText } from './library-routes.ts';

export abstract class LibraryKeys extends LibraryRoutes {
  /** For `libraryKeys`: whether a function declaration of the project with a body, given by name at a prop or a member of an object argument (`rowComponent={TextRow}`), is followed where it is given (`spreadHandedByName`): the package's type hands each of its reads of the data (its fragment's slots) the data given beside it, or, with no read of the data, its first parameter takes what the package is given. Then what it reads is selected there, and nothing else is needed (in `HandedFunctions`). */
  protected abstract followedByName(node: CallLike, value: Ast.Node, fn: FnNode): boolean;
  /** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on (in `PickedValues`). */
  protected abstract importedLiteral(declaration: Ast.Node): Ast.Node | undefined;

  protected libraryKeysOf(input: Input, context: SinkContext): boolean {
    return this.libraryKeys(input, context);
  }

  /** (`inside`: the data is spread into the object the call is given, `t('title', { ...todo, count })`, whose other members name nothing.) */
  protected libraryKeys(input: Input, context: SinkContext, inside = false): boolean {
    const k = this.kind;
    const node = context.node;
    if (input.nested?.length || input.spread) return false;
    // What this call has said (a renderer of another module, TACTIQL1055): then the fallback below does not say it again.
    const saidBefore = this.diagnostics.length;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration) return false;
    let declared = this.facts.declaredSignature(declaration);
    let parameters = declared.typeParameters ?? [];
    // lodash/fp's curried forms (`fp.sortBy<Todo>('text')(todos)`): the data goes to the function an out-of-sight call
    // returned, typed by an alias or interface over that call's type parameter (`LodashSortBy1x1<T>`). The call that made
    // it names the keys: in the call, or a const of this module it is held in. One made where the data is not (another
    // module, a parameter, a composition of such calls) is refused by name (`curriedRefused`).
    // ramda's and remeda's (`prop('text')(todo)`, `pluck('text')(todos)`): the function is the declared result of the
    // function that made it (`prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`), generic in that one's
    // type parameters or in its own (`<U extends { [P in K]?: unknown }>(obj: U) => U[K]`); followed so where the call
    // that made it names keys itself, and refused where its keys are in functions other calls made (`sortBy(prop('text'))`).
    let curried: Ast.CallExpression | undefined;
    let byAlias = false;
    if (node.kind === k.CallExpression) {
      const source = this.curriedSource((node as Ast.CallExpression).expression, 0);
      const owner = declaration.parent;
      const alias = !!owner && (owner.kind === k.TypeAliasDeclaration || owner.kind === k.InterfaceDeclaration);
      const made = !!owner && (owner.kind === k.FunctionDeclaration || owner.kind === k.MethodSignature || owner.kind === k.MethodDeclaration) &&
        same((owner as Ast.SignatureDeclaration).type, declaration);
      const ownerParameters = alias || made ? (owner as Ast.InterfaceDeclaration).typeParameters ?? [] : [];
      const composed = source?.call ? this.composedKeys(source.call).length > 0 : false;
      const named = !!source?.call && source.call.arguments.some((argument) => {
        const value = this.skipOuter(argument);
        return this.literalKey(value) !== undefined || (value.kind === k.ArrayLiteralExpression &&
          (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
      });
      if (!parameters.length || (made && (named || composed))) {
        // (A step a library made, with no key of its own written: what it reads is in what it was made with.)
        if (source?.call && !composed && !named && this.madeStep(source.call)) return this.curriedRefused(input, node as Ast.CallExpression, source);
        if (source?.call && ownerParameters.length && !composed && (alias || named)) {
          parameters = [...parameters, ...ownerParameters.map((parameter) => this.checker.getTypeAtLocation(parameter).id)];
          curried = source.call;
          byAlias = alias;
        } else if ((source?.call && (!made || composed)) || (source?.from && ownerParameters.length)) {
          return this.curriedRefused(input, node as Ast.CallExpression, source);
        }
      }
    }
    // A class component generic in its props (`class Grid<TData> extends Component<GridProps<TData>>`): the element
    // resolves to the base class's constructor, whose type parameters are the base's (`Component<P, S, SS>`); the
    // class's own construct signature takes the props' (`new <TData>(props: GridProps<TData>)`), and its props are
    // walked as a generic function component's are.
    if (!this.isCallLike(node)) {
      const tag = this.withoutNullish(this.typeAt((node as Ast.JsxOpeningLikeElement).tagName));
      const generic = this.checker.getSignaturesOfType(tag, this.host.backend.sync.SignatureKind.Construct).find((each) => (each.typeParameters ?? []).length > 0);
      if (generic) {
        declared = generic;
        parameters = generic.typeParameters ?? [];
      }
    }
    if (!parameters.length) return this.unroutedHolder(node, input);
    const call = this.isCallLike(node);
    const position = (index: number, name: string | undefined): Sync.Type[] => {
      const type = this.facts.parameterType(declared, index);
      return name === undefined ? [type] : this.genericMember([type], name);
    };
    const at = position(input.index, call ? input.name : input.name ?? undefined);
    let own = parameters.filter((parameter) => at.some((type) => this.typeMentions(type, parameter, 0)));
    // Data in a member of an object written in the call (`get({ row: todo }, 'row.details.summary')`): the library takes the
    // object whole at its type parameter and reaches the data by the member's name, which the paths it is given start with.
    let holder: string[] = [];
    if (!own.length && call && input.name !== undefined && node.kind === k.CallExpression && this.pathsThrough(node as Ast.CallExpression, input.name)) {
      const whole = position(input.index, undefined);
      own = parameters.filter((parameter) => whole.some((type) => this.typeMentions(type, parameter, 0)));
      if (own.length) holder = [input.name];
    }
    // A member of an object the parameter types by an index signature, `Dictionary<T>` of lodash's `map`, where no path
    // starts with its name: what the signature holds, `T`, which the library iterates (`map({ row: todo }, 'author.name')`).
    if (!own.length && call && input.name !== undefined) {
      const values = this.unionMembers(position(input.index, undefined)).flatMap((each) => each.flags & this.host.backend.sync.TypeFlags.Object
        ? this.checker.getIndexInfosOfType(each).map((info) => info.valueType) : []);
      own = parameters.filter((parameter) => values.some((type) => this.typeMentions(type, parameter, 0)));
    }
    if (!own.length) return this.unroutedHolder(node, input);
    let targets = input.held?.targets ?? this.resolve(input.expression).targets;
    let rowsInside: Ast.Node | undefined;
    const given = input.held?.type ?? this.typeAt(input.expression);
    let item = this.withoutNullish(given);
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    // (An object of the data by keys, `keyBy(todos, 'id')`, given where the library iterates its values, `Dictionary<T>`.)
    const iteratesValues = !this.facts.direct(item).length && at.length > 0 && at.every((type) => this.unionMembers([type]).some((member) =>
      member.flags & this.host.backend.sync.TypeFlags.Object && this.checker.getIndexInfosOfType(member).some((info) => own.some((parameter) => this.typeMentions(info.valueType, parameter, 0)))));
    if (iteratesValues) {
      const values = item.flags & this.host.backend.sync.TypeFlags.Object ? this.checker.getIndexInfosOfType(item).map((info) => this.withoutNullish(info.valueType)) : [];
      if (values.length && this.facts.direct(values[0]!).length) item = values[0]!;
    }
    let typenames = this.facts.direct(item);
    // Where the data sits inside objects the code made around it (`[{ row: todo }]`, `todos.map((todo) => ({ row: todo }))`):
    // the members on the way, which a path the library is given starts with (see `toData` below).
    let inner: readonly (readonly string[])[] = [[]];
    // The rows inside objects the code made around them (react-select's groups, `options={[{ label: 'Todos', options: todos }]}`,
    // typed `readonly (Option | GroupBase<Option>)[]`): the library reaches them there, and reads them as it reads rows given whole.
    // (And rows a call made of them, `todos.map((todo) => ({ row: todo }))`: what its members hold is found the same way.)
    // (Or any value whose members the compiler knows, a member of a const that holds the rows, `state.data.list`.)
    if (!input.held && !targets.length && !typenames.length && (this.madeAround(this.writtenValue(input.expression), 0) ||
      this.skipOuter(this.writtenValue(input.expression)).kind === k.CallExpression || this.knownMembers(input.expression))) {
      const made = this.resolve(input.expression);
      const inside = made.members || made.lazy ? this.heldWithin(made, this.heldTypenames(given), input.expression, 0) : [];
      if (inside.length) {
        targets = inside;
        typenames = [...new Set(inside.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
        // (And the ways its type gives, past what the value does not say member by member: a spread, what a function returns.)
        inner = this.uniqueRoutes([...this.heldRoutes(made, typenames, input.expression), ...this.typeRoutes(given, typenames)]);
        // Named by the list of rows written in them (`todos`), whose items a fix maps.
        const visit = (at: Ast.Node): Ast.Node | undefined => {
          const named = at.parent?.kind === k.PropertyAssignment && same((at.parent as Ast.PropertyAssignment).name, at);
          if (!named && !same(at, input.expression) && [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(at.kind) && this.facts.isList(this.withoutNullish(this.typeAt(at))) &&
            this.carriedAt(at).some((typename) => typenames.includes(typename))) return at;
          return at.forEachChild(visit);
        };
        rowsInside = visit(input.expression);
      }
    }
    // A box a call made of the data (`Object.groupBy(todos, (todo) => todo.id)`, typed `Partial<Record<string, Todo[]>>`): the
    // data it holds under any key, reached by a path past that key (`'a.0.text'`).
    let boxed = false;
    if (!input.held && targets.length && !typenames.length) {
      const held = this.heldTypenames(given);
      const inBox = this.compatible(targets, held);
      const ways = inBox.length ? this.typeRoutes(given, held) : [];
      if (ways.length) {
        targets = [...inBox];
        typenames = held.filter((typename) => inBox.some((target) => this.schema.possibleTypes(target.set.type).includes(typename)));
        inner = this.uniqueRoutes(ways);
        boxed = true;
      }
    }
    // The rows as the messages name them: a spread's member by its way (`props.rows`).
    const rowsText = input.held?.text ?? this.shortText(rowsInside ?? input.expression);
    // Before `.map(...)` in a fix: in parentheses unless a member can follow it as written (`(todos as Todo[]).map`).
    const rowsOperand = input.held || this.isPlainOperand(rowsInside ?? input.expression) ? rowsText : `(${rowsText})`;
    // A path the call names, as a path of the data: past the members of what holds it (`row.details.summary` of `{ row: todo }`
    // is `details.summary`), its indexes left out (`0.details.summary` of `[todo]`, `comments.0.body`), since no field of
    // a schema is named by digits. Undefined for a path that does not reach the data (another member of the holder).
    // (Rows inside objects the code made for a package that reaches them itself, react-select's groups, chart.js's datasets:
    // a key beside them names a field of the rows, so a path from the data itself is one too.)
    // (Where the library iterates the values of what it is given, `map({ ui, data: { list } }, 'list.0.text')`: a path starts
    // past the first member on each way, at a value.)
    const routes = holder.length ? inner.map((route) => [...holder, ...route])
      : this.uniqueRoutes([[], ...inner.filter((route) => route.length > 0), ...(iteratesValues ? inner.filter((route) => route.length > 1).map((route) => route.slice(1)) : [])]);
    const routed = routes.some((route) => route.length > 0);
    const index = (segment: string) => /^\d+$/.test(segment);
    const fielded = (data: string) => typenames.some((typename) => !!this.schema.field(typename, data.split('.')[0]!));
    const toData = (text: string): string | undefined => {
      const segments = text.split('.');
      let first: string | undefined;
      for (const route of routes) {
        let reached = 0;
        let off = false;
        const rest: string[] = [];
        for (const segment of segments) {
          if (reached < route.length) {
            // (`*`: a key of an index signature, any name; see `typeRoutes`.)
            if (segment === route[reached] || route[reached] === '*') reached++;
            else if (!index(segment)) {
              off = true;
              break;
            }
          } else if (!index(segment)) rest.push(segment);
        }
        if (off || reached < route.length || !rest.length) continue;
        if (fielded(rest.join('.'))) return rest.join('.');
        first ??= rest.join('.');
      }
      return first;
    };
    // Whether a path ends where the data is, past a holder's members (`row` of `{ row: todo }`), no field after.
    const reachesData = (text: string): boolean => {
      const segments = text.split('.').filter((segment) => !index(segment));
      return routes.some((route) => route.length > 0 && segments.length === route.length &&
        route.every((step, at) => step === '*' || step === segments[at]));
    };
    const startsField = (text: string) => {
      const data = toData(text);
      return data !== undefined && fielded(data);
    };
    // (A path through a member of a holder, `row` of `{ row: todo }`, that ends before the data or leaves it.)
    const throughHolder = (text: string) => routes.some((route) => route.length > 0 && (route[0] === '*' || text.split('.').find((segment) => !index(segment)) === route[0]));
    // Columns the code makes (literals, a column helper's calls, `useMemo` of them) handed beside the data: they hold no
    // data, and what they name or read of it is the data's, found by the walk of the data's input in the same call.
    if (!input.held && !targets.length && this.madeColumns(input.expression, 0) && this.callHasData(node, input)) return true;
    if (!typenames.length) return this.unroutedHolder(node, input);
    // Schema data the compiler cannot trace (a parameter of a function nothing gives a query's data, `helper.accessor((row) =>
    // get(row, 'author.name'))`): walked all the same, and where the call names fields of it, said where it is lost
    // (below). Was: left to the place it is handed to, which a type parameter makes loose, so nothing was said (QA20a).
    let untracedRows = false;
    let untracedWhy: string | undefined;
    if (!targets.length) {
      const value = this.resolve(input.expression);
      if (input.held || value.feed || (!value.why && this.madeHere(input.expression))) return false;
      untracedRows = true;
      untracedWhy = value.why;
    }
    // A curried function's own parameter may also take an object (`List<T> | object` of lodash/fp): only a list is its `T`'s.
    if (curried && byAlias && !this.facts.isList(this.withoutNullish(given))) return false;
    // The fields the constraint of the data's type parameter names (`doneOnly<T extends { done: boolean }>(rows: T[])`):
    // what the same position typed by the constraint itself selects, `T` inside its own constraint read as it again.
    if (call && !input.name) this.constraintFields(at, own, targets, input.expression, context);
    // The type parameters a string names a field of the data through: `T`'s own, and those a type alias takes with one
    // of them (`GetFieldType<TObject, TPath>` in what `_.get` returns ties `TPath` to `TObject`).
    const tied = new Set<number>(own);
    const aliased: Sync.Type[][] = [];
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 4) return;
      const args = type.getAliasTypeArguments();
      if (args.length) aliased.push([...args]);
      for (const arg of args) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      }
      // `string extends TPath ? any : GetFieldType<TObject, TPath>` (what `_.get` returns): both branches.
      if (type.isConditionalType()) for (const branch of [type.getTrueType(), type.getFalseType()]) collect(branch, depth + 1);
    };
    collect(this.checker.getReturnTypeOfSignature(declared), 0);
    for (let index = 0; index < declared.parameters.length; index++) collect(this.facts.parameterType(declared, index), 0);
    // And those constrained to an item of one (`U extends C[keyof C]` of ramda's `pluck<K extends keyof U, U, C>(prop: K,
    // collection: C)`), or to one itself: a key of `U` is a key of the data's items.
    const declaredParameters = new Map<number, Sync.TypeParameter>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (declaredParameters.has(type.id)) return;
        if (parameters.includes(type.id)) declaredParameters.set(type.id, type);
        gather(type.getConstraint(), depth + 1);
      } else if (type.isIndexType()) gather(type.getTarget(), depth + 1);
      else if (type.isIndexedAccessType()) {
        gather(type.getObjectType(), depth + 1);
        gather(type.getIndexType(), depth + 1);
      } else if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
      }
    };
    for (let index = 0; index < declared.parameters.length; index++) gather(this.facts.parameterType(declared, index), 0);
    for (let round = 0; round < 3; round++) {
      for (const args of aliased) {
        if (!args.some((arg) => tied.has(arg.id))) continue;
        for (const arg of args) if (parameters.includes(arg.id)) tied.add(arg.id);
      }
      for (const [id, parameter] of declaredParameters) {
        const constraint = parameter.getConstraint();
        if (!constraint || tied.has(id)) continue;
        if (tied.has(constraint.id) || (constraint.isIndexedAccessType() && tied.has(constraint.getObjectType().id))) tied.add(id);
      }
    }
    // Each field path a key names, with the argument of the call that names it: the read is recorded there, so `why` and
    // `print --fields` give the key as the reason (the data itself may start where its own root read does).
    const names = new Map<string, Ast.Node>();
    let namingArgument: Ast.Node | undefined;
    const addName = (name: string) => { if (!names.has(name)) names.set(name, namingArgument ?? input.expression); };
    /** The string written in the code that names a path, where one does: a name that is no field is said there. */
    const writtenAt = new Map<string, Ast.Node>();
    /** Paths written as one string at a position known to take a key, not a value (see `walk`): a name in it that is no field and is near one is TACTIQL1019. */
    const certainKeys = new Set<string>();
    /** Strings at a name position known to take a key whose first name is no field: TACTIQL1019 where a field is near. */
    const unfielded = new Map<string, Ast.Node>();
    // The names written in a map of names to keys beside the rows (see `recordKeys`), and where the first one is.
    const recordNamed: string[] = [];
    let recordAt: Ast.Node | undefined;
    let insideRecords = false;
    /** Strings at key positions not known here: the value, and the members of it they are (`accessorKey` of `columns`). */
    const unknown: { value: Ast.Node; where: readonly string[] }[] = [];
    // Functions the library calls with the data, in a value the walk cannot open (see `typed`): what they read is not seen.
    const opaque: { value: Ast.Node; where: readonly string[] }[] = [];
    // What `typed` walked in this call: a library's types share their members' types (antd's ColumnType<T> holds ReactNode,
    // CSSProperties and itself in `children`), and walking each again on every path asked the checker millions of times.
    const typedSeen = new Set<string>();
    // A string at a member typed `string` (MUI's `field`, react-data-grid's `key`) that names a field of the data: selected
    // where it is written, at worst fetched and not read (`headerName: 'title'`). The members that named one, and values
    // there that are no literal (TACTIQL1013 where the same member names a field elsewhere, below).
    const plainNamed = new Set<string>();
    const plainOther: { name: string; value: Ast.Node; types: readonly Sync.Type[]; containers: readonly Sync.Type[] }[] = [];
    // A list of such strings (minisearch's `fields: string[]` of `Options<T>`): each string as one at that member, the member
    // naming fields where one of its strings names one. The member a list is walked for (`plainList`), and what is said at
    // the end: a string of such a member not known here or naming no field, and a list the walk does not see.
    let plainList: string | undefined;
    // (`single`: a member typed plain `string` in a value the walk cannot open, said after the functions it may hold.)
    // (`declared`: the member's declared type, named in the message only when one is said.)
    const listOther: { name: string; declared: Sync.Type | undefined; value: Ast.Node; why: 'unknown' | 'no-field'; whole: boolean; single?: boolean; seen?: boolean;
      containers?: readonly Sync.Type[] }[] = [];
    // The `id` of a state of the library's own type, no part of it in terms of the rows (TanStack Table's `state: { sorting }`,
    // `{ id: string; desc: boolean }[]`): it names one of the columns, whose own reads are followed where they are given.
    const columnIds: typeof listOther = [];
    // A function the walk followed (a column's `render` written in place): what it reads is selected where it is read.
    let followedFunction = false;
    // Whether the call has a place that names a field of the data (a key of `T`, a member typed as a field name): only then
    // is writing the field there a fix (see the end).
    let keyPlace = false;
    // What an element is given beside the data that may name its fields (props typed by `T`, its children), and whether each
    // is written empty (`columns={[]}`): see the end.
    const beside: { value: Ast.Node; empty: boolean }[] = [];
    // (By the size of `tied` too: a curried form adds the parameters of the call that made it, below.)
    const mentions = new Map<string, boolean>();
    const mentionsTied = (type: Sync.Type): boolean => {
      const key = `${type.id}:${tied.size}`;
      let found = mentions.get(key);
      if (found === undefined) {
        const mentioned = (each: Sync.Type) => [...tied].some((parameter) => this.typeMentions(each, parameter, 0));
        // (Also a function typed in place, `on?: (record: T) => void`, which `typeMentions` does not open.)
        found = mentioned(type) || this.unionMembers([type]).some((member) => !!(member.flags & this.host.backend.sync.TypeFlags.Object) && this.facts.callSignaturesOf(member).some((signature) =>
          signature.parameters.some((_, index) => mentioned(this.facts.parameterType(signature, index))) || mentioned(this.checker.getReturnTypeOfSignature(signature))));
        mentions.set(key, found);
      }
      return found;
    };
    const visited = new Set<string>();
    // A position that names a property of the data by the declaration's shape: typed as a property name
    // (`string | number | symbol`, lodash's `PropertyName`, a list of them, `...props: Many<PropertyPath>[]` of `pick` on data
    // that may be null), a type parameter constrained to one (`path: K` with `K extends PropertyName` of `has`), or a plain
    // `string` where another overload of the same function takes a key or an iteratee of the data there (`iteratee?: string`
    // of `map`). Not any string: `setItem<T>(key: string, value: T)` names no field. Handed to the call itself, or an
    // element of a list handed there.
    const { TypeFlags } = this.host.backend.sync;
    const propertyName = (types: readonly Sync.Type[], depth = 0): boolean => {
      if (depth > 4) return false;
      const members = this.unionMembers(types);
      if (members.some((member) => member.flags & TypeFlags.String) && members.some((member) => member.flags & TypeFlags.Number) &&
        members.some((member) => member.flags & TypeFlags.ESSymbol)) return true;
      return members.some((member) => member.isTypeParameter() && !!member.getConstraint() && propertyName([member.getConstraint()!], depth + 1));
    };
    let currentCall: CallLike = node;
    const siblingKeys = (index: number): boolean => {
      const callee = this.isCallLike(currentCall) ? this.withoutNullish(this.typeAt((currentCall as Ast.CallExpression).expression)) : undefined;
      return (callee ? this.facts.callSignaturesOf(callee) : []).some((sibling) => {
        const own = new Set<number>(sibling.typeParameters ?? []);
        return own.size > 0 && index < sibling.parameters.length && this.keyPosition(this.facts.parameterType(sibling, index), own, 0);
      });
    };
    // `iteratee?: ((value: T) => number) | string` of `sumBy`: a string beside a function the data is handed to.
    const besideIteratee = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types);
      return members.some((member) => member.flags & TypeFlags.String) && members.some((member) => this.facts.callSignaturesOf(member).some((signature) =>
        signature.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, at), parameter, 0)))));
    };
    const namePosition = (types: readonly Sync.Type[], index?: number): boolean => propertyName(types) || besideIteratee(types) ||
      (index !== undefined && this.unionMembers(types).some((member) => member.flags & TypeFlags.String) && siblingKeys(index));
    const namedElements = new Set<string>();
    let argumentIndex: number | undefined;
    /** The name in this module of another module's list the walk is in (`columnDefs={importedColumns}`). */
    let entered: Ast.Node | undefined;
    // A library's type made of the interfaces of its features (`Row_Core<TFeatures, TData> & Row_RowSorting<...>`, TanStack
    // Table 9): what each holds.
    const heldIn = (type: Sync.Type): readonly string[] => type.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...new Set((type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.heldTypenames(member)))]
      : this.heldTypenames(type);
    /** Whether the library may call `fn`, given where it declares `declaredTypes`, with the items: by `fn`'s parameters, or the library's. */
    const takesItems = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean =>
      fn.parameters.some((parameter) => heldIn(this.withoutNullish(this.typeAt(parameter.name))).some((typename) => typenames.includes(typename))) ||
      declaredTypes.some((declaredType) => this.facts.callSignaturesOf(this.withoutNullish(declaredType)).some((signature) =>
        signature.parameters.some((_, index) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, index), parameter, 0)))));
    /** As `takesItems`, or given where the library types it any. */
    const callsRows = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean => fn.parameters.length > 0 && (takesItems(fn, declaredTypes) ||
      (declaredTypes.length > 0 && declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))));
    // What React renders where the library also takes a function (`footer?: ReactNode | ((options: Options<TValue>) =>
    // ReactNode)` of PrimeReact's DataTable): each other member of the union is one the functions return.
    const renderedSlot = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types).filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      const functions = members.filter((member) => this.facts.callSignaturesOf(member).length > 0);
      if (!functions.length || functions.length === members.length || !members.some((member) => member.flags & TypeFlags.StringLike)) return false;
      const returned = new Set(functions.flatMap((member) => this.facts.callSignaturesOf(member)
        .flatMap((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).map((each) => each.id))));
      return members.every((member) => functions.includes(member) || returned.has(member.id));
    };
    /**
     * A map of names to keys written beside the rows, typed by the package as strings under any name (chart.js's dataset
     * `parsing: { xAxisKey: 'text', yAxisKey: 'done' }`, `{ [key: string]: string }`): the package reads each item by its
     * values. It is a place for keys only where each value written out names a field or is near one: a record of other
     * strings (class names, labels) is not, and its values select nothing and say nothing. Where it is, each value is a key
     * there, as any other: a field path selected, a near miss TACTIQL1019, one known only when the program runs TACTIQL1013.
     */
    const recordKeys = (initializer: Ast.Node, declaredType: readonly Sync.Type[], path: readonly string[], depth: number): boolean => {
      const record = this.skipOuter(initializer);
      if (record.kind !== k.ObjectLiteralExpression || !declaredType.length || !this.keyRecord(declaredType)) return false;
      const values = (record as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.PropertyAssignment ? [this.skipOuter((property as Ast.PropertyAssignment).initializer)] : []);
      const texts = values.flatMap((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? [(value as Ast.StringLiteral).text] : []);
      const fieldOrNear = (text: string) => typenames.some((typename) => !!this.schema.field(typename, text.split('.')[0]!)) ||
        !!this.misspeltNear(typenames, [text.split('.')[0]!], 0, item);
      if (!texts.length || !texts.every(fieldOrNear)) return false;
      recordNamed.push(...texts.map((text) => text.split('.')[0]!));
      recordAt ??= record;
      keyPlace = true;
      for (const value of values) walk(value, [], true, false, path, depth + 1);
      return true;
    };
    const walk = (expression: Ast.Node, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): void => {
      const value = this.skipOuter(expression);
      // Deeper than the walk takes values apart (a helper's columns in a group's columns in a helper's): what its type says
      // it holds at each key position, as for any value not written out here, never nothing.
      if (depth > 8) {
        // (A function written there is followed as at any depth: what it reads walks no further.)
        if (this.isFunctionLiteral(value)) {
          if (!this.handlerType(type)) followedFunction = true;
          untied(value as FnNode, type);
        } else typed(this.typeAt(value), type, keyed, path, value, [], 0);
        return;
      }
      const named = !path.length && (depth === 0 ? namePosition(type, argumentIndex) : namedElements.has(keyOf(value)) && namePosition(type));
      if (same(value, this.skipOuter(input.expression))) {
        // Rows inside objects the code made around them (`data={{ datasets: [{ data: todos, parsing: {...} }] }}`): the
        // maps of names to keys in the object that holds them, beside them.
        const holder = rowsInside?.parent;
        if (holder && !insideRecords && (holder.kind === k.PropertyAssignment || holder.kind === k.ShorthandPropertyAssignment) &&
          holder.parent?.kind === k.ObjectLiteralExpression) {
          insideRecords = true;
          for (const property of (holder.parent as Ast.ObjectLiteralExpression).properties) {
            if (property === holder || property.kind !== k.PropertyAssignment) continue;
            const initializer = (property as Ast.PropertyAssignment).initializer;
            const contextual = this.checker.getContextualType(initializer as Ast.Expression);
            if (contextual) recordKeys(initializer, [contextual], [], depth);
          }
        }
        return;
      }
      // A map of names to keys given beside the rows as a prop or an argument of its own.
      if (depth === 0 && recordKeys(value, type, path, depth)) return;
      // A string or an element written there, in place or in a const, is what it shows: no key, no function it calls. (A
      // value that may hold a function is walked as any other.) But where the library also takes a function of the item
      // there, in what a call is given beside the data (match-sorter's `{ key: 'author.email' }`, typed `string |
      // ((item: T) => string)` as a label beside a function is), a string that is a path of the data is read as that path,
      // at worst fetched and not read, never dropped. (Not every string: `id: 'author'` of a column names the column.)
      if (depth > 0 && call && (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) && renderedSlot(type) && besideIteratee(type)) {
        const text = [...path, pathText((value as Ast.StringLiteral).text)].join('.');
        if (startsField(text)) addName(text);
        return;
      }
      // (And one known only when the program runs, where the library also takes a function of the item there: TACTIQL1013,
      // as at a name position; a union of string literals names each that is a path of the data.)
      if (depth > 0 && call && [k.TemplateExpression, k.Identifier, k.BinaryExpression, k.PropertyAccessExpression, k.ElementAccessExpression,
        k.CallExpression].includes(value.kind) && renderedSlot(type) && besideIteratee(type)) {
        const members = this.unionMembers([this.typeAt(value)]);
        if (members.length && members.every((member) => member.flags & TypeFlags.StringLike)) {
          if (members.every((member) => member.isStringLiteralType())) {
            for (const member of members) if (startsField([...path, (member as Sync.StringLiteralType).value].join('.'))) addName([...path, (member as Sync.StringLiteralType).value].join('.'));
          } else unknown.push({ value, where: [] });
          return;
        }
      }
      if ((value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.TemplateExpression ||
        value.kind === k.JsxElement || value.kind === k.JsxSelfClosingElement || value.kind === k.JsxFragment) && renderedSlot(type)) return;
      if (this.isFunctionLiteral(value)) {
        // Handed to the call itself, it is a callback, which `callbackAt` gives what is passed beside it (followed there).
        // What it reads is how the library reads the data only where it returns a value (a label, a cell); a handler
        // (`onSubmit: (values) => void`) is given the data, which the library reads as well (see `handlerType`).
        if (!this.handlerType(type)) followedFunction = true;
        if (depth > 0) untied(value as FnNode, type);
        return;
      }
      const key = keyed || type.some((each) => this.keyPosition(each, tied, 0));
      if (key) keyPlace = true;
      if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) {
        // (lodash's brackets, `list[0].text`, are the path's segments: `list.0.text`.)
        const text = pathText((value as Ast.StringLiteral).text);
        // Known to be a key, not a value that may be data (the value of lodash's `[key, value]` pair): the string itself
        // at the position, not an item of a list there. One that names no field is said where a field is near (TACTIQL1019).
        const sure = (key || named) && !this.inList(value);
        // (Any string, from which the library computes the data's own type (`<K extends string>(key: K, values: Vars<K>)`, a
        // message's key): one that is no field, nor near one, is no key of the data.)
        if (type.length && this.unionMembers(type).every((member) => member.isTypeParameter() && own.includes(member.id) && !!((member.getConstraint()?.flags ?? 0) & TypeFlags.String)) &&
          !startsField(text) && !this.misspeltNear(typenames, text.split('.'), 0, item)) return;
        if (key) {
          addName([...path, text].join('.'));
          if (!writtenAt.has([...path, text].join('.'))) writtenAt.set([...path, text].join('.'), value);
          if (sure) certainKeys.add([...path, text].join('.'));
        }
        // At a name position (lodash's `map(todos, 'author.name')` resolves to `iteratee?: string`, a dotted path being no
        // `keyof T`): a field path of the data, read by name, where it starts with a field. At worst fetched and not read.
        else if (named && startsField(text)) {
          addName(text);
          if (sure) {
            certainKeys.add(text);
            if (!writtenAt.has(text)) writtenAt.set(text, value);
          }
        } else if (sure && !unfielded.has(text)) unfielded.set(text, value);
        return;
      }
      if (value.kind === k.ArrayLiteralExpression && plainList !== undefined) {
        const name = plainList;
        plainList = undefined;
        const declared = listOther.find((each) => each.name === name)?.declared;
        const other: Ast.Node[] = [];
        let found = false;
        for (const each of (value as Ast.ArrayLiteralExpression).elements) {
          // (`[...more]`: what it holds is not seen here.)
          if (each.kind === k.SpreadElement) {
            listOther.push({ name, declared, value: each, why: 'unknown', whole: true });
            continue;
          }
          const inner = this.skipOuter(each);
          const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
          if (text !== undefined && typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) {
            found = true;
            const named = [...path, text].join('.');
            if (!names.has(named)) names.set(named, inner);
          } else other.push(inner);
        }
        if (found) plainNamed.add(name);
        for (const inner of other) {
          const literal = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral;
          listOther.push({ name, declared, value: inner, why: literal ? 'no-field' : 'unknown', whole: false });
        }
        return;
      }
      if (value.kind === k.ArrayLiteralExpression) {
        const elements = (value as Ast.ArrayLiteralExpression).elements;
        const element = this.genericElement(type);
        // A list at a name position (`pick(todo, ['done'])`, typed `Many<PropertyPath>`): its elements are names too.
        const namedList = named || (!path.length && depth === 0 && namePosition(element));
        for (const each of elements) {
          const inner = this.skipOuter(each.kind === k.SpreadElement ? (each as Ast.SpreadElement).expression : each);
          if (namedList) namedElements.add(keyOf(inner));
          walk(inner, namedList && !element.length ? type : element, key, false, path, depth + 1);
        }
        // A list of strings at a key or name position may be a path (`_.get(todo, ['author', 'name'])`): that too.
        const texts = elements.map((each) => this.literalKey(each));
        if ((key || namedList) && texts.length > 1 && texts.every((text) => text !== undefined) &&
          (key || startsField(texts.join('.')))) addName([...path, ...texts].join('.'));
        return;
      }
      if (value.kind === k.ObjectLiteralExpression) {
        for (const property of (value as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            walk((property as Ast.SpreadAssignment).expression, type, keyed, mapped, path, depth + 1);
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const initializer = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          if (name === undefined || !initializer) continue;
          const declaredType = mapped ? [] : this.genericMember(type, name);
          // (Beside the rows in the object that holds them, `plot({ data: todos, parsing: {...} })`: see `recordKeys`.)
          if ((value as Ast.ObjectLiteralExpression).properties.some((other) => other.kind === k.PropertyAssignment &&
            same(this.skipOuter((other as Ast.PropertyAssignment).initializer), this.skipOuter(input.expression))) &&
            recordKeys(initializer, declaredType, path, depth)) continue;
          // A key of an object whose type maps over `T` (lodash's `PartialShallow<T>`, `{ done: true }`): a field, and
          // the keys of an object written as its value are fields under it.
          if (mapped || (!declaredType.length && type.some((each) => this.keyPosition(each, tied, 0)))) {
            addName([...path, name].join('.'));
            if (this.skipOuter(initializer).kind === k.ObjectLiteralExpression) walk(initializer, [], false, true, [...path, name], depth + 1);
            // A function there (`filterFn: (row) => row.original.done` where the definition's type is made of mapped feature
            // types, TanStack Table 9) is called with the rows all the same: followed as any other.
            else if (this.isFunctionLiteral(this.skipOuter(initializer))) walk(initializer, [], false, false, path, depth + 1);
            continue;
          }
          // (A member that is a list of them alone, `fields: string[]`, is the walk's below, see `plainList`; this one takes a
          // name, or a name or a path of them as a list, a Fuse key's `name: string | string[]`.)
          const keyMember = declaredType.length > 0 && declaredType.every((each) => this.plainKeyType(each) || this.keyOrKeyList(each)) &&
            !declaredType.some((each) => this.keyPosition(each, tied, 0));
          if (keyMember) keyPlace = true;
          if (keyMember && !declaredType.every((each) => this.plainKeyList(each))) {
            const inner = this.skipOuter(initializer);
            const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
            // A list of strings where the member takes one (papaparse's `fields: ['text']`, a Fuse key's `name: ['author',
            // 'name']`): each that names a field, and the path they make where each step is one. At worst fetched and not read.
            const texts = text === undefined && inner.kind === k.ArrayLiteralExpression && declaredType.some((each) => this.keyOrKeyList(each))
              ? (inner as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element)) : undefined;
            if (text !== undefined && startsField(text)) {
              plainNamed.add(name);
              const named = [...path, text].join('.');
              if (!names.has(named)) names.set(named, inner);
            } else if (texts?.length && texts.every((each) => each !== undefined)) {
              (inner as Ast.ArrayLiteralExpression).elements.forEach((element, index) => {
                const each = texts[index]!;
                if (!typenames.some((typename) => this.schema.field(typename, each.split('.')[0]!))) return;
                plainNamed.add(name);
                const named = [...path, each].join('.');
                if (!names.has(named)) names.set(named, element);
              });
              // (A path through what the code made around the data, `['row', 'author', 'name']` of `{ row: todo }`: from
              // the data on, see `toData`.)
              const data = texts.length > 1 ? toData(texts.join('.')) : undefined;
              if (data !== undefined && this.fieldPath(typenames, data.split('.'))) {
                const named = [...path, ...texts].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
            } else if (text === undefined && !this.isFunctionLiteral(inner)) {
              // Any other value, by the rules of a package element's props (`childColumns`): the fields a union of string
              // literals names, nothing for one that cannot carry a field name, and a string known only when the program
              // runs is `unaccounted` (said at the end).
              const prop = this.childProp(call ? undefined : node as Ast.JsxOpeningLikeElement, '', type, new Set(), name, initializer);
              const sorted = childColumns([{ component: '', props: [prop] }], (path) => typenames.some((typename) => !!this.schema.field(typename, path.split('.')[0]!)));
              for (const { path: field } of sorted.keys) {
                plainNamed.add(name);
                const named = [...path, field].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
              if (sorted.unaccounted.length || sorted.opaque.length) plainOther.push({ name, value: inner, types: declaredType, containers: type });
            }
          }
          if (declaredType.length && declaredType.every((each) => this.plainKeyList(each)) && !declaredType.some((each) => this.keyPosition(each, tied, 0))) {
            const outer = plainList;
            plainList = name;
            listOther.push({ name, declared: declaredType[0], value: initializer, why: 'unknown', whole: true });
            walk(initializer, declaredType, false, false, path, depth + 1);
            // (Seen: the list as written, here or in a const. Not: a parameter, a call's result.)
            if (plainList === undefined) listOther.splice(listOther.findIndex((each) => each.whole && same(each.value, initializer)), 1);
            plainList = outer;
            continue;
          }
          walk(initializer, declaredType, false, false, path, depth + 1);
        }
        return;
      }
      // Either of two values (`columns: wide ? fullColumns : compactColumns`): each walked, as when it is given alone.
      if (value.kind === k.ConditionalExpression) {
        for (const branch of [(value as Ast.ConditionalExpression).whenTrue, (value as Ast.ConditionalExpression).whenFalse]) {
          if (named) namedElements.add(keyOf(this.skipOuter(branch)));
          walk(branch, type, keyed, mapped, path, depth + 1);
        }
        return;
      }
      if (value.kind === k.Identifier) {
        // A const, of this module or another (`import { columns } from './columns'`, see `importedRegistry`): its value as
        // written, where no module changes what it holds (the host's `listWriter`); else what its type says, below.
        const declaration = this.declarationOf(value);
        const variable = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
          ? declaration as Ast.VariableDeclaration : undefined;
        const initializer = !variable ? undefined
          : variable.getSourceFile().fileName === this.file ? (this.host.listWriter(variable) ? undefined : variable.initializer)
          : this.importedRegistry(variable);
        // A function of the project named there (`cell: renderText`, `cellRenderer: DoneCell`), declared or held in a const,
        // whose parameters reach the items through the library's types (`renderText(info: CellContext<Todo>)`), or given
        // where the library types it any. One that takes an item itself is a function handed with the data, which the
        // analysis follows (or refuses) where it is handed.
        const given = declaration?.kind === k.FunctionDeclaration ? declaration as FnNode
          : variable?.initializer && this.isFunctionLiteral(this.skipOuter(variable.initializer)) ? this.skipOuter(variable.initializer) as FnNode : undefined;
        const takesItem = !!given?.body && !isExternalPath(given.getSourceFile().fileName) &&
          given.parameters.some((parameter) => this.facts.direct(this.withoutNullish(this.typeAt(parameter.name))).length > 0);
        // (One that takes an item itself is followed where it is handed, `spreadsByReference`: a function beside the data. So is
        // one given at a prop or member whose every read of the data the package's type hands it, `spreadHandedByName`.)
        if ((takesItem || (depth === 0 && given?.kind === k.FunctionDeclaration && this.followedByName(node, value, given))) && !this.handlerType(type)) {
          followedFunction = true;
        }
        if (depth > 0 && given?.body && !takesItem && !isExternalPath(given.getSourceFile().fileName)) {
          // Of this module: followed as one written in place, and said where it is given.
          if (given.getSourceFile().fileName === this.file) {
            untied(given, type, value);
            return;
          }
          // Of another module: what it reads of the rows is not followed into its module (where nothing calls it with
          // them), so TACTIQL1055 at the name, when the library may call it with them.
          if (callsRows(given, type)) {
            const once = `untied:${keyOf(node)}:${keyOf(value)}`;
            if (!this.reportedKeys.has(once)) {
              this.reportedKeys.add(once);
              const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
              const property = value.parent?.kind === k.PropertyAssignment || value.parent?.kind === k.ShorthandPropertyAssignment
                ? this.nameOfProperty((value.parent as Ast.PropertyAssignment).name) : undefined;
              const text = this.shortText(value);
              this.report('error', codes.callbackUnbound, value,
                `"${text}" is a function of another module, given${property === undefined ? '' : ` as "${property}"`} to "${callee}", ` +
                  `which calls it with the rows of "${rowsText}": what it reads of them is not followed into its ` +
                  `module, so it would not be fetched. Write it in this module${property === undefined ? '' : ` (${property}: (...) => ...)`}, ` +
                  'where what it reads is followed, or hand the library plain rows of the fields it needs.',
                { recipe: 'pass-function-written' });
            }
            return;
          }
        }
        if (initializer && !visited.has(keyOf(initializer))) {
          visited.add(keyOf(initializer));
          // Another module's list: what its functions cannot have followed is said at the name that hands it, here.
          const outer = entered;
          if (initializer.getSourceFile().fileName !== this.file) entered ??= value;
          walk(initializer, type, keyed, mapped, path, depth + 1);
          entered = outer;
          return;
        }
      }
      const memo = value.kind === k.CallExpression ? this.memoValue(value as Ast.CallExpression) : undefined;
      if (memo) {
        walk(memo, type, keyed, mapped, path, depth + 1);
        return;
      }
      if (value.kind === k.CallExpression && this.libraryColumn(value as Ast.CallExpression, (argument) => walk(argument, [], true, false, path, depth + 1),
        (argument, declared, ties) => {
          // The helper's own data type (`TData` of `ColumnHelper<TFeatures, TData>`), where it is the rows' type: a key of it
          // in what the argument holds (`helper.columns([{ accessorKey: 'author.name' }])`) is a key of the rows. Walked by
          // its declared type only where that names it: a definition typed without it (`{ id: string }`) names no key.
          const rows = ties.filter((tie) => this.facts.direct(this.withoutNullish(tie.type)).some((typename) => typenames.includes(typename)));
          for (const tie of rows) tied.add(tie.id);
          walk(argument, rows.length ? declared : [], false, false, path, depth + 1);
        })) return;
      // A string at a name position known only when the program runs (`map(todos, column)`, `column: string`): TACTIQL1013,
      // as at a key position; a union of string literals names each that is a field.
      if (named && !key) {
        const members = this.unionMembers([this.typeAt(value)]);
        if (members.some((member) => member.flags & this.host.backend.sync.TypeFlags.StringLike)) {
          if (members.every((member) => member.isStringLiteralType())) {
            for (const member of members) {
              const text = (member as Sync.StringLiteralType).value;
              if (startsField(text)) addName(text);
            }
          } else unknown.push({ value, where: [] });
          return;
        }
      }
      // Any other value (a call's result, a parameter, a prop): what its type says it holds at each key position.
      typed(this.typeAt(value), type, key, path, value, [], 0);
    };
    /**
     * A function the same call hands the data's items to, directly or inside the library's own types (`accessorFn: (row:
     * TData) => ...`, a column's `cell: (info) => info.row.original.text`, a comparator's `(a, b) => a.original.done`): what
     * it reads of an item is the data's, a path of fields each. A parameter is followed by its type, through the library's
     * members, methods and lists (`info.row.original`, `info.cell.getContext().row`, `info.rows[0].original`), into the
     * consts the function keeps it in and the functions written inside it. Where an item, or a value that holds one, goes
     * anywhere else (handed on, kept whole, read by a computed key, a method of a list of objects), it is not followed
     * from here: TACTIQL1001, with plain rows. Every read of an item either selects a field or is said.
     */
    const untied = (fn: FnNode, declaredTypes: readonly Sync.Type[], written: Ast.Node = fn): void => {
      // A function beside the data, by name too (`cellRenderer: TextCell`): followed or said here, so not the fallback's.
      // (Not a handler: see `handlerType`.)
      if (!this.handlerType(declaredTypes)) followedFunction = true;
      const typeOf = (at: Ast.Node) => this.withoutNullish(this.typeAt(at));
      const isItem = (at: Ast.Node) => this.facts.direct(typeOf(at)).some((typename) => typenames.includes(typename));
      const holdsData = (at: Ast.Node) => heldIn(typeOf(at)).length > 0;
      const takesData = takesItems(fn, declaredTypes);
      // A callback the analysis follows already (given what is passed beside the list that holds it), or says it cannot.
      // Once for each call it is handed to: a const of columns two tables share is read for the rows of each.
      const once = `untied:${keyOf(node)}:${keyOf(fn)}`;
      // Given where the library types it `any` (AG Grid's `cellRenderer`), with parameters whose own types do not carry the
      // items (`(p: any) => p.data.done`): the library may call it with the rows, and nothing says what it reads of them.
      // A function of another module's list (`importedRegistry`) is followed for what it selects; what it reads that is not
      // followed is said once, TACTIQL1055 at the name that hands the list here (a report at the function's own nodes would
      // be placed in this module's text), unless an error stands there already (`registryHandedOut`'s).
      const foreign = written.getSourceFile().fileName !== this.file;
      const sayForeign = (why: string) => {
        const at = entered;
        const key = `foreign:${keyOf(node)}:${at ? keyOf(at) : ''}`;
        if (!at || this.reportedKeys.has(key)) return;
        this.reportedKeys.add(key);
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const property = fn.parent?.kind === k.PropertyAssignment ? this.nameOfProperty((fn.parent as Ast.PropertyAssignment).name) : undefined;
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        this.report('error', codes.callbackUnbound, at,
          `"${this.shortText(at)}" is a list of another module handed to "${holder}" with the rows of "${rowsText}", and ` +
            `its function "${this.shortText(fn)}"${property === undefined ? '' : ` (${property})`} ${why}, so what it reads of them would ` +
            'not be fetched. Write the list in this module, where what its functions read is followed, or hand the library plain rows of the fields it needs.',
          { recipe: 'const-written-list' });
      };
      if (!takesData && foreign && fn.parameters.length && declaredTypes.length &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        sayForeign('is typed any by the library, and its parameters do not say it gets the rows');
        return;
      }
      if (!takesData && !foreign && fn.parameters.length && declaredTypes.length && !this.reportedKeys.has(once) &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        this.reportedKeys.add(once);
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        // Said where it is given (`cellRenderer: PlainCell`), naming the member it is given as.
        const property = written.parent?.kind === k.PropertyAssignment || written.parent?.kind === k.ShorthandPropertyAssignment
          ? this.nameOfProperty((written.parent as Ast.PropertyAssignment).name) : undefined;
        const where = property === undefined ? `where "${holder}" types it any` : `as "${property}", which "${holder}" types any`;
        this.report('error', codes.libraryAny, written,
          `"${this.shortText(written)}" is given ${where}, beside the rows "${rowsText}": the ` +
            'library may call it with them, and its parameters do not say so, so what it reads of them would not be fetched. Type ' +
            `its parameter with the library's type that names ${typenames.join(' or ')}, or hand the library plain rows of the fields it needs.`,
          { recipe: 'map-to-fields' });
        return;
      }
      if (!takesData || this.reportedKeys.has(once)) return;
      this.reportedKeys.add(once);
      const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      const names = (name: Ast.Node, into: Ast.Identifier[]): Ast.Identifier[] => {
        if (name.kind === k.Identifier) into.push(name as Ast.Identifier);
        else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
          for (const element of (name as Ast.ObjectBindingPattern).elements) {
            const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
            if (bound) names(bound, into);
          }
        }
        return into;
      };
      const unfollowed = (at: Ast.Node, item: boolean) => {
        if (foreign) return sayForeign('hands a row on where the compiler does not follow it');
        if (this.reportedKeys.has(keyOf(at))) return;
        this.reportedKeys.add(keyOf(at));
        // Said already where it goes (TACTIQL1007 for a function declared without a body): one diagnostic for the one cause.
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const what = item ? `is an item of "${rowsText}"` : `holds data of the items of "${rowsText}"`;
        this.report('error', codes.untraceable, at,
          `"${this.text(at)}" ${what} that "${callee}" calls "${this.shortText(fn)}" with, handed on ` +
            'here where the compiler does not follow it, so what is read of it would not be fetched. Read its fields in the function ' +
            `(for example ${item ? this.text(at) : 'row'}.${this.keyExample(typenames).slice(1, -1)}), or give the library plain rows made from the query's data ` +
            '(the guide\'s "Tables" section).',
          { recipe: 'plain-rows' });
      };
      const outerOf = (at: Ast.Node) => {
        let outer = at.parent;
        while (outer && (outer.kind === k.NonNullExpression || outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
        return outer;
      };
      const follow = (name: Ast.Identifier, depth: number): void => {
        if (!holdsData(name)) return;
        for (const use of this.usesOf(name)) {
          let at: Ast.Node = use;
          // The fields read from an item on, once the chain reaches one (`info.row.original` is one, `.text` its field).
          let read: string[] | undefined = isItem(use) ? [] : undefined;
          let escaped = !read && this.facts.direct(typeOf(use)).length > 0;
          while (!escaped) {
            const outer = outerOf(at);
            if (!outer) break;
            const receiver = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression || outer.kind === k.CallExpression) &&
              same(this.skipOuter((outer as Ast.PropertyAccessExpression).expression), this.skipOuter(at));
            if (!receiver) break;
            if (read) {
              if (outer.kind !== k.PropertyAccessExpression) break;
              const field = (outer as Ast.PropertyAccessExpression).name.text;
              // A member of a value of the data that is no field of it (`.map` of a list of objects): what it reads of them is not followed.
              const owners = this.facts.direct(typeOf(at));
              if (holdsData(at) && !owners.some((typename) => this.schema.field(typename, field)) && !(field === 'length' && this.facts.isList(typeOf(at)))) break;
              read.push(field);
            }
            at = outer;
            if (!read && isItem(at)) read = [];
            else if (!read && this.facts.direct(typeOf(at)).length) escaped = true;
          }
          if (read?.length) this.selectPath(targets, typenames, read, use, callee);
          if (!holdsData(at)) continue;
          // Kept in a const of the function (`const { row } = info`, `const todo = info.row.original`): its names, the same way.
          const outer = outerOf(at);
          if (!escaped && depth < 4 && outer?.kind === k.VariableDeclaration && same(this.skipOuter((outer as Ast.VariableDeclaration).initializer!), this.skipOuter(at)) &&
            this.isConstName((outer as Ast.VariableDeclaration).name)) {
            for (const each of names((outer as Ast.VariableDeclaration).name, [])) follow(each, depth + 1);
            continue;
          }
          // Spread back into an element of the package that typed it (`<components.Option {...props}>`): see `handedBackToPackage`.
          if (outer?.kind === k.JsxSpreadAttribute && this.handedBackToPackage(at, outer.parent.parent as Ast.JsxOpeningLikeElement)) continue;
          unfollowed(at, !!read && !read.length);
        }
      };
      // The function's parameters, and those of the functions written in it (`info.rows.map((row) => row.original.done)`).
      const visit = (each: Ast.Node): void => {
        if (this.isFunctionLiteral(each) || each.kind === k.FunctionDeclaration) {
          for (const parameter of (each as FnNode).parameters) for (const name of names(parameter.name, [])) follow(name, 0);
        }
        each.forEachChild(visit);
      };
      // A callback the analysis follows already (given what is passed beside the list that holds it): what it reads is
      // selected there, but items it gives back to the library are rows again (`getSubRows: (row) => row.children`), which
      // the columns read as they read the data's.
      if (this.callbackOf(fn)) {
        for (const returned of this.returnsOf(fn)) {
          if (heldIn(typeOf(returned)).some((typename) => typenames.includes(typename))) unfollowed(returned, isItem(returned));
        }
        return;
      }
      visit(fn);
    };
    /**
     * A value the walk cannot open, by its type against the declared one: at a key position, a type of field names
     * (`'text' | 'done'`) names each, and a string (`(string & {}) | keyof Todo`, `string`) is not known here; inside an
     * object or a list, the same at each member the declared type has.
     */
    const typed = (valueType: Sync.Type, declaredTypes: readonly Sync.Type[], keyed: boolean, path: readonly string[], value: Ast.Node,
      where: readonly string[], depth: number): void => {
      if (depth > 6) return;
      const seen = `${valueType.id}:${declaredTypes.map((each) => each.id).join(',')}:${keyed ? 1 : 0}:${path.join('.')}:${keyOf(value)}`;
      if (typedSeen.has(seen)) return;
      typedSeen.add(seen);
      const { TypeFlags } = this.host.backend.sync;
      const members = this.unionMembers([valueType]);
      // A string at a key position; an object or a list there (`ColumnDef<TData>`, an alias applied to `T`) is looked into.
      // Inside an object, only a member typed as a key of `T` (TanStack's `accessorKey: (string & {}) | keyof TData`), not
      // one typed by an alias of it (`aggregationFn: AggregationFnOption<TData>`, whose strings name built-in functions).
      if (members.some((member) => member.flags & TypeFlags.StringLike) && (keyed || declaredTypes.some((each) => this.keyPosition(each, tied, 0, where.length > 0)))) {
        if (members.every((member) => member.isStringLiteralType())) {
          for (const member of members) addName([...path, (member as Sync.StringLiteralType).value].join('.'));
        } else {
          unknown.push({ value, where });
        }
        return;
      }
      // A string inside an object whose type lists paths of the rows' fields among other strings (AG Grid's `field:
      // ColDefField<TData>`, `'text' | 'author.name' | `tags.${number}``): one of them, not known here.
      if (where.length && members.some((member) => member.flags & TypeFlags.StringLike) && !members.every((member) => member.isStringLiteralType()) &&
        members.some((member) => member.isStringLiteralType() && typenames.some((typename) => this.schema.field(typename, (member as Sync.StringLiteralType).value.split('.')[0]!)))) {
        unknown.push({ value, where });
        return;
      }
      for (const member of members) {
        if (this.facts.isList(member)) {
          for (const item of this.listItemTypes(member)) typed(item, this.genericElement(declaredTypes), false, path, value, where, depth + 1);
        } else if (member.flags & (TypeFlags.Object | TypeFlags.Intersection) && !this.facts.callSignaturesOf(member).length && !this.facts.direct(member).length) {
          // An object at a position whose type maps over `T` (`filter(todos, shape)`, `shape: { done: boolean }` where lodash
          // takes `PartialShallow<T>`): its keys are fields, as those of an object written there are.
          const keys = !where.length && !declaredTypes.some((each) => this.facts.callSignaturesOf(this.withoutNullish(each)).length && !(each.flags & TypeFlags.Union)) &&
            declaredTypes.some((each) => this.keyPosition(each, tied, 0));
          const properties = this.checker.getPropertiesOfType(member);
          // What each member is, here and where declared, asked for all of them at once: a library's column type has dozens.
          for (const each of [member, ...this.unionMembers(declaredTypes)]) {
            if (each.flags & (TypeFlags.Object | TypeFlags.Intersection)) this.facts.prefetchCallbacks(each, properties);
          }
          for (const property of properties) {
            if (keys && typenames.some((typename) => this.schema.field(typename, property.name))) {
              addName([...path, property.name].join('.'));
              continue;
            }
            // (A member whose declared type does not mention the data's type parameter, `style: CSSProperties`, can name no key
            // of it and is called with none of it: not walked.)
            const declaredAll = this.genericMember(declaredTypes, property.name);
            // A list of plain strings (`fields: string[]`, see `plainList`): the strings its type holds, where each is one
            // (`as const`), else not known here.
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyList(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property));
              const items = this.facts.isList(held) ? this.unionMembers(this.listItemTypes(held)) : [];
              if (items.length && items.every((item) => item.isStringLiteralType())) {
                const texts = items.map((item) => (item as Sync.StringLiteralType).value);
                const fields = texts.filter((text) => typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!)));
                if (fields.length) plainNamed.add(property.name);
                for (const text of fields) addName([...path, text].join('.'));
                if (fields.length < texts.length) listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'no-field', whole: false });
              } else listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true });
              continue;
            }
            // A plain string (`field: string`, see `plainNamed`): the fields a type of them names (`'text' | 'done'`), each
            // selected; any other string is not known here (`options` a parameter, a prop, what a call returns).
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyType(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.unionMembers([this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property))])
                .filter((each) => each.flags & TypeFlags.StringLike);
              if (held.every((each) => each.isStringLiteralType())) {
                for (const each of held) {
                  const text = (each as Sync.StringLiteralType).value;
                  if (!typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) continue;
                  plainNamed.add(property.name);
                  addName([...path, text].join('.'));
                }
              } else {
                const other = { name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true, single: true, containers: declaredTypes } as const;
                (property.name === 'id' && !declaredTypes.some(mentionsTied) ? columnIds : listOther).push(other);
              }
              continue;
            }
            const declaredMember = declaredAll.filter((each) => mentionsTied(each));
            if (!declaredMember.length) {
              // A member the library types `any` or `unknown` (AG Grid's `cellRenderer?: any`) holding what may be a function: the
              // library may call it with the data, and the walk cannot see the one the value holds (said at the value, below).
              if (declaredAll.some((each) => each.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
                const held = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
                if (this.unionMembers([held]).some((each) => each.flags & TypeFlags.Any || this.facts.callSignaturesOf(each).length > 0)) {
                  opaque.push({ value, where: [...where, property.name] });
                }
              }
              continue;
            }
            const memberType = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
            // A function there that the library calls with the data (antd's `render: (value, record: RecordType) => ReactNode`):
            // the walk cannot see the one the value holds, so what it reads is not followed (said at the value, below).
            if (this.facts.callSignaturesOf(this.withoutNullish(memberType)).length) {
              opaque.push({ value, where: [...where, property.name] });
              continue;
            }
            typed(memberType, declaredMember, false, path, value, [...where, property.name], depth + 1);
          }
        }
      }
    };
    if (call) {
      const args = (node as Ast.CallExpression).arguments ?? [];
      // A list spread where it can be read hands its items at their places (see `callInputs`).
      let shift = 0;
      args.forEach((argument, at) => {
        const spread = argument.kind === k.SpreadElement;
        const items = spread ? this.spreadItems((argument as Ast.SpreadElement).expression) : undefined;
        if (items) {
          items.forEach((item, offset) => {
            argumentIndex = at + shift + offset;
            namingArgument = item;
            walk(item, [this.facts.parameterType(declared, at + shift + offset)], false, false, [], 0);
          });
          shift += items.length - 1;
          return;
        }
        if (spread) shift = 0;
        const index = at + shift;
        if (inside && index === input.index) return;
        argumentIndex = index;
        namingArgument = argument;
        walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(declared, index)], false, false, [], 0);
      });
      argumentIndex = undefined;
      // The call that made a curried function: its arguments in terms of its own type parameters, which the alias the
      // function is typed by passes on (`<T>(iteratees: Many<ValueIteratee<T>>): LodashSortBy1x1<T>`).
      if (curried) {
        const made = this.signatureOf(curried).declaration?.resolve();
        if (made) {
          const madeDeclared = this.facts.declaredSignature(made);
          for (const parameter of madeDeclared.typeParameters ?? []) tied.add(parameter);
          currentCall = curried;
          curried.arguments.forEach((argument, index) => {
            const spread = argument.kind === k.SpreadElement;
            argumentIndex = index;
            namingArgument = argument;
            walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(madeDeclared, index)], false, false, [], 0);
          });
          argumentIndex = undefined;
          currentCall = node;
        }
      }
      // `_(todos).sortBy('text').value()`, `chain(todos).orderBy(['done'])`: a wrapper of the data whose methods are declared on
      // an interface over it (lodash's `Collection<T>`): what each method of the chain names of the interface's `T` is the
      // data's too. Up to a method that gives anything but such a wrapper (`.value()`). (Not the language's own collections:
      // `new Map(pairs).get('t1')` takes a key of the map, which names no field.)
      const wrapper = (at: Ast.Node): boolean => {
        const type = this.withoutNullish(this.typeAt(at));
        const symbol = type.getSymbol();
        return !!(type.flags & TypeFlags.Object) && !this.facts.isList(type) && !this.facts.direct(type).length &&
          !this.facts.callSignaturesOf(type).length && !!symbol?.declarations.length &&
          symbol.declarations.every((handle) => isExternalPath(handle.path) && !isLanguageLibPath(handle.path)) && this.heldTypenames(type).length > 0;
      };
      // Where the walk stops following a wrapper it was on (QA20a): the wrapper, and why. A method it does not follow reads
      // what it names of data no document selects for it, so the data is said below, never left out.
      let outer: Ast.Node = node;
      let stopped: { at: Ast.Node; why: string; method?: Ast.CallExpression } | undefined;
      const methodName = (method: Ast.CallExpression) => this.text(((method.expression as Ast.PropertyAccessExpression).name));
      for (let steps = 0; wrapper(outer); steps++) {
        if (steps >= 32) {
          stopped = { at: outer, why: 'it is called on through more methods than the compiler follows' };
          break;
        }
        let access = outer.parent;
        while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
        const method = access?.parent;
        if (access?.kind !== k.PropertyAccessExpression || !same(this.skipOuter((access as Ast.PropertyAccessExpression).expression), this.skipOuter(outer)) ||
          method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) {
          // Kept in a const, or in a member of an object a const holds: said where a method called on it there names fields by
          // a literal (`wrapped.map('text')`), which nothing walks. Its other methods are followed where what they give back
          // is read, as a package's object's are (`box.first()`); one handed on or returned is said where it goes.
          const keyed = this.keptWrapperKeys(outer);
          if (keyed) stopped = { at: outer, why: `it is kept where the compiler does not follow what its methods name ("${this.shortText(keyed)}")` };
          break;
        }
        const methodSignature = this.signatureOf(method as Ast.CallExpression);
        const handle = this.checker.isUnknownSignature(methodSignature) ? undefined : methodSignature.declaration;
        const methodDeclaration = handle && isExternalPath(handle.path) ? handle.resolve() : undefined;
        const owner = methodDeclaration?.parent;
        if (!methodDeclaration || !owner || (owner.kind !== k.InterfaceDeclaration && owner.kind !== k.ClassDeclaration)) {
          stopped = { at: outer, why: `the compiler does not follow its "${methodName(method as Ast.CallExpression)}"`, method: method as Ast.CallExpression };
          break;
        }
        // A method of a wrapper of other data than what it was handed (the author's, after `.get('author')`): what it names is
        // that data's, not the rows' the walk selects on.
        const holds = this.heldTypenames(this.withoutNullish(this.typeAt(outer)));
        if ((method as Ast.CallExpression).arguments.length && (holds.length !== typenames.length || holds.some((typename) => !typenames.includes(typename)))) {
          const before = outer.kind === k.CallExpression && this.skipOuter((outer as Ast.CallExpression).expression).kind === k.PropertyAccessExpression ? methodName(outer as Ast.CallExpression) : undefined;
          stopped = { at: outer, why: `"${methodName(method as Ast.CallExpression)}" is called on what ${before ? `"${before}"` : 'an earlier method'} gave back, which the compiler does not follow`, method: method as Ast.CallExpression };
          break;
        }
        const methodDeclared = this.facts.declaredSignature(methodDeclaration);
        // A key or path written at a type parameter of the method's own, constrained to a string and not tied to the data
        // (`get<TPath extends string>(path: TPath)`): what it names is not followed.
        const own = new Set(methodDeclared.typeParameters ?? []);
        const untiedKey = (method as Ast.CallExpression).arguments.find((argument, index) => {
          const value = this.skipOuter(argument);
          const literal = this.literalKey(value) !== undefined || (value.kind === k.ArrayLiteralExpression &&
            (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
          return literal && this.unionMembers([this.facts.parameterType(methodDeclared, index)]).some((member) => member.isTypeParameter() && own.has(member.id) &&
            !tied.has(member.id) && !!member.getConstraint() && !!(member.getConstraint()!.flags & TypeFlags.StringLike));
        });
        if (untiedKey) {
          stopped = { at: outer, why: `the compiler does not follow what "${this.shortText(method)}" names`, method: method as Ast.CallExpression };
          break;
        }
        for (const parameter of (owner as Ast.InterfaceDeclaration).typeParameters ?? []) tied.add(this.checker.getTypeAtLocation(parameter).id);
        currentCall = method as Ast.CallExpression;
        ((method as Ast.CallExpression).arguments ?? []).forEach((argument, index) => {
          const spread = argument.kind === k.SpreadElement;
          argumentIndex = index;
          namingArgument = argument;
          walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(methodDeclared, index)], false, false, [], 0);
        });
        argumentIndex = undefined;
        outer = method;
      }
      currentCall = node;
      // Said where the wrapper is one of the data it was handed, that gives it back (a method with no parameters that returns
      // it, lodash's `value()`): not a table's or a store's object, whose data the analysis follows where it is read.
      if (stopped && !input.held && input.name === undefined && this.givesDataBack(this.withoutNullish(this.typeAt(node)), typenames)) {
        const calleeText = this.shortText((node as Ast.CallExpression).expression);
        const rows = this.shortText(input.expression);
        const first = stopped.method && same(this.skipOuter((stopped.method.expression as Ast.PropertyAccessExpression).expression), this.skipOuter(node));
        // The function as the module reaches it: on the object the wrapping function is (`_.get` of `_.chain`, `_`), or by itself.
        const wrapping = this.skipOuter((node as Ast.CallExpression).expression);
        const holder = wrapping.kind === k.PropertyAccessExpression ? (wrapping as Ast.PropertyAccessExpression).expression : wrapping;
        const named = stopped.method ? methodName(stopped.method) : '';
        const reached = named && this.checker.getPropertyOfType(this.withoutNullish(this.typeAt(holder)), named) ? `${this.shortText(holder)}.${named}` : named;
        const instead = first
          ? `Call "${reached}" on "${rows}" itself, which the compiler follows: ${reached}(${[rows, ...stopped.method!.arguments.map((argument) => this.shortText(argument))].join(', ')})`
          : `Call each function on "${rows}" itself, which the compiler follows, rather than as a method of what "${calleeText}" gives back`;
        this.report('error', codes.libraryAny, input.expression,
          `Cannot tell which fields "${calleeText}" reads on "${rows}": it gives back an object that holds them ("${this.shortText(node)}"), and ${stopped.why}, ` +
            'so a field read through it would be missing at run time. ' +
            `${instead}, or hand "${calleeText}" a plain object of the fields read through it.`,
          { recipe: 'call-on-the-data' });
      }
    } else {
      // Each prop as the element ends up with it, a later attribute or spread winning. A spread's members are walked where
      // its object is written (`spreadObject`); one the compiler cannot read is read by its type against the props' type, so
      // what it may hold is said (`typed`), never left out.
      const props = new Map<string, Ast.Node>();
      const unread: Ast.Node[] = [];
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          const expression = (attribute as Ast.JsxSpreadAttribute).expression;
          const held = this.spreadObject(expression);
          if (held) {
            for (const [name, value] of held) props.set(name, value);
            continue;
          }
          unread.push(expression);
          for (const property of this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(expression)))) props.delete(property.name);
          continue;
        }
        if (attribute.kind !== k.JsxAttribute) continue;
        const name = this.nameOfProperty((attribute as Ast.JsxAttribute).name);
        const value = (attribute as Ast.JsxAttribute).initializer;
        const initializer = value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value;
        if (name !== undefined && initializer) props.set(name, initializer);
      }
      // Rows a later prop or spread takes the place of (`rowData={other} {...{ rowData: todos }}`): the element never gets them.
      const winner = input.name !== undefined && !input.held ? props.get(input.name) : undefined;
      if (winner && !(winner.pos <= input.expression.pos && input.expression.end <= winner.end) &&
        !unread.some((expression) => expression.pos <= input.expression.pos && input.expression.end <= expression.end)) return true;
      for (const [name, initializer] of props) {
        namingArgument = initializer;
        walk(initializer, position(0, name), false, false, [], 0);
        const inner = this.skipOuter(initializer);
        // (A list or object written there too: react-data-grid types `columns` by `NoInfer<R>`.)
        if (name !== input.name && (position(0, name).some((each) => mentionsTied(each)) ||
          inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression)) {
          const empty = (inner.kind === k.ArrayLiteralExpression && !(inner as Ast.ArrayLiteralExpression).elements.length) ||
            (inner.kind === k.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length);
          beside.push({ value: initializer, empty });
        }
      }
      namingArgument = undefined;
      for (const expression of unread) {
        if (same(this.skipOuter(expression), this.skipOuter(input.expression))) continue;
        beside.push({ value: expression, empty: false });
        typed(this.typeAt(expression), [this.facts.parameterType(declared, 0)], false, [], expression, [], 0);
      }
      if (node.kind === k.JsxOpeningElement) {
        const child = (node.parent as Ast.JsxElement).children.find((each) => each.kind !== k.JsxText || (each as Ast.JsxText).text.trim() !== '');
        if (child) beside.push({ value: child, empty: false });
      }
      // Children that read the data by keys of their own (`<BarChart data={todos}><Bar dataKey="done" /></BarChart>`,
      // `<DataTable value={todos}><Column field="text" />...`): see `childColumns`. When everything handed to the element
      // and its children is accounted for, the fields named are selected and a key known only when the program runs is
      // TACTIQL1013; otherwise the prop that keeps it is named in the element's TACTIQL1352.
      if (!opaque.length && !unknown.length) {
        const instances = this.childInstances(node as Ast.JsxOpeningLikeElement, this.facts.parameterType(declared, 0),
          (name) => name === input.name || position(0, name).some((each) => mentionsTied(each)));
        // (Inside a holder the code made, `row.details.summary` of `{ row: todo }`: the path past its members, see `toData`.)
        const columns = childColumns(instances, (name) => routed || name.split('.').some(index) ? startsField(name)
          : typenames.some((typename) => !!this.schema.field(typename, name.split('.')[0]!)));
        // (A key of the child's type parameter that names no field: TACTIQL1019 or TACTIQL1013 at it, or the rows' own.)
        for (const { path, prop } of columns.unfielded) {
          this.unfieldedKey(typenames, path.split('.'), 0, prop.value, this.shortText((node as Ast.JsxOpeningLikeElement).tagName), input.expression, item);
        }
        // (A child with a prop that takes a field name, `<Column field>`, `<Bar dataKey>`: a place to write one, see the end.
        // Not a `children` prop alone: chart.js's and react-window's come from the DOM's attributes and name nothing.)
        if (instances.some((instance) => !instance.parent && instance.props.some((prop) => prop.typedKey || prop.plainString))) keyPlace = true;
        // (A function among them the analysis follows as called with a row: what it reads is selected where it reads it.)
        if (instances.some((instance) => instance.props.some((prop) => prop.followed))) followedFunction = true;
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const blocking = columns.blocking;
        if (!blocking && (columns.keys.length || columns.computed.length) && instances.some((instance) => !instance.parent)) {
          for (const prop of columns.computed) {
            if (this.reportedKeys.has(keyOf(prop.value))) continue;
            this.reportedKeys.add(keyOf(prop.value));
            this.report('error', codes.computedKey, prop.value,
              `Cannot tell which field "${tag}" and its children read on "${rowsText}": ${prop.text} names one by a value ` +
                'not known until the program runs, and only the fields the code names are fetched. Write the field name out ' +
                `(for example ${prop.name}="${this.keyExample(typenames).slice(1, -1)}") where the compiler can see it.`,
              { recipe: 'type-key' });
          }
          for (const { path, prop } of columns.keys) {
            if (!names.has(path)) names.set(path, prop.value);
            if (!writtenAt.has(path)) writtenAt.set(path, prop.value);
            if (prop.typedKey && prop.literal !== undefined) certainKeys.add(path);
          }
        } else if (blocking && instances.some((instance) => !instance.parent)) {
          const keys = columns.keys.map(({ path }) => path);
          const fields = keys.length ? [...new Set(keys.map((key) => key.split('.')[0]!))] : this.unseenFields();
          const text = rowsText;
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const why = blocking.opaque === 'function' ? 'is a function it calls with a row, and what that reads of it the compiler does not see'
            : blocking.opaque === 'spread' ? 'hands it props the compiler cannot read'
            : blocking.opaque === 'component' ? 'is a component of this project the library may hand rows to, and what it reads of them the compiler does not see'
            : columns.unaccounted.includes(blocking) ? 'may name a field by a value known only when the program runs'
            : `names no field of ${typenames.join(' or ')}`;
          // A function whose row parameter the app left untyped, so the library's `any` types it (PrimeReact's `body`).
          const fn = blocking.opaque === 'function' ? this.skipOuter(blocking.value) : undefined;
          const untyped = fn && this.isFunctionLiteral(fn) ? (fn as Ast.ArrowFunction).parameters.find((parameter) =>
            !parameter.type && parameter.name.kind === this.kind.Identifier && !!(this.typeAt(parameter).flags & this.host.backend.sync.TypeFlags.Any)) : undefined;
          const loose = untyped ? ` Its parameter "${this.shortText(untyped.name)}" has no type, so the library types it any and nothing ties it to these rows.` : '';
          // Written as a prop (`body={(row) => row.author}`) and reading a field of the rows by name: typed as a row, it is
          // followed (see `annotatedRowsOf`). (`(v) => v.toFixed(1)` is given no row.)
          const readsField = (node: Ast.Node): boolean => (node.kind === k.PropertyAccessExpression &&
            this.skipOuter((node as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
            (this.skipOuter((node as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text === this.text(untyped!.name) &&
            typenames.some((typename) => !!this.schema.field(typename, (node as Ast.PropertyAccessExpression).name.text))) || !!node.forEachChild(readsField);
          const typed = untyped && fn!.parent?.kind === k.JsxExpression && fn!.parent.parent?.kind === k.JsxAttribute && readsField((fn as Ast.ArrowFunction).body)
            ? this.typedParameter(fn as Ast.ArrowFunction, untyped, typenames.join(' | ')) : undefined;
          const change = typed ? `Type it as a row, ${typed}, and what it reads is selected; or hand it` : 'Change that, or hand it';
          this.report('error', codes.libraryAny, input.expression,
            `"${text}" is ${typenames.join(' | ')} data handed to "${tag}" as <${tag} ${input.name ?? 'data'}>, which with its children reads it by keys ` +
              `of their own, and ${blocking.text} ${why}, so the compiler cannot see every field they read.${loose} Only the fields the code names are ` +
              `fetched, and a field they read would be missing at run time. ${change} plain rows of the fields they read: ` +
              `${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(fields.join(), 'they read')}`,
            { recipe: typed ? 'type-the-row' : 'rows-for-the-children' });
          return true;
        }
      }
    }
    const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    if (!names.size && !followedFunction) listOther.push(...columnIds);
    // A member that names a field by a string in one place and holds a value known only when it runs in another
    // (`[{ field: 'title' }, { field: name }]`): which field the other names is not seen.
    // Otherwise the library may read the rows by it as well as it may show it (`headerName: t('title')`): TACTIQL1352, with
    // the member that takes a label where the object's type has one.
    for (const { name, value, types, containers } of plainOther) {
      if (plainNamed.has(name)) unknown.push({ value, where: [] });
      else listOther.push({ name, declared: types[0], value, why: 'unknown', whole: true, single: true, seen: true, containers });
    }
    // A list of strings that name fields (see `plainList`): one of its strings not known here or naming no field, or the list
    // itself not seen, as the strings name what the library reads of the rows.
    const sayKeys = ({ name, declared, value, why, whole, single, containers }: (typeof listOther)[number]): void => {
      if ((!whole && !plainNamed.has(name)) || this.reportedKeys.has(keyOf(value))) return;
      this.reportedKeys.add(keyOf(value));
      const typed = declared ? this.checker.typeToString(this.withoutNullish(declared)) : 'string[]';
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const of = typenames.join(' or ');
      const rendered = single && containers ? this.renderedMembers(containers, name, call ? undefined : node) : [];
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it reads them by the ${single ? 'name' : 'names'} in "${name}", typed ${typed}, which nothing ties to ` +
          `${typenames.join(' | ')}, and "${this.shortText(value)}" ${why === 'no-field' ? `names no field of ${of}` : 'is not known until the program runs'}. Only the ` +
          `fields the code names are fetched, so a field it reads would be missing at run time. ` +
          (rendered.length
            ? `If "${name}" holds a label, give it at ${rendered.map((each) => `"${each}"`).join(' or ')} instead, which ${rendered.length > 1 ? 'take' : 'takes'} what React renders and names no field. ` +
              'Otherwise hand it plain rows that name the fields: '
            : `Write ${single ? `"${name}"` : `each name in "${name}"`} as a field of ${of} (for example ${this.keyExample(typenames)}), or hand it plain rows that name the fields: `) +
          `${rowsOperand}.map((${item}) => ({ ${this.unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(this.unseenFields().join())}`,
        { recipe: rendered.length ? 'label-where-rendered' : 'plain-rows-that-name-the-fields' });
    };
    // (A value not seen here that also holds a function the library calls or a string at a key position (AG Grid's `columnDefs`
    // kept in state, typed `ColDef<TData>[]`): said below with those, whose fix, the value written where the compiler sees it,
    // covers its lists of strings too; the strings at a key position (`field`) are named first.)
    const heldElsewhere = (value: Ast.Node): boolean => [...opaque, ...unknown].some((other) => keyOf(other.value) === keyOf(value));
    const listsIn = (value: Ast.Node): string[] => listOther.filter((each) => !each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name);
    for (const each of listOther) if (!each.single && !heldElsewhere(each.value)) sayKeys(each);
    // Functions first: a value that also holds strings not known here is said once, with both (see `keys`).
    for (const { value } of opaque) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      // Another module's list handed to the call (`renderTable(todos, columns)`): `registryHandedOut` says it, with the fix for it.
      if (call && value.kind === k.Identifier && (() => { const declaration = this.declarationOf(value); return !!declaration && !!this.importedLiteral(declaration); })()) continue;
      this.reportedKeys.add(keyOf(value));
      // Said there already (`spreadPassThrough`'s TACTIQL1007 for a member of a spread it cannot see): one cause, one diagnostic.
      const start = value.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === value.end)) continue;
      const members = [...new Set(opaque.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.')))];
      // Strings it holds that are not known here (`field`, `dataIndex` typed by the row type), said in the same diagnostic:
      // its fix, the value written where the compiler sees it, covers them too.
      const keys = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.') || this.shortText(value)),
        ...listOther.filter((each) => each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name)])];
      const text = rowsText;
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${text}": "${this.shortText(value)}" may hold functions it calls with the data ` +
          `(${members.slice(0, 3).join(', ')}${members.length > 3 ? ', ...' : ''}), and the compiler cannot see the ones it holds${keys.length ? `, nor which fields the strings it holds name (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''})` : ''}, ` +
          'so what they read is not fetched and would be missing at run time. Write the value in the call, or in a const of this module that nothing ' +
          `changes, where the compiler follows each function${keys.length ? ' and sees each string' : ''}; or hand plain rows of the fields they read: ${rowsOperand}.map((${item}) => ({ ${this.unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(this.unseenFields().join(), 'they read')}`,
        { recipe: 'functions-in-sight' });
    }
    // (Not one that also holds functions: said with them above, or by `registryHandedOut`, one cause, one diagnostic.)
    for (const each of listOther) if (each.single && !each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    // (A box of the data under keys where nothing named reaches the data, a path known only at run time among them: no plain
    // rows fit it, and no key can be typed; said with the path read in place, as for any holder, see `unroutedHolder`.)
    if (boxed && !names.size && this.diagnostics.length === saidBefore) return this.unroutedHolder(node, input);
    // (Through the members of what holds the data, `row` of `{ row: todo }`: the path from there, `'row.name'`.)
    const through = routes.find((route) => route.length > 0 && !route.includes('*'));
    const example = through ? `'${[...through, this.keyExample(typenames).slice(1, -1)].join('.')}'` : this.keyExample(typenames);
    for (const { value, where } of unknown) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      this.reportedKeys.add(keyOf(value));
      const held = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value) && each.where.length).map((each) => each.where.join('.')), ...listsIn(value)])];
      // (A list of this module written out in a const, `const keys = ['author.name', 'text']`: its strings are known, but a
      // list held in a const may change, and keys are taken where they are written in the call.)
      const written = this.skipOuter(value).kind === k.Identifier ? this.skipOuter(this.writtenValue(value)) : undefined;
      const strings = written?.kind === k.ArrayLiteralExpression && (written as Ast.ArrayLiteralExpression).elements.length > 0 &&
        (written as Ast.ArrayLiteralExpression).elements.every((element) => this.skipOuter(element).kind === k.StringLiteral)
        ? (written as Ast.ArrayLiteralExpression).elements.map((element) => this.text(this.skipOuter(element))) : undefined;
      if (strings) {
        this.report('error', codes.computedKey, value,
          `Cannot tell which fields "${callee}" reads on "${rowsText}": "${this.shortText(value)}" is a list of this module whose strings ` +
            `name them, and the compiler takes keys where they are written in the call, not from a list held in a const, which may change. ` +
            `Write the list in the call: [${strings.join(', ')}].`,
          { recipe: 'keys-in-the-call' });
        continue;
      }
      const named = held.length > 1 ? `"${this.shortText(value)}" holds field names as strings (${held.slice(0, 3).join(', ')}${held.length > 3 ? ', ...' : ''})`
        : where.length ? `"${this.shortText(value)}" holds one (${where.join('.')}) as a string` : `"${this.shortText(value)}" names one by a string`;
      this.report('error', codes.computedKey, value,
        `Cannot tell which field "${callee}" reads on "${rowsText}": ${named} ` +
          'not known until the program runs, and only the fields the code names are fetched. Pass the field name written out ' +
          `(for example ${example}) where the compiler can see it, or a value typed as the field names it may be.`,
        { recipe: 'type-key' });
    }
    // An element out of sight (a package's, or one declared without a body) given the data whole, where nothing beside
    // it names a field the compiler can see (no string naming one, no function it follows) and nothing above said so
    // (`<Grid rows={rows} columns={[{ field: name }]} />`, a grid given rows alone, which may show every field), nor in this
    // call (a renderer of another module, TACTIQL1055): which fields it reads is not seen. Quiet only where what is beside the data is written empty (`columns={[]}`).
    // Keys a call leaves out of what it returns (lodash's `omit(todo, ['comments'])`, see `leftOutArguments`): the fields
    // they name are not read, so neither selected nor said.
    // The paths named, as paths of the data (see `toData`): one past a holder's member, or with an index in it, read where it lands.
    if (routed || [...names.keys(), ...unfielded.keys()].some((name) => name.split('.').some(index))) {
      const named = [...names];
      const written = [...writtenAt];
      const certain = [...certainKeys];
      names.clear();
      writtenAt.clear();
      certainKeys.clear();
      for (const [name, at] of named) {
        const data = toData(name);
        if (data !== undefined && !names.has(data)) names.set(data, at);
      }
      for (const [name, at] of written) {
        const data = toData(name);
        if (data !== undefined && !writtenAt.has(data)) writtenAt.set(data, at);
      }
      for (const name of certain) {
        const data = toData(name);
        if (data !== undefined) certainKeys.add(data);
      }
      for (const [name, at] of [...unfielded]) {
        const data = toData(name);
        if (data !== undefined && startsField(name)) {
          unfielded.delete(name);
          if (!names.has(data)) names.set(data, at);
          certainKeys.add(data);
          if (!writtenAt.has(data)) writtenAt.set(data, at);
        } else if (throughHolder(name)) unfielded.delete(name);
      }
      // (A path that ends where the data is in an object written in the call, `get({ row: todo }, 'row')`, `pick({ row: todo },
      // 'row')`, where the call gives back what holds the data: the library reads no field of it there, and what is read of
      // what it gives back is followed, or said, where it is read.)
      const givenBack = holder.length && !names.size && this.diagnostics.length === saidBefore && call &&
        named.some(([name]) => reachesData(name)) &&
        this.heldTypenames(this.withoutNullish(this.typeAt(node))).some((typename) => typenames.includes(typename));
      if (givenBack) return true;
      // (An object written in the call whose data no path reaches: left to the place it is handed to, as before.)
      if (holder.length && !names.size && this.diagnostics.length === saidBefore) return false;
    }
    const leftOut = call && node.kind === k.CallExpression ? this.leftOutArguments(node as Ast.CallExpression, declaration) : [];
    const outside = (at: Ast.Node) => !leftOut.some((argument) => argument.pos <= at.pos && at.end <= argument.end);
    // (Untraced rows: what the call names of them would not be fetched. Said where they are lost, as a read of them is; with
    // nothing named, left to the place they are handed to, as before, unless the walk said something.)
    if (untracedRows) {
      if ([...names.values()].some(outside)) {
        // (Paths whose first name is a field of the data: a list of keys is also walked one key at a time, `name` of
        // `['author', 'name']`.)
        // (Nor a step of a longer path the same argument names, `author` of `['author', 'name']`.)
        this.untracedNames.set(input.expression.getStart(this.sourceFile), [...names].filter(([name, at]) => outside(at) &&
          typenames.some((typename) => !!this.schema.field(typename, name.split('.')[0]!)) &&
          ![...names].some(([other, where]) => same(where, at) && other.startsWith(`${name}.`))).map(([name]) => name));
        this.untraceable(input.expression, untracedWhy);
        return true;
      }
      return this.diagnostics.length > saidBefore;
    }
    // Strings at a place of a type parameter that takes any string (i18next's `t('title', todo)`, whose key type mentions the
    // options') of a call that gives back no data, none of them a field or near one: they name nothing of the data.
    if (call && node.kind === k.CallExpression && (names.size || unfielded.size) &&
      this.writtenKey(node as Ast.CallExpression, input.expression, item, typenames, names, unfielded, callee)) return true;
    const noKeys = call && !names.size && unfielded.size > 0 && !this.typeHolds(this.typeAt(node)) && [...unfielded].every(([name, at]) => {
      const place = ((node as Ast.CallExpression).arguments ?? []).findIndex((argument) => argument.pos <= at.pos && at.end <= argument.end);
      return place >= 0 && this.unionMembers([this.facts.parameterType(declared, place)]).some((member) => member.isTypeParameter()) &&
        !this.misspeltNear(typenames, name.split('.'), 0, item);
    });
    if (noKeys) unfielded.clear();
    for (const [name, at] of unfielded) if (outside(at)) this.unfieldedKey(typenames, name.split('.'), 0, at, callee, input.expression, item);
    // A package that reads its items by the keys a map beside them names reads by a default name the keys it leaves out (or
    // all of them, with no map: chart.js's `x`, `y` and `r`). Where the item type has a field by such a name that the map
    // does not name, the package may read it there, out of sight: said at the map. With no field by those names, nothing of
    // the schema's is read by default, and the names written are the whole story. (Without a map nothing changes: the data
    // given whole is said below.)
    const defaulted = recordAt ? DEFAULT_KEY_NAMES.filter((name) => !recordNamed.includes(name) &&
      typenames.some((typename) => !!this.schema.field(typename, name))) : [];
    if (recordAt && defaulted.length && !this.reportedKeys.has(keyOf(recordAt))) {
      this.reportedKeys.add(keyOf(recordAt));
      const fields = this.unseenFields();
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, recordAt,
        `Cannot tell whether "${callee}" reads ${defaulted.map((name) => `"${name}"`).join(' and ')} on "${rowsText}": the keys written beside it ` +
          `leave ${defaulted.length > 1 ? 'those fields' : 'that field'} of ${typenames.join(' | ')} out, and a package may read a key left out by its default ` +
          `name, where the compiler cannot see it. Name ${defaulted.length > 1 ? 'them' : 'it'} there too, or hand it plain rows of the fields it shows: ` +
          `${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(fields.join())}`,
        { recipe: 'plain-rows-for-the-library' });
    }
    const whole = !call && !names.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      (!beside.length || beside.some((each) => !each.empty));
    if (whole) {
      // (At the data where only handlers are beside it: what they read is not the question.)
      const at = plainOther[0]?.value ?? beside.find((each) => !each.empty && !this.isFunctionLiteral(this.skipOuter(each.value)))?.value ?? input.expression;
      if (!this.reportedKeys.has(keyOf(at))) {
        this.reportedKeys.add(keyOf(at));
        const text = rowsText;
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const fields = this.unseenFields();
        this.report('error', codes.libraryAny, at,
          `Cannot tell which fields "${tag}" reads on "${text}": it is given ${typenames.join(' | ')} data whole, and nothing beside it names a field ` +
            'where the compiler can see it (a field name written out, a function it follows), so only the fields the code names are fetched, ' +
            `and a field it shows would be missing at run time. ${keyPlace ? `Name the fields written out (for example ${this.keyExample(typenames)}), or hand it` : 'Hand it'} ` +
            (this.facts.isList(this.withoutNullish(rowsInside ? this.typeAt(rowsInside) : given))
              ? `plain rows of the fields it shows: ${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`
              : `a plain object of the fields it shows: { ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }.`) +
            this.unseenNote(fields.join(), 'it shows or reads'),
          { recipe: 'plain-rows-for-the-library' });
      }
    }
    // Strings written in place that the library may read the rows by (`headerName: t('title')`, see `plainOther`), where
    // the element is not said whole above, and nothing that also holds functions said them.
    if (!whole) for (const each of listOther) if (each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    // The call's result asked for a value of the data by a string nothing ties to it (`formik.getFieldProps('text')` of
    // `useFormik({ initialValues: todo })`, see `keyedByString`): which field it gives back is not seen.
    if (call && node.kind === k.CallExpression && !this.reportedKeys.has(keyOf(input.expression))) {
      const asked = this.keyedByString(node as Ast.CallExpression);
      if (asked.length) {
        this.reportedKeys.add(keyOf(input.expression));
        const list = this.facts.isList(this.withoutNullish(given));
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const named = asked.flatMap((each) => each.keys).filter((key): key is string => key !== undefined)
          .map((key) => key.split('.')[0]!).filter((field) => typenames.some((typename) => !!this.schema.field(typename, field)));
        const fields = named.length ? [...new Set(named)] : this.unseenFields();
        const operand = list ? item : this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`;
        const object = (list ? undefined : this.handedObject(input.expression, typenames, fields)) ?? `{ ${fields.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
        // (The member and its arguments where what it is called on is not a name: `useFormik(...).getFieldProps('text')`.)
        const textOf = (member: Ast.CallExpression): string => {
          const callee = this.skipOuter(member.expression);
          if (callee.kind !== k.PropertyAccessExpression || this.skipOuter((callee as Ast.PropertyAccessExpression).expression).kind === k.Identifier) return this.shortText(member);
          return this.shortText(member).length > 60 || this.shortText(member).endsWith('...')
            ? `${(callee as Ast.PropertyAccessExpression).name.text}(${member.arguments.map((argument) => this.shortText(argument)).join(', ')})` : this.shortText(member);
        };
        const calls = asked.slice(0, 3).map((each) => `"${textOf(each.at)}"`).join(', ') + (asked.length > 3 ? ', ...' : '');
        this.report('error', codes.libraryAny, input.expression,
          `Cannot tell which fields "${callee}" reads on "${rowsText}": ${calls} ${asked.length > 1 ? 'ask' : 'asks'} its result for a value by a name ` +
            `typed string, which nothing ties to ${typenames.join(' | ')}, and ${asked.length > 1 ? 'get' : 'gets'} back the value of that name, so the ` +
            'compiler cannot see which field is read. Only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
            `Hand it the fields it needs as ${list ? `plain rows: ${rowsOperand}.map((${item}) => (${object}))` : `a plain object: ${object}`}.${this.unseenNote(object)}`,
          {
            recipe: list ? 'map-to-fields' : 'hand-the-fields',
            related: asked.map((each) => this.host.locate(this.file, each.at.getStart(this.sourceFile), each.at.end, `asked by a name here: "${textOf(each.at)}"`)),
          });
      }
    }
    // A call or `new` of code out of sight given the data whole at a place of its own type parameter, with nothing in the
    // call that names a field or reads one, and a result that does not give the data back (`Papa.unparse(todos)`,
    // `utils.json_to_sheet(todos)`, `useForm({ values: todo })`): the library consumed the data where it may read any field.
    // (Not a call with a string at a name position that names no field: it names something, said above or the rows' own.)
    if (call && !curried && !names.size && !unfielded.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      (noKeys || this.consumedWhole(node as Ast.CallExpression, declared, own, tied, input, typenames))) {
      const list = this.facts.isList(this.withoutNullish(given));
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      // (The paths the code names around the call, `fp.map('author.name')(todos)`, kept where they are: see `namedPaths`.)
      const named = this.namedPaths(node, input.expression, typenames);
      const fields = named.length ? named : this.unseenFields();
      const fix = list
        ? `${rowsOperand}.map((${item}) => ({ ${this.plainFields(typenames, item, fields).join(', ')} }))`
        : this.handedObject(input.expression, typenames, fields) ??
          `{ ${this.plainFields(typenames, this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`, fields).join(', ')} }`;
      this.report('error', codes.libraryAny, input.expression,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it is given ${typenames.join(' | ')} data whole where its type takes any item, ` +
          'nothing in the call names a field or reads one where the compiler can see it, and what it returns does not give the data back, ' +
          'so only the fields the code names are fetched, and a field it reads would be missing at run time. ' +
          `Hand it the fields it needs as ${list ? 'plain rows' : 'a plain object'}: ${fix}.${this.unseenNote(fix)}`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      return true;
    }
    for (const [name, at] of names) {
      if (!outside(at)) continue;
      this.selectPath(targets, typenames, name.split('.'), input.expression, callee, at, writtenAt.get(name), certainKeys.has(name) ? item : undefined);
    }
    return true;
  }
}
