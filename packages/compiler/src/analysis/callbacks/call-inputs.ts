/**
 * What a call's input is taken for (`sinkInput`): data with its fields read by the callee's type, data compared only,
 * a list or object holding data, and calls whose callee is computed.
 */
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target } from '../analysis-types.ts';
import { CYCLE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { WholeReads } from './whole-reads.ts';

export abstract class CallInputs extends WholeReads {
  /** Whether a parameter typed `own`, handed `given`, types loose (`unknown`, `object`) a place where the data sits below the top: a member, a tuple's element, a list's item (`{ todo: unknown }`, `readonly [unknown, number]`, `unknown[]`) (in `HandedFunctions`). */
  protected abstract looseAt(given: Sync.Type, own: Sync.Type, depth: number): boolean;
  /** For `followHanded`: what a parameter typed `own` reads of rows that hold the data in members, walked down the row's type and the parameter's together to where the data sits (`[{ todo }].map(fn)` with `fn(box: { todo: { text: string } })` reads text; `{ todo: Todo }` is its fragment there; `{ todo: unknown }` cast inside reads what the cast names) (in `HandedFunctions`). */
  protected abstract selectHanded(node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined, index: number, path: readonly string[], expression: Ast.Node, depth: number): void;

  /**
   * Schema data handed through `f.call(self, todo)`, `f.apply(self, [todo])` or `Reflect.apply(f, self, [todo])` to an
   * `f` the compiler cannot see into (QA13 #9): typed `Function` or `(...args: any[]) => any` is TACTIQL1007 (`reportBlind`),
   * typed any TACTIQL1160, as the direct call is. (A function of the project is followed, or TACTIQL1055: see `spreadCallees`.)
   */
  protected checkIndirectCalls(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // (One already said of the data inside the literal, or of the literal: `{ item: todo }` is reported at `todo`.)
    const reported = (expression: Ast.Node) => this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
      diagnostic.start < expression.end && diagnostic.end > expression.getStart(this.sourceFile));
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      const indirect = member?.name === 'call' || member?.name === 'apply';
      // A copy or a literal holding the data, handed to a callee typed `Function` (`consumer({ ...todo })`): a literal
      // argument is taken apart into what it holds before `sinkInput` sees it.
      const literals: Ast.Node[] = [];
      for (const argument of call.arguments) {
        const value = this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
        if (value.kind === k.ObjectLiteralExpression || value.kind === k.ArrayLiteralExpression) literals.push(value);
      }
      if (!indirect && !literals.length) continue;
      if (call.arguments.length && this.blindCallee(this.skipOuter(call.expression))) {
        for (const value of literals) {
          const found = this.copiedData(value);
          if (found.length && !reported(value)) this.reportBlind(this.skipOuter(call.expression), value, found);
        }
        continue;
      }
      if (!indirect) continue;
      const invoked = this.invokedBy(call);
      if (!invoked) continue;
      const reflect = member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect';
      const handed = invoked.args ?? (reflect ? call.arguments.slice(2, 3) : call.arguments.slice(1, 2));
      const data = handed.flatMap((expression) => {
        const value = expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression;
        const carried = this.carriedAt(value);
        const found = carried.length ? [...carried] : this.copiedData(value);
        return found.length ? [{ expression: value, found }] : [];
      });
      if (!data.length) continue;
      const fn = this.skipOuter(invoked.fn);
      if (this.blindCallee(fn)) {
        for (const { expression, found } of data) this.reportBlind(fn, expression, found);
        continue;
      }
      if (!(this.typeAt(fn).flags & TypeFlags.Any)) continue;
      const name = this.shortText(fn);
      const how = reflect ? 'Reflect.apply()' : `.${member.name}()`;
      this.report('error', codes.typedAny, call,
        `"${name}" is typed any here (${this.whyAny(fn)}) and is handed schema data through ${how}, "${this.shortText(data[0]!.expression)}": ` +
          'typed any, what it reads cannot be followed back to the query, so those fields are not fetched. ' +
          `Give "${name}" a type that says what it reads (fix the import, declare the module's types, or annotate it), or read the fields before the call and hand those.`,
        { recipe: 'type-callee' });
    }
  }

  /** Something passed where the callee has no fragment slot: the place it lands decides what to select. */
  protected sinkInput(input: Input, context: SinkContext): void {
    if (this.givenToState(context.node) || this.testsPresence(context.node)) return;
    if (!input.spread && this.memberHandedOut(input, context)) return;
    // Landing in a rest parameter of the project's: what the function reads of its items is one
    // TACTIQL1001 there, saying how to pass the list (see `restParameterWhy`).
    // (Also where the checker names no function, a function a value of the project is, `const memoPick = memo(pick)`.)
    const called = context.fn ?? (context.node.kind === this.kind.CallExpression && input.name === undefined && this.carriedAt(input.expression).length
      ? this.onlyFunctionCalled(context.node as Ast.CallExpression) : undefined);
    const rest = called?.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) ?? -1;
    if (rest >= 0 && input.index >= rest && !isExternalPath(called!.getSourceFile().fileName) && (context.fn || this.genericRest(called!.parameters[rest]!))) {
      // Typed by a type parameter (`...items: T[]`, `...args: A`), the body says nothing of the data: its items followed
      // as a list where the type is a list of the function's own (see `followGeneric`), else said here.
      if (context.node.kind === this.kind.CallExpression && called!.body && input.name === undefined && !input.nested && this.carriedAt(input.expression).length &&
          this.genericRest(called!.parameters[rest]!)) {
        if (this.followGeneric(input, context.node as Ast.CallExpression, called!)) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
        const parameter = called!.parameters[rest]!;
        // Handed on whole, `fn(...args)` of a function the factory around it is given (`memo(pick)`, `debounce(log)`): what
        // each function bound there reads, a generic one followed with this call's arguments, a typed one as for any call.
        // (A generic one not followed to the end, or reached past other parameters, is said below.)
        const bound = this.forwardedTo(parameter, called!);
        if (bound) {
          let followed = true;
          for (const fn of bound) {
            if (!fn.body || !this.genericFlow(fn, input.index - rest, true)) continue;
            if (rest !== 0 || !this.followGeneric(input, context.node as Ast.CallExpression, fn)) followed = false;
          }
          if (followed) return;
        }
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text((context.node as Ast.CallExpression).expression)}" takes "${this.text(input.expression)}" in its rest parameter "${this.shortText(parameter.name)}", ` +
            `typed by a type parameter, and the compiler does not follow what it does with the arguments there, so what is read of the data there is not ` +
            `fetched. Read the fields before the call, or pass the data to a parameter of its own.`,
          { recipe: 'type-with-fields' });
      }
      return;
    }
    // A property the callee's type only has through an index signature (`Record<string, X>`)
    // has no declared type of its own; the checker's contextual type is the signature's.
    const expected = this.expectedAt(context, input.index, input.name, input.expression) ??
      (input.name !== undefined ? this.checker.getContextualType(input.expression as Ast.Expression) : undefined);
    const carried = this.carriedAt(input.expression);
    // A callee typed `Function` or `(...args: any[]) => any`: whatever else is read of the data, not what it reads. A copy
    // of the data (`{ ...todo }`, a rest pattern's) or an object holding it is the data handed to it (QA13 #9).
    const handed = carried.length ? carried : !context.fn && this.isCallLike(context.node) ? this.copiedData(input.expression) : [];
    if (handed.length && !context.fn && this.isCallLike(context.node) && this.reportBlind(context.node.expression, input.expression, handed)) return;
    if (!expected) {
      if (carried.length && this.isCallLike(context.node) && !this.checker.isUnknownSignature(this.signatureOf(context.node))) {
        // A reason that says what to do (a higher-order component, a type guard) is the whole message.
        if (this.unseen(context).endsWith('.')) {
          this.report('error', codes.slotNotTraceable, input.expression,
            `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(input.expression)}": ${this.unseen(context)}`,
            { recipe: this.unseenRecipe(this.unseen(context)) });
        } else {
          // No parameter takes it (a type error first): whatever reads it reads all of it, as an argument too many does.
          this.serializedIn(input.expression, 0);
        }
      }
      return;
    }
    // At a type the call names itself (`formatAll<{ details: { summary: string } }>(formats, todo)`): what it names.
    const instantiated = carried.length && !input.nested?.length && !input.spread ? this.instantiatedAt(context.node, input.index, input.name) : undefined;
    if (instantiated) this.sink(input.expression, instantiated, undefined);
    if (carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && input.name === undefined &&
        (expected.flags & this.host.backend.sync.TypeFlags.TypeParameter || !this.isLoose(expected) && this.isErased(expected)) &&
        this.facts.direct(this.typeAt(input.expression)).length &&
        this.selectIndexedParameter(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    // Handed to a function of the project at a position of its type parameters (`pluck(todos, 'done')` of `pluck<T, K extends
    // keyof T>(items: readonly T[], key: K)`): what its body reads of each item, by the keys this call gives (see `followGeneric`).
    // A callee that may be one of several generic functions of the project (`const fn = flag ? pick : other; fn(todos,
    // 'text')`, where the checker names one of them): each followed, and the data needs nothing else here only when every
    // one is accounted for.
    const several = carried.length && context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
      (!context.fn || (!!context.fn.typeParameters?.length && !this.namesItsFunction(context.node as Ast.CallExpression, context.fn)))
      ? this.genericCallees(context.node as Ast.CallExpression, input.index) : undefined;
    // (Also data whose schema objects the caller gets as fragments of its members, `todo` of `{ todo }: { todo: Pick<Todo,
    // 'author'> }`, or a class component's props so typed, which the compiler does not trace: what the body hands on out of
    // sight is said there, see `followGeneric`.)
    if (!several && (carried.length || (context.fn?.typeParameters?.length && (this.memberSlotsOf(input.expression).length || this.untracedProjection(input.expression)))) &&
        context.fn?.body &&
        context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
        this.followGeneric(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    if (several) {
      const fns = several;
      {
        let all = true;
        for (const fn of fns) all = this.followGeneric(input, context.node as Ast.CallExpression, fn) && all;
        if (all) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
      }
    }
    // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
    // `byId: Record<string, T>`): each value written in the record, walked from where the body reads values (`byId[id]`,
    // `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
    // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
    // `byId: Record<string, T>`): each value written in the record (an input of its own, by its name), walked from where the
    // body reads values (`byId[id]`, `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
    if (carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && !input.nested?.length && !input.spread) {
      const flow = this.valuesFlow(context.fn, input.index);
      if (flow) {
        if (input.name !== undefined) this.followGeneric(input, context.node as Ast.CallExpression, context.fn, context.node, flow);
        else {
          this.report('error', codes.slotNotTraceable, input.expression,
            `"${this.text((context.node as Ast.CallExpression).expression)}" takes "${this.text(input.expression)}" as a record typed by its type parameter, ` +
              'and the compiler follows the data into it only where the record is written out in the call, so what it reads there is not fetched. ' +
              'Write the record out in the call, or read the fields before the call.',
            { recipe: 'type-with-fields' });
        }
        this.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
    // A prop of a component of the project typed by its own type parameter (`<List<T> items={todos} />` of `{ items: readonly
    // T[] }`), or a member of an object a function of the project takes so (`show({ row: todo })` of `{ row: T }`): what its
    // body reads of it, walked as data given at `x: T` is (see `followGeneric`).
    if (carried.length && context.fn?.body && (!this.isCallLike(context.node) || context.node.kind === this.kind.CallExpression) &&
        input.name !== undefined && !input.nested?.length && !input.spread) {
      const flow = this.heldFlow(context.fn, input.name, this.isCallLike(context.node) ? input.index : 0);
      if (flow && this.followGeneric(input, context.node, context.fn, context.node, flow)) {
        this.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
    // Handed to a library at a position of a type parameter (`sortBy<T>(collection: List<T>, ...)`): what it reads of the
    // data is what the call's other positions of that parameter name (see `libraryKeys`).
    // Handed to a form a package makes of it (react-hook-form's `useForm`, `reset`): see `formInput`.
    if (!context.fn && this.formInput(input, context)) return;
    if (!context.fn) this.filledKeys(input, context);
    // Data typed with some of a schema type's fields that the compiler cannot trace (`this.props.todo` of a class component
    // typed `Pick<Todo, 'author'>`), handed to a library: what it reads of a whole schema object the data holds cannot be
    // selected, as for the schema type itself (see `sinkValue`).
    const untraced = !context.fn && !carried.length ? this.untracedProjectionIn(input.expression, 0) : undefined;
    if (untraced) {
      this.untraceable(untraced, undefined);
      return;
    }
    if (!context.fn && this.libraryKeys(input, context)) return;
    // Handed to a library where its type lets it read anything (`data: any[]`, `value: unknown`): see `libraryReadsAnything`.
    if (!context.fn && this.libraryReadsAnything(input, context, expected)) return;
    if (expected.flags & this.host.backend.sync.TypeFlags.Any && !input.nested?.length && this.anyParameter(context, input.index, input.expression, { prop: input.name })) return;
    // Handed to a function or component of the project at a place typed loosely (`unknown`, `object`, `{}`): followed into
    // its body, which decides (see `followLoose`).
    if ((carried.length || this.looseData(input.expression).length) && this.followLoose(input, context)) return;
    // (Data that only its loose type hid until here, `todos as unknown`: said above where it goes, or nowhere, as before.)
    if (!carried.length && !this.mayHoldSchema(input.expression)) return;
    // Handed to a function or component of the project at a type built of its own type parameter that no walk above takes
    // (`showPair([todo, 1])` of `pair: readonly [T, number]`, a Map or Set of T), where T's constraint names no field: what
    // the body reads of the data there goes by where the data came from, which the compiler does not follow, so it is said,
    // not decided by the declared type (see `fieldlessParameterIn`).
    // (Not where any stands below the place, TACTIQL1160 below.)
    if (carried.length && context.fn?.body && !input.spread &&
        !(this.holdsInMembers(this.withoutNullish(this.typeAt(input.expression))) && this.anyStands(expected, this.withoutNullish(this.typeAt(input.expression))))) {
      const path = [...(input.name !== undefined ? [input.name] : []), ...(input.nested ?? [])];
      const at = path.length ? this.expectedAtPath(context, input.index, path, input.expression) : expected;
      const parameter = at && this.fieldlessParameterIn(context.fn, at, input.index, input.name);
      // (A function that returns the data, `nodesOf(connection, into)`, and also puts it somewhere else: what its type names is read all the same.)
      if (parameter?.put && parameter.put !== 'read') this.reportEscape(parameter.put, input, context.node, context.fn);
      else if (parameter) {
        const callee = this.isCallLike(context.node) ? this.text(context.node.expression) : `<${this.shortText(context.node.tagName)}>`;
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${callee}" takes "${this.text(input.expression)}" at a type built of its type parameter "${parameter.name}", which names no field, and the ` +
            'compiler follows the data into its body only where it takes it as that type itself, a list, record or promise of it, or a member of ' +
            'an object typed so, so what it reads there is not fetched. Pass the data as one of those, or read the fields before the call.',
          { recipe: 'type-with-fields' });
        if (!parameter.put) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
      }
    }
    // Data a member, a tuple's element or a list's item holds where the parameter types it any or unknown (`key(pair)`
    // with `pair: readonly [any, number]` is TACTIQL1160; `(pair[0] as { text: string })` with unknown selects text), as
    // handed by name (`selectHanded`).
    const given = this.withoutNullish(this.typeAt(input.expression));
    if (context.fn?.body && input.name === undefined && this.isCallLike(context.node) && !this.isLoose(expected) && !this.facts.direct(given).length) {
      if (this.holdsInMembers(given) && this.anyStands(expected, given) && this.anyParameter(context, input.index, input.expression)) return;
      if (this.looseAt(given, expected, 0)) {
        const targets = this.rowTargets(this.resolve(input.expression));
        this.selectHanded(context.node, targets, given, expected, context.fn, this.host.entryFor(context.fn), input.index, [], input.expression, 0);
        return;
      }
    }
    // A parameter typed so that it says nothing (`value: object`) of a function of the project that only compares it
    // (`value === last`, `Object.is(value, last)`): nothing is read of it.
    if (carried.length && input.name === undefined && context.fn?.body && this.isLoose(expected) && this.isCallLike(context.node) &&
        this.unreplaced(context.node.expression, context.fn) && this.comparedOnly(context.fn, input.index)) return;
    // A parameter typed unknown that the function casts to what it reads (`(todo as { text: string }).text`): that is selected.
    const casts = carried.length && input.name === undefined && context.fn && this.isLoose(expected) ? this.castTypesOfParameter(context.fn, input.index) : [];
    for (const cast of casts) this.sink(input.expression, cast, undefined);
    if (casts.length) return;
    // A prop of a component of this module that spreads its props whole into a package's element (`<DataGrid {...props} />`):
    // there what it hands on is said (`spreadPassThrough`), so one cause is said once. Not into a component the code is given
    // (`<Inner {...props} />` of a higher-order component), where nothing says it.
    if (input.name !== undefined && context.fn && !this.isCallLike(context.node) && this.spreadsParameter(context.fn, input.index)) return;
    this.sink(input.expression, expected, this.unseen(context, { index: input.index, name: input.name }));
  }

  /**
   * Whether a call runs the body the checker names and no other: a function declaration or a `const` function, called by
   * its own name. A method or a member may be given another body at run time (`Fmt.prototype.format = ...`, `fmt.format = ...`).
   */
  private unreplaced(callee: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    if (this.skipOuter(callee).kind !== k.Identifier) return false;
    if (fn.kind === k.FunctionDeclaration) return true;
    const declared = this.skipOuterUp(fn.parent);
    return declared.kind === k.VariableDeclaration && this.isConstName((declared as Ast.VariableDeclaration).name);
  }

  /** Whether a function only compares a parameter (`value === last`, `Object.is(value, last)`), named and never changed. */
  private comparedOnly(fn: FnNode, index: number): boolean {
    const k = this.kind;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    return this.usesOfName(parameter.name as Ast.Identifier).every((use) => {
      let node: Ast.Node = use;
      while (node.parent?.kind === k.ParenthesizedExpression) node = node.parent;
      const parent = node.parent;
      if (parent?.kind === k.BinaryExpression) {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        return [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken].includes(operator);
      }
      return parent?.kind === k.CallExpression && this.text((parent as Ast.CallExpression).expression) === 'Object.is' &&
        (parent as Ast.CallExpression).arguments.some((argument) => same(argument, node));
    });
  }

  /**
   * A parameter whose schema data its function gets as fragments of its members (`row: Pick<Todo, 'text' | 'author'>`,
   * `props: { todo: Todo }`, a prop so typed taken out of the props, see `memberSlotsOf`), handed whole to a package's code
   * (`get(row, 'author.name')`, `pick`, a table's rows): what that code reads below a member is in no member's fragment,
   * and was missing at run time with nothing said. Said here, TACTIQL1007; read by member (`row.author.name`) it is
   * followed (see `memberHandOut`).
   */
  private memberHandedOut(input: Input, context: SinkContext): boolean {
    const { node } = context;
    const found = context.fn ? undefined : this.memberHandOut(input, node);
    if (!found) return false;
    this.reportMemberHandedOut(found.at, found.members, this.isCallLike(node) ? `${this.shortText(node.expression)}()` : `<${this.shortText(node.tagName)}>`);
    return true;
  }

  /**
   * Whether a function of this module spreads a parameter whole (`{...props}`), by its name, as the attributes of a
   * package's element (`tagComponent`), where `spreadPassThrough` says what it cannot see of it.
   */
  private spreadsParameter(fn: FnNode, index: number): boolean {
    const k = this.kind;
    const name = fn.parameters[index]?.name;
    if (!fn.body || name?.kind !== k.Identifier || fn.getSourceFile().fileName !== this.file) return false;
    const text = (name as Ast.Identifier).text;
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.JsxSpreadAttribute &&
        this.skipOuter((node as Ast.JsxSpreadAttribute).expression).kind === k.Identifier &&
        (this.skipOuter((node as Ast.JsxSpreadAttribute).expression) as Ast.Identifier).text === text &&
        this.packageCode(node.parent.parent as CallLike)) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  /**
   * Schema data handed to code outside the project at a position whose declared type is built from a type parameter
   * `T` of the signature the call resolves to (`sortBy<T>(collection: List<T>, ...iteratees)`, `useReactTable<TData>({
   * data: TData[], columns })`): the library's own types say it does not know the fields, so it reaches them only through
   * what the same call hands it in terms of `T`. A function there is called with the data (followed as any callback);
   * a string at a key position of `T` names a field (a dotted one a path), selected on the data: `T` or a type parameter
   * tied to it through a type alias (`TPath` of `GetFieldType<TObject, TPath>`), `keyof T`, an alias applied to `T`
   * (`ListIteratee<T>`, `DeepKeys<TData>`), a list of those; an object literal whose type maps over `T` names its keys.
   * A string there whose value is not known until the program runs is TACTIQL1013. True when the input is at such a
   * position (then nothing else selects on it here); false when it is not, for `sink`.
   */
  /**
   * Data at a position of a call out of sight typed by its own type parameters, each constrained to an object type that
   * names fields (`<T extends { done: boolean }>(rows: readonly T[])`, `<T extends { text: string; author?: { todos?: T[] } }>`):
   * selected as the position typed by the constraints themselves is (see `selectExpected`, which reads a type parameter
   * as its constraint, inside the constraint too). A type parameter constrained to nothing that names a field (`object`,
   * `{}`, `unknown`, an index signature alone, a union) leaves the position as it was.
   */
  protected constraintFields(at: readonly Sync.Type[], own: readonly number[], targets: readonly Target[], site: Ast.Node, context: SinkContext): void {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const found = new Map<number, Sync.Type>();
    const visit = (type: Sync.Type, depth: number): void => {
      if (depth > 6) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) found.set(type.id, type);
        return;
      }
      if (type.flags & TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) visit(member, depth + 1);
      } else if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
        for (const argument of this.facts.typeArguments(type)) visit(argument, depth + 1);
      }
    };
    for (const type of at) visit(type, 0);
    if (!found.size) return;
    // (Named in an intersection or a union too: `Base & { text: string }`, `{ done: boolean } | { text: string }`. A union
    // one of whose members names nothing, or is a list, `Record<string, X> | readonly X[]`, is not: see AP-b's rule. A member
    // no row can be, `undefined`, a string, a function with no fields, is passed over: `{ done: boolean } | undefined`.)
    const noRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.StringLike |
      TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) || (!!(type.flags & TypeFlags.Object) &&
      !this.checker.getPropertiesOfType(type).length && this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length > 0);
    const names = (type: Sync.Type, depth: number): boolean => {
      if (type.flags & TypeFlags.Object) {
        return !(depth && (this.facts.isArray(type) || this.checker.isTupleType(type))) && this.checker.getPropertiesOfType(type).length > 0;
      }
      if (depth >= 4) return false;
      if (type.flags & TypeFlags.Union) {
        const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !noRow(member));
        return members.length > 0 && members.every((member) => names(member, depth + 1));
      }
      return !!(type.flags & TypeFlags.Intersection) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => names(member, depth + 1));
    };
    for (const parameter of found.values()) {
      const constraint = this.checker.getBaseConstraintOfType(parameter);
      if (!constraint || constraint.id === parameter.id || !names(constraint, 0)) return;
    }
    const unseen = this.unseen(context);
    for (const type of at) this.selectExpected(targets, type, site, unseen, 0);
  }

  /**
   * Rows put into a package's object the compiler follows (`fuse.add(todo)`, `fuse.setCollection(todos)` on
   * `const fuse = new Fuse(rows, { keys: ['text'] })`): the package reads of them what it reads of the rows it was made of,
   * by the keys the call that made it names. That call's keys (`libraryKeys`), selected on what is put in.
   */
  private filledKeys(input: Input, context: SinkContext): void {
    const k = this.kind;
    if (input.name !== undefined || input.nested?.length || input.held || context.node.kind !== k.CallExpression) return;
    const callee = this.skipOuter((context.node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return;
    const arg = (context.node as Ast.CallExpression).arguments[input.index];
    if (!arg) return;
    // (Recorded where what holds the object is resolved.)
    let root: Ast.Node = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    while (root.kind === k.PropertyAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind === k.Identifier) this.resolve(root);
    const madeBy = this.packageFills.get(keyOf(arg));
    if (!madeBy) return;
    const made = this.makingCall(madeBy);
    if (made.kind !== k.CallExpression && made.kind !== k.NewExpression) return;
    const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
    const value = this.resolve(given);
    if (value === CYCLE || !value.targets.length) return;
    // The rows it was made of: the argument typed by what it holds (`docs` of `new Fuse(docs, options)`).
    const held = this.facts.typeArguments(this.withoutNullish(this.typeAt(made)));
    const args = (made as Ast.CallExpression).arguments ?? [];
    const index = args.findIndex((each) => {
      const expected = this.checker.getContextualType(each as Ast.Expression);
      return !!expected && this.takesIn(expected, held, true, 0) === 'direct';
    });
    // (Made of none, `new MiniSearch<Todo>({ fields: ['text'] })`: its options, typed by what it holds, are walked whole.)
    if (index < 0 && !args.length) return;
    this.libraryKeys({ index: Math.max(index, 0), name: undefined, expression: index < 0 ? made : args[index]!, spread: false,
      held: { targets: value.targets, type: this.typeAt(given), text: this.shortText(given) } }, { node: made as CallLike, fn: undefined, entry: undefined });
  }

  /**
   * Whether an object a library gives back holds the data it was handed and gives it back (lodash's `_(todo)`, whose
   * `value()` returns the todo): a method that takes no arguments and returns data of the same schema types, or a list of it.
   */
  protected givesDataBack(type: Sync.Type, typenames: readonly string[]): boolean {
    const dataOf = (returned: Sync.Type): readonly string[] => {
      let item = this.withoutNullish(returned);
      if (this.facts.isList(item)) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item);
    };
    return this.checker.getPropertiesOfType(type).some((property) =>
      this.facts.callSignaturesOf(this.withoutNullish(this.checker.getTypeOfSymbol(property))).some((signature) => {
        if (signature.parameters.length) return false;
        const data = dataOf(this.checker.getReturnTypeOfSignature(signature));
        return data.length > 0 && data.length === typenames.length && data.every((typename) => typenames.includes(typename));
      }));
  }

  /**
   * A method called on a library's wrapper kept in a const (`const wrapped = _.chain(todos)`) or in a member of an object a
   * const holds (`const state = { items: _.chain(todos) }`) that names fields by a literal: a string, a list of them or an
   * object written in the call, at a parameter typed by a type parameter or as a property name (lodash's `map('text')`).
   */
  protected keptWrapperKeys(wrapper: Ast.Node): Ast.CallExpression | undefined {
    const k = this.kind;
    let held: Ast.Node = wrapper;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const holder = held.parent;
    // The expressions that reach the wrapper: the const's name, or `state.items` of the const that holds the object.
    const reaching: Ast.Node[] = [];
    if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, held) && (holder as Ast.VariableDeclaration).name.kind === k.Identifier &&
      this.isConstName((holder as Ast.VariableDeclaration).name)) {
      reaching.push(...this.usesOf((holder as Ast.VariableDeclaration).name as Ast.Identifier));
    } else if (holder?.kind === k.PropertyAssignment && same((holder as Ast.PropertyAssignment).initializer, held)) {
      const member = this.nameOfProperty((holder as Ast.PropertyAssignment).name);
      let object: Ast.Node = holder.parent!;
      while (object.parent && this.isWrapper(object.parent)) object = object.parent;
      const declaration = object.parent;
      if (member !== undefined && declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, object) &&
        (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        for (const use of this.usesOf((declaration as Ast.VariableDeclaration).name as Ast.Identifier)) {
          const access = use.parent;
          if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) && (access as Ast.PropertyAccessExpression).name.text === member) reaching.push(access);
        }
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const keyPlace = (type: Sync.Type): boolean => this.unionMembers([type]).some((member) => {
      const item = this.facts.isList(member) ? this.listItemTypes(member)[0] ?? member : member;
      return this.unionMembers([item]).some((each) => each.isTypeParameter()) ||
        (this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.String)) && this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.Number)) &&
          this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.ESSymbol)));
    });
    for (const at of reaching) {
      let access = at.parent;
      while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
      const method = access?.parent;
      if (access?.kind !== k.PropertyAccessExpression || method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) continue;
      // Each overload of the method: a plain string where another takes a key there (`map(iteratee: string)` beside
      // `map<K extends keyof T>(key: K)`) names one too; a method with none (`search(query: string)`) names no field.
      const overloads = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt((method as Ast.CallExpression).expression)));
      const named = (method as Ast.CallExpression).arguments.some((argument, index) => {
        const value = this.skipOuter(argument);
        const literal = this.literalKey(value) !== undefined || value.kind === k.ObjectLiteralExpression || (value.kind === k.ArrayLiteralExpression &&
          (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
        return literal && overloads.some((overload) => {
          const declaration = overload.declaration?.resolve();
          const declared = declaration ? this.facts.declaredSignature(declaration) : overload;
          return index < declared.parameters.length && keyPlace(this.facts.parameterType(declared, index));
        });
      });
      if (named) return method as Ast.CallExpression;
    }
    return undefined;
  }
}
