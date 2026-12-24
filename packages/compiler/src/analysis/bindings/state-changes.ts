/**
 * Changes to what a state, a ref or a binding holds: assignments of members, methods that write, and functions given
 * it.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, ARRAY_MUTATORS, ARRAY_READS, COERCION_METHODS, COLLECTION_MUTATORS, FILLERS, ITEM_RESULTS, MAP_READS, RETURNS_RECEIVER } from '../builtins.ts';
import { same } from '../../shared/node-keys.ts';
import { ListFills } from './list-fills.ts';

/** A walk of `changeFrom`: what a value the compiler follows is handed back through, and the names already walked. */
export interface ChangeWalk {
  /** Functions whose `return` of it hands it back where it is followed: the reducer, an updater, a callback of a read. */
  returns: ReadonlySet<Ast.Node>;
  /** The names walked, each with whether as the value itself (`deep`) or only as a new array or object of it. */
  seen: Map<Ast.Node, boolean>;
}

/** Functions that only read what they are handed (see `changeFrom`). */
const READ_CALLS = new Set([
  'String', 'Number', 'Boolean', 'BigInt', 'JSON.stringify', 'Object.keys', 'Object.is', 'Array.isArray', 'structuredClone', 'Object.freeze',
  'Object.isFrozen', 'Number.isFinite', 'Number.isInteger', 'Number.isNaN', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURIComponent',
]);

export abstract class StateChanges extends ListFills {
  /** See `changeable`, by type id. */
  private changeables = new Map<number, boolean>();
  /** See `refChangedInPlace`. */
  private refChanges = new Map<Ast.Node, boolean>();
  /** The function a `useReducer` is handed as its reducer (in `Reducers`). */
  protected abstract reducerFunction(given: Ast.Node): FnNode | undefined;
  /** The names the second element of `const [a, b] = call(...)` declares anywhere in this module (in `Reducers`). */
  protected abstract setterNames(): ReadonlySet<string>;

