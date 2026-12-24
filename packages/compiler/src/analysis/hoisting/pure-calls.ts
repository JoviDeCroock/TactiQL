/**
 * Calls that can run at the start as well: pure functions of the project and of libraries, and the statements that
 * leave a function.
 */
import type { HoistedGuard, Throwing } from '../analysis-types.ts';
import { PURE_GLOBALS, PURE_NUMBER_FUNCTIONS, QUIET_PRIMITIVE_METHODS, QUIET_WITHOUT_ARGUMENTS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isLanguageLibPath } from '../builtins.ts';
import { DEFINE_QUERY, START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { OperationIR } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import { OpaqueRuns } from '../writes/opaque-runs.ts';

export abstract class PureCalls extends OpaqueRuns {
  /** The names this module declares bindings of (see `declaresName`). */
  private declaredNames: Set<string> | undefined;
  /** Every name this module may assign to, in any part of an assignment's target (in `Assignments`). */
  protected abstract assignedNames(): ReadonlySet<string>;
  /** Arguments of a mutation or subscription call are evaluated where they are written, once, when the call runs; nothing about them needs to be known earlier (in `HoistedArguments`). */
  protected abstract isInPlace(expression: Ast.Node, operation: OperationIR): boolean;
  /** Source text of an expression evaluated where a page's variables are computed (in `PageParameters`). */
  protected abstract hoistText(expression: Ast.Node): string;
  protected abstract guardsOnPath(access: Ast.Node, operation: OperationIR, throughFunctions: boolean): { hoisted: HoistedGuard[]; blocked: Ast.Node | undefined; unmodeled: Ast.Node | undefined; before: Ast.Node[] } | undefined;
  /** The first of the statements run between the query start and a read (see `guardsOnPath`) that may throw (see `codeMayThrow`) (in `QuietCode`). */
  protected abstract throwingCallIn(statements: readonly Ast.Node[]): Ast.Node | undefined;
  /** Whether code may throw, by one model of how it runs, shared by a value hoisted to where the query starts (`throwsOtherwise`), the code run before it (`throwingCallIn`) and the functions that code calls (`bodyMayThrow`) (in `QuietCode`). */
  protected abstract codeMayThrow(roots: readonly Ast.Node[], mode: 'before' | 'body' | 'value'): Throwing;

  /**
   * For `callMayThrow`: a function of the language that cannot throw on what it is given: `Math`'s of numbers,
   * `Number.isInteger` and the other tests of `Number`, `Array.isArray`, `Object.is`. Any other library function may
   * (`JSON.parse`, `structuredClone`, `new URL`, a getter, a function typed `never`): it is not read.
   */
  protected quietLibraryCall(call: Ast.CallExpression, declaration: Ast.SignatureDeclaration): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return false;
    const owner = declaration.parent;
    const member = declaration.kind === k.MethodSignature ? (declaration as Ast.MethodSignatureDeclaration).name : undefined;
    if (!owner || owner.kind !== k.InterfaceDeclaration || member?.kind !== k.Identifier) return false;
    const interfaceName = (owner as Ast.InterfaceDeclaration).name.text;
    const name = (member as Ast.Identifier).text;
    if (!/(^|\/)lib\.[\w.]*\.d\.ts$/.test(declaration.getSourceFile().fileName)) return false;
    if (interfaceName === 'Math') {
      // Of a bigint or a symbol, a TypeError.
      const { TypeFlags } = this.host.backend.sync;
      const args = call.arguments.map((argument) => this.skipOuter(argument));
      if (args.some((argument) => argument.kind === k.SpreadElement)) return false;
      this.prefetchTypes(args);
      return args.every((argument) => !!(this.typeAt(argument).flags & TypeFlags.NumberLike));
    }
    if (interfaceName === 'NumberConstructor') return ['isFinite', 'isInteger', 'isNaN', 'isSafeInteger'].includes(name);
    if (interfaceName === 'ArrayConstructor') return name === 'isArray';
    if (interfaceName === 'ObjectConstructor') return name === 'is';
    return false;
  }

  /**
   * A call of the language's own whose value is that of the primitives it is given, so that in an argument it is computed
   * where the query starts, as it would be one line earlier (`const n = Number(limit)`): a global function of
   * `PURE_GLOBALS` (`Number`, `String`, `parseInt`, `encodeURIComponent`, ...), `Number.parseInt` and the other functions
   * of `PURE_NUMBER_FUNCTIONS`, `Math`'s but `random`, or a method the language declares for a value whose declared type
   * is a primitive (`text.trim()`, `n.toFixed(2)`). By the declared types, before narrowing, as where the query starts:
   * each argument a string, number, boolean or null or undefined (a bigint converts to a number with a TypeError; an
   * object runs its `valueOf` or `toString`, which is the program's code: `Number(box)` is not one), the receiver
   * a primitive too. The name is the global's: no binding of this module has it (`isGlobalObject`, and none declared in
   * the module, where the value may be computed), and the module assigns nothing to it or through it (`Math.max = f`,
   * `globalThis.Number = f`, `String.prototype.trim = f`; another module's is outside the model, as a patched prototype
   * is: SOUNDNESS.md). A method only the language declares (not one a `declare global` adds). `quiet` when it cannot
   * throw on those values, `throws` when it may (`n.toFixed(digits)`, `BigInt(text)`), which the throw rule decides as for
   * any value that may (`throwsOtherwise`). Undefined for any other call.
   */
  protected pureCall(node: Ast.Node): 'quiet' | 'throws' | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (call.arguments.some((argument) => argument.kind === k.SpreadElement)) return undefined;
    const callee = this.skipOuter(call.expression);
    const assigned = this.assignedNames();
    let quiet: boolean;
    if (callee.kind === k.Identifier) {
      const name = (callee as Ast.Identifier).text;
      const kind = PURE_GLOBALS.get(name);
      if (!kind || !this.isGlobalObject(callee, name) || this.declaresName(name) || assigned.has(name)) return undefined;
      quiet = kind === 'quiet';
    } else if (callee.kind === k.PropertyAccessExpression) {
      const access = callee as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      const name = access.name.text;
      const receiver = this.skipOuter(access.expression);
      const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
      if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) {
        if (owner === 'Math' ? name === 'random' : !PURE_NUMBER_FUNCTIONS.has(name)) return undefined;
        if (this.declaresName(owner) || assigned.has(owner)) return undefined;
        quiet = true;
      } else {
        if (!this.primitiveOperand(receiver, false) || (assigned.has(name) && assigned.has('prototype'))) return undefined;
        quiet = QUIET_PRIMITIVE_METHODS.has(name) || (QUIET_WITHOUT_ARGUMENTS.has(name) && !call.arguments.length);
      }
      // What the language declares, all of it: a member a `declare global` adds (or overloads) has code out of sight.
      const symbol = this.symbolAt(access.name);
      if (!symbol || !symbol.declarations.length || !symbol.declarations.every((handle) => isLanguageLibPath(handle.path))) return undefined;
    } else return undefined;
    for (const argument of call.arguments) {
      const operand = this.primitiveOperand(argument, true);
      if (!operand) return undefined;
      if (operand === 'bigint') quiet = false;
    }
    return quiet ? 'quiet' : 'throws';
  }

  /**
   * Why a call that looks like one `pureCall` accepts is not, for TACTIQL1004: an object handed to a conversion, `Math.random`,
   * a name of the module's own, a module that assigns to it, a receiver that may be an object. Undefined for other calls.
   */
  protected whyNotPure(node: Ast.Node): string | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression || this.pureCall(node)) return undefined;
    const call = node as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    const assigned = this.assignedNames();
    const objectArgument = () => {
      const argument = call.arguments.find((each) => each.kind === k.SpreadElement || !this.primitiveOperand(each, true));
      if (!argument) return undefined;
      return argument.kind === k.SpreadElement ? `its arguments are spread from "${this.text((argument as Ast.SpreadElement).expression)}"`
        : `"${this.text(argument)}" is not a string, number or boolean by its declared type, and converting anything else may run code of its own (an object's valueOf() or toString())`;
    };
    if (callee.kind === k.Identifier) {
      const name = (callee as Ast.Identifier).text;
      if (!PURE_GLOBALS.has(name)) return undefined;
      if (!this.isGlobalObject(callee, name) || this.declaresName(name)) return `"${name}" is a name this module declares, not the language's ${name}()`;
      if (assigned.has(name)) return `this module assigns to "${name}", so it may not be the language's ${name}()`;
      return objectArgument();
    }
    if (callee.kind !== k.PropertyAccessExpression) return undefined;
    const access = callee as Ast.PropertyAccessExpression;
    const name = this.text(access.name);
    const receiver = this.skipOuter(access.expression);
    const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
    if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) {
      if (owner === 'Math' && name === 'random') return 'Math.random() gives another value each time it is called';
      if (owner === 'Number' && !PURE_NUMBER_FUNCTIONS.has(name)) return undefined;
      if (this.declaresName(owner) || assigned.has(owner)) return `this module declares or assigns to "${owner}"`;
      return objectArgument();
    }
    if (!QUIET_PRIMITIVE_METHODS.has(name) && !QUIET_WITHOUT_ARGUMENTS.has(name)) return undefined;
    if (!this.primitiveOperand(receiver, false)) {
      const type = this.declaredType(receiver);
      return `"${this.text(receiver)}" may be an object by its declared type${type ? ` (${this.checker.typeToString(type)})` : ''}, whose ${name}() is code of its own`;
    }
    return objectArgument();
  }

  /**
   * For `pureCall`: whether a value is a primitive by every type it may be declared with (see `declaredTypes`): a string,
   * number, boolean or enum (a branded one, `string & { brand }`, too), null or undefined; `bigint` for an argument that
   * may be a bigint (allowed, but it may throw), and for a receiver a bigint is as the others. Not a symbol, an object, or
   * what says nothing (`any`, `unknown`, a type parameter without a primitive constraint).
   */
  private primitiveOperand(node: Ast.Node, argument: boolean): boolean | 'bigint' {
    const { TypeFlags } = this.host.backend.sync;
    const types = this.declaredTypes(node);
    if (!types) return false;
    // Not `void`: a `() => void` result may be any value at run time, an object whose `toString` is code of its own.
    const plain = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.EnumLike | TypeFlags.Null |
      TypeFlags.Undefined;
    const bigint = TypeFlags.BigIntLike;
    let out: boolean | 'bigint' = true;
    const members = types
      .flatMap((type) => (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]))
      .map((type) => (type.flags & TypeFlags.TypeParameter ? this.checker.getBaseConstraintOfType(type) : type));
    for (const member of members) {
      if (!member) return false;
      // A union under a constraint: each of its members.
      const parts = member.flags & TypeFlags.Union ? (member as Sync.UnionOrIntersectionType).getTypes() : [member];
      for (const part of parts) {
        const flags = part.flags & TypeFlags.Intersection
          ? (part as Sync.UnionOrIntersectionType).getTypes().reduce((all, each) => all | (each.flags & (plain | bigint)), 0)
          : part.flags;
        if (flags & plain && !(flags & bigint)) continue;
        if (flags & bigint && !(flags & plain)) {
          if (argument) out = 'bigint';
          continue;
        }
        return false;
      }
    }
    return out;
  }

  /** The values a call `pureCall` accepts is computed from: its arguments, and a method's receiver. */
  protected pureOperands(call: Ast.CallExpression): Ast.Node[] {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const operands: Ast.Node[] = [...call.arguments];
    if (callee.kind === k.PropertyAccessExpression) {
      const receiver = (callee as Ast.PropertyAccessExpression).expression;
      const owner = this.skipOuter(receiver);
      const global = owner.kind === k.Identifier && ((owner as Ast.Identifier).text === 'Math' || (owner as Ast.Identifier).text === 'Number') &&
        this.isGlobalObject(owner, (owner as Ast.Identifier).text);
      if (!global) operands.unshift(receiver);
    }
    return operands;
  }

  /** Whether this module declares a binding of a name, anywhere: a value computed where the query starts is not read where it is written. */
  private declaresName(name: string): boolean {
    if (!this.declaredNames) {
      const k = this.kind;
      const names = new Set<string>();
      const visit = (node: Ast.Node) => {
        switch (node.kind) {
          case k.VariableDeclaration:
          case k.Parameter:
          case k.BindingElement:
          case k.FunctionDeclaration:
          case k.FunctionExpression:
          case k.ClassDeclaration:
          case k.ClassExpression:
          case k.EnumDeclaration:
          case k.ModuleDeclaration:
          case k.ImportEqualsDeclaration:
          case k.ImportSpecifier:
          case k.ImportClause:
          case k.NamespaceImport: {
            const declared = (node as Ast.VariableDeclaration).name;
            if (declared?.kind === k.Identifier) names.add((declared as Ast.Identifier).text);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      this.declaredNames = names;
    }
    return this.declaredNames.has(name);
  }

  /**
   * Whether `child` of `node` runs only under a condition that is not a guard: the
   * body of a loop, a `switch` case, a `try` block (what throws there is caught) or
   * `catch` clause, a labeled statement (it can be left with `break`).
   */
  protected isConditionalStatement(node: Ast.Node, child: Ast.Node): boolean {
    const k = this.kind;
    switch (node.kind) {
      case k.ForStatement:
        return !same((node as Ast.ForStatement).initializer, child);
      case k.ForOfStatement:
      case k.ForInStatement:
        return same((node as Ast.ForOfStatement).statement, child);
      case k.WhileStatement:
      case k.DoStatement:
      case k.CaseClause:
      case k.DefaultClause:
      case k.CatchClause:
      case k.LabeledStatement:
        return true;
      case k.TryStatement:
        return same((node as Ast.TryStatement).tryBlock, child);
    }
    return false;
  }

  /**
   * Whether a statement may leave the code after it unrun: it returns, throws, or
   * breaks out of or continues a loop around it.
   */
  protected mayLeave(statement: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node, loops: number, switches: number) => {
      if (found || this.isFunctionBoundary(node)) return;
      switch (node.kind) {
        case k.ReturnStatement:
        case k.ThrowStatement:
          found = true;
          return;
        case k.BreakStatement:
        case k.ContinueStatement: {
          // One without a label leaves the innermost loop (or, for `break`, switch) in the statement.
          const jump = node as Ast.BreakStatement;
          const inside = node.kind === k.BreakStatement ? loops + switches : loops;
          if (jump.label || !inside) found = true;
          return;
        }
      }
      const loop = node.kind === k.ForStatement || node.kind === k.ForOfStatement || node.kind === k.ForInStatement ||
        node.kind === k.WhileStatement || node.kind === k.DoStatement;
      node.forEachChild((inner) => visit(inner, loops + (loop ? 1 : 0), switches + (node.kind === k.SwitchStatement ? 1 : 0)));
    };
    visit(statement, 0, 0);
    return found;
  }

  /** Whether a statement always returns or throws. */
  protected exits(statement: Ast.Node): boolean {
    const k = this.kind;
    if (statement.kind === k.ReturnStatement || statement.kind === k.ThrowStatement) return true;
    if (statement.kind !== k.Block) return false;
    const last = (statement as Ast.Block).statements.at(-1);
    return !!last && this.exits(last);
  }

  /**
   * Whether evaluating an expression early can throw: it reads a property of
   * something whose declared type admits null or undefined (`p.opts.limit`), which the
   * code where it is written may only do because a guard ruled that out.
   */
  private mayThrow(expression: Ast.Node): boolean {
    const k = this.kind;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (
        (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
        !(node as Ast.PropertyAccessExpression).questionDotToken &&
        this.mayBeNullish((node as Ast.PropertyAccessExpression).expression)
      ) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /**
   * Whether evaluating an expression can throw other than by reading a property of null or undefined (see
   * `codeMayThrow`, by the same list as the code around it): `in` or `instanceof` on the wrong operand, a bigint divided
   * by zero (or raised to a negative power), a symbol or an object converted to a string or a number, a spread of what
   * is not a list. Operands are taken at the types they are declared with, before any narrowing, and one whose type says
   * nothing (`any`, a type parameter without a constraint) may be anything.
   */
  protected throwsOtherwise(expression: Ast.Node): boolean {
    return this.codeMayThrow([expression], 'value').throws;
  }

  /** References `typeof x === 'object'` (or `'function'`) proves are objects or null, through `&&`. */
  protected typeofObjectReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind !== k.BinaryExpression) return;
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.AmpersandAmpersandToken) {
        visit(binary.left);
        visit(binary.right);
        return;
      }
      if (operator !== k.EqualsEqualsEqualsToken && operator !== k.EqualsEqualsToken) return;
      for (const [left, right] of [[binary.left, binary.right], [binary.right, binary.left]] as const) {
        const test = this.skipOuter(left);
        const kind = this.skipOuter(right);
        if (test.kind !== k.TypeOfExpression || (kind.kind !== k.StringLiteral && kind.kind !== k.NoSubstitutionTemplateLiteral)) continue;
        if ((kind as Ast.StringLiteral).text !== 'object' && (kind as Ast.StringLiteral).text !== 'function') continue;
        const operand = this.skipOuter((test as Ast.TypeOfExpression).expression);
        if (operand.kind === k.Identifier || operand.kind === k.PropertyAccessExpression) out.add(this.referenceText(operand));
      }
    };
    visit(expression);
    return out;
  }

  /**
   * The types an expression may evaluate to as the code declares them, before any
   * narrowing: a reference's declared type, a literal key's property, an index
   * signature's values, either branch of a conditional or operand of `||`, `??`, `&&`.
   * Undefined when the declarations say nothing (it may be anything).
   */
  protected declaredTypes(expression: Ast.Node): Sync.Type[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.Identifier:
      case k.PropertyAccessExpression: {
        const type = this.declaredType(node);
        return type && [type];
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const base = this.declaredTypes(access.expression);
        if (!base) return undefined;
        const key = this.literalKey(access.argumentExpression);
        const { IndexKind } = this.host.backend.sync;
        const out: Sync.Type[] = [];
        for (const type of base) {
          const object = this.checker.getNonNullableType(type);
          const member = key !== undefined ? this.facts.propertyType(object, key) : undefined;
          const found = member ?? this.checker.getIndexTypeOfType(object, IndexKind.Number) ?? this.checker.getIndexTypeOfType(object, IndexKind.String);
          if (!found) return undefined;
          out.push(found);
        }
        return out;
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        const whenTrue = this.declaredTypes(conditional.whenTrue);
        const whenFalse = whenTrue && this.declaredTypes(conditional.whenFalse);
        return whenTrue && whenFalse && [...whenTrue, ...whenFalse];
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.CommaToken) return this.declaredTypes(binary.right);
        if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.AmpersandAmpersandToken) {
          const left = this.declaredTypes(binary.left);
          const right = left && this.declaredTypes(binary.right);
          return left && right && [...left, ...right];
        }
        break;
      }
    }
    return [this.typeAt(node)];
  }

  /**
   * Source text that evaluates an expression where the operation starts. One that may
   * throw there is wrapped in the guards it is written under: `p.opts ? q.todos({
   * limit: p.opts.limit }) : []` hoists `p.opts ? p.opts.limit : undefined`. Undefined
   * when such a guard cannot be evaluated there (reported when `report` is set).
   * `guarded` is set when the value may be undefined there although the code reading
   * the field can rely on it (the guard narrowed it).
   */
  protected hoistedText(expression: Ast.Node, operation: OperationIR, report: boolean): { text: string; guarded: boolean } | undefined {
    const text = this.text(expression);
    if (this.isInPlace(expression, operation)) return { text, guarded: false };
    const otherwise = this.throwsOtherwise(expression);
    if (!otherwise && !this.mayThrow(expression)) return { text: this.hoistText(expression), guarded: this.mayBeNullish(this.skipOuter(expression)) };
    const pages = this.operationMeta.get(operation)?.pages;
    const runs = pages?.kind === 'pages' ? 'a page is requested' : pages?.kind === 'adhoc' ? 'api.query() is called'
      : pages?.kind === 'definition' ? `the definition "${pages.name ?? DEFINE_QUERY}" runs` : `${START_QUERY}() runs`;
    const where = operation.operation === 'query' ? `query starts (${runs})` : `${operation.operation} is sent`;
    // What narrows the value in the source (an early exit, a `switch`, a type guard) has
    // not run yet where it is computed: optional chaining keeps it from throwing there.
    // Anything else that throws has to be kept from running by the guards themselves.
    const safe = this.totalText(expression, new Set(), true);
    const guards = safe === undefined ? undefined : this.guardsOnPath(expression, operation, true);
    const thrower = otherwise && guards && !guards.unmodeled ? this.throwingCallIn(guards.before) : undefined;
    if (safe === undefined || (otherwise && (!guards || guards.unmodeled || thrower))) {
      if (report) {
        const unmodeled = guards?.unmodeled ?? thrower;
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" can throw when it is evaluated before the code around it has run, where the ${where}` +
          (unmodeled ? `, and whether it runs depends on "${this.text(unmodeled).split('\n')[0]!.replace(/\s*\{$/, '')}", which the query cannot evaluate there. ` : '. ') +
          'Compute the value with property reads only, guard the read with values known when the query starts (if, ?:, &&, ||, ??), or pass the value in from a parent.', { recipe: 'guard-known-values' });
      }
      return undefined;
    }
    if (!guards) return { text: safe, guarded: true };
    const blocked = guards.blocked ?? guards.hoisted.find(({ expression: guard }) => this.guardText(guard) === undefined)?.expression;
    if (blocked) {
      if (report) {
        // Its reads made safe (`route.params!.id` as `route.params?.id`), kept in a const before that point, then guard the read
        // as well: the guard that is not known there stays as it is, around the read and not around the value.
        const inner = this.skipOuter(expression);
        const name = inner.kind === this.kind.PropertyAccessExpression ? this.text((inner as Ast.PropertyAccessExpression).name) : 'value';
        // (Without the assertions the made-safe text keeps: `route.params!?.id`.)
        const unthrowing = safe.replace(/!(?=\?\.)/g, '');
        const instead = unthrowing !== text
          ? `Read it so that it cannot throw, in a const declared before that point (const ${name} = ${unthrowing};), and guard the read with ` +
            `that const as well (${name} !== undefined && ...), or pass the value in from a parent.`
          : 'Guard it with values declared before that point, or pass the value in from a parent.';
        this.report('error', codes.guardNotHoistable, expression,
          `"${text}" is only safe to evaluate when "${this.text(blocked)}" holds, but that is not known when the ` +
          `${where}, where the value is needed. ${instead}`, { recipe: 'guard-known-values' });
      }
      return undefined;
    }
    if (!guards.hoisted.length) return { text: safe, guarded: !otherwise || safe !== this.hoistText(expression) || this.mayBeNullish(this.skipOuter(expression)) };
    // References the guards test before the value is computed are not nullish there.
    const known = new Set<string>();
    for (const { expression: guard, positive, nullish } of guards.hoisted) {
      if (positive && !nullish) for (const ref of this.testedReferences(guard)) known.add(ref);
    }
    const value = this.totalText(expression, known, true) ?? safe;
    const condition = guards.hoisted
      .map(({ expression: guard, positive, nullish }) => {
        const inner = this.guardText(guard)!;
        const simple = /^[\w$.?]+$/.test(inner);
        if (nullish) return `${simple ? inner : `(${inner})`} == null`;
        return positive ? (simple ? inner : `(${inner})`) : `!${simple ? inner : `(${inner})`}`;
      })
      .join(' && ');
    return { text: `${condition} ? ${/^[\w$.?]+$/.test(value) ? value : `(${value})`} : undefined`, guarded: true };
  }
}
