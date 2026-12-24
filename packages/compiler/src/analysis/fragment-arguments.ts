/**
 * Parameters of a fragment function that are not schema data, and the project functions a call
 * runs (`calleeBodies`, `functionsOf`, `valueBodies`). What it calls in the rest of the analysis
 * is declared as abstract members in `AnalysisSurface`, or here when no other section calls it.
 */
import { AmbientValues } from './ambient-values.ts';
import type { Passed } from './analysis-results.ts';
import type { FnNode, ParamPath } from './analysis-types.ts';
import { within } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { keyOf, same } from '../shared/node-keys.ts';

/** Methods of a list that call the function they are given once per item. */
const LOOP_METHODS = new Set(['map', 'forEach', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every']);

export abstract class FragmentArguments extends AmbientValues {
  /** The calls `calleeBodies` is finding the functions of, with those found so far (a call that comes back to itself). */
  private readonly bodiesInProgress = new Map<string, { fns: FnNode[]; again: boolean }>();
  /** `reassigned`, by declaration. */
  private reassignments = new Map<string, Ast.Node[] | 'unknown'>();
  private propertyWrites: Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]> | undefined;

  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The functions an expression handed over as a callback may be, the parameters of the function around it that it passes on, and the first part the compiler cannot tell (in `BoundCallbacks`). */
  protected abstract callbacksIn(expression: Ast.Node, out?: Passed & { unknown?: Ast.Node }, depth?: number): Passed & { unknown?: Ast.Node };
  /** Whether a callee is a member declared by a class of the project (`base.render`, `this.draw`) (in `MemberWrites`). */
  protected abstract classMethodCall(callee: Ast.Node): boolean;
  /** The function a declaration runs: a function (an overload's implementation), what a variable or `export default` holds, the function `useAction` was given for its `run` (in `Actions`). */
  protected abstract functionFromDeclaration(node: Ast.Node | undefined, depth?: number): FnNode | undefined;
  /** Which functions a callee may run: the one decision every call, callback, JSX tag and summary of what a function runs goes through (in `BoundCallbacks`). */
  protected abstract functionsRun(callee: Ast.Node): Passed & { unknown?: Ast.Node };
  /** The functions a call of a member of a class, interface or object type of the project may run (`base.render(todo)`, `this.draw(todo)`) (in `MemberWrites`). */
  protected abstract memberImplementations(callee: Ast.Node): Passed | undefined;
  /** Whether `fn` changes what `reference` (`x`, `props.x`) holds, by the rule for an argument (see `argumentWrite`), anywhere in it (in `WriteWindow`). */
  protected abstract reassignedIn(fn: FnNode, reference: Ast.Node): boolean;

  // ---------------------------------------------------------------------------
  // Fragment arguments: parameters of a fragment function that are not schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter slot of `fn` an expression purely refers to: the parameter itself, a
   * binding destructured from it, or a property path off it (`props.comments`).
   */
  protected slotOf(expression: Ast.Node, fn: FnNode): ParamPath | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression) return undefined;
    const param = this.resolve(node).param;
    if (!param || !same(param.fn, fn)) return undefined;
    // A slot the function assigns to no longer holds what the caller passed.
    return this.reassignedIn(fn, node) ? undefined : param;
  }

  /** `props.x` as written, without whitespace, comments or optional chaining. */
  protected referenceText(node: Ast.Node): string {
    return this.text(node).replace(/\/\*[\s\S]*?\*\/|\/\/.*$|\s+/gm, '').replace(/\?\./g, '.');
  }

  /**
   * The value a `let` was last assigned before `at`, when every way to `at` runs that
   * assignment: a statement `x = value` in a block `at` is in, before it, with no other
   * assignment of `x` in between, no loop around `at` that the assignment is outside of,
   * and no assignment of `x` in another function (which may run at any time).
   */
  protected assignedBefore(declaration: Ast.VariableDeclaration, at: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const name = declaration.name;
    if (name.kind !== k.Identifier || this.isConstName(name) || declaration.getSourceFile() !== this.sourceFile) return undefined;
    const writes = this.writesOf(name);
    if (!writes.length) return undefined;
    const home = this.functionOf(at);
    const nodes = writes.map((write) => (write.kind === 'element' ? write.source : write.kind === 'member' ? write.at : write.node));
    if (nodes.some((node) => !same(this.functionOf(node), home))) return undefined;
    let found: { statement: Ast.Node; value: Ast.Node } | undefined;
    for (const write of writes) {
      if (write.kind !== 'value') continue;
      const assignment = write.node.parent;
      const statement = assignment?.parent;
      if (!assignment || !this.isAssignment(assignment) || assignment.operatorToken.kind !== k.EqualsToken || statement?.kind !== k.ExpressionStatement) continue;
      const block = statement.parent;
      if (!block || statement.end > at.pos || !within(at, block) || (found && found.statement.end > statement.end)) continue;
      found = { statement, value: write.node };
    }
    if (!found) return undefined;
    const { statement } = found;
    // Another assignment between the two, or a loop around `at` inside the block.
    if (nodes.some((node) => node.pos >= statement.end && node.end <= at.pos)) return undefined;
    for (let node = at.parent; node && !same(node, statement.parent); node = node.parent) {
      if (node.kind === k.ForStatement || node.kind === k.ForInStatement || node.kind === k.ForOfStatement || node.kind === k.WhileStatement ||
          node.kind === k.DoStatement) return undefined;
    }
    return found.value;
  }

  /** The function a node is in (undefined: the module). */
  protected functionOf(node: Ast.Node): Ast.Node | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) if (this.isFunctionBoundary(parent)) return parent;
    return undefined;
  }

  /** The name a call's callee is known by: `f` in `f()`, `m` in `o.m()` and `o['m']()`. */
  protected calleeName(call: Ast.CallExpression | Ast.NewExpression): Ast.Node | undefined {
    const callee = this.skipOuter(call.expression);
    if (callee.kind === this.kind.Identifier) return callee;
    const member = this.calleeMember(callee);
    return member?.name === undefined ? undefined : member.nameNode;
  }

  /**
   * The function a declaration runs, with its code: the function itself, the
   * implementation of an overload signature, or the function a variable or property
   * is initialized with.
   */
  protected implementationOf(declaration: Ast.Node): FnNode | undefined {
    const k = this.kind;
    // A constructor runs like a function of its parameters (see `callWrites` of `new C(p)`).
    if (declaration.kind === k.Constructor) return (declaration as Ast.ConstructorDeclaration).body ? (declaration as unknown as FnNode) : undefined;
    if (declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression) {
      const own = (declaration as Ast.ClassDeclaration).members.find((member) => member.kind === k.Constructor && (member as Ast.ConstructorDeclaration).body);
      return own as FnNode | undefined;
    }
    if (this.isFnNode(declaration)) {
      if (declaration.body) return declaration;
      if (declaration.kind !== k.FunctionDeclaration && declaration.kind !== k.MethodDeclaration) return undefined;
      // Overloads: the implementation is the declaration of the same name with a body, next to them.
      const name = declaration.name && this.nameOfProperty(declaration.name);
      let found: FnNode | undefined;
      declaration.parent?.forEachChild((sibling) => {
        if (found || sibling.kind !== declaration.kind || !(sibling as FnNode).body) return;
        const other = (sibling as Ast.FunctionDeclaration).name;
        if (name !== undefined && other && this.nameOfProperty(other) === name) found = sibling as FnNode;
      });
      return found;
    }
    if (declaration.kind === k.PropertyAssignment || declaration.kind === k.PropertyDeclaration) {
      const initializer = (declaration as Ast.PropertyAssignment).initializer;
      return initializer ? this.functionFromExpression(initializer) : undefined;
    }
    return this.functionFromDeclaration(declaration);
  }

  /**
   * For `calleeBodies`: the functions a name that holds a value may run (a binding of a pattern, a parameter, a `const`
   * of a value that is no function written there), when following the value finds more than one; `unknown` where it
   * cannot find each one. Undefined for any other name, or a value of one function.
   */
  protected valueBodies(name: Ast.Node): FnNode[] | 'unknown' | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(name);
    if (!declaration) return undefined;
    // A parameter (`make` of `make: typeof makeText`): any caller may pass any function, and what this function's code does
    // (its summary) must not depend on its callers. Where the checker names a function of the project with code for it,
    // that is one of many: none is taken for it. Callbacks a call passes are followed at that call (`spreadBinders`).
    if (declaration.kind === k.Parameter) {
      const call = name.parent;
      const declared = call?.kind === k.CallExpression ? this.calleeFunction(call as Ast.CallExpression) : undefined;
      return declared?.body && !isExternalPath(declared.getSourceFile().fileName) ? 'unknown' : undefined;
    }
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      if (!initializer || this.isFunctionLiteral(this.skipOuter(initializer))) return undefined;
    } else if (declaration.kind !== k.BindingElement) return undefined;
    const found = this.functionsCalled(name);
    if (found.unknown) return this.mayBeProjectFunction(name) ? 'unknown' : undefined;
    const out: FnNode[] = [];
    const add = (fn: FnNode) => {
      const body = this.implementationOf(fn) ?? fn;
      if (!out.some((other) => same(other, body))) out.push(body);
    };
    // (A binding of what a parameter holds: as the parameter, out of sight here.)
    if (found.params.length) return 'unknown';
    for (const fn of found.fns) add(fn);
    return out.length > 1 ? out : undefined;
  }

  /**
   * The project functions, with their code, a call may run: those the callee's name
   * is declared as (each of a union's members), or the one its signature resolves to.
   * Empty for code out of sight.
   */
  /**
   * For `actionsOf`: the hooks a call may run. Of a name bound to a value (`valueBodies`), or a callee that does not name
   * its function (`valueCallees`), each one; otherwise the one the checker names. Empty where one is out of sight.
   */
  protected hooksCalled(call: Ast.CallExpression): FnNode[] {
    const callee = this.skipOuter(call.expression);
    const valued = callee.kind === this.kind.Identifier ? this.valueBodies(callee) : undefined;
    if (valued) return valued === 'unknown' ? [] : valued;
    const values = this.valueCallees(call);
    if (values) return values.unknown ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn);
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const resolved = declaration.resolve();
    const hook = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) : undefined;
    return hook ? [hook] : [];
  }

  /**
   * The project functions a call may run. A call that comes back to itself while they are found (`given = given(1)`: a
   * value of the variable it calls is what it returns) gets the ones found so far, and is found again with them until
   * no more come: what calling each returns joins them, so no function it may run is left out.
   */
  protected calleeBodies(call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
    const key = keyOf(call);
    const pending = this.bodiesInProgress.get(key);
    if (pending) {
      pending.again = true;
      return pending.fns;
    }
    const entry = { fns: [] as FnNode[], again: false };
    this.bodiesInProgress.set(key, entry);
    try {
      for (let pass = 0; ; pass++) {
        entry.again = false;
        const found = this.calleeBodiesOnce(call);
        const grew = found.some((fn) => !entry.fns.some((known) => same(known, fn)));
        if (!entry.again || !grew || pass >= 8) return found;
        entry.fns = found;
      }
    } finally {
      this.bodiesInProgress.delete(key);
    }
  }

  /** Whether a value is a call `calleeBodies` is finding the functions of: the one it is a value of (`given = given(1)`), or one around it. */
  private callsItself(value: Ast.Node, call: Ast.CallExpression | Ast.NewExpression): boolean {
    const node = this.skipOuter(value);
    return (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) &&
      (same(node, call) || this.bodiesInProgress.has(keyOf(node)));
  }

  private calleeBodiesOnce(call: Ast.CallExpression | Ast.NewExpression): FnNode[] {
    const k = this.kind;
    // `const run = makeHook().run; run(f)`: a const that holds what another expression names runs
    // what that may be (`functionsRun`), not the one declaration the checker names for it.
    const named = this.skipOuter(call.expression);
    const held = call.kind === k.CallExpression && named.kind === k.Identifier ? this.declarationOf(named) : undefined;
    if (held?.kind === k.VariableDeclaration && (held as Ast.VariableDeclaration).initializer && this.isConstName((held as Ast.VariableDeclaration).name)) {
      const value = this.skipOuter((held as Ast.VariableDeclaration).initializer!);
      if (value.kind === k.PropertyAccessExpression || value.kind === k.ElementAccessExpression) {
        const found = this.functionsRun(value);
        return found.unknown || found.params.length ? [] : found.fns;
      }
    }
    // `make()` of `const { make } = flag ? a : b`, of a parameter typed `typeof makeA`, of `const make = flag ? makeA : makeB`:
    // a name that holds a value runs every function the value may be (the functions callers pass, for a parameter), not
    // the one its type was made from. (Where some of them cannot be followed: as before.)
    const valued = call.kind === k.CallExpression && named.kind === k.Identifier ? this.valueBodies(named) : undefined;
    if (valued) return valued === 'unknown' ? [] : valued;
    const symbol = this.calleeTarget(call.expression)?.symbol;
    const declarations = (symbol?.declarations ?? []).filter((handle) => !isExternalPath(handle.path));
    if (symbol && !declarations.length) return [];
    const out: FnNode[] = [];
    for (const handle of declarations) {
      const fn = handle.resolve() && this.implementationOf(handle.resolve()!);
      if (fn && !out.some((other) => same(other, fn))) out.push(fn);
      // `let g = noop; ... g = f`: every function assigned to it; one out of sight makes the call one.
      const assigned = handle.resolve() && this.reassigned(handle.resolve()!);
      if (assigned === 'unknown') return [];
      for (const value of assigned ?? []) {
        // `given = given(1)`: what the functions it may be return, found again once they are known (`calleeBodies`).
        if (this.callsItself(value, call)) {
          for (const other of this.functionsOf(value)) if (!out.some((known) => same(known, other))) out.push(other);
          continue;
        }
        const fns = this.functionsOf(value);
        if (!fns.length && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) return [];
        for (const other of fns) if (!out.some((known) => same(known, other))) out.push(other);
      }
    }
    // `base.render()`: an override in a subclass may run instead, unless the receiver is followed to where it is made (`functionsRun`).
    // (On a parameter, every implementation its type admits: a caller out of sight may pass any.)
    const implemented = !this.classMethodCall(call.expression) ? undefined
      : this.paramPathOf(call.expression) ? this.memberImplementations(call.expression) : this.functionsRun(call.expression);
    if (implemented) {
      if (implemented.unknown || implemented.params.length) return [];
      for (const fn of implemented.fns) if (!out.some((known) => same(known, fn))) out.push(fn);
    }
    if (out.length) return out;
    // `layout().wrap(children)` with `wrap` an interface method: what the receiver is followed to holds (`functionsRun`).
    if (!implemented && this.calleeMember(call.expression)?.name !== undefined && !this.paramPathOf(call.expression)) {
      const found = this.functionsRun(call.expression);
      if (!found.unknown && !found.params.length && found.fns.length) return found.fns;
    }
    // `(a ? f : g)()`, `make()()`, `(f ?? g)()`: the functions the value may be, every one (not the first its type was made from).
    const callee = this.skipOuter(call.expression);
    if (call.kind === k.CallExpression && callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression &&
        callee.kind !== k.SuperKeyword) {
      const found = this.callbacksIn(callee);
      return found.unknown || found.params.length ? [] : found.fns;
    }
    // `const run = pass(f); run(p)`: a binding of the one function a call returns, which the checker names no code for.
    if (call.kind === k.CallExpression && callee.kind === k.Identifier && this.declarationOf(callee)?.kind === k.VariableDeclaration) {
      const found = this.functionsCalled(callee);
      if (!found.unknown && !found.params.length && found.fns.length) return found.fns.map((fn) => this.implementationOf(fn) ?? fn);
    }
    // A property or parameter that holds a function: the signature knows which.
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return [];
    const fn = declaration.resolve() && this.implementationOf(declaration.resolve()!);
    return fn ? [fn] : [];
  }

  /**
   * The values assigned in this module to a `let` or `var`, or to a property of an object
   * written in it (`g = f`, `o.g = f`, `g ??= f`), besides what it is declared with.
   * `unknown` when one is assigned in a way not followed here (`[g] = [f]`, `for (g of
   * fs)`). Undefined for anything else (a `const`, a parameter, a class member).
   */
  protected reassigned(declaration: Ast.Node): Ast.Node[] | 'unknown' | undefined {
    const k = this.kind;
    let name: Ast.Node | undefined;
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || this.isConstName(variable.name)) return undefined;
      name = variable.name;
    } else if ((declaration.kind === k.PropertyAssignment || declaration.kind === k.ShorthandPropertyAssignment || declaration.kind === k.MethodDeclaration) &&
        declaration.parent?.kind === k.ObjectLiteralExpression) {
      name = (declaration as Ast.PropertyAssignment).name;
    }
    if (!name) return undefined;
    // An object of the project another module may change (`hooks.run = f` where it is imported, `Object.assign`, `import()`): not followed there.
    const holder = declaration.kind !== k.VariableDeclaration ? declaration.parent?.parent : undefined;
    const home = declaration.getSourceFile().fileName === this.file;
    if (holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).name.kind === k.Identifier &&
        this.host.listWriter(holder as Ast.VariableDeclaration, home)) return 'unknown';
    if (!home) return undefined;
    const key = keyOf(declaration);
    const known = this.reassignments.get(key);
    if (known !== undefined) return known;
    let out: Ast.Node[] | 'unknown' = [];
    if (declaration.kind !== k.VariableDeclaration) {
      // `o.g = f`: an assignment of a property of that name the checker resolves to this one.
      const text = this.nameOfProperty(name);
      const ours = (access: Ast.PropertyAccessExpression) => !!this.symbolAt(access.name)?.declarations.some((handle) => same(handle.resolve() ?? access, declaration));
      for (const { access, value } of text === undefined ? [] : this.propertyAssignments().get(text) ?? []) {
        if (!ours(access)) continue;
        if (!value) {
          out = 'unknown';
          break;
        }
        out.push(value);
      }
      this.reassignments.set(key, out);
      return out;
    }
    const symbol = this.symbolAt(name);
    for (const handle of symbol ? this.referencesTo(symbol) : []) {
      const reference = handle.resolve();
      if (!reference || same(reference, name)) continue;
      let target: Ast.Node = reference;
      if (target.parent?.kind === k.PropertyAccessExpression && same((target.parent as Ast.PropertyAccessExpression).name, target)) target = target.parent;
      while (target.parent && this.isWrapper(target.parent)) target = target.parent;
      const parent = target.parent;
      if (parent && this.isAssignment(parent) && same(parent.left, target)) {
        out.push(parent.right);
        continue;
      }
      // A target of a destructuring assignment or a loop: what it gets is not followed here.
      let up: Ast.Node | undefined = parent;
      while (up && (up.kind === k.ArrayLiteralExpression || up.kind === k.ObjectLiteralExpression || up.kind === k.PropertyAssignment ||
        up.kind === k.ShorthandPropertyAssignment || up.kind === k.SpreadElement || up.kind === k.SpreadAssignment)) {
        const next: Ast.Node | undefined = up.parent;
        if (next && this.isAssignment(next) && same(next.left, up)) {
          out = 'unknown';
          break;
        }
        up = next;
      }
      if (out === 'unknown') break;
      if ((parent?.kind === k.ForOfStatement || parent?.kind === k.ForInStatement) && same((parent as Ast.ForOfStatement).initializer, target)) {
        out = 'unknown';
        break;
      }
    }
    this.reassignments.set(key, out);
    return out;
  }

  /**
   * The assignments of a property by name in this module (`o.g = f`), with the value
   * assigned; none for one assigned by destructuring (`[o.g] = list`), which `reassigned`
   * does not follow.
   */
  private propertyAssignments(): Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]> {
    if (this.propertyWrites) return this.propertyWrites;
    const k = this.kind;
    const out = new Map<string, { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined }[]>();
    const add = (access: Ast.PropertyAccessExpression, value: Ast.Node | undefined) => {
      const list = out.get(access.name.text) ?? [];
      list.push({ access, value });
      out.set(access.name.text, list);
    };
    const targets = (node: Ast.Node): void => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.PropertyAccessExpression) add(inner as Ast.PropertyAccessExpression, undefined);
      else if (inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression || inner.kind === k.PropertyAssignment ||
        inner.kind === k.SpreadElement || inner.kind === k.SpreadAssignment || inner.kind === k.BinaryExpression) inner.forEachChild(targets);
    };
    const visit = (node: Ast.Node): void => {
      if (this.isAssignment(node)) {
        const left = this.skipOuter(node.left);
        if (left.kind === k.PropertyAccessExpression) add(left as Ast.PropertyAccessExpression, node.right);
        else if (left.kind === k.ArrayLiteralExpression || left.kind === k.ObjectLiteralExpression) targets(left);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return (this.propertyWrites = out);
  }

  /**
   * The project functions an expression may evaluate to: a function written there, one
   * a binding or property holds, either branch of a conditional, what a project
   * function called there returns, a function a library wrapper is given.
   */
  protected functionsOf(expression: Ast.Node, depth = 0): FnNode[] {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) return [node];
    if (depth > 4) return [];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return [...this.functionsOf(conditional.whenTrue, depth + 1), ...this.functionsOf(conditional.whenFalse, depth + 1)];
    }
    if (node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) return [...this.functionsOf(binary.left, depth + 1), ...this.functionsOf(binary.right, depth + 1)];
      if (operator === k.AmpersandAmpersandToken) return this.functionsOf(binary.right, depth + 1);
      return [];
    }
    if (node.kind === k.CallExpression) {
      // `visit(p, makeBump())`: what the function called returns.
      const bodies = this.calleeBodies(node as Ast.CallExpression);
      if (!bodies.length) {
        const wrapped = this.functionFromExpression(node);
        return wrapped ? [wrapped] : [];
      }
      return bodies.flatMap((body) => (this.returnedExpressions(body) ?? []).flatMap((value) => this.functionsOf(value, depth + 1)));
    }
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return [];
    const member = this.calleeMember(node);
    if (member?.name !== undefined) {
      const held = this.propertyValues(member.receiver, member.name);
      if (held.values.length) return held.values.flatMap((value) => this.functionsOf(value, depth + 1));
    }
    if (node.kind === k.ElementAccessExpression) return [];
    const fn = this.functionFromExpression(node);
    return fn ? [fn] : [];
  }

  /** Whether a value may be an array: a list type, or a union with one (`string[] | number[]`). */
  protected mayBeList(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (!(type.flags & TypeFlags.Union)) return this.facts.isList(type);
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.facts.isList(member));
  }


  /**
   * Whether a write of a function may happen after the call returns: in an async
   * function, after its first `await` (or inside a loop around it); in a generator,
   * anywhere, since its body runs as it is iterated.
   */
  protected afterSuspension(fn: FnNode, at: Ast.Node | undefined): boolean {
    const k = this.kind;
    if ((fn as Ast.FunctionDeclaration).asteriskToken) return true;
    const async = (fn as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    if (!async || !fn.body) return false;
    let first: Ast.Node | undefined;
    const find = (node: Ast.Node): void => {
      if (first || this.isFunctionBoundary(node)) return;
      if (node.kind === k.AwaitExpression || (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).awaitModifier)) {
        first = node;
        return;
      }
      node.forEachChild(find);
    };
    fn.body.forEachChild(find);
    if (!first) return false;
    if (!at || at.pos >= first.pos) return true;
    const loops = [k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement];
    for (let node = at.parent; node && !same(node, fn); node = node.parent) if (loops.includes(node.kind) && within(first, node)) return true;
    return false;
  }

  /**
   * For TACTIQL1004 and TACTIQL1005: a field argument that is each item of a list in a loop (see `loopItemIn`), and what
   * to write instead: a call for each value, written out where the list's values are literals written out.
   */
  protected loopAdvice(expression: Ast.Node): { at: Ast.Node; message: string } | undefined {
    const k = this.kind;
    const loop = this.loopItemIn(expression);
    if (!loop) return undefined;
    // The field's call, with the item replaced by each value (`avatar({ size: 24 })`), where the argument is the item itself.
    let call: Ast.Node | undefined = expression.parent;
    while (call && call.kind !== k.CallExpression && !this.isFunctionBoundary(call)) call = call.parent;
    const node = this.skipOuter(expression);
    const whole = node.kind === k.Identifier && (node as Ast.Identifier).text === loop.item;
    let calls: string[] | undefined;
    if (whole && loop.values && call?.kind === k.CallExpression) {
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const field = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
      const start = (call as Ast.CallExpression).arguments.pos;
      const source = this.sourceFile.text.slice(start, (call as Ast.CallExpression).arguments.end);
      const from = expression.getStart(this.sourceFile) - start;
      const shorthand = expression.parent?.kind === k.ShorthandPropertyAssignment;
      calls = field === undefined ? undefined : loop.values.map((value) =>
        `${field}(${source.slice(0, from)}${shorthand ? `${loop.item}: ` : ''}${value}${source.slice(from + this.text(expression).length)})`.replace(/\(\s+/, '('));
    }
    return {
      at: expression,
      message: `"${loop.item}" is each item of "${this.text(loop.list)}" in turn, and a query asks for a field once for each argument value it ` +
        'knows when it starts, not once for each pass of a loop. ' +
        (calls ? `Write one call for each value: ${calls.join(' and ')}.`
          : 'Write one call for each value the loop takes, or render a child component for each value that starts a query of its own with the value as a prop.'),
    };
  }

  /**
   * A name in `expression` that is each item of a list in a loop: the first parameter of a function handed to a list's
   * method that calls it per item (`SIZES.map((size) => ...)`), or the variable a `for...of` loop declares. With the list,
   * and the values its items are where the list is a `const` of an array of literals written out (`[24, 48] as const`).
   */
  protected loopItemIn(expression: Ast.Node): { item: string; list: Ast.Node; values?: string[] } | undefined {
    const k = this.kind;
    for (const reference of this.referencesIn(expression)) {
      let name: Ast.Node = reference;
      while (name.kind === k.PropertyAccessExpression || name.kind === k.ElementAccessExpression) name = (name as Ast.PropertyAccessExpression).expression;
      name = this.skipOuter(name);
      if (name.kind !== k.Identifier) continue;
      const declaration = this.declarationOf(name);
      let list: Ast.Node | undefined;
      if (declaration?.kind === k.Parameter && (declaration.parent as FnNode | undefined)?.parameters[0] === declaration) {
        const callback = declaration.parent!;
        const call = callback.parent;
        const callee = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === callback ? this.skipOuter((call as Ast.CallExpression).expression) : undefined;
        if (callee?.kind === k.PropertyAccessExpression && LOOP_METHODS.has((callee as Ast.PropertyAccessExpression).name.text)) list = (callee as Ast.PropertyAccessExpression).expression;
      } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
        list = (declaration.parent.parent as Ast.ForOfStatement).expression;
      }
      if (!list) continue;
      // (The literals a `const` list holds, as written: `const SIZES = [24, 48] as const`.)
      const held = this.skipOuter(list);
      const variable = held.kind === k.Identifier ? this.declarationOf(held) : undefined;
      const initializer = variable?.kind === k.VariableDeclaration && this.isConstName((variable as Ast.VariableDeclaration).name) && (variable as Ast.VariableDeclaration).initializer
        ? this.skipOuter((variable as Ast.VariableDeclaration).initializer!) : held;
      const elements = initializer.kind === k.ArrayLiteralExpression ? (initializer as Ast.ArrayLiteralExpression).elements : undefined;
      const literal = (element: Ast.Node) => element.kind === k.NumericLiteral || element.kind === k.StringLiteral || element.kind === k.TrueKeyword || element.kind === k.FalseKeyword;
      const values = elements?.length && elements.length <= 8 && elements.every(literal) ? elements.map((element) => this.text(element)) : undefined;
      return { item: (name as Ast.Identifier).text, list, ...(values ? { values } : {}) };
    }
    return undefined;
  }

  /** The longest references (`p.opts.n`) in an expression, each once. */
  protected referencesIn(expression: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        // The name in `a.name` is not a reference of its own.
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        let chain: Ast.Node = node;
        for (;;) {
          const outer = chain.parent;
          if (!outer || !within(outer, expression)) break;
          const isBase = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression) &&
            same((outer as Ast.PropertyAccessExpression).expression, chain);
          if (!isBase && !this.isWrapper(outer)) break;
          chain = outer;
        }
        out.push(chain);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return out;
  }
}