  /**
   * Whether what a `const ref = useRef(...)` of a component or a hook holds may be changed in place (see `refChanged`),
   * kept with why for the diagnostic of the ref (see `keptMessage`).
   */
  protected refChangedInPlace(variable: Ast.VariableDeclaration): boolean {
    const k = this.kind;
    let known = this.refChanges.get(variable);
    if (known !== undefined) return known;
    known = false;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    let owner: Ast.Node | undefined = variable.parent;
    while (owner && owner.kind !== k.SourceFile && !this.isFnNode(owner)) owner = owner.parent;
    if (variable.getSourceFile() === this.sourceFile && variable.name.kind === k.Identifier && owner && owner.kind !== k.SourceFile &&
        made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useRef') {
      const changed = this.refChanged(variable);
      if (changed) {
        known = true;
        // `ref.current = [...ref.current, todo]` with `useRef<Todo[]>`: assigned whole, but what it held goes on under a type
        // that lets it be changed in place. (Typed `readonly Todo[]`, the same assignment is followed.)
        const whole = this.isAssignment(changed) && changed.operatorToken.kind === k.EqualsToken;
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, `"${this.text(variable.name)}.current" ` +
          (whole
            ? `is typed ${this.checker.typeToString(this.typeAt(changed.left))}, a value that can be changed in place, and what it held is handed on at ` +
              `${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow`
            : `may be changed in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow`));
      }
    }
    this.refChanges.set(variable, known);
    return known;
  }

  /**
   * Where what a ref holds may be changed in place (see `changeFrom`): each use of `ref.current` but an assignment of
   * it whole, which `refValues` sees. Undefined when each only reads it, or nothing it holds can change.
   */
  private refChanged(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    const k = this.kind;
    const name = (variable.name as Ast.Identifier).text;
    const walk: ChangeWalk = { returns: this.rendering(variable), seen: new Map() };
    let changeable: boolean | undefined;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.PropertyAccessExpression && (node as Ast.PropertyAccessExpression).name.text === 'current') {
        const receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
        if (receiver.kind === k.Identifier && (receiver as Ast.Identifier).text === name && same(this.declarationOf(receiver), variable)) {
          let outer: Ast.Node = node;
          while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
          const assigned = !!outer.parent && this.isAssignment(outer.parent) && same(outer.parent.left, outer) &&
            outer.parent.operatorToken.kind === k.EqualsToken;
          if (!assigned) {
            changeable ??= this.changeable(this.typeAt(node));
            if (changeable) found = this.changeFrom(node, walk);
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return found;
  }

  /**
   * Where a value the compiler follows as it was given (a state, a reducer's state, what a ref holds) may be changed in
   * place out of its sight; undefined when each use of it, and of each name or pattern it is bound to, is known to only
   * read it. Known to read: a member or element read (then the uses of that, at any depth), a test or a comparison, a
   * spread into a new object or array and a member of one (then what is read of that), a method that does not change
   * what it is called on (with what its callback is given and what it gives back), iteration, a name or pattern bound
   * to it (then its uses), a function of this module handed it (then the uses of its parameter), a state's setter or a
   * reducer's dispatch (whose state is checked as its own), JSX, a dependency list, and a `return` that hands it back
   * to the hook (`walk.returns`). A write of a string, a number or a boolean into it adds no data, nor does removing
   * or reordering what it holds. A part whose type holds nothing that can change (schema data is read-only) is not
   * followed further. Anything else is where it may be changed: a call that puts an object into it, an assignment of
   * one, a function that is not this module's.
   */
  private changeFrom(start: Ast.Node, walk: ChangeWalk, deep = true, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    if (depth > 8) return start;
    let outer = start;
    // Handed where the compiler does not follow it: fine when nothing of it can change.
    const out = (at: Ast.Node): Ast.Node | undefined => (this.changeable(this.typeAt(outer)) ? at : undefined);
    for (;;) {
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const parent = outer.parent;
      if (!parent) return undefined;
      switch (parent.kind) {
        case k.PropertyAccessExpression:
        case k.ElementAccessExpression: {
          // As a key (`rows[state.index]`), not read from.
          if (!same((parent as Ast.PropertyAccessExpression).expression, outer)) return undefined;
          let around: Ast.Node = parent;
          while (around.parent && this.isWrapper(around.parent)) around = around.parent;
          const user = around.parent;
          if (parent.kind === k.PropertyAccessExpression && user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, around)) {
            return this.methodChanged((parent as Ast.PropertyAccessExpression).name.text, user as Ast.CallExpression, outer, walk, deep, depth);
          }
          if (user && this.isAssignment(user) && same(user.left, around)) {
            // A slot of a new object or array made of it (`next.picked = todo` of `const next = { ...state }`) is not its own.
            if (!deep) return undefined;
            return this.addsNoData(this.typeAt(user.right)) ? undefined : user;
          }
          // `delete state.picked`, `state.count++`: nothing added.
          if (user && (user.kind === k.DeleteExpression || user.kind === k.PrefixUnaryExpression || user.kind === k.PostfixUnaryExpression)) return undefined;
          outer = parent;
          deep = true;
          continue;
        }
        case k.BinaryExpression: {
          const binary = parent as Ast.BinaryExpression;
          const operator = binary.operatorToken.kind;
          if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) {
            outer = parent;
            continue;
          }
          if (operator === k.AmpersandAmpersandToken || operator === k.CommaToken) {
            if (!same(binary.right, outer)) return undefined;
            outer = parent;
            continue;
          }
          // Stored under another name or in another object, or given a new value (see `namesChanged`).
          if (this.isAssignment(binary)) return same(binary.right, outer) && operator !== k.PlusEqualsToken ? out(parent) : undefined;
          // A comparison, arithmetic, `in`, `instanceof`.
          return undefined;
        }
        case k.ConditionalExpression:
          if (same((parent as Ast.ConditionalExpression).condition, outer)) return undefined;
          outer = parent;
          continue;
        case k.AwaitExpression:
          outer = parent;
          continue;
        case k.PrefixUnaryExpression:
        case k.PostfixUnaryExpression:
        case k.TypeOfExpression:
        case k.VoidExpression:
        case k.DeleteExpression:
        case k.ExpressionStatement:
        case k.IfStatement:
        case k.WhileStatement:
        case k.DoStatement:
        case k.ForStatement:
        case k.SwitchStatement:
        case k.CaseClause:
        case k.ForInStatement:
        // The name a predicate is about (`(user): user is Admin => ...`).
        case k.TypePredicate:
        // Rendered, or a prop: a component of this project is analysed as its own.
        case k.JsxExpression:
        case k.JsxSpreadAttribute:
          return undefined;
        case k.TemplateSpan: {
          // In a string; a tag function (`tag\`${state.list}\``) gets the value itself.
          const template = parent.parent;
          if (template?.parent?.kind !== k.TaggedTemplateExpression) return undefined;
          const tag = template.parent as Ast.TaggedTemplateExpression;
          const fn = this.reducerFunction(tag.tag);
          const index = (template as Ast.TemplateExpression).templateSpans.findIndex((span) => same(span, parent)) + 1;
          const parameter = fn?.parameters[index];
          if (!fn || !parameter || parameter.dotDotDotToken) return out(parent);
          return this.namesChanged(parameter.name, { returns: new Set([...walk.returns, fn]), seen: walk.seen }, true, depth + 1);
        }
        case k.SpreadElement:
          if (parent.parent?.kind === k.ArrayLiteralExpression) {
            outer = parent.parent;
            deep = false;
            continue;
          }
          return parent.parent && (parent.parent.kind === k.CallExpression || parent.parent.kind === k.NewExpression)
            ? this.argumentChanged(parent.parent as Ast.CallExpression, parent, outer, walk, depth)
            : out(parent);
        case k.SpreadAssignment:
        case k.ShorthandPropertyAssignment:
          outer = parent.parent!;
          deep = false;
          continue;
        case k.PropertyAssignment:
          if (!same((parent as Ast.PropertyAssignment).initializer, outer)) return undefined;
          outer = parent.parent!;
          deep = false;
          continue;
        case k.ArrayLiteralExpression:
          if (this.isDependencyList(parent)) return undefined;
          outer = parent;
          deep = false;
          continue;
        case k.VariableDeclaration:
          if (!same((parent as Ast.VariableDeclaration).initializer, outer)) return undefined;
          return this.namesChanged((parent as Ast.VariableDeclaration).name, walk, deep, depth + 1);
        case k.BindingElement:
        case k.Parameter:
          return this.namesChanged((parent as Ast.BindingElement).name, walk, deep, depth + 1);
        case k.ForOfStatement: {
          const statement = parent as Ast.ForOfStatement;
          if (!same(statement.expression, outer)) return undefined;
          if (statement.initializer.kind !== k.VariableDeclarationList) return out(parent);
          for (const declaration of (statement.initializer as Ast.VariableDeclarationList).declarations) {
            const found = this.namesChanged(declaration.name, walk, true, depth + 1);
            if (found) return found;
          }
          return undefined;
        }
        case k.ReturnStatement:
        case k.ArrowFunction: {
          if (parent.kind === k.ArrowFunction && !same((parent as Ast.ArrowFunction).body, outer)) return undefined;
          let fn: Ast.Node | undefined = parent;
          while (fn && !this.isFnNode(fn)) fn = fn.parent;
          if (!fn || walk.returns.has(fn)) return undefined;
          // What `useMemo(() => state.list.filter(...), [state])` gives back.
          let callback: Ast.Node = fn;
          while (callback.parent && this.isWrapper(callback.parent)) callback = callback.parent;
          const memo = callback.parent;
          if (memo?.kind === k.CallExpression && same((memo as Ast.CallExpression).arguments[0], callback) &&
              this.hookName((memo as Ast.CallExpression).expression) === 'useMemo') {
            outer = memo;
            continue;
          }
          return out(parent);
        }
        case k.CallExpression:
        case k.NewExpression:
          // Called: a function it holds, not data.
          if (same((parent as Ast.CallExpression).expression, outer)) return undefined;
          return this.argumentChanged(parent as Ast.CallExpression, outer, outer, walk, depth);
        default:
          return out(parent);
      }
    }
  }

  /** `changeFrom` for a method called on the value (`receiver`), or on a new array or object of it (not `deep`). */
  private methodChanged(name: string, call: Ast.CallExpression, receiver: Ast.Node, walk: ChangeWalk, deep: boolean, depth: number): Ast.Node | undefined {
    // The names below are the language's methods (of a list, a Map, a Set, a string) only where the language declares
    // the one called: a method of the project's own object named `get` may put into it. Any other method: what it does
    // is out of sight, unless nothing of the value can change (a field of schema data).
    const method = this.checker.getSymbolAtLocation((this.skipOuter(call.expression) as Ast.PropertyAccessExpression).name);
    // A field with arguments (`draft.comments({ first: 3 })`): read, as one without.
    if (method?.declarations.length && method.declarations.every((declaration) => declaration.path === this.host.generatedPath)) return this.changeFrom(call, walk, true, depth + 1);
    if (!method || !this.libraryType(method)) return this.changeable(this.typeAt(receiver)) ? call : undefined;
    // What its callbacks are given: items of the value, the value itself. What they return is in what the call gives back.
    const callbacks = (): Ast.Node | undefined => {
      for (const [index, argument] of call.arguments.entries()) {
        const fn = this.skipOuter(argument);
        if (this.isFunctionLiteral(fn)) {
          const inside: ChangeWalk = { returns: new Set([...walk.returns, fn]), seen: walk.seen };
          for (const parameter of fn.parameters) {
            const found = this.namesChanged(parameter.name, inside, true, depth + 1);
            if (found) return found;
          }
        } else if (index === 0 && ARRAY_CALLBACKS.has(name)) {
          // A function handed items (`list.map(renderRow)`): this module's is followed, any other gets what cannot change.
          const own = this.reducerFunction(argument);
          if (own) {
            const inside: ChangeWalk = { returns: new Set([...walk.returns, own]), seen: walk.seen };
            for (const parameter of own.parameters) {
              const found = this.namesChanged(parameter.name, inside, true, depth + 1);
              if (found) return found;
            }
          } else if (this.changeable(this.typeAt(receiver))) {
            const items = this.facts.typeArguments(this.withoutNullishType(this.typeAt(receiver)));
            if (!items.length || items.some((item) => this.changeable(item))) return call;
          }
        }
      }
      return undefined;
    };
    if (ARRAY_MUTATORS.has(name) || COLLECTION_MUTATORS.has(name)) {
      // In place, only what adds no data: a string, a number, a boolean (`ids.push(todo.id)`), or nothing.
      if (deep && (FILLERS.has(name) || name === 'fill') &&
          call.arguments.some((argument) => !this.addsNoData(this.typeAt(argument)))) return call;
      const found = callbacks();
      if (found) return found;
      // `sort` and the like give back what they are called on, `pop` and the like an item of it.
      if (RETURNS_RECEIVER.has(name)) return this.changeFrom(call, walk, deep, depth + 1);
      return name === 'pop' || name === 'shift' || name === 'splice' ? this.changeFrom(call, walk, true, depth + 1) : undefined;
    }
    if (ARRAY_READS.has(name) || MAP_READS.has(name) || COERCION_METHODS.has(name) || name === 'hasOwnProperty') {
      const found = callbacks();
      if (found) return found;
      // An item (`find`, `at`, `get`) or a new list of items or of what the callback returns (`filter`, `map`).
      if (name === 'find' || name === 'findLast' || name === 'at' || name === 'get' || name === 'reduce' || name === 'reduceRight') {
        return this.changeFrom(call, walk, true, depth + 1);
      }
      if (ITEM_RESULTS.has(name) || name === 'map' || name === 'flatMap' || name === 'keys') return this.changeFrom(call, walk, false, depth + 1);
      return undefined;
    }
    // Any other method: what it does is out of sight, unless nothing of the value can change (a field of schema data).
    return this.changeable(this.typeAt(receiver)) ? call : undefined;
  }

  /** `changeFrom` for the value handed to a call (`argument`, or the spread of it) as `value`. */
  private argumentChanged(call: Ast.CallExpression | Ast.NewExpression, argument: Ast.Node, value: Ast.Node, walk: ChangeWalk, depth: number): Ast.Node | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const name = this.text(callee);
    const out = (): Ast.Node | undefined => (this.changeable(this.typeAt(value)) ? call : undefined);
    // The functions named below are the language's only where it declares the one called (not a `JSON` of the module).
    const symbol = callee.kind === k.Identifier || callee.kind === k.PropertyAccessExpression ? this.checker.getSymbolAtLocation(callee.kind === k.Identifier ? callee : (callee as Ast.PropertyAccessExpression).name) : undefined;
    const language = !!symbol && this.libraryType(symbol);
    if (call.kind === k.NewExpression) {
      // A new list or collection of its items.
      return language && /^(Weak)?(Map|Set)$|^Array$/.test(name) ? this.changeFrom(call, walk, false, depth + 1) : out();
    }
    if (language && (READ_CALLS.has(name) || name.startsWith('Math.') || name.startsWith('console.'))) return undefined;
    // A new list or object of its items or members.
    if (language && (name === 'Object.values' || name === 'Object.entries' || name === 'Array.from' || name === 'Object.fromEntries' || name === 'Array.of')) {
      return this.changeFrom(call, walk, false, depth + 1);
    }
    if (language && name === 'Object.assign') {
      const target = call.arguments?.[0] && this.skipOuter(call.arguments[0]);
      return target && !same(call.arguments![0], argument) && target.kind === k.ObjectLiteralExpression ? this.changeFrom(call, walk, false, depth + 1) : call;
    }
    // A state's setter or a reducer's dispatch: the state it sets is checked as its own.
    if (callee.kind === k.Identifier && this.setterNames().has((callee as Ast.Identifier).text) && this.isStateSetter(callee)) return undefined;
    // A function of this module: what it does with its parameter, and with what it gives back.
    const fn = this.reducerFunction(call.expression);
    const index = (call.arguments ?? []).findIndex((each) => same(each, argument));
    const parameter = fn && index >= 0 && argument.kind !== k.SpreadElement ? fn.parameters[index] : undefined;
    if (!fn || !parameter || parameter.dotDotDotToken) return out();
    const inside: ChangeWalk = { returns: new Set([...walk.returns, fn]), seen: walk.seen };
    return this.namesChanged(parameter.name, inside, true, depth + 1) ?? this.changeFrom(call, walk, true, depth + 1);
  }

  /**
   * `changeFrom` for each use of the names a declaration binds to the value (`const s = state`, `const { list } = state`,
   * a parameter): the rest of a pattern is a new object of it. `fixed`: a name that stands for the value itself, which a
   * new value would hide (the reducer's `state = ...`, which `return state` would not show). Another name given a new
   * value no longer names it.
   */
  protected namesChanged(name: Ast.Node | undefined, walk: ChangeWalk, deep: boolean, depth: number, fixed = false): Ast.Node | undefined {
    const k = this.kind;
    if (!name) return undefined;
    if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        if (element.kind !== k.BindingElement) continue;
        const found = this.namesChanged((element as Ast.BindingElement).name, walk, !(element as Ast.BindingElement).dotDotDotToken, depth, fixed);
        if (found) return found;
      }
      return undefined;
    }
    // (Walked as the value itself, it was walked as a copy too; walked as a copy, it is walked again as the value.)
    const before = walk.seen.get(name);
    if (name.kind !== k.Identifier || before === true || (before === false && !deep)) return undefined;
    walk.seen.set(name, deep);
    for (const reference of this.usesOfName(name as Ast.Identifier)) {
      let at: Ast.Node = reference;
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      if (at.parent && this.isAssignment(at.parent) && same(at.parent.left, at)) {
        if (fixed) return at.parent;
        continue;
      }
      const found = this.changeFrom(reference, walk, deep, depth);
      if (found) return found;
    }
    return undefined;
  }

  /** The uses of a name a declaration binds, in the function it is declared in (or the module). */
  protected usesOfName(name: Ast.Identifier): Ast.Identifier[] {
    const k = this.kind;
    const declaration = name.parent;
    let scope: Ast.Node = declaration;
    while (scope.parent && !this.isFnNode(scope) && scope.kind !== k.SourceFile) scope = scope.parent;
    const found: Ast.Identifier[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if ((node as Ast.Identifier).text === name.text && !same(node, name) &&
            !(parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) &&
            !(parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, node)) &&
            !(parent?.kind === k.BindingElement && same((parent as Ast.BindingElement).propertyName, node)) &&
            same(this.declarationOf(node), declaration)) found.push(node as Ast.Identifier);
        return;
      }
      node.forEachChild(visit);
    };
    visit(scope);
    return found;
  }

  /**
   * The component a state or a ref is declared in, whose `return` hands what it renders to React (see `changeFrom`); none
   * for a hook (`useTodos`), whose caller gets what it returns.
   */
  protected rendering(declaration: Ast.Node): ReadonlySet<Ast.Node> {
    const k = this.kind;
    let fn: Ast.Node | undefined = declaration.parent;
    while (fn && !this.isFnNode(fn)) fn = fn.parent;
    if (!fn) return new Set();
    const name = (fn as Ast.FunctionDeclaration).name ?? (fn.parent?.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined);
    return name?.kind === k.Identifier && /^use[A-Z0-9]/.test((name as Ast.Identifier).text) ? new Set() : new Set([fn]);
  }

  /** Whether a callee is the setter of a `useState` or the dispatch of a `useReducer` of this module. */
  private isStateSetter(callee: Ast.Node): boolean {
    return !!this.stateOfSetter(callee);
  }

  /**
   * The `useState` or `useReducer` call of this module whose setter or dispatch a callee is, with the element that names
   * its state (none in `const [, setPicked] = ...`). Undefined for any other callee.
   */
  protected stateOfSetter(callee: Ast.Node): { made: Ast.CallExpression; state: Ast.BindingElement | undefined; hook: 'useState' | 'useReducer' } | undefined {
    const k = this.kind;
    const setter = this.declarationOf(callee);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return undefined;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const variable = pattern.parent;
    const made = variable.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer
      ? this.skipOuter((variable as Ast.VariableDeclaration).initializer!) : undefined;
    const hook = made?.kind === k.CallExpression ? this.hookName((made as Ast.CallExpression).expression) : undefined;
    if (!same(pattern.elements[1], setter) || (hook !== 'useState' && hook !== 'useReducer')) return undefined;
    const state = pattern.elements[0];
    return { made: made as Ast.CallExpression, state: state?.kind === k.BindingElement ? state as Ast.BindingElement : undefined, hook };
  }

  /**
   * Whether a value of a type may be changed in place: a list, tuple or collection that is not read-only, an object with
   * a member or an index that is not, or anything (`any`, a type parameter) at any depth. Schema data, primitives and
   * functions cannot.
   */
  protected changeable(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, SignatureKind, SymbolFlags, CheckFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (type.flags & TypeFlags.TypeParameter) {
      const constraint = this.facts.constraintOf(type);
      return constraint.id === type.id || this.changeable(constraint, depth);
    }
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.changeable(member, depth));
    }
    if (!(type.flags & TypeFlags.Object)) return false;
    let known = this.changeables.get(type.id);
    if (known !== undefined) return known;
    this.changeables.set(type.id, false);
    const name = type.getSymbol()?.name ?? '';
    const parts = (types: readonly Sync.Type[]) => types.some((part) => this.changeable(part, depth + 1));
    if (depth > 4) known = true;
    else if (this.facts.objectName(type)) known = false;
    else if (this.facts.isArray(type)) known = name !== 'ReadonlyArray' || parts(this.facts.typeArguments(type));
    else if (this.checker.isTupleType(type) || /^(Weak)?(Map|Set)$/.test(name)) known = true;
    else if (/^Readonly(Map|Set)$/.test(name)) known = parts(this.facts.typeArguments(type));
    else if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) known = false;
    else {
      known = this.checker.getIndexInfosOfType(type).some((index) => !index.isReadonly || this.changeable(index.valueType, depth + 1)) ||
        this.checker.getPropertiesOfType(type).some((property) => !(property.flags & SymbolFlags.Method) &&
          ((!(property.checkFlags & CheckFlags.Readonly) && !this.checker.isReadonlySymbol(property)) ||
            this.changeable(this.checker.getTypeOfSymbol(property), depth + 1)));
    }
    this.changeables.set(type.id, known);
    return known;
  }

  /** Whether a value of a type is a string, a number, a boolean, null or undefined: no data. */
  private addsNoData(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().every((member) => this.addsNoData(member));
    return !!(type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.BooleanLike | TypeFlags.EnumLike |
      TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never));
  }
}
