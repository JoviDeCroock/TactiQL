/**
 * The fields a declared type names, selected on the data that flows to it, and data written into properties, patterns
 * and defaults.
 */
import type { Entry, Slot } from '../analysis-results.ts';
import type { FnNode, Target } from '../analysis-types.ts';
import { readableWithout } from '../analyze-functions.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes, type RecipeId } from '../../diagnostics/diagnostics.ts';
import type { SelectionSet } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import { LooseUses } from './loose-uses.ts';

export abstract class SelectedTypes extends LooseUses {
  /** Schema data handed whole to a place typed `any` or `unknown` (see `checkSerialized`). */
  /** Data handed whole to code that reads what it likes of it; `keyed` when that code reads it by any key (`Record<string, unknown>`). */
  protected serialized: { expression: Ast.Node; targets: readonly Target[]; keyed?: boolean }[] = [];
  /** The app's own optional members of schema data read here, by name (see `collectOwnFields`). */
  readonly ownFields = new Set<string>();
  private setIds = new Map<SelectionSet, number>();
  private selectedExpected = new Set<string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** TACTIQL1016 where the type the data is passed as is some of a schema type's fields (`Omit<Todo, 'id'>`) and includes one that takes arguments: names the field and the type, and both ways out, a Pick of what is read or the field left out (in `PassedThrough`). */
  protected abstract argumentsInTypeMessage(site: Ast.Node, type: Sync.Type, name: string, typename: string, place: { as?: string; reader?: string }): string;
  /** The recipe of TACTIQL1007 for a reason `unseen` gives (in `UnseenCode`). */
  protected abstract unseenRecipe(reason: string): RecipeId<'TACTIQL1007'>;
  /** `expression` is handed to a place typed `expected` that the compiler cannot see into (in `Sinks`). */
  protected abstract sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void;
  /** Whether a list is a part of what a `useReducer` hands its reducer (its state, an action), under any name (in `FilledContainers`). */
  protected abstract ofReducer(value: Ast.Node): boolean;
  /** What a chain of members starts at (`state` of `state.groups[0].rows`) (in `FilledContainers`). */
  protected abstract chainStart(value: Ast.Node): Ast.Node;

