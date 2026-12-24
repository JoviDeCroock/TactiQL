/**
 * The fields a call of a package names by their keys (`libraryKeys`): `sortBy(todos, 'text')`, `<Column
 * dataKey="text">`, an accessor, a path; and whether the call can read others than those it names.
 */
import type { CallLike, Input, SinkContext } from '../analysis-types.ts';
import { DEFAULT_KEY_NAMES } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, isLanguageLibPath } from '../builtins.ts';
import { childColumns } from '../children-columns.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { isIndex, KeyCall, type ListOther } from './key-call.ts';
import { KeyWalk } from './key-walk.ts';

export abstract class LibraryKeys extends KeyWalk {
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
    const keyed = this.keyedSignature(input, node, declaration);
    if (typeof keyed === 'boolean') return keyed;
    const { declared, parameters, curried, byAlias } = keyed;
    if (!parameters.length) return this.unroutedHolder(node, input);
    const call = this.isCallLike(node);
    const at = this.keyDeclaredAt(declared, input.index, call ? input.name : input.name ?? undefined);
    let own = parameters.filter((parameter) => at.some((type) => this.typeMentions(type, parameter, 0)));
    // Data in a member of an object written in the call (`get({ row: todo }, 'row.details.summary')`): the library takes the
    // object whole at its type parameter and reaches the data by the member's name, which the paths it is given start with.
    let holder: string[] = [];
    if (!own.length && call && input.name !== undefined && node.kind === k.CallExpression && this.pathsThrough(node as Ast.CallExpression, input.name)) {
      const whole = this.keyDeclaredAt(declared, input.index, undefined);
      own = parameters.filter((parameter) => whole.some((type) => this.typeMentions(type, parameter, 0)));
      if (own.length) holder = [input.name];
    }
    // A member of an object the parameter types by an index signature, `Dictionary<T>` of lodash's `map`, where no path
    // starts with its name: what the signature holds, `T`, which the library iterates (`map({ row: todo }, 'author.name')`).
    if (!own.length && call && input.name !== undefined) {
      const values = this.unionMembers(this.keyDeclaredAt(declared, input.index, undefined)).flatMap((each) => each.flags & this.host.backend.sync.TypeFlags.Object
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
    const tied = this.tiedParameters(declared, parameters, own);
    // (Spread into an object written in the call, `get({ ...todo, rank: 1 }, 'rank')`: a name of that object is no misspelt field.)
    const around = inside ? input.expression.parent?.parent : undefined;
    if (around?.kind === k.ObjectLiteralExpression) item = this.typeAt(around);
    const c = new KeyCall(this.schema, { node, input, inside, call, declared, declaration, own, curried, given, item, targets, typenames, rowsInside,
      rowsText, rowsOperand, holder, routes, boxed, untracedRows, untracedWhy, saidBefore, tied });
    if (call) this.keysOfCall(c);
    else if (this.keysOfElement(c)) return true;
    const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    return this.keysSaid(c, callee) ?? this.keysFinished(c, callee);
  }

  private keyedSignature(input: Input, node: CallLike, declaration: Ast.Node) {
    const k = this.kind;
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
    return { declared, parameters, curried, byAlias };
  }

  private keyDeclaredAt(declared: Sync.Signature, index: number, name: string | undefined): Sync.Type[] {
    const type = this.facts.parameterType(declared, index);
    return name === undefined ? [type] : this.genericMember([type], name);
  }

  // The type parameters a string names a field of the data through: `T`'s own, and those a type alias takes with one
  // of them (`GetFieldType<TObject, TPath>` in what `_.get` returns ties `TPath` to `TObject`).
  private tiedParameters(declared: Sync.Signature, parameters: readonly number[], own: readonly number[]): Set<number> {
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
    return tied;
  }

  /** (The walk of a call's arguments, and of the methods called on what it gives back.) */
  private keysOfCall(c: KeyCall): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const { node, input, inside, declared, curried, typenames, tied } = c;
    const args = (node as Ast.CallExpression).arguments ?? [];
    // A list spread where it can be read hands its items at their places (see `callInputs`).
    let shift = 0;
    args.forEach((argument, at) => {
      const spread = argument.kind === k.SpreadElement;
      const items = spread ? this.spreadItems((argument as Ast.SpreadElement).expression) : undefined;
      if (items) {
        items.forEach((item, offset) => {
          c.argumentIndex = at + shift + offset;
          c.namingArgument = item;
          this.keysWalk(c, item, [this.facts.parameterType(declared, at + shift + offset)], false, false, [], 0);
        });
        shift += items.length - 1;
        return;
      }
      if (spread) shift = 0;
      const index = at + shift;
      if (inside && index === input.index) return;
      c.argumentIndex = index;
      c.namingArgument = argument;
      if (!spread && !shift) this.keysOfArgument(c, args, index, declared);
      else this.keysWalk(c, spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(declared, index)], false, false, [], 0);
    });
    c.argumentIndex = undefined;
    // The call that made a curried function: its arguments in terms of its own type parameters, which the alias the
    // function is typed by passes on (`<T>(iteratees: Many<ValueIteratee<T>>): LodashSortBy1x1<T>`).
    if (curried) {
      const made = this.signatureOf(curried).declaration?.resolve();
      if (made) {
        const madeDeclared = this.facts.declaredSignature(made);
        for (const parameter of madeDeclared.typeParameters ?? []) tied.add(parameter);
        c.currentCall = curried;
        curried.arguments.forEach((argument, index) => {
          const spread = argument.kind === k.SpreadElement;
          c.argumentIndex = index;
          c.namingArgument = argument;
          if (spread) this.keysWalk(c, (argument as Ast.SpreadElement).expression, [], false, false, [], 0);
          else this.keysOfArgument(c, curried.arguments, index, madeDeclared);
        });
        c.argumentIndex = undefined;
        c.currentCall = node;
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
      c.currentCall = method as Ast.CallExpression;
      ((method as Ast.CallExpression).arguments ?? []).forEach((argument, index) => {
        const spread = argument.kind === k.SpreadElement;
        c.argumentIndex = index;
        c.namingArgument = argument;
        this.keysWalk(c, spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(methodDeclared, index)], false, false, [], 0);
      });
      c.argumentIndex = undefined;
      outer = method;
    }
    c.currentCall = node;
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
  }

  /** (The walk of an element's props and children: whether `libraryKeys` ends there.) */
  private keysOfElement(c: KeyCall): boolean {
    const k = this.kind;
    const { node, input, declared, item, typenames, rowsText, rowsOperand, routed, names, writtenAt, certainKeys, unknown, opaque, beside } = c;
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
      c.namingArgument = initializer;
      this.keysWalk(c, initializer, this.keyDeclaredAt(declared, 0, name), false, false, [], 0);
      const inner = this.skipOuter(initializer);
      // (A list or object written there too: react-data-grid types `columns` by `NoInfer<R>`.)
      if (name !== input.name && (this.keyDeclaredAt(declared, 0, name).some((each) => this.mentionsTied(c, each)) ||
        inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression)) {
        const empty = (inner.kind === k.ArrayLiteralExpression && !(inner as Ast.ArrayLiteralExpression).elements.length) ||
          (inner.kind === k.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length);
        beside.push({ value: initializer, empty });
      }
    }
    c.namingArgument = undefined;
    for (const expression of unread) {
      if (same(this.skipOuter(expression), this.skipOuter(input.expression))) continue;
      beside.push({ value: expression, empty: false });
      this.keysTyped(c, this.typeAt(expression), [this.facts.parameterType(declared, 0)], false, [], expression, [], 0);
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
        (name) => name === input.name || this.keyDeclaredAt(declared, 0, name).some((each) => this.mentionsTied(c, each)));
      // (Inside a holder the code made, `row.details.summary` of `{ row: todo }`: the path past its members, see `toData`.)
      const columns = childColumns(instances, (name) => routed || name.split('.').some(isIndex) ? c.startsField(name)
        : c.fielded(name));
      // (A key of the child's type parameter that names no field: TACTIQL1019 or TACTIQL1013 at it, or the rows' own.)
      for (const { path, prop } of columns.unfielded) {
        this.unfieldedKey(typenames, path.split('.'), 0, prop.value, this.shortText((node as Ast.JsxOpeningLikeElement).tagName), input.expression, item);
      }
      // (A child with a prop that takes a field name, `<Column field>`, `<Bar dataKey>`: a place to write one, see the end.
      // Not a `children` prop alone: chart.js's and react-window's come from the DOM's attributes and name nothing.)
      if (instances.some((instance) => !instance.parent && instance.props.some((prop) => prop.typedKey || prop.plainString))) c.keyPlace = true;
      // (A function among them the analysis follows as called with a row: what it reads is selected where it reads it.)
      if (instances.some((instance) => instance.props.some((prop) => prop.followed))) c.followedFunction = true;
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
    return false;
  }

  private sayListKeys(c: KeyCall, callee: string, { name, declared, value, why, whole, single, containers }: ListOther): void {
    const { node, call, typenames, rowsText, rowsOperand, plainNamed } = c;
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
  }

  /** (What the walk could not see, said: whether `libraryKeys` ends there.) */
  private keysSaid(c: KeyCall, callee: string): boolean | undefined {
    const k = this.kind;
    const { node, input, call, declared, declaration, item, typenames, rowsText, rowsOperand, routes, boxed, saidBefore, names, unknown, opaque, plainNamed, plainOther, listOther, columnIds } = c;
    if (!names.size && !c.followedFunction) listOther.push(...columnIds);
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
    // (A value not seen here that also holds a function the library calls or a string at a key position (AG Grid's `columnDefs`
    // kept in state, typed `ColDef<TData>[]`): said below with those, whose fix, the value written where the compiler sees it,
    // covers its lists of strings too; the strings at a key position (`field`) are named first.)
    const heldElsewhere = (value: Ast.Node): boolean => [...opaque, ...unknown].some((other) => keyOf(other.value) === keyOf(value));
    const listsIn = (value: Ast.Node): string[] => listOther.filter((each) => !each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name);
    for (const each of listOther) if (!each.single && !heldElsewhere(each.value)) this.sayListKeys(c, callee, each);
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
    for (const each of listOther) if (each.single && !each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) this.sayListKeys(c, callee, each);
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
    return undefined;
  }

  /** (The fields named, selected, and what is said of the data given whole.) */
  private keysFinished(c: KeyCall, callee: string): boolean {
    const k = this.kind;
    const { node, input, call, declared, declaration, own, curried, given, item, targets, typenames, rowsInside, rowsText, rowsOperand, holder, routed, untracedRows, untracedWhy, saidBefore, tied, names, writtenAt, certainKeys, unfielded, recordNamed, unknown, opaque, plainOther, listOther, beside } = c;
    // An element out of sight (a package's, or one declared without a body) given the data whole, where nothing beside
    // it names a field the compiler can see (no string naming one, no function it follows) and nothing above said so
    // (`<Grid rows={rows} columns={[{ field: name }]} />`, a grid given rows alone, which may show every field), nor in this
    // call (a renderer of another module, TACTIQL1055): which fields it reads is not seen. Quiet only where what is beside the data is written empty (`columns={[]}`).
    // Keys a call leaves out of what it returns (lodash's `omit(todo, ['comments'])`, see `leftOutArguments`): the fields
    // they name are not read, so neither selected nor said.
    // The paths named, as paths of the data (see `toData`): one past a holder's member, or with an index in it, read where it lands.
    if (routed || [...names.keys(), ...unfielded.keys()].some((name) => name.split('.').some(isIndex))) {
      const named = [...names];
      const written = [...writtenAt];
      const certain = [...certainKeys];
      names.clear();
      writtenAt.clear();
      certainKeys.clear();
      for (const [name, at] of named) {
        const data = c.toData(name);
        if (data !== undefined && !names.has(data)) names.set(data, at);
      }
      for (const [name, at] of written) {
        const data = c.toData(name);
        if (data !== undefined && !writtenAt.has(data)) writtenAt.set(data, at);
      }
      for (const name of certain) {
        const data = c.toData(name);
        if (data !== undefined) certainKeys.add(data);
      }
      for (const [name, at] of [...unfielded]) {
        const data = c.toData(name);
        if (data !== undefined && c.startsField(name)) {
          unfielded.delete(name);
          if (!names.has(data)) names.set(data, at);
          certainKeys.add(data);
          if (!writtenAt.has(data)) writtenAt.set(data, at);
        } else if (c.throughHolder(name)) unfielded.delete(name);
      }
      // (A path that ends where the data is in an object written in the call, `get({ row: todo }, 'row')`, `pick({ row: todo },
      // 'row')`, where the call gives back what holds the data: the library reads no field of it there, and what is read of
      // what it gives back is followed, or said, where it is read.)
      const givenBack = holder.length && !names.size && this.diagnostics.length === saidBefore && call &&
        named.some(([name]) => c.reachesData(name)) &&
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
          c.fielded(name) &&
          ![...names].some(([other, where]) => same(where, at) && other.startsWith(`${name}.`))).map(([name]) => name));
        this.untraceable(input.expression, untracedWhy);
        return true;
      }
      return this.diagnostics.length > saidBefore;
    }
    // Strings at a place of a type parameter that takes any string (i18next's `t('title', todo)`, whose key type mentions the
    // options') of a call that gives back no data, none of them a field or near one: they name nothing of the data.
    if (call && node.kind === k.CallExpression && (names.size || unfielded.size) &&
      this.writtenKey(c, node as Ast.CallExpression, callee)) return true;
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
    const defaulted = c.recordAt ? DEFAULT_KEY_NAMES.filter((name) => !recordNamed.includes(name) &&
      typenames.some((typename) => !!this.schema.field(typename, name))) : [];
    if (c.recordAt && defaulted.length && !this.reportedKeys.has(keyOf(c.recordAt))) {
      this.reportedKeys.add(keyOf(c.recordAt));
      const fields = this.unseenFields();
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, c.recordAt,
        `Cannot tell whether "${callee}" reads ${defaulted.map((name) => `"${name}"`).join(' and ')} on "${rowsText}": the keys written beside it ` +
          `leave ${defaulted.length > 1 ? 'those fields' : 'that field'} of ${typenames.join(' | ')} out, and a package may read a key left out by its default ` +
          `name, where the compiler cannot see it. Name ${defaulted.length > 1 ? 'them' : 'it'} there too, or hand it plain rows of the fields it shows: ` +
          `${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(fields.join())}`,
        { recipe: 'plain-rows-for-the-library' });
    }
    const whole = !call && !names.size && !c.followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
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
            `and a field it shows would be missing at run time. ${c.keyPlace ? `Name the fields written out (for example ${this.keyExample(typenames)}), or hand it` : 'Hand it'} ` +
            (this.facts.isList(this.withoutNullish(rowsInside ? this.typeAt(rowsInside) : given))
              ? `plain rows of the fields it shows: ${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`
              : `a plain object of the fields it shows: { ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }.`) +
            this.unseenNote(fields.join(), 'it shows or reads'),
          { recipe: 'plain-rows-for-the-library' });
      }
    }
    // Strings written in place that the library may read the rows by (`headerName: t('title')`, see `plainOther`), where
    // the element is not said whole above, and nothing that also holds functions said them.
    if (!whole) for (const each of listOther) if (each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) this.sayListKeys(c, callee, each);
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
    if (call && !curried && !names.size && !unfielded.size && !c.followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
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
