/**
 * Functions of the project handed by name to a package or a built-in (`todos.map(byText)`, `rowComponent={Row}`):
 * followed as if called there.
 */
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target, Value } from '../analysis-types.ts';
import { typeImport } from '../analyze-messages.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { RefetchCalls } from './refetch-calls.ts';

export abstract class HandedFunctions extends RefetchCalls {
  /**
   * Function references inside lists and objects written in the arguments, below what
   * `callInputs` lists (`schedule([{ run: show }])`, `{ tasks: [show] }`).
   */
  private nestedInputs(inputs: readonly Input[]): Input[] {
    const k = this.kind;
    const out: Input[] = [];
    const visit = (input: Input, node: Ast.Node, path: readonly string[]) => {
      const value = this.skipOuter(node);
      if (path.length && (value.kind === k.Identifier || value.kind === k.PropertyAccessExpression)) {
        out.push({ index: input.index, name: input.name, expression: node, spread: false, nested: path });
        return;
      }
      if (path.length > 4) return;
      if (value.kind === k.ArrayLiteralExpression) {
        for (const element of (value as Ast.ArrayLiteralExpression).elements) {
          if (element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression) visit(input, element, [...path, '*']);
        }
      } else if (value.kind === k.ObjectLiteralExpression) {
        for (const property of (value as Ast.ObjectLiteralExpression).properties) {
          const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
            ? this.nameOfProperty((property as Ast.PropertyAssignment).name) : undefined;
          if (name === undefined) continue;
          visit(input, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name, [...path, name]);
        }
      }
    };
    for (const input of inputs) if (!input.spread) visit(input, input.expression, []);
    return out;
  }

  /**
   * The type the callee declares for a value inside a list or object written in its
   * arguments (see `nestedInputs`), before it is instantiated: `(item: T) => void` of
   * `tasks: { run: (item: T) => void }[]`, so a callee generic in the data is told apart.
   */
  private nestedExpected(node: CallLike, input: Input, path: readonly string[]): Sync.Type | undefined {
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return undefined;
    const declaration = signature.declaration?.resolve();
    let type: Sync.Type | undefined = declaration
      ? this.facts.parameterType(this.facts.declaredSignature(declaration), input.index)
      : undefined;
    if (type && input.name !== undefined) type = this.facts.propertyType(this.withoutNullish(type), input.name);
    for (const step of path) {
      if (!type) return undefined;
      const base = this.withoutNullish(type);
      type = step === '*'
        ? (this.facts.isList(base) ? this.listItemTypes(base)[0] : undefined)
        : this.facts.propertyType(base, step);
    }
    return type;
  }