  protected isLoose(expected: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.constraintOf(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never | TypeFlags.NonPrimitive | TypeFlags.TypeParameter)) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return false;
    return !(type.flags & TypeFlags.Object);
  }

  /** Whether a value of the type may be `undefined`. */
  protected allowsUndefined(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).some((each) => each.flags & TypeFlags.Undefined);
  }

  /**
   * Selects on schema data what a structural type can read: each of its properties
   * that is a field of the data, recursing into object-typed properties with the
   * field's selections (through lists and nullability). A list's targets are those
   * of its items, so arrays in the expected type are looked through.
   */
  protected selectExpected(targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number, listDepth = 0,
    via: readonly string[] = []): void {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 8) {
      // (Under TACTIQL1352, a package's type that reads every field: its fix, the fields handed as a plain object, is the one.)
      const start = site.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
      this.report('error', codes.structuralDepth, site,
        `The type "${this.text(site)}" is passed as nests deeper than the compiler follows (it may be recursive). ` +
        'Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.');
      return;
    }
    // Not `getNonNullableType`: that turns a type parameter into `T & {}`.
    const type = this.constraintOf(expected);
    // `any` below the type of the place (`Promise<any>`, `{ labels: any }`): the data there is read untyped (TACTIQL1160).
    if (depth > 0 && unseen === undefined && type.flags & TypeFlags.Any && targets.length && !this.anyQuietPlace(site)) {
      this.anyInside(site);
      return;
    }
    if (this.isLoose(type)) return;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.selectExpected(targets, member, site, unseen, depth, listDepth, via);
      return;
    }
    const memo = `${targets.map((target) => this.setId(target.set)).join(',')}:${type.id}`;
    if (this.selectedExpected.has(memo)) return;
    this.selectedExpected.add(memo);

    // Lists select on their items: TypeScript only lets lists go where arrays are expected.
    if (this.facts.isList(type)) {
      for (const element of this.listItemTypes(type)) {
        this.selectExpected(targets, element, site, unseen, depth + 1, listDepth + 1, via);
      }
      return;
    }
    const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    const direct = this.facts.direct(type);
    if (direct.length && unseen === undefined) return; // stays schema data, traced where it is read
    if (direct.length === 1 && via.length && !unseen!.endsWith('.') && !targets.some((target) => this.schema.isAbstract(target.set.type))) {
      // A member of a type of some fields (`todo: Pick<Todo, 'text' | 'author'>`) that is the whole schema object: what is
      // read of it is what that type does not say. Not for a member of a union or interface (`result: SearchResult`): a
      // Pick of one of its types is no fix there.
      const member = [this.text(site), ...via].join('.');
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct[0]} data passed as "${this.text(site)}": ${unseen}. "${member}" is the whole ${direct[0]} ` +
        `there: type it with only the fields read of it, like ${via.at(-1)}: ${this.pickHint(direct[0])} with each field it reads in place of ` +
        '<field>, or pass the data to a component or function defined in this project.', { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // Data of a union or interface (`result: SearchResult`): named as such, and typed by what is read of each type it can be,
    // or narrowed where it is passed; a Pick of one of its types is not its type.
    const abstract = direct.length ? targets.map((target) => target.set.type).find((name) => this.schema.isAbstract(name)) : undefined;
    if (abstract) {
      const possible = this.schema.possibleTypes(abstract);
      const picks = possible.slice(0, 3).map((name) => this.pickHint(name)).join(' | ') + (possible.length > 3 ? ' | ...' : '');
      const recipe = this.unseenRecipe(unseen!);
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${abstract} data passed as "${this.text(site)}": ${unseen}` +
        (unseen!.endsWith('.') ? '' : `. ${abstract} can be any of ${possible.join(', ')}: pass it to a component or function defined in this ` +
          `project, or type the parameter with the fields it reads of each, like ${picks} with each field it reads in place of <field>, ` +
          'or narrow it by __typename where it is passed ' +
          'and type the parameter with the fields it reads of that type.'),
        { recipe: recipe === 'type-with-fields' ? 'type-each-type' : recipe });
      return;
    }
    if (direct.length) {
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct.join(' | ')} data passed as "${this.text(site)}": ${unseen}` +
        // A reason that says what to do (a higher-order component) is the whole message.
        (unseen!.endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, ' +
          `like ${this.pickHint(direct[0])} (a callback prop: (value: ${this.pickHint(direct[0])}) => void) with each field it reads in place ` +
          'of <field>, or pass the id.'),
        { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // A container made of the data (`new Map(todos.map(...))`, `Object.fromEntries(...)`; see `boxedTargets`) typed by
    // where it is written (`Map<string, { text: string }>`, `Record<string, { text: string }>`): what it holds is read.
    const { ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      const places = this.dataArguments(type);
      for (const argument of this.facts.typeArguments(type)) {
        // (`Iterable<T, any, any>`: an `any` that holds no data is no place of it.)
        if (argument.flags & TypeFlags.Any && !places.includes(argument)) continue;
        this.selectExpected(targets, argument, site, unseen, depth + 1, 0, via);
      }
    }
    const properties = this.checker.getPropertiesOfType(type);
    const indexes = this.checker.getIndexInfosOfType(type);
    // A type that can consume any field. Direct indexed reads of a project helper were handled at its call.
    if (!properties.length && indexes.some((info) => !this.holdsObjects(info.valueType, 0))) {
      // A record of rows (`Object.entries(byId)`) exposes its own keys. Only an
      // actual schema object can lose field reads here, including each item when
      // an array of schema objects is assigned to an array of unbounded records.
      let source: Sync.Type | undefined = this.typeAt(site);
      for (let level = 0; level < listDepth && source; level++) {
        source = this.checker.getIndexTypeOfType(this.withoutNullish(source), this.host.backend.sync.IndexKind.Number);
      }
      if (source && this.facts.direct(source).length) this.serialized.push({ expression: site, targets, keyed: true });
      // The items of a list read through index values typed `any` (`todo.steps as Partial<any>`): TACTIQL1160.
      else if (unseen === undefined && source && this.facts.isList(this.withoutNullish(source)) && indexes.some((info) => this.anyStands(info.valueType)) &&
        !this.anyQuietPlace(site)) this.anyInside(site);
      return;
    }
    for (const info of indexes) this.selectExpected(targets, info.valueType, site, unseen, depth + 1, 0, via);
    if (!properties.length) return;
    const types = this.facts.typesOfSymbols(properties);
    properties.forEach((property, index) => {
      const name = property.name;
      const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
      if (!definition) {
        if (name === '__typename') this.selectField(targets, typenames, name, site, undefined, property);
        else if (!this.schema.isFieldName(name) && this.allowsUndefined(types[index]!)) this.ownFields.add(name);
        return;
      }
      if (definition.args.length && !readableWithout(definition)) {
        // (Where TACTIQL1352 stands over it, a package's type that reads every field, `defaultValues: DeepPartial<T>`, the fix
        // is the fields handed as a plain object, said there; calling a field here is not one the user can make.)
        const start = site.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
        // A type of some of a schema type's fields (`Omit<User, 'id'>`) that includes it: said of the type the reader wrote.
        const projected = direct.length ? undefined : this.projectedFrom(properties);
        if (projected) {
          this.report('error', codes.structuralArguments, site, this.argumentsInTypeMessage(site, type, name, projected, {}), { recipe: 'pick-what-is-read' });
          return;
        }
        this.report('error', codes.structuralArguments, site,
          `"${this.text(site)}" is passed where "${name}" is read as a plain property, but ${name} takes arguments. ` +
          `Call ${name}({ ... }) here and pass the result instead.`, { recipe: 'call-and-pass' });
        return;
      }
      const child = this.selectField(targets, typenames, name, site, undefined, property);
      if (child.length) this.selectExpected(child, types[index]!, site, unseen, depth + 1, 0, [...via, name]);
    });
  }

  private setId(set: SelectionSet): number {
    let id = this.setIds.get(set);
    if (id === undefined) this.setIds.set(set, (id = this.setIds.size));
    return id;
  }

  /**
   * `holder.todo = todo`: reads of the property cannot be followed back to this
   * assignment (an object can be written anywhere), so it is a sink typed as the property.
   */
  protected storeInProperty(store: Ast.BinaryExpression): void {
    const pattern = this.skipOuter(store.left);
    if (pattern.kind === this.kind.ArrayLiteralExpression || pattern.kind === this.kind.ObjectLiteralExpression) {
      this.storeInPattern(pattern as Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, store.right);
      return;
    }
    const carried = this.carriedAt(store.right);
    if (!carried.length && !this.mayHoldSchema(store.right)) return;
    const target = this.skipOuter(store.left);
    // `list[i] = todo` into a list the code makes here: what reads the list is followed to it (see withFills),
    // or into the accumulator of a `reduce` that starts from one (`acc[todo.id] = todo`).
    if (target.kind === this.kind.ElementAccessExpression) {
      const declaration = this.declarationOf(this.skipOuter((target as Ast.ElementAccessExpression).expression));
      if (declaration?.kind === this.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
          declaration.getSourceFile().fileName === this.sourceFile.fileName && this.isContainer((declaration as Ast.VariableDeclaration).initializer!)) return;
      if (declaration?.kind === this.kind.Parameter && this.isReduceAccumulator(declaration as Ast.ParameterDeclaration)) return;
    }
    // `ref.current = todo` of a ref the compiler follows (see `heldRef`): what is read through the ref is selected where it is read.
    if (target.kind === this.kind.PropertyAccessExpression && (target as Ast.PropertyAccessExpression).name.text === 'current') {
      const ref = this.declarationOf(this.skipOuter((target as Ast.PropertyAccessExpression).expression));
      if (ref?.kind === this.kind.VariableDeclaration && this.heldRef(ref as Ast.VariableDeclaration)) return;
    }
    const expected = this.typeAt(target);
    const where = `"${this.text(target)}" is a property, and reads of a property cannot be followed back to what is assigned to it`;
    if (carried.length && this.facts.carried(expected).length) {
      this.report('error', codes.slotNotTraceable, store.right,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: ${where}. ${this.storageHint()}`, { recipe: 'keep-the-id' });
      return;
    }
    this.sink(store.right, expected, where);
  }

  /**
   * `[rows[0], holder.picked] = [first, second]`, `({ todo: holder.picked } = found)`: each member it sets, as one set by
   * itself is. Items of one list put in another order (`[rows[i], rows[j]] = [rows[j], rows[i]]`) stay its own.
   */
  private storeInPattern(pattern: Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, source: Ast.Node): void {
    const k = this.kind;
    const given = this.skipOuter(source);
    const parts = pattern.kind === k.ArrayLiteralExpression
      ? (pattern as Ast.ArrayLiteralExpression).elements.map((target, index) => ({ target: target as Ast.Node, value: given.kind === k.ArrayLiteralExpression ? (given as Ast.ArrayLiteralExpression).elements[index] : undefined }))
      : (pattern as Ast.ObjectLiteralExpression).properties.flatMap((property) => (property.kind === k.PropertyAssignment ? [{ target: (property as Ast.PropertyAssignment).initializer as Ast.Node, value: undefined }] : []));
    for (const { target, value } of parts) {
      let into = this.skipOuter(target);
      if (into.kind === k.BinaryExpression) into = this.skipOuter((into as Ast.BinaryExpression).left);
      if (into.kind === k.ArrayLiteralExpression || into.kind === k.ObjectLiteralExpression) {
        this.storeInPattern(into as Ast.ArrayLiteralExpression, value ?? source);
        continue;
      }
      if (into.kind !== k.ElementAccessExpression && into.kind !== k.PropertyAccessExpression) continue;
      const list = (node: Ast.Node) => this.text((this.skipOuter(node) as Ast.ElementAccessExpression).expression);
      const from = value && this.skipOuter(value);
      if (from?.kind === into.kind && into.kind === k.ElementAccessExpression && list(from) === list(into)) continue;
      const carried = this.carriedAt(value ?? into);
      if (!carried.length) continue;
      this.report('error', codes.slotNotTraceable, value ?? source,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: "${this.text(into)}" is set by a pattern, and reads of it cannot be followed back to what is assigned to it. ${this.storageHint()}`,
        { recipe: 'keep-the-id' });
    }
  }

  /** The function of lodash a call is of (`fill` of `_.fill(rows, todo)`), not of lodash/fp, whose functions write into nothing. */
  protected lodashCall(call: Ast.CallExpression): string | undefined {
    const from = this.isExternalCall(call) ? this.signatureOf(call).declaration : undefined;
    if (!from || !/[\\/]lodash[^\\/]*[\\/](?!fp)/.test(from.path)) return undefined;
    const name = (from.resolve() as { name?: Ast.Node } | undefined)?.name;
    // (A function held in a const, `fill: LoDashStatic['fill']` of @types/lodash-es: as the call names it.)
    return name ? this.foreignText(name) : this.calleeMember(call.expression)?.name ?? this.shortText(call.expression);
  }

  /**
   * `Object.assign(holder, ...)`, also under another name (`const { assign } = Object`), and a library's call declared to
   * give back its first argument with the others merged into it (lodash's `assign`, `merge`, `defaults`: `TObject &
   * TSource`). lodash's write into it; another library's does where the result is thrown away, and may be a copy where it
   * is used (ramda's `mergeRight`), followed where that is read.
   */
  protected mergesOnto(call: Ast.CallExpression): boolean {
    const k = this.kind;
    if (call.arguments.length < 2) return false;
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'assign' || member?.name === 'defineProperties') && this.isGlobalObject(member.receiver, 'Object')) return true;
    if ([k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(this.skipOuter(call.arguments[0]!).kind)) return false;
    if (!this.lodashCall(call) && !(this.skipOuterUp(call.parent).kind === k.ExpressionStatement && this.isExternalCall(call))) return false;
    const from = this.signatureOf(call).declaration;
    if (!from) return false;
    const resolved = from.resolve();
    if (!resolved) return false;
    const declared = this.facts.declaredSignature(resolved);
    const merged = this.checker.getReturnTypeOfSignature(declared);
    if (!(merged.flags & this.host.backend.sync.TypeFlags.Intersection)) return false;
    const parts = (merged as Sync.UnionOrIntersectionType).getTypes().map((part) => part.id);
    return [0, 1].every((at) => parts.includes(this.facts.parameterType(declared, at).id));
  }

  /**
   * `Object.assign(holder, { picked: todo })` onto an object made before it, as `holder.picked = todo` is (see
   * `storeInProperty`); data handed whole (`Object.assign(holder, todo)`) is said where it is given. Onto an object made
   * there (`Object.assign({}, todo, { done: true })`), the result is the copy, and followed where it goes.
   */
  protected assignOnto(call: Ast.CallExpression): void {
    const k = this.kind;
    const [target, ...sources] = call.arguments;
    if (!target || [k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(this.skipOuter(target).kind)) return;
    // Onto a parameter (a draft, an argument of a helper): as onto a const. But a `useReducer`'s state is the walk's
    // (`changeFrom`), the accumulator of a `reduce` what its result holds, and data handed whole to it TACTIQL1351's.
    const root = this.chainStart(target);
    let declared: Ast.Node | undefined = root.kind === k.Identifier ? this.declarationOf(root) : undefined;
    while (declared?.kind === k.BindingElement) declared = declared.parent?.parent;
    const parameter = declared?.kind === k.Parameter ? declared as Ast.ParameterDeclaration : undefined;
    if (parameter && (this.ofReducer(target) || this.isReduceAccumulator(parameter))) return;
    const where = `"${this.text(target)}" is an object made before this call, and reads of its properties cannot be followed back to what is assigned to them`;
    // `Object.defineProperties(holder, { picked: { value: todo } })`
    const described = this.calleeMember(call.expression)?.name === 'defineProperties';
    for (const source of sources) {
      const literal = this.skipOuter(source);
      const values = literal.kind === k.ObjectLiteralExpression
        ? (literal as Ast.ObjectLiteralExpression).properties.map((property) =>
          property.kind === k.PropertyAssignment ? described ? this.objectProperties((property as Ast.PropertyAssignment).initializer)?.get('value') : (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined)
        : [source];
      for (const value of values) {
        const carried = value ? this.carriedAt(value) : [];
        if (!value || (!carried.length && !this.mayHoldSchema(value))) continue;
        if (parameter && (value === source || value.parent.kind === k.SpreadAssignment) && this.facts.direct(this.typeAt(value)).length) continue;
        // Data handed whole (`Object.assign(draft, todo.details)`): its copy is followed, an object made in the call.
        const whole = value === source;
        this.report('error', codes.slotNotTraceable, value,
          `Cannot see what reads the ${carried.length ? carried.join(' | ') + ' ' : ''}data assigned here: ${where}. ` +
          (whole ? this.copyHint(source) : this.storageHint()), { recipe: whole ? 'copy-into-new' : 'keep-the-id' });
      }
    }
  }

  /**
   * The accumulator of a `reduce` callback written inline, starting from a list, record or
   * collection made there (`todos.reduce((acc, todo) => { acc[todo.id] = todo; return acc; }, {})`):
   * nothing else holds it, so what the callback puts in is what the result holds.
   */
  protected isReduceAccumulator(parameter: Ast.ParameterDeclaration, part = false): boolean {
    const k = this.kind;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || !same(fn.parameters[0], parameter) || (parameter.name.kind !== k.Identifier && !part) || parameter.dotDotDotToken) return false;
    const call = this.skipOuterUp(fn.parent);
    if (call?.kind !== k.CallExpression || !same(this.skipOuter((call as Ast.CallExpression).arguments[0]!), fn)) return false;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    const initial = (call as Ast.CallExpression).arguments[1];
    return !!member?.name?.startsWith('reduce') && !!initial && this.isListValue(member.receiver) &&
      // (`part`: a list of the object it starts as, `acc.open` of `{ open: [], done: [] }`.)
      (this.isContainer(initial) || (part && this.skipOuter(initial).kind === k.ObjectLiteralExpression));
  }

  /** How to keep schema data across renders without storing it. */
  protected storageHint(): string {
    return 'Keep the id instead (in state, a ref or a store) and look the object up in the current query data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.';
  }

  /**
   * A default parameter value is what the function gets when a caller passes nothing,
   * so the parameter's fragment is spread on it like on any argument.
   */
  protected spreadDefaults(fn: FnNode): void {
    const k = this.kind;
    const entry = this.entryOf(fn);
    if (!entry) return;
    for (const slot of entry.slots) {
      const parameter = fn.parameters[slot.index];
      if (!parameter) continue;
      let fallback: Ast.Node | undefined;
      if (!slot.path.length) fallback = parameter.initializer;
      else if (slot.path.length === 1) {
        fallback = parameter.initializer && this.objectProperties(parameter.initializer)?.get(slot.path[0]!);
        if (parameter.name.kind === k.ObjectBindingPattern) {
          const element = (parameter.name as Ast.ObjectBindingPattern).elements.find(
            (candidate) => this.nameOfProperty(candidate.propertyName ?? candidate.name) === slot.path[0],
          );
          if (element?.initializer) this.spreadDefault(element.initializer, slot, entry);
        }
      }
      if (fallback) this.spreadDefault(fallback, slot, entry);
    }
  }

  private spreadDefault(fallback: Ast.Node, slot: Slot, entry: Entry): void {
    if (!this.carriedAt(fallback).length) return;
    const value = this.resolve(fallback);
    if (!value.targets.length) this.untraceable(fallback, value.why);
    else this.addSpread(value.targets, slot, entry, fallback, undefined);
  }
}
