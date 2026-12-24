/**
 * The values a member, an entry or an item may hold: object and list literals, what a function returns or yields, Map
 * entries, refs and bindings.
 */
import type { FnNode, PropertyValues } from '../analysis-types.ts';
import { ELEMENT, SAME_ELEMENTS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, MAP_READS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ListWrites } from './list-writes.ts';

export abstract class HeldValues extends ListWrites {
  /** The values an expression may pick out of a list or an object written out in the project (in `PickedValues`). */
  protected abstract pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined;
  /** The literal a `const` of another module of the project holds, when it is a list or an object written out there (`export const columns (in `PickedValues`). */
  protected abstract importedRegistry(declaration: Ast.Node): Ast.Node | undefined;

  protected jsxAttributes(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Map<string, Ast.Node> {
    const k = this.kind;
    const out = new Map<string, Ast.Node>();
    for (const attribute of node.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const { name, initializer } = attribute as Ast.JsxAttribute;
      if (name.kind !== k.Identifier || !initializer || initializer.kind !== k.JsxExpression) continue;
      const expression = (initializer as Ast.JsxExpression).expression;
      if (expression) out.set((name as Ast.Identifier).text, expression);
    }
    return out;
  }

  /** Expressions written as children of a JSX element: together they are its `children` prop. */
  protected jsxChildren(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): Ast.Node[] {
    const k = this.kind;
    if (node.kind !== k.JsxOpeningElement) return [];
    const out: Ast.Node[] = [];
    for (const child of (node.parent as Ast.JsxElement).children) {
      if (child.kind !== k.JsxExpression) continue;
      const expression = (child as Ast.JsxExpression).expression;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * What property `name` of an object may hold, as far as the object is written out in
   * this module: in a literal, the last thing that defines it (a property, a shorthand,
   * a method, what a getter returns, a key the checker types as that literal, a spread
   * of another such object), through `const` bindings, both branches of a conditional
   * and the objects a visible function of this module returns. `params`: the part of a parameter it is. `unknown`: something the
   * compiler cannot see into that may define it. `definite`: it surely defines it, so a
   * spread of it replaces what came before.
   */
  protected propertyValues(expression: Ast.Node, name: string, depth = 0, binding?: Ast.Node): PropertyValues {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues, definite: boolean): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite });
    if (depth > 8) return { ...none, unknown: node };
    if (name === ELEMENT) return this.elementValues(node, depth);
    if (node.kind === k.ObjectLiteralExpression) {
      let state = none;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          const inner = this.propertyValues((property as Ast.SpreadAssignment).expression, name, depth + 1);
          if (inner.definite) state = inner;
          else if (inner.values.length || inner.params.length || inner.unknown) state = merge(state, inner, state.definite);
          continue;
        }
        const key = (property as Ast.PropertyAssignment).name;
        let names = this.nameOfProperty(key) === undefined ? undefined : [this.nameOfProperty(key)!];
        if (!names && key?.kind === k.ComputedPropertyName) names = this.computedNames((key as Ast.ComputedPropertyName).expression);
        if (names && !names.includes(name)) continue;
        if (!names || names.length > 1) {
          // `{ [key]: f }`: may be this property, or another.
          state = merge(state, { ...none, unknown: key ?? property }, state.definite);
          continue;
        }
        if (property.kind === k.PropertyAssignment) state = { ...none, values: [(property as Ast.PropertyAssignment).initializer], definite: true };
        else if (property.kind === k.ShorthandPropertyAssignment) state = { ...none, values: [(property as Ast.ShorthandPropertyAssignment).name], definite: true };
        else if (property.kind === k.MethodDeclaration) state = { ...none, values: [property], definite: true };
        else if (property.kind === k.GetAccessor) {
          const returned = this.returnedExpressions(property as Ast.GetAccessorDeclaration);
          state = returned ? { ...none, values: returned, definite: true } : { ...none, unknown: property, definite: true };
        }
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const a = this.propertyValues(conditional.whenTrue, name, depth + 1);
      const b = this.propertyValues(conditional.whenFalse, name, depth + 1);
      return merge(a, b, a.definite && b.definite);
    }
    if (node.kind === k.BinaryExpression) {
      // `(long && Long) || Short`: either side; of `&&`, the right one (the left one is empty where it is the value).
      const { left, right, operatorToken } = node as Ast.BinaryExpression;
      if (operatorToken.kind === k.AmpersandAmpersandToken || operatorToken.kind === k.CommaToken) return this.propertyValues(right, name, depth + 1);
      if (operatorToken.kind === k.BarBarToken || operatorToken.kind === k.QuestionQuestionToken) {
        const a = this.isNullish(left) ? none : this.propertyValues(left, name, depth + 1);
        const b = this.propertyValues(right, name, depth + 1);
        return merge(a, b, b.definite && (a.definite || this.isNullish(left)));
      }
    }
    if (node.kind === k.NewExpression) {
      // `new Circle()`: the member of that name of the class, or of the nearest class of the project it extends,
      // and what the project writes there afterwards (`r.render = f`, `Circle.prototype.render = f`, a prototype set).
      const classes = this.classesOf(this.skipOuter((node as Ast.NewExpression).expression));
      const found = this.classMember(classes, name);
      if (found) {
        // `render = (todo) => ...`: a field each instance holds itself, which nothing written onto a prototype reaches.
        const own = found !== 'unknown' && !Array.isArray(found) && (found as Ast.Node).parent?.kind === k.PropertyDeclaration;
        const written = this.writtenMembers(node as Ast.NewExpression, name, depth, binding, own);
        if (found === 'unknown') return { ...none, unknown: node };
        // A constructor (including one reached through super) can replace the instance.
        // Its methods need not be the ones the class declares.
        let unknown = written.unknown;
        for (const cls of classes) {
          unknown ??= cls.members.find((member) => member.kind === k.Constructor &&
            this.returnedExpressions(member as Ast.ConstructorDeclaration)?.some((expression) => this.skipOuter(expression).kind !== k.ThisKeyword));
        }
        return { ...none, values: [...(Array.isArray(found) ? found : [found as Ast.Node]), ...written.values], unknown, definite: !written.values.length && !unknown };
      }
    }
    if (node.kind === k.CallExpression) {
      // `Object.assign({ n: 1 }, { render })`: the last of the objects merged that has it.
      const assign = this.calleeMember((node as Ast.CallExpression).expression);
      if (assign?.name === 'assign' && this.isGlobalObject(assign.receiver, 'Object')) {
        let state: PropertyValues = none;
        for (const arg of [...(node as Ast.CallExpression).arguments].reverse()) {
          if (arg.kind === k.SpreadElement) return { ...none, unknown: node };
          const inner = this.propertyValues(arg, name, depth + 1);
          state = merge(state, inner, inner.definite);
          if (inner.definite) return state;
        }
        return state;
      }
      // `makeOptions()`, `columnsOf()` of another module: what the objects the function returns hold.
      const held = this.returnedHolds(node as Ast.CallExpression, name, depth);
      if (held) return held;
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, name] }] };
    // `instances.shared` of `import * as instances`: the `const` of that module it names.
    if (node.kind === k.PropertyAccessExpression && this.isNamespaceImport(this.skipOuter((node as Ast.PropertyAccessExpression).expression))) {
      const foreign = this.foreignHeld(this.declarationOf((node as Ast.PropertyAccessExpression).name), node, name, depth);
      if (foreign) return foreign;
    }
    // A module itself (`Short` of `import * as Short`, one of `long ? Long : Short`): the function it exports under that name.
    const exported = this.moduleFunction(node, name);
    if (exported) return { ...none, values: [exported], definite: true };
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const held = this.heldValues(declaration as Ast.VariableDeclaration, name, depth);
        if (held) return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
      }
      const foreign = this.foreignHeld(declaration, node, name, depth);
      if (foreign) return foreign;
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, name, depth + 1);
      // The state of `useState`, a computed key in a pattern: what it may hold.
      const bound = declaration && declaration.getSourceFile().fileName === this.file ? this.boundValues(declaration, depth) : undefined;
      if (bound) {
        let state: PropertyValues = { ...none, params: bound.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: bound.unknown };
        for (const value of bound.values) state = merge(state, this.propertyValues(value, name, depth + 1), false);
        return state;
      }
      // `const [head] = columns`, `for (const column of columns)`: what is there in the list or object.
      const source = declaration && declaration.getSourceFile().fileName === this.file &&
        (declaration.kind === k.BindingElement || declaration.kind === k.VariableDeclaration) ? this.bindingSource(declaration) : undefined;
      if (source && !('param' in source)) {
        // (What it cannot see into is reported at the name, where it is used.)
        const found = this.valuesAlong(source.expression, [...source.path, name], depth + 1);
        return found.unknown ? { ...found, unknown: node } : found;
      }
    }
    // `columns[i].cell`, `cellByKey[key]`, `columns.find(...)!.cell`, `config.columns`: the property of each value it may pick.
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, name] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.propertyValues(value, name, depth + 1), false);
      return state;
    }
    // Anything else may define it when its type has it, or says nothing about it (`any`).
    const type = this.withoutNullish(this.typeAt(node));
    const loose = !!(type.flags & (this.host.backend.sync.TypeFlags.Any | this.host.backend.sync.TypeFlags.Unknown));
    return loose || this.facts.propertySymbol(type, name) ? { ...none, unknown: node } : none;
  }

  /**
   * What a `const` another module declares holds at a name (`export const shared = new Base()`, imported, re-exported
   * or read through a namespace), asked of that module (`heldValues`), for `propertyValues`. Writes onto it may be in any
   * module, also one this module does not reach through imports (`Object.setPrototypeOf(shared, Done.prototype)` there):
   * the result depends on all of them. Undefined for any other declaration.
   */
  private foreignHeld(declaration: Ast.Node | undefined, node: Ast.Node, name: string, depth: number): PropertyValues | undefined {
    if (declaration?.kind !== this.kind.VariableDeclaration) return undefined;
    const file = declaration.getSourceFile().fileName;
    if (file === this.file || isExternalPath(file)) return undefined;
    const held = this.host.heldValues(declaration as Ast.VariableDeclaration, name, depth);
    if (!held) return undefined;
    this.typeDispatched = true;
    return held.unknown && same(held.unknown, (declaration as Ast.VariableDeclaration).name) ? { ...held, unknown: node } : held;
  }

  /**
   * The function of the project a module exports as `name`, of an expression that is the module: a namespace import, a
   * module re-exported under a name (`export * as Short`), `await import('./short')`. Not a variable that holds one: what
   * it is set to says which (its type is one module's where they export the same).
   */
  private moduleFunction(node: Ast.Node, name: string): FnNode | undefined {
    const k = this.kind;
    const loaded = node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword;
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && !loaded) return undefined;
    const { SymbolFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    const module = loaded ? this.checker.getAwaitedType(type) : type;
    if (!((module?.getSymbol()?.flags ?? 0) & SymbolFlags.ValueModule)) return undefined;
    if (!loaded) {
      const named = this.symbolAt(node.kind === k.Identifier ? node : (node as Ast.PropertyAccessExpression).name);
      const symbol = named && named.flags & SymbolFlags.Alias ? this.facts.aliased(named) : named;
      if (!((symbol?.flags ?? 0) & SymbolFlags.ValueModule)) return undefined;
    }
    const member = this.facts.propertySymbol(module!, name);
    const symbol = member && member.flags & SymbolFlags.Alias ? this.facts.aliased(member) : member;
    const fn = this.functionFromDeclaration((symbol?.valueDeclaration ?? symbol?.declarations[0])?.resolve(), 1);
    return fn && !isExternalPath(fn.getSourceFile().fileName) ? fn : undefined;
  }

  /**
   * Whether a value that is a module of the project (`let m = Short`, `modules.get(key)!`) may be another one than its type
   * names: where this module imports a second one whole that exports a function as `name` too, the checker takes the one
   * type for both when they export the same.
   */
  protected mayBeOtherModule(receiver: Ast.Node, name: string): boolean {
    const k = this.kind;
    const { SymbolFlags, TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(receiver));
    const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const modules = parts.filter((part) => (part.getSymbol()?.flags ?? 0) & SymbolFlags.ValueModule);
    const own = modules[0]?.getSymbol();
    if (!own || this.moduleFunction(this.skipOuter(receiver), name)) return false;
    if (modules.length > 1) return true;
    return this.sourceFile.statements.some((statement) => {
      const bindings = statement.kind === k.ImportDeclaration ? (statement as Ast.ImportDeclaration).importClause?.namedBindings : undefined;
      if (bindings?.kind !== k.NamespaceImport) return false;
      const other = this.typeAt((bindings as Ast.NamespaceImport).name);
      return other.getSymbol()?.id !== own.id && !!this.facts.propertySymbol(other, name);
    });
  }

  /** Whether an expression is the name of a namespace import (`import * as instances from './instances'`). */
  private isNamespaceImport(node: Ast.Node): boolean {
    if (node.kind !== this.kind.Identifier) return false;
    const symbol = this.symbolAt(node);
    return !!symbol?.declarations.some((handle) => handle.resolve()?.kind === this.kind.NamespaceImport);
  }

  /**
   * What a `const` of this module holds at a name, for `propertyValues` here and in modules that import it: what
   * its initializer holds (a ref's: what it is made with and what is assigned to it). Unknown (its name) where this
   * module writes into it, or another module may (an exported registry another module fills). Undefined for any
   * other declaration.
   */
  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
    // `ref.current` of `const ref = useRef(renderDone)`: what it is made with, and what is assigned to it.
    const ref = name === 'current' ? this.refValues(variable) : undefined;
    if (ref) return ref;
    // An object this module writes into (`cells.done = ...`), or another module may (`registry.cell = ...` there):
    // see `importedRegistry`. What it holds is not all written in its literal.
    // (Not a write onto an instance made here that `writtenMembers` follows: `const r = new Base(); r.render = f`, in any
    // module and through any name of its type, also a function it is handed to that sets its prototype.)
    const made = this.skipOuter(variable.initializer).kind === this.kind.NewExpression;
    if (this.assignedWrite(variable, made) ||
      (!made && variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable))) {
      return { values: [], params: [], unknown: variable.name, definite: false };
    }
    return this.propertyValues(variable.initializer, name, depth + 1, variable);
  }

  /**
   * The elements a list may hold, for `propertyValues` with `ELEMENT`: those of an array
   * literal (and of arrays spread into it), of a `const` holding one, of either branch
   * of a conditional, and any element of a parameter path. Anything else is unknown.
   */
  /**
   * What the values a function of the project returns hold at `name` (`ELEMENT`: a list's
   * items), asked of the function's own module (see `returnedValues`). Undefined for a call
   * of a library function, of several functions, or of one whose every way out is no `return`.
   */
  private returnedHolds(call: Ast.CallExpression, name: string, depth: number): PropertyValues | undefined {
    if (this.isExternalCall(call)) return undefined;
    const [fn, ...others] = this.calleeBodies(call);
    if (!fn || others.length) return undefined;
    const back = this.handedBack(call, fn);
    if (back) return this.propertyValues(back, name, depth + 1);
    return fn.getSourceFile().fileName === this.file ? this.returnedValues(fn, name, depth) : this.host.returnedValues(fn, name, depth);
  }

  /**
   * The argument a call gives back: `const defineCells = <T>(cells: T) => cells`, a function that does nothing with a
   * parameter but return it (the one place its body names it).
   */
  private handedBack(call: Ast.CallExpression, fn: FnNode): Ast.Node | undefined {
    const k = this.kind;
    if (!fn.body || (fn as Ast.FunctionDeclaration).asteriskToken || (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return undefined;
    const [returned, ...others] = this.returnedExpressions(fn) ?? [];
    const name = returned && !others.length ? this.skipOuter(returned) : undefined;
    if (name?.kind !== k.Identifier) return undefined;
    const { text } = name as Ast.Identifier;
    const index = fn.parameters.findIndex((parameter) => parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === text);
    const parameter = fn.parameters[index];
    if (!parameter || parameter.initializer || parameter.dotDotDotToken) return undefined;
    let uses = 0;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === text) uses++;
      node.forEachChild(visit);
    };
    visit(fn.body);
    const given = call.arguments.slice(0, index + 1);
    return uses === 1 && given.length > index && !given.some((argument) => argument.kind === k.SpreadElement) ? given[index] : undefined;
  }

  /**
   * What the values a function of this module returns hold at `name` (`ELEMENT`: a list's
   * items), as `propertyValues` finds it. Its own parameters mean nothing where it is called:
   * a value read through one is unknown.
   */
  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    // A generator's items are what it yields (`yield A`, and the items of `yield* list`), not what it returns.
    if ((fn as Ast.FunctionDeclaration).asteriskToken) return this.yieldedValues(fn, name, depth);
    const returned = this.returnedExpressions(fn);
    if (!returned) return undefined;
    let state: PropertyValues | undefined;
    for (const value of returned) {
      const inner = this.propertyValues(value, name, depth + 1);
      const found: PropertyValues = inner.params.length ? { values: [], params: [], unknown: value, definite: false } : inner;
      state = state ? { values: [...state.values, ...found.values], params: [], unknown: state.unknown ?? found.unknown, definite: state.definite && found.definite } : found;
    }
    return state ?? { values: [], params: [], unknown: undefined, definite: false };
  }

  /** For `returnedValues`: the items a generator yields (`ELEMENT`); anything else it hands out is unknown. */
  private yieldedValues(fn: FnNode, name: string, depth: number): PropertyValues {
    const k = this.kind;
    const state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    if (name !== ELEMENT || !fn.body) return { ...state, unknown: fn };
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.YieldExpression) {
        const yielded = node as Ast.YieldExpression;
        if (!yielded.expression) return;
        if (yielded.asteriskToken) {
          const inner = this.propertyValues(yielded.expression, ELEMENT, depth + 1);
          state.values.push(...inner.values);
          // Its own parameters mean nothing where it is called (see `returnedValues`).
          state.unknown ??= inner.params.length ? yielded.expression : inner.unknown;
        } else state.values.push(yielded.expression);
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return state;
  }

  private elementValues(node: Ast.Node, depth: number): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    if (node.kind === k.ArrayLiteralExpression) {
      let state = none;
      for (const element of (node as Ast.ArrayLiteralExpression).elements) {
        if (element.kind === k.SpreadElement) state = merge(state, this.propertyValues((element as Ast.SpreadElement).expression, ELEMENT, depth + 1));
        else if (element.kind !== k.OmittedExpression) state = merge(state, { ...none, values: [element] });
      }
      return state;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return merge(this.propertyValues(conditional.whenTrue, ELEMENT, depth + 1), this.propertyValues(conditional.whenFalse, ELEMENT, depth + 1));
    }
    const param = this.paramPathOf(node);
    if (param) return { ...none, params: [{ ...param, path: [...param.path, ELEMENT] }] };
    // `[...handlers]`, `for (const [key, fn] of handlers)` of a `const` Map written out: its pairs as written.
    if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
      const pairs = this.mapValues(node, undefined, 'pair');
      if (pairs) return pairs;
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.initializer && this.isConstName(variable.name) && !this.mutatedList(variable) &&
            !(variable.name.kind === this.kind.Identifier && this.exportedAs(variable) !== undefined && this.host.listWriter(variable))) {
          return this.propertyValues(variable.initializer, ELEMENT, depth + 1);
        }
      }
      const registry = declaration && this.importedRegistry(declaration);
      if (registry) return this.propertyValues(registry, ELEMENT, depth + 1);
    }
    if (depth < 8 && node.kind === k.CallExpression) {
      const derived = this.derivedElements(node as Ast.CallExpression, depth);
      if (derived) return derived;
      // `useColumns()`, `sortersOf()` of another module: the items of the lists the function returns.
      const held = this.returnedHolds(node as Ast.CallExpression, ELEMENT, depth);
      if (held) return held;
    }
    const picked = this.pickedValues(node, depth);
    if (picked) {
      let state: PropertyValues = { ...none, params: picked.params.map((param) => ({ ...param, path: [...param.path, ELEMENT] })), unknown: picked.unknown };
      for (const value of picked.values) state = merge(state, this.elementValues(this.skipOuter(value), depth + 1));
      return state;
    }
    // Any other list, Map, Set or iterator: what it hands out is out of sight. (Not "nothing": a call of what it holds
    // would select nothing then, see `spreadCallees`.)
    return this.isListValue(node) || this.isIterable(node) ? { ...none, unknown: node } : none;
  }

  /** Whether a value may hand out items when iterated, other than a string: a Map, a Set, an iterator, a generator, anything with `[Symbol.iterator]`. */
  protected isIterable(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => {
      if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      if (member.flags & TypeFlags.StringLike || !(member.flags & TypeFlags.Object)) return false;
      return this.checker.getPropertiesOfType(member).some((property) => /^__@(?:iterator|asyncIterator)\b/.test(property.name) || property.name === 'next');
    });
  }

  /**
   * The elements of a list another one is made from, for `elementValues`: the same
   * elements (`filter`, `slice`, `toSorted`, `concat`, `Array.from(list)`, ...), what the
   * callback of `map` returns (`columns.map((column) => column.cell)`, whose parameter
   * is followed to the list's elements by `bindersOf`), the values of an object
   * (`Object.values(cellByKey)`). Undefined for any other call.
   */
  private derivedElements(call: Ast.CallExpression, depth: number): PropertyValues | undefined {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const merge = (a: PropertyValues, b: PropertyValues): PropertyValues =>
      ({ values: [...a.values, ...b.values], params: [...a.params, ...b.params], unknown: a.unknown ?? b.unknown, definite: false });
    const mapped = (list: Ast.Node, callback: Ast.Node | undefined): PropertyValues => {
      const fn = callback && this.skipOuter(callback);
      if (!fn) return this.propertyValues(list, ELEMENT, depth + 1);
      const returned = this.isFunctionLiteral(fn) ? this.returnedExpressions(fn) : undefined;
      return returned ? { ...none, values: returned } : { ...none, unknown: fn };
    };
    const member = this.calleeMember(call.expression);
    if (!member?.name) return undefined;
    if (this.isGlobalObject(member.receiver, 'Object')) {
      const [object] = call.arguments;
      if (!object || call.arguments.length !== 1) return undefined;
      if (member.name === 'values') return this.objectValues(object, depth);
      // `Object.keys`: strings.
      if (member.name === 'keys') return none;
      return undefined;
    }
    if (this.isGlobalObject(member.receiver, 'Array') && member.name === 'from' && call.arguments[0]) {
      return mapped(call.arguments[0], call.arguments[1]);
    }
    // `handlers.values()`, `handlers.entries()`, `handlers.keys()` of a `const` Map written out.
    if ((member.name === 'values' || member.name === 'entries' || member.name === 'keys') && !call.arguments.length) {
      const held = this.mapValues(member.receiver, undefined, member.name === 'values' ? 1 : member.name === 'keys' ? 0 : 'pair');
      if (held) return held;
    }
    if (!this.isListValue(member.receiver)) return undefined;
    // `list.values()`: its elements; `list.keys()`: numbers. (`list.entries()`: pairs, see `valuesAlong`.)
    if (member.name === 'values' && !call.arguments.length) return this.propertyValues(member.receiver, ELEMENT, depth + 1);
    if (member.name === 'keys' && !call.arguments.length) return none;
    if (SAME_ELEMENTS.has(member.name)) {
      let state = this.propertyValues(member.receiver, ELEMENT, depth + 1);
      if (member.name === 'concat') {
        for (const arg of call.arguments) {
          state = merge(state, this.isListValue(arg) ? this.propertyValues(arg, ELEMENT, depth + 1) : { ...none, values: [arg] });
        }
      }
      return state;
    }
    if (member.name === 'map') return mapped(member.receiver, call.arguments[0]);
    return undefined;
  }

  /**
   * `Object`, `Array`, `Promise`, `undefined`: the global of that name, not a binding of the project's (a parameter named
   * `undefined`, a local `JSON`) or an import of a package's (`import { Promise } from 'bluebird'`). The name's value is
   * declared by no file (`undefined`), or by a library's at the global scope: a default lib, the DOM's, `@types/node`'s.
   * By the value's declaration (`declare var Promise`), so a project's `declare global { interface Promise<T> }` does not
   * make it the project's. Not resolved to a node: what the checker says of the name, in this file (QA13 #3, #17).
   */
  protected isGlobalObject(node: Ast.Node, name: string): boolean {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.Identifier || (inner as Ast.Identifier).text !== name) return false;
    const symbol = this.symbolAt(inner);
    if (!symbol) return true;
    // Imported: a module's export, which an identifier reaches only by an import.
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) return false;
    const handle = symbol.valueDeclaration ?? symbol.declarations[0];
    return !handle || isExternalPath(handle.path);
  }

  /** What any property of an object may hold: each property its type has, as `propertyValues` finds it. */
  protected objectValues(object: Ast.Node, depth: number): PropertyValues {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(object));
    let state: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Properties the type does not list (an index signature, `any`) may hold anything.
    if (this.isLoose(type) || type.flags & (TypeFlags.Any | TypeFlags.Unknown) ||
        this.checker.getIndexInfosOfType(type).length) state.unknown = object;
    for (const property of this.checker.getPropertiesOfType(type)) {
      const found = this.propertyValues(object, property.name, depth + 1);
      state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
    }
    return state;
  }

  /**
   * What a `const` Map of this module written out with its entries holds under the keys an
   * expression may be (`byName.get(kind)` of `new Map([['text', renderText], ['done',
   * renderDone]])`): the values of the entries with one of those keys, of every entry when
   * the compiler cannot tell the key. Unknown for a Map that is changed or handed on (`set`,
   * `delete`, passed to a function, exported) or written another way; undefined for a
   * receiver that is no such `const`.
   */
  /** `unknown` for `mapValues`, `refValues`, `boundValues`, remembering why for the error (see `reportUnresolved`). */
  private lostKept(node: Ast.Node, why: string): PropertyValues {
    this.keptLost.set(keyOf(node), why);
    return { values: [], params: [], unknown: node, definite: false };
  }

  /** Where a name is used, for `lostKept`: `"ref" is handed on at a.ts:3:5 (\`keep(ref)\`)`. */
  protected usedAt(name: string, how: string, node: Ast.Node): string {
    return `"${name}" is ${how} at ${this.host.position(node)} (\`${this.foreignText(node)}\`)`;
  }

  protected mapValues(receiver: Ast.Node, key: Ast.Node | undefined, part: 0 | 1 | 'pair' = 1): PropertyValues | undefined {
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const entries = this.constMapEntries(receiver);
    if (!entries || !('pairs' in entries)) return entries;
    const keys = key && this.keysOf(key, key, false);
    const out: PropertyValues = { ...none, values: [] };
    for (const { pair, key: literal, parts } of entries.pairs) {
      if (keys && literal !== undefined && !keys.includes(literal)) continue;
      out.values.push(part === 'pair' ? pair : parts[part]!);
    }
    return out;
  }

  /**
   * The entries of a `const` Map of the project written out (`new Map([['text', renderText], ...])`) that only reads
   * use (`get`, `has`, `size`, what lists its entries, iterating it: `for…of`, a spread, `Array.from`), here or, exported,
   * in every module that can name it: each pair as written, with its key when that is a literal. `unknown` (with why)
   * for one changed, handed on or not written out; undefined for anything that is no such `const`.
   */
  protected constMapEntries(receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const node = this.skipOuter(receiver);
    // Its name, or `defs.handlers` of `import * as defs`.
    const named = node.kind === k.Identifier ? node
      : node.kind === k.PropertyAccessExpression && this.isNamespaceImport(this.skipOuter((node as Ast.PropertyAccessExpression).expression))
        ? (node as Ast.PropertyAccessExpression).name : undefined;
    const variable = named && this.declarationOf(named);
    if (variable?.kind !== k.VariableDeclaration) return undefined;
    const home = variable.getSourceFile().fileName;
    const foreign = home !== this.file;
    if (foreign && isExternalPath(home)) return undefined;
    const { initializer, name } = variable as Ast.VariableDeclaration;
    const made = initializer && this.skipOuter(initializer);
    if (made?.kind !== k.NewExpression || name.kind !== k.Identifier || !this.isConstName(name) ||
        !this.isGlobalObject((made as Ast.NewExpression).expression, 'Map')) return undefined;
    const [list, ...more] = (made as Ast.NewExpression).arguments ?? [];
    const entries = list && this.skipOuter(list);
    const label = (name as Ast.Identifier).text;
    if (more.length || entries?.kind !== k.ArrayLiteralExpression) return this.lostKept(made, `${this.usedAt(label, 'made', made)} of entries the compiler does not see written out`);
    // Only read: `get`, `has`, `size`, and what lists its entries; here, or (exported) in every module that can name it.
    const exported = foreign || this.exportedAs(variable as Ast.VariableDeclaration) !== undefined;
    // (What another module does with it is part of what it holds, also one this module does not import.)
    if (exported) this.typeDispatched = true;
    const use = exported ? this.host.mapUse(variable as Ast.VariableDeclaration) : this.mapUseIn(variable as Ast.VariableDeclaration);
    if (use === 'unseen') return { ...none, unknown: node };
    if (use) return this.lostKept(use.node, `${this.usedAt(label, use.changed ? 'changed' : 'handed on', use.node)}, so the functions it holds are not all the ones written where it is declared`);
    const pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] = [];
    for (const element of (entries as Ast.ArrayLiteralExpression).elements) {
      const pair = this.skipOuter(element);
      const parts = pair.kind === k.ArrayLiteralExpression ? (pair as Ast.ArrayLiteralExpression).elements : undefined;
      if (!parts || parts.length !== 2 || parts.some((part) => part.kind === k.SpreadElement)) return this.lostKept(element, `${this.usedAt(label, 'given an entry', element)} the compiler does not see written out`);
      const written = this.skipOuter(parts[0]!);
      const key = written.kind === k.StringLiteral || written.kind === k.NoSubstitutionTemplateLiteral || written.kind === k.NumericLiteral
        ? (written as Ast.StringLiteral).text : undefined;
      pairs.push({ pair, key, parts });
    }
    return { pairs };
  }

  /** Whether an expression is iterated where it is written, and only read: `for (… of it)`, `[...it]`, `Array.from(it)` (whose mapping function is followed like any callback). */
  private iteratedAt(reference: Ast.Node): boolean {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.ForOfStatement) return same((parent as Ast.ForOfStatement).expression, node);
    if (parent.kind === k.SpreadElement) return parent.parent?.kind === k.ArrayLiteralExpression;
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
      const member = this.calleeMember((parent as Ast.CallExpression).expression);
      return member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array');
    }
    return false;
  }

  /**
   * The first use of a `const` Map in this module that is not a read (`get`, `has`, `size`, what lists its entries, an
   * `export { handlers }`): a call that changes it (`set`, `delete`, `clear`), or where it is handed on. `unseen` when
   * the compiler cannot list its names here. For `mapValues`, here and (`Host.mapUse`) in the modules that can name it.
   */
  mapUseIn(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    const k = this.kind;
    const references = this.namesOf(variable);
    if (!references) return 'unseen';
    for (const reference of references) {
      const parent = reference.parent;
      if (parent?.kind === k.ExportSpecifier) continue;
      const method = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, reference) ? (parent as Ast.PropertyAccessExpression).name.text : undefined;
      if (method !== undefined && MAP_READS.has(method)) continue;
      // Iterated: `for (const [key, fn] of handlers)`, `[...handlers]`, `Array.from(handlers)`.
      if (this.iteratedAt(reference)) continue;
      const use = method !== undefined && parent.parent?.kind === k.CallExpression ? parent.parent : this.callAround(reference) ?? reference;
      return { node: use, changed: method === 'set' || method === 'delete' || method === 'clear' };
    }
    return undefined;
  }

  /**
   * What `ref.current` may hold, of a `const ref = useRef(value)` of this module: the value,
   * and each one assigned to `ref.current` here. Unknown when the ref is handed on (`<input
   * ref={ref} />`, a function given it; not a hook's list of dependencies), which may set it; undefined for a variable that
   * `useRef` does not make.
   */
  protected refValues(variable: Ast.VariableDeclaration): PropertyValues | undefined {
    const k = this.kind;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (made?.kind !== k.CallExpression || variable.name.kind !== k.Identifier || this.hookName((made as Ast.CallExpression).expression) !== 'useRef' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const [initial] = (made as Ast.CallExpression).arguments;
    const out: PropertyValues = { ...none, values: initial ? [initial] : [] };
    const references = this.namesOf(variable);
    if (!references) return { ...none, unknown: variable.name };
    const label = (variable.name as Ast.Identifier).text;
    for (const reference of references) {
      const access = reference.parent;
      // A dependency of a hook (`useEffect(..., [ref])`) is compared, never written into.
      if (this.isDependencyList(access)) continue;
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, reference) ||
          (access as Ast.PropertyAccessExpression).name.text !== 'current') {
        const use = this.callAround(reference) ?? reference;
        return this.lostKept(use, `${this.usedAt(label, 'handed on', use)}, where what is assigned to "${label}.current" is out of sight`);
      }
      let outer: Ast.Node = access;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const parent = outer.parent;
      if (parent && this.isAssignment(parent) && same(parent.left, outer)) {
        if (parent.operatorToken.kind !== k.EqualsToken) return this.lostKept(parent, `${this.usedAt(`${label}.current`, 'changed', parent)} with what the compiler does not follow`);
        out.values.push(parent.right);
      } else if (parent && (parent.kind === k.DeleteExpression || parent.kind === k.PostfixUnaryExpression || (parent.kind === k.PrefixUnaryExpression &&
          // (`!ref.current`, `-ref.current`: read. `++ref.current`: changed.)
          [k.PlusPlusToken, k.MinusMinusToken].includes((parent as Ast.PrefixUnaryExpression).operator)))) {
        return this.lostKept(parent, `${this.usedAt(`${label}.current`, 'changed', parent)} with what the compiler does not follow`);
      }
    }
    return out;
  }

  /**
   * What a name a pattern binds holds, where the pattern is one the compiler follows
   * itself: the state of `useState` (`const [render, setRender] = useState(() =>
   * renderText)`: what its initializer returns, as React calls a function it is given,
   * or the value; and what each call of the setter here sets, a function being an update
   * React calls); a computed key (`const { [kind]: Widget } = widgets`: what `widgets[kind]`
   * picks). Undefined for any other declaration.
   */
  protected boundValues(declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined {
    const k = this.kind;
    if (declaration?.kind !== k.BindingElement) return undefined;
    const element = declaration as Ast.BindingElement;
    const pattern = element.parent;
    const variable = pattern.parent;
    const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
    if (!initializer || element.dotDotDotToken) return undefined;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    if (pattern.kind === k.ObjectBindingPattern) {
      if (element.propertyName?.kind !== k.ComputedPropertyName || !element.name || !this.isConstName(element.name)) return undefined;
      const keys = this.keysOf((element.propertyName as Ast.ComputedPropertyName).expression, element, false);
      if (!keys) return this.objectValues(initializer, depth + 1);
      let state = none;
      for (const key of keys) {
        const found = this.propertyValues(initializer, key, depth + 1);
        state = { values: [...state.values, ...found.values], params: [...state.params, ...found.params], unknown: state.unknown ?? found.unknown, definite: false };
      }
      return state;
    }
    const made = this.skipOuter(initializer);
    if (!same((pattern as Ast.ArrayBindingPattern).elements[0], element) || made.kind !== k.CallExpression ||
        this.hookName((made as Ast.CallExpression).expression) !== 'useState' || !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const out: PropertyValues = { ...none, values: [] };
    const setterElement = (pattern as Ast.ArrayBindingPattern).elements[1];
    const setterName = setterElement?.kind === k.BindingElement && (setterElement as Ast.BindingElement).name?.kind === k.Identifier
      ? ((setterElement as Ast.BindingElement).name as Ast.Identifier).text : 'the setter';
    const add = (value: Ast.Node | undefined, at: Ast.Node, update: boolean): void => {
      if (!value) return;
      const inner = this.skipOuter(value);
      if (this.isFunctionLiteral(inner)) {
        const returned = this.returnedExpressions(inner as FnNode);
        if (!returned) {
          if (!out.unknown) out.unknown = this.lostKept(at, `${this.usedAt(update ? setterName : 'useState', 'given a function', at)} whose returns the compiler does not see`).unknown;
          return;
        }
        const previous = update ? (inner as FnNode).parameters[0] : undefined;
        for (const leaf of this.returnedLeaves(returned)) {
          // `setRender((previous) => previous)`: the state as it was.
          const name = this.skipOuter(leaf);
          if (previous && name.kind === k.Identifier && same(this.declarationOf(name), previous)) continue;
          out.values.push(leaf);
        }
        return;
      }
      // A function written elsewhere, which React calls: the compiler does not follow what it returns.
      if (this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(inner))).length) {
        if (!out.unknown) out.unknown = this.lostKept(at, `${this.usedAt(update ? setterName : 'useState', 'given a function', at)}, which React calls for the state, and the compiler does not follow what it returns`).unknown;
      } else out.values.push(value);
    };
    add((made as Ast.CallExpression).arguments[0], made, false);
    const setter = (pattern as Ast.ArrayBindingPattern).elements[1];
    if (setter?.kind !== k.BindingElement) return out;
    const name = (setter as Ast.BindingElement).name;
    const symbol = name?.kind === k.Identifier ? this.symbolAt(name) : undefined;
    if (!symbol) return { ...none, unknown: setter };
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, name)) continue;
      const call = reference.parent;
      // A dependency of a hook (`useEffect(..., [setRender])`) is compared, never called.
      if (this.isDependencyList(call)) continue;
      // Handed on (`keepSetter(setRender)`, a prop): what is set there is out of sight here.
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
        const use = this.callAround(reference) ?? reference;
        if (!out.unknown) out.unknown = this.lostKept(use, `${this.usedAt(setterName, 'handed on', use)}, where what it sets is out of sight`).unknown;
      } else add((call as Ast.CallExpression).arguments[0], call, true);
    }
    return out;
  }
}