  /**
   * A function with fragments passed by reference (`todos.map(renderTodo)`,
   * `renderItem={TodoRow}`) is called with data the callee chooses, so its fragments
   * are spread on the data passed alongside it. That is only sound when the callee
   * cannot make up the data (see `callbackOf`): it is declared outside the project, or
   * generic in it. Otherwise, or when nothing alongside carries the data (a
   * higher-order component, `withBorder(TodoItem)`), it is an error.
   */
  protected spreadsByReference(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    // Reducers of subscriptions are spread on events (see `spreadReducer`).
    if (node.kind === k.CallExpression && this.operationsByCall.get(keyOf(node))) return;
    let external: boolean | undefined;
    // A generic helper of the project that calls the function with the data handed alongside is judged as a library is.
    const libraryLike = (input: Input) => (external ??= this.isExternalCallLike(node)) || this.helperCalls(node, input);
    for (const input of [...inputs, ...this.nestedInputs(inputs)]) {
      const expression = this.skipOuter(input.expression);
      if (input.spread) continue;
      // A list of functions a library made, written here or held in a const (`orderBy(todos, [property('text')])`): each one.
      const made = !input.nested && input.name === undefined && this.isCallLike(node) ? this.madeInList(expression) : [];
      if (made.length) {
        if (libraryLike(input)) for (const each of made) this.spreadPicked(node, input, each, inputs, receiver);
        continue;
      }
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression) {
        // `todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`: each function it may be.
        if (!input.nested && input.name === undefined && this.isCallLike(node) && !this.isFunctionLiteral(expression) &&
            libraryLike(input)) this.spreadPicked(node, input, expression, inputs, receiver);
        continue;
      }
      if (this.carriedAt(expression).length) continue;
      if (!input.nested && this.registryHandedOut(node, input, expression)) continue;
      // (`todos.map(format.line)` of `const format = long ? Long : Short`, one of two modules: each function it may be.)
      const held = expression.kind === k.PropertyAccessExpression && input.name === undefined && !input.nested &&
        this.mayBeOtherModule((expression as Ast.PropertyAccessExpression).expression, (expression as Ast.PropertyAccessExpression).name.text);
      const fn = held ? undefined : this.functionFromExpression(expression);
      const entry = fn && this.host.entryFor(fn);
      if (!entry) {
        // `todos.map(helpers.byText)`: a function of the project the compiler does not follow to by name is each one it may be.
        // (And one a library call made, held in a const, `const done = matches({ done: true })`: as the call written here.)
        if (!input.nested && input.name === undefined && this.isCallLike(node) &&
            (this.mayBeProjectFunction(expression) || this.madeByCall(expression)) &&
            ((external ??= this.isExternalCallLike(node)) || (!fn?.body && this.helperCalls(node, input))) && this.rowsHandedAt(node, input).length) {
          this.spreadPicked(node, input, expression, inputs, receiver, true);
        } else if (fn && !(external ??= this.isExternalCallLike(node))) {
          const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(other.expression)).map((other) => other.expression);
          this.followThroughGeneric(node, input, fn, undefined, expression, [receiver, ...others]);
        }
        continue;
      }
      // Wrapped by a higher-order component that renders it where its result is rendered.
      if (node.kind === k.CallExpression && same(this.transparentlyWrapped(node as Ast.CallExpression), input.expression)) continue;
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(other.expression)).map((other) => other.expression);
      external ??= this.isExternalCallLike(node);
      if (external) {
        // Library callees: what they call it with is what they were given. A prop or a member by name too (see `spreadHandedByName`).
        if (!this.isCallLike(node) || input.name !== undefined || input.nested) {
          this.spreadHandedByName(node, input, fn, entry, expression, [receiver, ...others], inputs.filter((other) => other !== input));
          continue;
        }
        const targets = this.rowTargets(this.union([receiver, ...others.filter((other) => !this.isFunctionLiteral(other))]));
        for (const slot of entry.slots) if (!slot.path.length) this.addSpread(targets, slot, entry, node, undefined);
        this.followHanded(node, input, fn!, entry, targets, expression);
        continue;
      }
      const context: SinkContext = { node, fn: undefined, entry: undefined };
      const declared = input.nested ? this.nestedExpected(node, input, input.nested) : this.expectedAt(context, input.index, input.name, input.expression);
      const callable = declared && this.constraintOf(this.withoutNullish(declared));
      // Typed loosely (`<F>(fn: F) => F`, `unknown`): the callee cannot call it with typed data.
      if (!callable || this.isLoose(callable)) continue;
      const signatures = this.facts.callSignaturesOf(callable);
      const callee = this.calleeText(node);
      const label = this.text(expression);
      // A project function calls it with data of fixed types: that function's side spreads
      // what it reads where it calls it (see `bindCallbacks`).
      const target = this.calleeFunction(node);
      for (const slot of entry.slots) {
        const fixed = signatures.some((signature) => {
          let expected: Sync.Type | undefined = this.facts.parameterType(signature, slot.index);
          if (this.isGenericData(expected)) return false;
          if (slot.path.length) expected = this.facts.propertyType(this.withoutNullish(expected), slot.path[0]!);
          return !expected || !this.isGenericData(expected);
        });
        if (fixed && target) continue;
        const made = fixed && node.kind === k.NewExpression ? this.symbolAt((node as Ast.NewExpression).expression)?.declarations ?? [] : [];
        if (made.length && !this.outOfSight(made)) {
          // A class of the project keeps what it is given, and its methods call it later.
          this.report('error', codes.callbackData, expression,
            `"new ${callee}()" keeps "${label}", and the compiler does not follow what the instance calls it with later, so it cannot tell ` +
            `which query to add the fields "${label}" reads to. Call "${label}" where the data is, or hand the data to the same call.`, { recipe: 'call-where-data' });
          return;
        }
        const sources = [receiver, ...others].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
        // A function, not a component, handed on with nothing that carries its data (`bus.on('open', show)`): neither a generic
        // callee (nothing to pass on) nor rendering it fits; it is called where the data is.
        if (!sources.length && !/^[A-Z]/.test(label.split('.').pop()!)) {
          this.report('error', codes.callbackData, expression,
            `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data "${label}" is called with, and the code that ` +
            `calls it is out of sight, so the compiler cannot tell which query to add the fields "${label}" reads to. Call "${label}" ` +
            `where the data is: hand "${callee}" a function written here that finds the data in a query's (by an id it is given, say) ` +
            `and calls "${label}" with it.`, { recipe: 'call-where-data' });
          return;
        }
        if (fixed) {
          this.report('error', codes.callbackData, expression,
            `"${callee}" may call "${label}" with ${slot.on} data from anywhere, and its code is out of sight, so the compiler cannot tell ` +
            `which query to add the fields "${label}" reads to. Call a function of this project whose code the compiler can see, make ` +
            `"${callee}" generic in that data (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, ` +
            `or render "${label}" where the data is.`, { recipe: 'make-callee-generic' });
          return;
        }
        if (!sources.length) {
          this.report('error', codes.callbackData, expression,
            `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data it reads, so the compiler cannot tell ` +
            `which query to add its fields to. Render "${label}" where the data is passed to it (<${label} ${slot.path[0] ?? 'data'}={...} />) ` +
            'instead of wrapping it, or pass the data to the same call.', { recipe: 'render-wrapped' });
          return;
        }
        this.addSpread(this.compatible(this.union(sources).targets, this.schema.possibleTypes(slot.on)), slot, entry, node, undefined);
      }
      this.followThroughGeneric(node, input, fn!, entry, expression, [receiver, ...others]);
    }
  }

  /**
   * A function of the project with fragments given by name to code out of sight as a prop or a member of an object
   * (react-select's `getOptionLabel={labelOf}`, `Option={TodoOption}` reading `props.data`): the package calls it with what
   * it was given beside it, as at a call's place (`todos.map(byName)`), where the package's type for it hands the data to
   * that parameter (or to its member, for a slot one member down). Was: passed over, and what it reads not fetched. When
   * nothing beside it carries the data, TACTIQL1018 at the name.
   */
  private spreadHandedByName(node: CallLike, input: Input, fn: FnNode | undefined, entry: Entry, expression: Ast.Node, others: readonly (Ast.Node | undefined)[],
    named: readonly Input[]): void {
    // Followed already by `libraryKeys`' walk: a `const` of a function literal, through its value, and a function inside an
    // object below a prop or member (`components={{ Option: TodoOption }}`, said there of another module's).
    if (!fn || this.isFunctionLiteral(fn) || input.nested || input.name === undefined) return;
    const byName = this.handedByName(node, input.index, input.name);
    if (!byName) return;
    const slots = entry.slots.flatMap((slot) => {
      const through = slot.path.length <= 1 ? byName.handed(slot.index, slot.path) : undefined;
      return through ? [{ slot, through }] : [];
    });
    if (!slots.length) return;
    const sources = others.filter((other): other is Ast.Node => !!other && (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0));
    const targets = sources.length ? this.rowTargets(this.union(sources)) : [];
    for (const { slot, through } of slots) {
      // A member the package's type does not name, that reaches the function through its own type parameter (react-window
      // 2's `rowComponent: (props: { index, style } & RowProps) => ...`): the data the code gives at that member of the prop
      // typed by the parameter (`rowProps={{ todos }}`, typed by a mapped type over it), not anything beside it.
      const rows = this.compatible(through === true ? targets : this.handedThrough(node, through, slot.path[0]!, named, byName.declared),
        this.schema.possibleTypes(slot.on));
      if (!rows.length) {
        const callee = this.calleeText(node);
        const label = this.text(expression);
        this.report('error', codes.callbackData, expression,
          `"${callee}" may call "${label}" with ${slot.on} data from anywhere: nothing passed to it alongside carries that data, and its code ` +
          `is out of sight. Pass the data to the same ${this.isCallLike(node) ? 'call' : 'element'}, or call "${label}" here with it.`,
          { recipe: 'call-where-data' });
        return;
      }
      this.addSpread(rows, slot, entry, node, undefined);
    }
  }

  /**
   * For `spreadHandedByName` and `libraryKeys`: how code out of sight hands the data to a function given by name at a
   * prop or member (`name`, of the argument at `index`). `handed(index, path)` says it for the function's parameter at
   * `index` (or its member `path[0]`): `true` where the package's declared type for it names one of the package's own type
   * parameters, which it fills with what it is given beside it (`getOptionLabel: (option: Option) => string` of
   * `Select<Option>`); the type parameter itself where the member is not named but the parameter takes the type parameter
   * whole beside what it names (`(props: { index, style } & RowProps) => ...`); undefined where neither: a type the code
   * named (a context's `value: (todo: Todo) => unknown`), or a value the package only copies.
   */
  private handedByName(node: CallLike, index: number, name: string): {
    declared: Sync.Signature; handed: (index: number, path: readonly string[]) => true | Sync.Type | undefined;
  } | undefined {
    const signature = this.signatureOf(node);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    if (!declaration) return undefined;
    const declared = this.facts.declaredSignature(declaration);
    const own = declared.typeParameters ?? [];
    if (!own.length) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const callables = this.unionMembers(this.genericMember([this.facts.parameterType(declared, index)], name)
      .map((type) => this.withoutNullish(type))).flatMap((type) => this.facts.callSignaturesOf(type));
    const handed = (at: number, path: readonly string[]): true | Sync.Type | undefined => {
      for (const callable of callables) {
        if (at >= callable.parameters.length) continue;
        const parameter = this.withoutNullish(this.facts.parameterType(callable, at));
        const type = path.length ? this.facts.propertyType(parameter, path[0]!) : parameter;
        if (type && own.some((each) => this.typeMentions(type, each, 0))) return true;
        if (type || !path.length) continue;
        const parts = parameter.flags & TypeFlags.Intersection ? (parameter as Sync.UnionOrIntersectionType).getTypes() : [parameter];
        const through = parts.find((part) => own.includes(part.id));
        if (through) return through;
      }
      return undefined;
    };
    return { declared, handed };
  }

  /**
   * For `libraryKeys`: whether a function declaration of the project with a body, given by name at a prop or a member of an
   * object argument (`rowComponent={TextRow}`), is followed where it is given (`spreadHandedByName`): the package's type
   * hands each of its reads of the data (its fragment's slots) the data given beside it, or, with no read of the data, its
   * first parameter takes what the package is given. Then what it reads is selected there, and nothing else is needed.
   */
  protected followedByName(node: CallLike, value: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return false;
    const holder = value.parent?.kind === k.JsxExpression ? value.parent.parent : value.parent;
    let place: { index: number; name: string } | undefined;
    if (holder?.kind === k.JsxAttribute && !this.isCallLike(node)) {
      const name = this.nameOfProperty((holder as Ast.JsxAttribute).name);
      if (name !== undefined) place = { index: 0, name };
    } else if ((holder?.kind === k.PropertyAssignment || holder?.kind === k.ShorthandPropertyAssignment) && holder.parent?.kind === k.ObjectLiteralExpression &&
      this.isCallLike(node)) {
      const name = this.nameOfProperty((holder as Ast.PropertyAssignment).name);
      const index = (node.arguments ?? []).findIndex((argument) => same(this.skipOuter(argument), holder.parent!));
      if (name !== undefined && index >= 0) place = { index, name };
    }
    if (!place) return false;
    const byName = this.handedByName(node, place.index, place.name);
    if (!byName) return false;
    const slots = this.host.entryFor(fn)?.slots ?? [];
    if (!slots.length) return byName.handed(0, []) !== undefined;
    return slots.every((slot) => slot.path.length <= 1 && byName.handed(slot.index, slot.path) !== undefined);
  }

  /**
   * For `spreadHandedByName`: the data given at member `member` of the prop or member beside it that the package types by
   * its type parameter `through` (`rowProps={{ todos }}` of `rowProps: ExcludeForbiddenKeys<RowProps>`, a mapped type over
   * it): where the value is an object the compiler reads, that member's; else what the whole value holds.
   */
  private handedThrough(node: CallLike, through: Sync.Type, member: string, named: readonly Input[], declared: Sync.Signature): readonly Target[] {
    const out: Target[] = [];
    for (const other of named) {
      if (other.name === undefined || other.spread || other.nested || this.isFunctionLiteral(this.skipOuter(other.expression))) continue;
      const typed = this.genericMember([this.facts.parameterType(declared, other.index)], other.name).map((type) => this.withoutNullish(type));
      if (!typed.some((type) => type.id === through.id || (type.isMappedType() && this.typeMentions(type, through.id, 0)))) continue;
      const value = this.resolve(other.expression);
      const written = value.members?.get(member);
      out.push(...this.rowTargets(written ? this.union(written) : value));
    }
    return out;
  }

  /**
   * A function of the project handed to a callee of the project generic in the data (`apply<T>(items: T[], fn: (item: T)
   * => string)`), which calls it with what is handed alongside: its parameters typed by what they read select that there,
   * as for a library call (see `followHanded`).
   */
  private followThroughGeneric(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, expression: Ast.Node, others: readonly (Ast.Node | undefined)[]): void {
    if (input.nested || input.name !== undefined || !this.isCallLike(node)) return;
    const sources = others.filter((other): other is Ast.Node => !!other && (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0));
    const resolved = this.signatureOf(node);
    const own = this.checker.isUnknownSignature(resolved) ? undefined : resolved.declaration?.resolve();
    const declaredAt = own && this.facts.parameterType(this.facts.declaredSignature(own), input.index);
    if (!sources.length || !declaredAt) return;
    const generic = (index: number) => this.unionMembers([this.withoutNullish(declaredAt)]).some((member) =>
      this.facts.callSignaturesOf(member).some((signature) => index < signature.parameters.length && this.isGenericData(this.facts.parameterType(signature, index))));
    this.followHanded(node, input, fn, entry, this.rowTargets(this.union(sources)), expression, generic);
  }

  /**
   * For `spreadPicked`: a function whose own parameters are typed loose (`(value: any) => boolean` of lodash's
   * `matches({ done: true })`, `iteratee('text')`), at a position the call declares a function taking schema data
   * (`filter`'s `ListIterateeCustom<Todo, boolean>`): it is called with that data, as the declaration says.
   */
  private looseCalledWithData(node: CallLike, input: Input, type: Sync.Type): boolean {
    const own = this.facts.callSignaturesOf(type);
    // (`(...args: any[]) => any`: a rest list of loose values is loose too.)
    const loose = (type: Sync.Type) => this.isLoose(type) || (this.facts.isList(type) && this.listItemTypes(type).every((item) => this.isLoose(item)));
    if (!own.length || !own.every((signature) => signature.parameters.every((_, index) => loose(this.facts.parameterType(signature, index))))) return false;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || input.name !== undefined) return false;
    const declared = this.facts.parameterType(signature, input.index);
    if (this.unionMembers([this.withoutNullish(declared)]).some((member) => this.facts.callSignaturesOf(member).some((callable) =>
      callable.parameters.some((_, index) => this.heldTypenames(this.facts.parameterType(callable, index)).length > 0)))) return true;
    // Resolved to an overload that takes any object there (lodash's `map(collection, iteratee?: object)`, which a function is):
    // another overload of the same function takes a function there that it calls with what the data is handed as.
    if (!this.isCallLike(node)) return false;
    const args = (node as Ast.CallExpression).arguments ?? [];
    const data = args.findIndex((argument, index) => index !== input.index && argument.kind !== this.kind.SpreadElement && this.carriedAt(argument).length > 0);
    if (data < 0) return false;
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt((node as Ast.CallExpression).expression))).some((sibling) => {
      if (input.index >= sibling.parameters.length || data >= sibling.parameters.length) return false;
      const handed = (sibling.typeParameters ?? []).filter((parameter) => this.typeMentions(this.facts.parameterType(sibling, data), parameter, 0));
      return handed.length > 0 && this.unionMembers([this.withoutNullish(this.facts.parameterType(sibling, input.index))]).some((member) =>
        this.facts.callSignaturesOf(member).some((callable) => callable.parameters.some((_, index) =>
          handed.some((parameter) => this.typeMentions(this.facts.parameterType(callable, index), parameter, 0)))));
    });
  }

  /**
   * For `spreadsByReference`: a function handed to a library call that is no name, picked or made
   * where it is passed (`todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`):
   * the fragments of each function it may be are spread on the data handed alongside, which is what the
   * library calls it with. One the compiler cannot follow is TACTIQL1055, with a function written there.
   */
  private spreadPicked(node: CallLike, input: Input, expression: Ast.Node, inputs: readonly Input[], receiver: Ast.Node | undefined, byName = false): void {
    if (this.carriedAt(expression).length) return;
    const type = this.withoutNullish(this.typeAt(expression));
    if (!this.fixedDataParameters(type).length && !this.looseCalledWithData(node, input, type) && !this.rowsHandedAt(node, input).length) return;
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression))).map((other) => other.expression);
    // (Rows that hold the data in members too, `todos.map((todo) => ({ todo }))`: see `selectHanded`.)
    const targets = this.rowTargets(this.union([receiver, ...others].filter((other): other is Ast.Node => !!other &&
      (this.carriedAt(other).length > 0 || this.heldTypenames(this.typeAt(other)).length > 0))));
    if (!targets.length) return;
    const found = this.callbacksIn(expression);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      // (Handed on by name, `todos.map(props.renderItem)`: a function written in place where the prop is given,
      // `renderItem={(todo) => ...}`, is followed there with what the component hands it, as for `todos.map((todo) =>
      // props.renderItem(todo))`; one given by its name, `renderItem={label}`, is followed here.)
      fns.push(...(byName ? binders.fns.filter((fn) => !this.writtenInPlace(fn)) : binders.fns));
      unknown ??= binders.unknown ?? (binders.overflow ? expression : undefined);
    }
    // A function another call made, whose type names what it reads (`prop('text')`): those fields, and nothing to say.
    // One that names a field the data lacks is not followed so: TACTIQL1055 below.
    const written = this.skipOuter(this.writtenValue(expression));
    if (unknown && !fns.length && same(this.skipOuter(unknown), written)) {
      const reads = this.madeReads(written);
      const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (reads && reads.every((name) => typenames.some((typename) => !!this.schema.field(typename, name)))) {
        for (const name of reads) this.selectPath(targets, typenames, [name], expression, this.calleeText(node));
        return;
      }
    }
    if (unknown) {
      const label = this.text(expression);
      const local = unknown.getSourceFile().fileName === this.file;
      const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
      const made = this.skipOuter(unknown).kind === this.kind.CallExpression;
      const count = Math.max(1, this.facts.callSignaturesOf(type)[0]?.parameters.length ?? 1);
      const names = count === 1 ? ['item'] : Array.from({ length: count }, (_, index) => String.fromCharCode(97 + index));
      const call = `(${names.join(', ')}) => cells[key](${names.join(', ')})`;
      // Made by a library from a path or a pattern (lodash's `matches({ done: true })`, `property('text')`): what it reads is
      // in what it was made with, so the function is written here instead, reading the fields by name.
      if (made && this.isExternalCall(this.skipOuter(unknown) as Ast.CallExpression)) {
        const fix = `(${names[0]}) => ${names[0]}.${this.unseenFields()[0]}`;
        this.report('error', codes.callbackUnbound, expression,
          `Cannot see which fields "${label}" reads: "${this.calleeText(node)}" calls it with schema data, but ${what} is a function a library ` +
          'makes from the arguments it is given, and what it reads of the data is in those, which the compiler does not follow. ' +
          `Write the function here, reading the fields it needs by name: \`${fix}\`.${this.unseenNote(fix)}`,
          { recipe: 'write-the-function' });
        return;
      }
      this.report('error', codes.callbackUnbound, expression,
        `Cannot see which functions "${label}" may be: "${this.calleeText(node)}" calls it with schema data, and what those functions read has to be ` +
        `added to the query, but ${what} ${made ? 'is a function that call returns, which the compiler does not follow to every function it may return' : 'may be any function'}. ` +
        `Pass a function written here that calls each function by its name, or picks it from an object or list of the project written out: \`${call}\`.`,
        { recipe: 'call-function-list' });
      return;
    }
    for (const fn of fns) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!slot.path.length) this.addSpread(this.compatible(targets, this.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
      }
      this.followHanded(node, input, fn, entry, targets, expression);
    }
  }

  /** Whether a name holds what a library call returns (`const done = matches({ done: true })`, of this module), a cast of it too. */
  private madeByCall(expression: Ast.Node): boolean {
    const value = this.skipOuter(this.writtenValue(expression));
    return value !== this.skipOuter(expression) && value.kind === this.kind.CallExpression && this.isExternalCall(value as Ast.CallExpression);
  }

  /** The functions library calls made in a list written here or held in a const of this module (`[property('text')]`). */
  private madeInList(expression: Ast.Node): readonly Ast.Node[] {
    const list = this.skipOuter(this.writtenValue(expression));
    if (list.kind !== this.kind.ArrayLiteralExpression) return [];
    return (list as Ast.ArrayLiteralExpression).elements.map((element) => this.skipOuter(element))
      .filter((element) => element.kind === this.kind.CallExpression && this.isExternalCall(element as Ast.CallExpression));
  }

  /** For `spreadPicked`: a function expression written where it is given (an argument, a prop, a property), not one held by a name. */
  private writtenInPlace(fn: FnNode): boolean {
    const k = this.kind;
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return false;
    let at: Ast.Node = fn;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.AsExpression || at.parent.kind === k.SatisfiesExpression)) at = at.parent;
    return at.parent?.kind !== k.VariableDeclaration;
  }

  /**
   * For `spreadPicked`: the fields a function another call made says by its type that it reads of what it is called
   * with. Generic in its own parameter, constrained to an object of them (ramda's `prop('text')`, typed
   * `<U extends { text?: unknown }>(obj: U) => U['text']`); or its parameter is a type parameter of the call that made it,
   * and that call names a key of it (remeda's `prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`).
   * Undefined when its type says nothing of what it reads.
   */
  private madeReads(expression: Ast.Node): readonly string[] | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const made = this.skipOuter(expression);
    if (made.kind !== k.CallExpression || !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const call = made as Ast.CallExpression;
    const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call)));
    if (signatures.length !== 1 || !signatures[0]!.parameters.length) return undefined;
    const parameter = this.facts.parameterType(signatures[0]!, 0);
    if (parameter.isTypeParameter()) {
      const constraint = parameter.getConstraint();
      if (!constraint || !(constraint.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(constraint).length) return undefined;
      const names = this.checker.getPropertiesOfType(constraint).map((property) => property.name);
      return names.length ? names : undefined;
    }
    const maker = this.signatureOf(call);
    if (this.checker.isUnknownSignature(maker) || !maker.declaration || !isExternalPath(maker.declaration.path)) return undefined;
    const resolved = maker.declaration.resolve();
    if (!resolved) return undefined;
    const declared = this.facts.declaredSignature(resolved);
    const result = this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(declared)));
    const tied = new Set((declared.typeParameters ?? []).filter((own) =>
      result.some((each) => each.parameters.length > 0 && this.typeMentions(this.facts.parameterType(each, 0), own, 0))));
    if (!tied.size) return undefined;
    const names: string[] = [];
    call.arguments.forEach((argument, index) => {
      const key = index < declared.parameters.length ? this.literalKey(this.skipOuter(argument)) : undefined;
      if (key !== undefined && this.keyPosition(this.facts.parameterType(declared, index), tied, 0)) names.push(key);
    });
    return names.length ? names : undefined;
  }

  /**
   * The parameters at which a library call calls the function handed as `input` with schema data, as its declaration
   * says once resolved here: `todos.map(f)` calls `f(todo, index, todos)`, so 0 and 2; `todos.reduce(f, '')` 1 and 3.
   */
  private rowsHandedAt(node: CallLike, input: Input): readonly number[] {
    if (input.name !== undefined || input.nested || !this.isCallLike(node)) return [];
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return [];
    const declared = this.withoutNullish(this.facts.parameterType(signature, input.index));
    const out = new Set<number>();
    for (const member of this.unionMembers([declared])) {
      for (const callable of this.facts.callSignaturesOf(member)) {
        callable.parameters.forEach((_, index) => {
          if (this.heldTypenames(this.facts.parameterType(callable, index)).length) out.add(index);
        });
      }
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * A function of the project handed where a library call calls it with schema data (`todos.map(byText)`,
   * `todos.toSorted(compare)`, `Array.from(todos, label)`) is followed as if called there with that data,
   * `todos.map((todo) => byText(todo))`: a parameter of a schema type gets a fragment (its slot, spread by the caller),
   * one typed by what it reads (`{ text: string }`, `Pick<Todo, 'text'>`, `<T extends { text: string }>`) selects
   * that, one typed unknown what it is cast to inside (else it is data handed whole: TACTIQL1096 when nothing reads it),
   * and one typed any, or with any below it (`readonly any[]` handed a list), is TACTIQL1160. `only` keeps the parameters a callee of the project calls with the data alongside.
   */
  protected followHanded(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node,
    only?: (index: number) => boolean): void {
    if (!targets.length || !fn.parameters) return;
    const { TypeFlags } = this.host.backend.sync;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature)) return;
    const declared = this.withoutNullish(this.facts.parameterType(signature, input.index));
    for (const index of this.rowsHandedAt(node, input)) {
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken || (only && !only(index))) continue;
      const handed = this.unionMembers([declared]).flatMap((member) => this.facts.callSignaturesOf(member))
        .map((callable) => this.facts.parameterType(callable, index));
      // Rows that hold the data in members (`todos.map((todo) => ({ todo })).map(fn)`, a tuple): see `selectHanded`.
      const holder = handed.length === 1 && this.holdsInMembers(handed[0]!);
      if (entry?.slots.some((slot) => slot.index === index && (!holder || !slot.path.length))) continue;
      const typenames = [...new Set(handed.flatMap((type) => this.heldTypenames(type)))];
      const rows = this.compatible(targets, typenames);
      if (!rows.length) continue;
      const own = this.constraintOf(this.typeAt(parameter));
      // Typed any, or with any below it where the data goes (`readonly any[]` given a list, `{ items: any[] }` given an
      // object holding it): as a call written out is (`anyStands`, the same test for both, given what the call hands it,
      // so a member typed any that holds no data, `{ todo: Todo; extra?: any }`, says nothing).
      if (this.anyStands(own, handed[0])) {
        if (fn.body) this.anyHanded(node, parameter, expression, handed[0]!, own);
        continue;
      }
      // (And a list whose items the parameter types unknown, cast inside: `(items[0] as { text: string })`.)
      if (holder || (handed.length === 1 && this.looseAt(handed[0]!, own, 0))) {
        this.selectHanded(node, rows, handed[0]!, own, fn, entry, index, [], expression, 0);
        continue;
      }
      if (this.facts.direct(this.withoutNullish(own)).length) continue;
      // Typed loosely (`unknown`, `object`, `{}`), each row followed into the body as `followLoose` does for a call. (Not
      // a type parameter constrained so, `T extends object`: the walk of generic helpers follows that one.)
      if (!holder && handed.length === 1 && this.looselyTyped(own) && !this.withoutNullish(this.typeAt(parameter)).isTypeParameter() && fn.body && !this.narrows(fn) && !isExternalPath(fn.getSourceFile().fileName)) {
        const items = this.facts.isList(this.withoutNullish(handed[0]!));
        const effects = parameter.name.kind === this.kind.Identifier ? this.looseEffectsOf(fn, index, [], items, 0) : undefined;
        const caller = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        const named = parameter.name.kind === this.kind.Identifier ? this.shortText(parameter.name) : `#${index + 1}`;
        const literal = this.isFunctionLiteral(this.skipOuter(input.expression));
        const name = literal ? 'the function' : `"${this.shortText(input.expression)}"`;
        if (effects && this.sayLoose(effects, { expression, typenames, targets: rows, name, typeText: this.checker.typeToString(own), list: items, fn,
          lead: `"${caller}" calls ${literal ? 'the function it is given' : name} with ${typenames.join(' | ')} data at its parameter "${named}", typed ${this.checker.typeToString(own)}` })) continue;
      }
      if (this.isLoose(own)) {
        const casts = this.castTypesOfParameter(fn, index);
        for (const cast of casts) this.selectExpected(rows, cast, expression, undefined, 0);
        if (casts.length) continue;
        if (own.flags & TypeFlags.Unknown) this.serialized.push({ expression, targets: rows });
        continue;
      }
      this.selectExpected(rows, own, expression, undefined, 0);
    }
  }

  /**
   * For `followHanded`: the objects handed as rows, the data's own or, for rows that hold it in members
   * (`todos.map((todo) => ({ todo }))`), the objects those members hold.
   */
  protected rowTargets(value: Value): readonly Target[] {
    return value.targets.length ? value.targets : this.boxedTargets(value, 0);
  }

  /** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined. */
  protected listItem(type: Sync.Type): Sync.Type | undefined {
    const list = this.withoutNullish(type);
    if (!this.facts.isList(list) || this.checker.isTupleType(list)) return undefined;
    // An intersection with a function (`$Field<readonly Comment[], ...>`) is no type reference: its list member's item.
    const items = this.listItemTypes(list);
    return items.length === 1 ? items[0] : undefined;
  }

  /**
   * Whether a parameter typed `own`, handed `given`, types loose (`unknown`, `object`) a place where the data sits below
   * the top: a member, a tuple's element, a list's item (`{ todo: unknown }`, `readonly [unknown, number]`, `unknown[]`).
   */
  protected looseAt(given: Sync.Type, own: Sync.Type, depth: number): boolean {
    const row = this.withoutNullish(given);
    const mine = this.withoutNullish(own);
    if (depth > 4 || !this.heldTypenames(row).length && !this.facts.direct(row).length) return false;
    if (this.facts.direct(row).length) return depth > 0 && this.isLoose(mine) && !(mine.flags & this.host.backend.sync.TypeFlags.Any);
    const item = this.listItem(row);
    if (item) {
      const own_item = this.listItem(mine);
      return !!own_item && this.looseAt(item, own_item, depth + 1);
    }
    if (!this.holdsInMembers(row)) return false;
    return this.checker.getPropertiesOfType(row).some((property) => {
      const at = this.facts.propertyType(row, property.name);
      const typed = this.facts.propertyType(mine, property.name);
      return !!at && !!typed && this.looseAt(at, typed, depth + 1);
    });
  }

  /** For `followHanded`: a row that is no schema object or list but holds one in its members (an object, a tuple). */
  protected holdsInMembers(type: Sync.Type): boolean {
    const row = this.withoutNullish(type);
    if (this.facts.direct(row).length || !(row.flags & this.host.backend.sync.TypeFlags.Object)) return false;
    if (this.facts.isList(row) && !this.checker.isTupleType(row)) return false;
    return this.heldTypenames(row).length > 0;
  }

  /**
   * For `followHanded`: what a parameter typed `own` reads of rows that hold the data in members, walked down the row's
   * type and the parameter's together to where the data sits (`[{ todo }].map(fn)` with `fn(box: { todo: { text: string }
   * })` reads text; `{ todo: Todo }` is its fragment there; `{ todo: unknown }` cast inside reads what the cast names).
   */
  protected selectHanded(node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined,
    index: number, path: readonly string[], expression: Ast.Node, depth: number): void {
    const { TypeFlags } = this.host.backend.sync;
    const row = this.withoutNullish(handed);
    const mine = this.withoutNullish(own);
    const item = this.listItem(row);
    const own_item = item && this.listItem(mine);
    if (depth < 4 && item && own_item && this.looseAt(item, own_item, depth + 1)) {
      this.selectHanded(node, rows, item, own_item, fn, entry, index, [...path, '[]'], expression, depth + 1);
      return;
    }
    if (depth < 4 && this.holdsInMembers(row)) {
      const properties = this.checker.getPropertiesOfType(row);
      this.facts.prefetchPropertyTypes(properties, row, mine);
      for (const property of properties) {
        const at = this.facts.propertyType(row, property.name);
        const typed = this.facts.propertyType(mine, property.name);
        if (!at || !typed || !this.heldTypenames(at).length) continue;
        this.selectHanded(node, rows, at, typed, fn, entry, index, [...path, property.name], expression, depth + 1);
      }
      return;
    }
    const here = this.compatible(rows, this.heldTypenames(row));
    if (!here.length) return;
    if (this.facts.direct(mine).length) {
      // Typed by the schema type where the data sits: the parameter's fragment there.
      for (const slot of entry?.slots ?? []) {
        const named = path.filter((name) => name !== '[]');
        if (slot.index === index && slot.path.length === named.length && slot.path.every((name, at) => name === named[at])) {
          this.addSpread(this.compatible(here, this.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
        }
      }
      return;
    }
    if (this.isLoose(mine)) {
      const casts = this.castTypesOfParameter(fn, index, path);
      for (const cast of casts) this.selectExpected(here, cast, expression, undefined, 0);
      if (!casts.length && mine.flags & TypeFlags.Unknown) this.serialized.push({ expression, targets: here });
      return;
    }
    this.selectExpected(here, own, expression, undefined, 0);
  }

  /** ` (import type { Issue } from '../graphql')`: how the module of `file` names the generated types of `type`; empty when it names none. */
  protected importNote(type: string, file: string): string {
    const line = typeImport(type, file, this.host.generatedFile, (name) => !!this.schema.schema.getType(name) && !name.startsWith('__') && !['String', 'Int', 'Float', 'Boolean', 'ID'].includes(name));
    return line ? ` (${line})` : '';
  }

  /** For `followHanded`: TACTIQL1160 for a parameter typed any, or with any below it, of a function a call calls with schema data. */
  private anyHanded(node: CallLike, parameter: Ast.ParameterDeclaration, expression: Ast.Node, handed: Sync.Type, own: Sync.Type): void {
    const type = this.checker.typeToString(handed);
    const name = this.foreignText(parameter.name);
    const callee = this.calleeText(node);
    const typed = own.flags & this.host.backend.sync.TypeFlags.Any ? 'which is typed any' :
      `which is typed ${this.checker.typeToString(own)}, where any stands for it or for data inside it`;
    const message = `"${this.shortText(expression)}" is called by "${callee}" with schema data (${type}) as "${name}", ${typed}, so the ` +
      `fields it reads from it cannot be followed back to the query and are not fetched. Type "${name}" as ${type}${this.importNote(type, parameter.getSourceFile().fileName)}.`;
    const annotation = parameter.type;
    if (!annotation) {
      this.report('error', codes.typedAny, expression, message, { recipe: 'type-parameter' });
      return;
    }
    if (annotation.getSourceFile().fileName === this.file) {
      this.report('error', codes.typedAny, annotation, message, { recipe: 'type-parameter' });
      return;
    }
    const source = annotation.getSourceFile();
    this.report('error', codes.typedAny, expression, message, {
      recipe: 'type-parameter',
      related: [this.host.locate(source.fileName, annotation.getStart(source), annotation.end, `"${name}" typed any, which to type as ${type}`)],
    });
  }

  /**
   * A list or object of functions of another module (see `importedRegistry`) whose functions take schema data, handed
   * to code out of sight (`renderTable(todos, columns)`): what they read where that code calls them is not followed from
   * here, generic in the data or not. Reported as `sink` reports it, once; true when it is.
   */
  private registryHandedOut(node: CallLike, input: Input, expression: Ast.Node): boolean {
    if (expression.kind !== this.kind.Identifier || !this.isCallLike(node) || (!this.isExternalCallLike(node) && this.calleeFunction(node))) return false;
    // (Handed to code out of sight, another module's list counts as changed (see \`listWriter\`): its literal is what matters here.)
    const declaration = this.declarationOf(expression);
    if (!declaration || !this.importedLiteral(declaration)) return false;
    // Only where the callee is declared to take functions (`columns: { cell: (row: T) => unknown }[]`): `Object.values(cells)` calls none.
    const signature = this.signatureOf(node);
    const calleeDeclaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    const declared = calleeDeclaration && this.facts.parameterType(this.facts.declaredSignature(calleeDeclaration), input.index);
    if (!declared || !this.holdsFunctions(input.name !== undefined ? this.facts.propertyType(this.withoutNullish(declared), input.name) : declared, 0)) return false;
    const type = this.withoutNullish(this.typeAt(expression));
    const items = this.facts.isList(type) ? this.listItemTypes(type).slice(0, 1) : [type];
    const takesData = items.some((item) => {
      const members = [...this.checker.getTypeOfSymbol(this.checker.getPropertiesOfType(item)), ...this.checker.getIndexInfosOfType(item).map((info) => info.valueType)];
      return members.some((member) => this.fixedDataParameters(member).length > 0);
    });
    if (!takesData) return false;
    const start = expression.getStart(this.sourceFile);
    if (!this.diagnostics.some((diagnostic) => diagnostic.code === codes.callbackUnbound && diagnostic.start === start)) {
      const callee = this.calleeTextOf(expression);
      this.report('error', codes.callbackUnbound, expression,
        `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
        `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
        `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
    }
    return true;
  }
}
