/**
 * The arguments of a field call: constants and folded values, ambient values (a module-level
 * binding, a context's value), and where those are written and provided. What it calls further up
 * the chain is declared as abstract members in the layers below, or here when no other layer calls
 * it.
 */
import { getNullableType, isEnumType, isInputObjectType, isListType, isNonNullType, isScalarType, type GraphQLInputType } from 'graphql';
import type { ArgumentSite } from './analysis-results.ts';
import type { AmbientRead, AmbientValueRead, FieldSite, FnNode, OperationMeta, PagesMeta, Place } from './analysis-types.ts';
import { constant, within } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { DEFINE_QUERY, START_PAGES, START_QUERY } from '../schema/codegen.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { ambientBindingKey, ambientKey, mixedArgumentAdvice, type AmbientPlace, type AmbientValue, type AmbientWrite, type ArgValue, type FragmentIR, type OperationIR, type ProviderSite, type RootIR, type VariableDef } from '../ir.ts';
import { literalToValue, placeholderFor } from '../shared/literal.ts';
import { graphqlName } from '../project/module-names.ts';
import { ModuleSyntax } from './module-syntax.ts';
import { keyOf, same } from '../shared/node-keys.ts';

export abstract class ArgumentSites extends ModuleSyntax {
  /** Argument expressions of the module and what each becomes, for `tactiql why`. */
  readonly argumentSites: ArgumentSite[] = [];
  /**
   * Where a consumer fragment's data reaches the function reading it (see `readerWindow`):
   * the call of the hook whose query it reads, or the context read (`useContext(Ctx)`).
   */
  protected readerStarts = new Map<FragmentIR, { node: Ast.Node; context: boolean }>();
  /** Reader fragments of contexts that carry schema data, by the context's name (see `contextFragment`). */
  protected contextReaders = new Map<FragmentIR, string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** TACTIQL1004 for an argument that calls a function: compute it first, then pass the result (in `Assignments`). */
  protected abstract callNotHoisted(expression: Ast.Node, call: Ast.Node, hint: string, kind: 'pages' | 'adhoc' | undefined): void;
  /** The first call in an expression that is not computed where the query starts (in `Assignments`). */
  protected abstract firstImpureCall(expression: Ast.Node): Ast.Node | undefined;
  /** Whether `this` in an arrow function given to api.query() in `owner` is copied at the call (see `copiedThis`). */
  protected abstract copiesThis(owner: Ast.Node): boolean;
  /** A const of this module an argument reads that is declared after the query starts, in the same function (in `Assignments`). */
  protected abstract declaredAfter(expression: Ast.Node, meta: OperationMeta): Ast.VariableDeclaration | undefined;
  /** References under `node` to schema data declared outside a nested feed's page function (in `PagesData`). */
  protected abstract foreignDataIn(node: Ast.Node, meta: PagesMeta): Ast.Identifier[];
  /** An imported binding declared with `let` or `var`, which its own module may change (in `Assignments`). */
  protected abstract importedLet(expression: Ast.Node): string | undefined;
  /** The name of a `let` or `var` at the top of a module, this one or the one it is imported from (in `Assignments`). */
  protected abstract moduleLet(node: Ast.Node): string | undefined;
  /** An argument of a field read from a mutation/subscription result that is not known when it is sent (in `ArgumentValues`). */
  protected abstract notKnownWhenSent(expression: Ast.Node, operation: OperationIR, change?: string, at?: Ast.Node, extra?: Pick<Diagnostic, 'related'>): void;
  /** The first call in an expression, outside the functions written in it. */ /** The first part of a fragment's argument that is neither a constant nor a value every query can compute (see `ambientOf`): a call, or a name, `prop` when it is a parameter of the fragment's function. For TACTIQL1005. / /** Schema data an argument is computed from (`query.viewer` in `const n = query.viewer?.name.length`): the reads in the expression, and in the initializers of this module's consts it reads (in `Assignments`). */
  protected abstract queryDataIn(expression: Ast.Node, depth?: number): Ast.Node | undefined;
  /** The first reference in an expression that is not a constant, an ambient value or a `const` of a literal, and whether it is a prop of `fn` (in `Assignments`). */
  protected abstract unknownLeaf(expression: Ast.Node, fn: FnNode | undefined): { node: Ast.Node; prop: boolean } | undefined;
  /** A read of a name an `api.query()` callback uses whole, anywhere in `expression`. */
  protected abstract wholeCaptureIn(expression: Ast.Node, meta: OperationMeta): { name: Ast.Node; use: Ast.Node } | undefined;

  // ---------------------------------------------------------------------------
  // Arguments
  // ---------------------------------------------------------------------------

  /** A value the checker knows exactly (`const PAGE = 5`) is as good as a literal. */
  protected constantValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const nullable = getNullableType(type) as GraphQLInputType;
    if (isListType(nullable) || isInputObjectType(nullable)) return undefined;
    const known = this.typeAt(expression);
    if (known.flags & TypeFlags.NumberLiteral) return constant(String((known as Sync.NumberLiteralType).value));
    if (known.flags & TypeFlags.StringLiteral) {
      const value = (known as Sync.StringLiteralType).value;
      return constant(isEnumType(nullable) ? value : JSON.stringify(value));
    }
    return undefined;
  }

  /**
   * A member of an arguments object the checker knows exactly (`size` of `const SMALL = { size: 16 } as const`), as
   * `constantValue` takes `SMALL.size`: a literal.
   */
  private constantMember(expression: Ast.Node, member: string, type: GraphQLInputType): ArgValue | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const nullable = getNullableType(type) as GraphQLInputType;
    if (isListType(nullable) || isInputObjectType(nullable) || !this.isEffectFree(expression)) return undefined;
    const object = this.typeAt(expression);
    if (object.flags & TypeFlags.Union) return undefined;
    const property = this.checker.getPropertyOfType(object, member);
    const known = property && this.checker.getTypeOfSymbol(property);
    if (!known) return undefined;
    if (known.flags & TypeFlags.NumberLiteral) return constant(String((known as Sync.NumberLiteralType).value));
    if (known.flags & TypeFlags.StringLiteral) {
      const value = (known as Sync.StringLiteralType).value;
      return constant(isEnumType(nullable) ? value : JSON.stringify(value));
    }
    return undefined;
  }

  /**
   * Arithmetic and string concatenation over literals and constants (`PAGE + 1`,
   * `` `%${PREFIX}%` ``), printed as the literal it always evaluates to. Undefined when it
   * is anything else, or when the result is not a value of the argument's type: then it
   * stays a variable, which gets the same value at runtime.
   */
  protected foldedValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const nullable = getNullableType(type) as GraphQLInputType;
    if (!isScalarType(nullable) && !isEnumType(nullable)) return undefined;
    const value = this.fold(expression, 0);
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return undefined;
      const scalar = nullable.name;
      if (scalar === 'Float' || scalar === 'ID' || (scalar === 'Int' && Number.isInteger(value) && Math.abs(value) < 2 ** 31)) {
        return constant(String(value));
      }
      return undefined;
    }
    if (typeof value !== 'string') return undefined;
    if (isEnumType(nullable)) return nullable.getValue(value) ? constant(value) : undefined;
    return nullable.name === 'String' || nullable.name === 'ID' ? constant(JSON.stringify(value)) : undefined;
  }

  /** The value of an expression made of literals, constants, `+ - * / %` and templates. */
  protected fold(expression: Ast.Node, depth: number): string | number | undefined {
    const k = this.kind;
    if (depth > 16) return undefined;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NumericLiteral:
        return Number((node as Ast.NumericLiteral).text);
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return (node as Ast.StringLiteral).text;
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        const operand = this.fold(unary.operand, depth + 1);
        if (typeof operand !== 'number') return undefined;
        if (unary.operator === k.MinusToken) return -operand;
        return unary.operator === k.PlusToken ? operand : undefined;
      }
      case k.TemplateExpression: {
        const template = node as Ast.TemplateExpression;
        let text = template.head.text;
        for (const span of template.templateSpans) {
          const part = this.fold(span.expression, depth + 1);
          if (part === undefined) return undefined;
          text += String(part) + span.literal.text;
        }
        return text;
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        const left = this.fold(binary.left, depth + 1);
        const right = left === undefined ? undefined : this.fold(binary.right, depth + 1);
        if (left === undefined || right === undefined) return undefined;
        const operator = binary.operatorToken.kind;
        if (operator === k.PlusToken) return typeof left === 'string' || typeof right === 'string' ? String(left) + String(right) : left + right;
        if (typeof left !== 'number' || typeof right !== 'number') return undefined;
        if (operator === k.MinusToken) return left - right;
        if (operator === k.AsteriskToken) return left * right;
        if (operator === k.SlashToken) return left / right;
        if (operator === k.PercentToken) return left % right;
        return undefined;
      }
      case k.Identifier: {
        // A constant: what its initializer folds to, or the literal type it is declared with.
        const declaration = this.declarationOf(node);
        if (declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
          const variable = declaration as Ast.VariableDeclaration;
          if (variable.name.kind === k.Identifier && variable.initializer) {
            const folded = this.fold(variable.initializer, depth + 1);
            if (folded !== undefined) return folded;
          }
        }
        const { TypeFlags } = this.host.backend.sync;
        const known = this.typeAt(node);
        if (known.flags & TypeFlags.NumberLiteral) return (known as Sync.NumberLiteralType).value;
        if (known.flags & TypeFlags.StringLiteral) return (known as Sync.StringLiteralType).value;
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * A member of an arguments object that every operation computes for itself (see `ambientOf`): the object read at
   * `member` where the query starts (`SMALL.size` for `user.avatar(SMALL)`). Undefined where the object may be missing.
   */
  private ambientMember(expression: Ast.Node, member: string): AmbientRead | undefined {
    const read = this.ambientOf(expression);
    if (!read || 'fail' in read) return read;
    if (this.mayBeNullish(expression)) return undefined;
    return { ...read, template: ['(', ...read.template, `).${member}`] };
  }

  /** TACTIQL1005 for an argument that reads a module's `let`: false where `node` reads none. */
  private reportModuleLet(node: Ast.Node, owner: string): boolean {
    const changing = this.moduleLet(node);
    if (!changing) return false;
    this.report('error', codes.dynamicInFragment, node,
      `"${changing}" is not a const: its module may change it at any time, so no query can compute it for itself. ` +
      `Declare it with const if it never changes. If it does, pass it to ${owner} as a prop, or keep it in a module-level signal (${changing}.value).`,
      { recipe: 'take-as-prop' });
    return true;
  }

  protected dynamicValue(expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR, member?: string): ArgValue | undefined {
    const hint = path[path.length - 1]!;
    // A nested feed's page parameter where page one is read: its default, written into the parent's document.
    const page = this.pageDefault(expression, root);
    if (page !== undefined) {
      const printed = page ? literalToValue(page.value, type) : undefined;
      if (printed?.kind === 'constant') this.recordArgument(expression, root, path, { literal: printed.text });
      return printed;
    }
    // Inlining drops the expression, so only one that cannot have effects (`next()` typed 'fixed' can).
    // (A member of an arguments object, `member`, is a variable read from it: see `argumentsOfObject`.)
    const constant = member !== undefined ? (root.kind !== 'operation' ? this.constantMember(expression, member, type) : undefined)
      : (this.isEffectFree(expression) ? this.constantValue(expression, type) : undefined) ?? this.foldedValue(expression, type);
    if (constant !== undefined) {
      if (constant.kind === 'constant') this.recordArgument(expression, root, path, { literal: constant.text });
      return constant;
    }
    if (root.kind !== 'operation') {
      const hook = this.consumers.get(root);
      // A value every operation computes for itself needs no argument: see `ambientOf`. (A member of an arguments object
      // that is one, `user.avatar(SMALL)` of a module-level `const SMALL = { size: 16 }`: that member of it, `SMALL.size`.)
      const ambient = member === undefined ? this.ambientOf(expression) : this.ambientMember(expression, member);
      if (ambient && 'fail' in ambient) {
        this.report('error', codes.ambientContext, ambient.fail.node, ambient.fail.message);
        return undefined;
      }
      if (ambient) {
        if (hook !== undefined && this.definitionConsumers.has(root) && ambient.contexts.length) {
          this.ambientContextOutside(expression, ambient, hook);
          return undefined;
        }
        if (this.ambientWritten(expression, root)) return undefined;
        const name = this.ambientArgument(root, ambient, expression, String(type), this.variableHint(expression, path));
        this.recordAmbientArgument(expression, root, path, name);
        return { kind: 'variable', name };
      }
      const context = this.contextReaders.get(root);
      if (context !== undefined) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and the fields read from ${context} are added to the query of every provider ` +
          'of it, which starts before this value is known. Read the field where the provided data comes from and put the result in ' +
          'the context\'s value, or use a value every query can compute for itself: a module-level const, a module-level signal\'s ' +
          'value, useContext() of a module-level context.', { recipe: 'into-context-value' });
        return undefined;
      }
      if (hook !== undefined && this.definitionConsumers.has(root)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and the definition "${hook}" starts its query before it is known: reads of ` +
          'what a definition returns take constant arguments only. Make the value part of the definition\'s argument, ' +
          `(query, arg) => ..., read the field with it there, and pass it where the definition runs: startQuery(${hook}, arg).`, { recipe: 'definition-argument' });
        return undefined;
      }
      if (hook !== undefined) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is not a constant, and "${hook}" starts the query this data comes from before it is known. ` +
          `Move the argument into "${hook}" (read the field there, with the value passed to it as a parameter) and return the result. ` +
          'A value every query can compute for itself is fine here: a module-level const, a module-level signal\'s value, useContext() of a module-level context.',
          { recipe: 'move-into-hook' });
        return undefined;
      }
      const fn = this.fragmentFns.get(root);
      const param = fn && this.slotOf(expression, fn);
      if (param) return this.valueArgument(root, member === undefined ? param : { ...param, path: [...param.path, member] }, expression, type);
      const owner = (fn && this.functionName(fn)) ?? 'this function';
      const reference = this.skipOuter(expression);
      const around = this.nestedPageAround(expression);
      // Schema data from outside the page function is TACTIQL1170, reported once by checkNested.
      if (around && this.foreignDataIn(expression, around).length) return undefined;
      if (around) {
        this.report('error', codes.nestedCapture, expression,
          `"${this.text(expression)}" is not something the parent can supply, and the first page of this list is part of the parent's ` +
          `query: values the page function captures are what a fragment argument may be, props of ${owner}, literals, or values every ` +
          `query computes for itself. A list filtered by local state is its own query: ${START_PAGES}((query, after = null) => …).`);
        return undefined;
      }
      // Each item of a list in a loop: no one value the callers can pass.
      const loop = this.loopAdvice(expression);
      if (loop) {
        this.report('error', codes.dynamicInFragment, loop.at, loop.message, { recipe: 'one-call-per-value' });
        return undefined;
      }
      if (fn && (reference.kind === this.kind.Identifier || reference.kind === this.kind.PropertyAccessExpression) &&
          same(this.resolve(reference).param?.fn, fn)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" is a parameter of ${owner}, but ${owner} assigns to it or changes it through an alias, so it may not ` +
          'hold what the caller passed when the query starts. Read the parameter without changing it, or compute the value in the parent and pass it in.',
          { recipe: 'unchanged-parameter' });
        return undefined;
      }
      const values = 'A value every query can compute for itself needs no prop: a module-level const, a module-level signal ' +
        '(currency.value), useContext(Ctx) of a module-level context, and operators over them, without other calls.';
      // Computed from props (`n * 2`): a fragment argument each spread computes.
      const computed = fn ? this.computedArgument(root, fn, expression, type, path, member) : undefined;
      if (computed && 'kind' in computed) return computed;
      if (computed) {
        const part = this.text(computed.fail);
        const isProp = !!fn && !!this.slotOf(computed.fail, fn);
        const failed = this.skipOuter(computed.fail);
        const call = failed.kind === this.kind.CallExpression || failed.kind === this.kind.NewExpression
          ? `the call ${this.text((failed as Ast.CallExpression).expression)}()${this.pureCall(failed) === 'throws' ? ' (it may throw on what it is given)' : ''}` : undefined;
        const why = computed.ambient
          ? `"${part}", a value every query computes for itself: ` + mixedArgumentAdvice(part, computed.prop)
          : `${isProp ? `"${part}", a prop holding an object or with a default that is not a literal` : call ?? `"${part}"`}, which the query cannot ` +
            'compute where the fragment is spread: a value computed from props may use primitive props (with literal defaults, if any), ' +
            'literals, constants, and the operators that run no code of the program (arithmetic, comparison, logical, ?:, ??, template ' +
            "literals) and the language's conversions that cannot throw (Number(n), label.trim()), not other calls, locals or other values. " +
            `Compute the value in the parent and pass the result as a prop of ${owner}.`;
        this.report('error', codes.dynamicInFragment, computed.fail,
          `"${this.text(expression)}" computes a value from the prop "${computed.prop}" of ${owner} with ${why}`, { recipe: 'compute-in-parent' });
        return undefined;
      }
      // A parameter assigned to (`first = first + 1`): not what the caller passed.
      const assigned = fn && this.reassignedBinding(expression);
      const declaration = assigned && this.declarationOf(assigned);
      if (fn && assigned && declaration && within(declaration, fn) && fn.parameters.some((parameter) => within(declaration, parameter))) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${this.text(expression)}" reads the parameter "${assigned.text}" of ${owner}, but ${owner} assigns to it, so it may not hold what the ` +
          'caller passed when the query starts. Read the parameter without changing it, and write the change in the argument itself ' +
          `(${assigned.text} + 1, say), or compute the value in the parent and pass it in.`, { recipe: 'unchanged-parameter' });
        return undefined;
      }
      // Which part is the problem: something other than a prop (a local, a call).
      const leaf = this.unknownLeaf(expression, fn);
      const part = leaf && !same(this.skipOuter(leaf.node), this.skipOuter(expression)) ? `"${this.text(leaf.node)}" in ` : '';
      if (leaf && this.reportModuleLet(leaf.node, owner)) return undefined;
      this.report('error', codes.dynamicInFragment, leaf && part ? leaf.node : expression,
        `${part}"${this.text(expression)}" is neither a constant nor a parameter of ${owner}, so the query cannot know it when it starts. ` +
        `Pass it in as a prop (a parameter of ${owner}), or compute it in the parent and pass the result. ${values}`, { recipe: 'take-as-prop' });
      return undefined;
    }
    // A context read of the component's own, after the query starts (`const settings = useContext(Ctx)`): read again where it starts.
    const ownContext = !this.canHoist(expression, root) ? this.ownContextValue(expression, root) : undefined;
    if (ownContext) {
      const name = this.addAmbientVariable(root, ownContext, expression, String(type), this.variableHint(expression, path));
      this.recordArgument(expression, root, path, { variable: name });
      return { kind: 'variable', name };
    }
    if (!this.canHoist(expression, root)) {
      const written = this.writtenAfter(expression, this.operationMeta.get(root)!, 'argument');
      const imported = this.importedLet(expression);
      const change = imported
        ? ` "${imported}" is a \`let\` its module can change at any time. Export it as a const, or read it into a const before the query starts.`
        : written && ` ${this.describeStale(written)}`;
      // A write that makes the value stale is what to change: the error is there, and the argument is related.
      const stale = !imported && written ? written.site.at : undefined;
      const at = stale ?? expression;
      const extra = stale && {
        related: [this.host.locate(this.file, expression.getStart(this.sourceFile), expression.end, `the argument "${this.text(expression)}" it makes stale`)],
      };
      const pages = this.operationMeta.get(root)!.pages;
      // A call is never moved to where the query starts, whatever it calls: that is the
      // reason to give, not what its callee is bound to.
      // (Not a call that reads the query's own data, `q.todos(...).length`: that is known only once the query has run.)
      const call = root.operation === 'query' && !(!change && this.queryDataIn(expression)) ? this.firstImpureCall(expression) : undefined;
      if (root.operation !== 'query') this.notKnownWhenSent(expression, root, change, at, extra);
      else if (pages?.kind === 'definition') this.definitionReads(expression, pages);
      else if (call) this.callNotHoisted(expression, call, hint, pages?.kind);
      else if (pages?.kind === 'adhoc' && this.wholeCaptureIn(expression, this.operationMeta.get(root)!)) {
        const { name, use } = this.wholeCaptureIn(expression, this.operationMeta.get(root)!)!;
        const label = this.text(name);
        this.report('error', codes.notHoistable, expression,
          `"${this.text(expression)}" must be known when api.query() is called, and it reads "${label}", which the function given to ` +
          `api.query() also uses whole ("${this.text(use).split('\n')[0]}"), so the properties it reads are not copied when the call is made: ` +
          `the read would see "${label}" as it is when the response is in. Read the value into a const before api.query() ` +
          `(const ${hint} = ${this.text(expression)};) and pass that.`, { recipe: 'read-into-const' });
      } else if (pages?.kind === 'adhoc' && this.thisIn(expression)) {
        const member = this.skipOuter(expression);
        const name = member.kind === this.kind.PropertyAccessExpression ? (member as Ast.PropertyAccessExpression).name.text : hint;
        const local = `const { ${name} } = this; and pass ${name}.`;
        const callback = pages.page;
        if (callback.kind !== this.kind.ArrowFunction) {
          // A `function` has its own `this`; an arrow sees the one around the call, which is copied in a class or an object literal.
          const arrow = this.copiesThis(this.thisOwner(callback)) ? 'Write it as an arrow function, (query) => ..., whose "this" is the one around the call, or read' : 'Read';
          this.report('error', codes.notHoistable, expression,
            `"${this.text(expression)}" must be known when api.query() is called, and it reads the "this" of the function given to api.query(), ` +
            `which is what api.query() calls it with, not the "this" around the call. ${arrow} it into a const before api.query(): ${local}`, { recipe: 'read-into-const' });
        } else {
          this.report('error', codes.notHoistable, expression,
            `"${this.text(expression)}" must be known when api.query() is called, and it reads "this", which is copied at the call only in a ` +
            `method, an accessor or a field of a class or an object literal: here it is what the caller of the function around it makes it. ` +
            `Read it into a const before api.query(): ${local}`, { recipe: 'read-into-const' });
        }
      } else if (pages?.kind === 'adhoc') {
        this.report('error', codes.notHoistable, expression,
          `"${this.text(expression)}" must be known when api.query() is called: use values from around the call, and property reads ` +
          "of them, without declaring variables in the function it is given or calling functions other than the language's conversions of " +
          'primitives (Number(x), text.trim()).', { recipe: 'read-into-const' });
      } else if (pages) {
        const param = pages.param ? `the page parameter ("${this.text(pages.param.name)}"), ` : '';
        this.report('error', codes.notHoistable, at,
          `"${this.text(expression)}" must be known when a page is requested, before the page function runs: use ${param}values ` +
          `declared before ${START_PAGES}(), and property reads and the language's conversions of them (Number(x), text.trim()), without ` +
          `calling other functions or declaring variables in the page function.${change ?? ''}`, { ...extra, recipe: written ? 'compute-final-value' : 'declare-before-pages' });
      } else {
        const reassigned = this.reassignedBinding(expression);
        const data = !reassigned && !change ? this.queryDataIn(expression) : undefined;
        const late = !reassigned && !change && !data ? this.declaredAfter(expression, this.operationMeta.get(root)!) : undefined;
        if (data) {
          this.report('error', codes.notHoistable, expression,
            `"${this.text(expression)}" must be known when ${START_QUERY}() runs, but it is computed from data of the query ("${this.text(data)}"), ` +
            'which is there only once the query has run. Pass the value to a child component that starts a query of its own and reads ' +
            `the field there: <Child ${hint}={${this.text(expression)}} />.`, { recipe: 'second-query' });
        } else if (late) {
          this.report('error', codes.notHoistable, expression,
            `"${this.text(expression)}" must be known when ${START_QUERY}() runs, but "${this.text(late.name)}" is declared after the query starts ` +
            `(line ${this.lineOf(late)}). Declare it before ${START_QUERY}(): move "${this.codeLine(late)}" above it.`, { recipe: 'declare-before' });
        } else if (!reassigned && !change && this.loopAdvice(expression)) {
          const loop = this.loopAdvice(expression)!;
          this.report('error', codes.notHoistable, loop.at, loop.message, { recipe: 'one-call-per-value' });
        } else {
          this.report('error', codes.notHoistable, reassigned ? expression : at,
            `"${this.text(expression)}" must be known when ${START_QUERY}() runs: use values declared before the query starts, and the language's ` +
            'conversions of them (Number(x), text.trim()), without calling other functions' +
            (reassigned
              ? `, and bindings that are never assigned again ("${reassigned.text}" is; declare it with const, or compute the final value before ${START_QUERY}()).`
              : change ? `.${change}` : '.'), reassigned ? { recipe: 'compute-final-value' } : { ...extra, recipe: written || imported ? 'compute-final-value' : 'declare-before' });
        }
      }
      return undefined;
    }
    const whole = this.hoistedText(expression, root, true);
    if (!whole) return undefined;
    const hoisted = member === undefined ? whole : this.memberText(expression, root, whole, member);
    const named = member ?? this.variableHint(expression, path);
    if (!hoisted.guarded || !isNonNullType(type)) {
      const name = this.addVariable(root, named, String(type), hoisted.text, expression);
      this.recordArgument(expression, root, path, { variable: name });
      return { kind: 'variable', name };
    }
    // When the guard does not hold the value is undefined and nothing reads the field,
    // but a required variable must still be given: it falls back to a placeholder.
    const value = placeholderFor(type);
    const printed = value === undefined ? undefined : literalToValue(value, type);
    const placeholder = printed?.kind === 'constant' ? printed.text : undefined;
    if (placeholder === undefined) {
      this.report('error', codes.guardNotHoistable, expression,
        `"${this.text(expression)}" is only known when its guard holds, and ${String(type)} has no value to send otherwise. ` +
        'Move the read into a child component that receives the value as a prop.', { recipe: 'child-with-value' });
      return undefined;
    }
    // `null` would be sent as is (and rejected); `undefined` leaves the variable out.
    const text = `${/^[\w$.]+$/.test(hoisted.text) ? hoisted.text : `(${hoisted.text})`} ?? undefined`;
    const name = this.addVariable(root, named, String(type.ofType), text, expression, placeholder);
    this.recordArgument(expression, root, path, { variable: name });
    return { kind: 'variable', name };
  }

  /**
   * A member of an arguments object that is not a literal (`q.todos(paging)` for
   * `paging.limit`), where the query starts. When the object may be missing there
   * (`paging ? q.todos(paging) : ...`, after `if (!paging) return`), the member is
   * computed under the guards the call is under, as a literal's members are (`paging ?
   * paging.limit : undefined`), and with optional chaining where the guards do not
   * prove the object present: an arguments object that is not there passes no argument.
   */
  private memberText(expression: Ast.Node, root: OperationIR, whole: { text: string; guarded: boolean }, member: string): { text: string; guarded: boolean } {
    const object = /^[\w$.]+$/.test(whole.text) ? whole.text : `(${whole.text})`;
    if (!whole.guarded) return { ...whole, text: `${object}.${member}` };
    const guards = this.guardsOnPath(expression, root, true);
    const usable = guards && !guards.unmodeled && !guards.blocked && guards.hoisted.length &&
      guards.hoisted.every(({ expression: guard }) => this.guardText(guard) !== undefined);
    if (!usable) return { ...whole, text: `${object}?.${member}` };
    const proven = new Set<string>();
    for (const { expression: guard, positive, nullish } of guards.hoisted) {
      if (positive && !nullish) for (const ref of this.testedReferences(guard)) proven.add(ref);
    }
    const condition = guards.hoisted
      .map(({ expression: guard, positive, nullish }) => {
        const inner = this.guardText(guard)!;
        const simple = /^[\w$.?]+$/.test(inner);
        if (nullish) return `${simple ? inner : `(${inner})`} == null`;
        return positive ? (simple ? inner : `(${inner})`) : `!${simple ? inner : `(${inner})`}`;
      })
      .join(' && ');
    const read = proven.has(this.referenceText(this.skipOuter(expression))) ? `${object}.${member}` : `${object}?.${member}`;
    return { text: `${condition} ? ${read} : undefined`, guarded: true };
  }

  /**
   * The name of the variable an argument value becomes: that of the expression when it
   * is a plain name or member (`continent`, `props.continent`, a signal's `.value`),
   * else the path of input fields it is written at (`filter_continent_eq`).
   */
  protected variableHint(expression: Ast.Node, path: readonly string[]): string {
    return this.nameOfValue(expression) ?? path.join('_');
  }

  protected recordArgument(expression: Ast.Node, root: RootIR, path: readonly string[], value: { literal: string } | { variable: string }): void {
    const node = this.skipOuter(expression);
    const start = node.getStart(this.sourceFile), end = node.end;
    if (this.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
    const site: ArgumentSite = { start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.') };
    if ('literal' in value) site.literal = value.literal;
    else {
      const variable = (root as OperationIR).variables.find((candidate) => candidate.name === value.variable)!;
      site.variable = { name: variable.name, type: variable.type, expr: variable.expr };
    }
    this.argumentSites.push(site);
  }

  /** `tactiql why` on an ambient value: the fragment's variable, and where every operation computes it. */
  private recordAmbientArgument(expression: Ast.Node, root: FragmentIR, path: readonly string[], name: string): void {
    const node = this.skipOuter(expression);
    const start = node.getStart(this.sourceFile), end = node.end;
    if (this.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
    const value = root.ambient!.find((each) => each.name === name)!;
    this.argumentSites.push({ start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.'), ambient: { name, type: value.type, expr: value.expr } });
  }

  /** The argument expressions within a range, innermost first. */
  argumentsIn(start: number, end: number): ArgumentSite[] {
    return this.argumentSites.filter((site) => site.start <= end && site.end >= start).sort((a, b) => a.end - a.start - (b.end - b.start));
  }

  /** The name a plain name or member reads (`continent`, `props.continent`, `shown.value`). */
  protected nameOfValue(expression: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const signal = this.signalRead(node);
    if (signal) return this.nameOfValue(signal);
    if (node.kind === k.Identifier) return (node as Ast.Identifier).text;
    if (node.kind === k.PropertyAccessExpression) {
      const name = (node as Ast.PropertyAccessExpression).name;
      return name.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
    }
    return undefined;
  }

  /** TACTIQL1092: a definition reads `expression`, which is neither its argument nor a module constant. */
  /**
   * A member of a module-level `const` of the project (`page.limit`, `SIZES['large']`), not
   * a signal's value: the same object wherever it is read, like the const itself.
   */
  protected moduleConstMember(node: Ast.Node): boolean {
    const k = this.kind;
    let current = this.skipOuter(node);
    let inner: Ast.Node | undefined;
    while (current.kind === k.PropertyAccessExpression || current.kind === k.ElementAccessExpression) {
      if (current.kind === k.PropertyAccessExpression) {
        if (this.isSignalMember((current as Ast.PropertyAccessExpression).name)) return false;
      } else if (this.literalKey((current as Ast.ElementAccessExpression).argumentExpression) === undefined) return false;
      inner = current;
      current = this.skipOuter((current as Ast.PropertyAccessExpression).expression);
    }
    if (current.kind !== k.Identifier) return false;
    // A const read through a namespace import, a static of a module-level class, a member of a default export
    // (`settings.AVATAR.size`, `Config.size`, `defaults.size`): read in the definition's module, as a component reads it.
    if (inner?.kind === k.PropertyAccessExpression && this.ambientModuleMember(inner as Ast.PropertyAccessExpression, () => 0)) return true;
    const declaration = this.declarationOf(current);
    if (declaration?.kind !== k.VariableDeclaration || isExternalPath(declaration.getSourceFile().fileName)) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !this.isModuleLevel(variable)) return false;
    // One its module writes to is a store: it may hold something else when the definition runs again.
    if (variable.getSourceFile().fileName !== this.file) return true;
    const root = keyOf(variable);
    return !this.fieldSitesIn(this.sourceFile).sites.some((site) => !site.binding && this.sitePlace(site)?.root === root);
  }

  protected definitionReads(expression: Ast.Node, pages: PagesMeta): void {
    const foreign = this.foreignName(expression, pages);
    const named = foreign && this.text(foreign);
    // A feed definition's `param` is its page parameter, and its argument comes after it.
    const feed = !!pages.next;
    const arg = feed
      ? `its page parameter${pages.param ? ` ("${this.text(pages.param.name)}")` : ''}, its argument${pages.arg ? ` ("${this.text(pages.arg.name)}")` : ''}`
      : pages.param ? `its argument ("${this.text(pages.param.name)}")` : 'an argument';
    // A signal's value is named after the signal (`limit.value`: `limit`).
    const signal = this.signalRead(expression) ? expression : foreign && this.signalRead(foreign) ? foreign : undefined;
    const key = (signal && this.nameOfValue(signal)) || (/[A-Za-z_$][\w$]*$/.exec(named ?? '')?.[0] ?? 'value');
    const after = feed && pages.param ? `${this.text(pages.param.name)} = null, ` : '';
    const runs = feed
      ? `startPages(definition, { ${key} }), api.pages(definition, { ${key} })`
      : `startQuery(definition, { ${key} }), api.preload(definition, { ${key} })`;
    this.report('error', codes.definitionReads, expression,
      `"${this.text(expression)}" must be known when the definition "${pages.name ?? DEFINE_QUERY}" runs, from ${arg} and module constants alone` +
      (named ? `, and "${named}" is neither` : '') + '. A definition runs outside components, so state, signals and stores are not ' +
      `there to read: pass the value as the argument, (query, ${after}{ ${key} }) => ..., and give it where the ` +
      `definition is run: ${runs}. Of calls, only the language's conversions of primitives (Number(x), text.trim()).`);
  }

  /**
   * An ambient value used in a fragment's field arguments or guards: a variable of the
   * fragment that each operation including it binds to one of its own (see `link.ts`).
   */
  /**
   * An argument of the query a component starts that reads a context of its own after
   * the start (through a `const`, say): a value every query computes for itself, so it is
   * computed again where the query starts, like a fragment's. Not for pages, whose later
   * pages are requested outside rendering, nor when something writes it after the start.
   */
  private ownContextValue(expression: Ast.Node, root: OperationIR): AmbientValueRead | undefined {
    const meta = this.operationMeta.get(root)!;
    if (root.operation !== 'query' || meta.pages) return undefined;
    const read = this.ambientOf(expression);
    if (!read || 'fail' in read || !read.contexts.length) return undefined;
    return this.writtenAfter(expression, meta, 'argument') ? undefined : read;
  }

  /** An operation variable computed from an ambient value (see `ambientVariables`). */
  private addAmbientVariable(operation: OperationIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string): string {
    const key = ambientKey({ template: read.template, bindings: read.bindings, type });
    const existing = operation.variables.find((variable) => variable.ambient && ambientKey({ ...variable.ambient, type: variable.type }) === key);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) name = `${base}_${suffix}`;
    const node = this.skipOuter(expression);
    const { template, bindings, contexts, contextKeys } = read;
    const variable: VariableDef = {
      name, type, expr: this.text(expression),
      ambient: { template, bindings, contexts, contextKeys, file: this.file, start: node.getStart(this.sourceFile), end: node.end },
    };
    operation.variables.push(variable);
    this.variableNodes.set(variable, expression);
    return name;
  }

  /**
   * Where what a fragment reads runs after its query started, while it renders: the
   * function the fragment belongs to, from its start; for what a hook's caller reads, the
   * caller from the call of the hook; for a context's reader, the reader from its start
   * (the providers' queries started above it).
   */
  private readerWindow(root: FragmentIR): { boundary: Ast.Node; from: number } | undefined {
    const fn = this.fragmentFns.get(root);
    if (fn) return { boundary: fn, from: fn.pos };
    const start = this.readerStarts.get(root);
    const boundary = start && this.functionOf(start.node);
    if (!start || !boundary) return undefined;
    return { boundary, from: start.context ? boundary.pos : start.node.getStart(this.sourceFile) };
  }

  /**
   * TACTIQL1004 at a write, in the function reading a fragment's data, that runs while it
   * renders and before an ambient value of it is read (`CFG.size = 64; user.avatar({ size:
   * CFG.size })`): every query including the fragment computes the value where it
   * starts, before this function runs, so it would send the value from before the write.
   * The same in a hook's caller after the call, and in a context's reader. Writes in event
   * handlers and effects run after rendering, and are not counted.
   */
  protected ambientWritten(expression: Ast.Node, root: FragmentIR): boolean {
    const window = this.readerWindow(root);
    const inside = window && within(expression, window.boundary) ? window : undefined;
    const boundary = inside?.boundary ?? this.functionOf(expression);
    if (!boundary) return false;
    const meta: OperationMeta = { call: expression as Ast.CallExpression, callStart: inside?.from ?? boundary.pos, boundary, render: true };
    const written = this.writtenAfter(expression, meta, 'argument');
    if (!written) return false;
    const owner = this.functionName(boundary as FnNode) ?? 'this component';
    const start = inside && this.readerStarts.get(root);
    const where = !start ? `each query including ${owner} starts, before ${owner} renders`
      : start.context ? `each query providing ${this.contextReaders.get(root)} starts, before ${owner} renders`
      : `${this.consumers.get(root)}() starts its query, before ${owner} reads what it returns`;
    this.report('error', codes.notHoistable, written.site.at,
      `"${this.text(expression)}" is computed where ${where}, but ${this.describeStale(written)}`,
      { related: [this.host.locate(this.file, expression.getStart(this.sourceFile), expression.end, `the read of "${this.text(expression)}" it makes stale`)], recipe: 'compute-final-value' });
    return true;
  }

  protected ambientArgument(root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string, expr = this.text(expression), guard = false): string {
    const ambient = (root.ambient ??= []);
    const key = ambientKey({ template: read.template, bindings: read.bindings, type });
    const existing = ambient.find((value) => ambientKey(value) === key);
    if (existing) return existing.name;
    const base = `ambient_${graphqlName(hint)}`;
    let name = base;
    for (let suffix = 2; ambient.some((value) => value.name === name); suffix++) name = `${base}_${suffix}`;
    ambient.push({ name, type, ...this.ambientSource(root, read, expression, hint, expr), ...(guard ? { guard } : {}) });
    return name;
  }

  /** An ambient value as an operation computes it where it starts, and where it is read (see `AmbientValue`). */
  protected ambientSource(_root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, hint: string, expr = this.text(expression)): Omit<AmbientValue, 'name' | 'type'> {
    const node = this.skipOuter(expression);
    return {
      text: this.text(expression),
      expr,
      hint,
      template: read.template,
      bindings: read.bindings,
      contexts: read.contexts,
      contextKeys: read.contextKeys,
      ...(read.lives.length ? { lives: read.lives } : {}),
      file: this.file,
      start: node.getStart(this.sourceFile),
      end: node.end,
      ...this.ambientPlaces(node),
    };
  }

  /**
   * The first part of a value passed on that no query can compute where it starts (a
   * local, a call, a prop the function does not pass on as a slot), when the value has
   * others; undefined when it is all of it or the compiler cannot tell.
   */
  protected unknownPart(expression: Ast.Node, fn: FnNode | undefined): string | undefined {
    const whole = this.skipOuter(expression);
    for (const reference of this.referencesIn(whole)) {
      if (same(this.skipOuter(reference), whole)) return undefined;
      // A prop of the function passes on (`n` of `n + base`): not the part no query knows.
      if (this.literalOf(reference) || this.ambientOf(reference) || (fn && this.slotOf(reference, fn))) continue;
      return this.text(reference);
    }
    return undefined;
  }

  /** The module-level values an ambient value reads (see `AmbientValue.places`). */
  private ambientPlaces(expression: Ast.Node): { places?: readonly AmbientPlace[] } {
    const places: AmbientPlace[] = [];
    for (const reference of this.referencesIn(expression)) {
      const place = this.readPlace(reference);
      const binding = place && this.moduleBindingKey(place);
      if (binding) places.push({ binding, path: place.path });
    }
    return places.length ? { places } : {};
  }

  /** The binding a place starts from, when it is a module-level `const` (by `ambientBindingKey`). */
  private moduleBindingKey(place: Place): string | undefined {
    const k = this.kind;
    const declaration = this.rootDeclarations.get(place.root);
    if (declaration?.kind !== k.VariableDeclaration || declaration.parent?.parent?.parent?.kind !== k.SourceFile) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier) return undefined;
    const binding = this.moduleBinding(variable.name as Ast.Identifier, variable);
    return binding && ambientBindingKey(binding);
  }

  /**
   * The writes to module-level values `root`'s function does while it renders, after its
   * query starts (for an operation) and, for a site called right away, before `site`:
   * what a fragment spread there would read of them was computed before (see
   * `SpreadNode.writes`). Writes in event handlers and effects run after rendering.
   */
  protected writesBefore(site: Ast.Node, root: RootIR): AmbientWrite[] {
    const meta = root.kind === 'operation' ? this.operationMeta.get(root) : undefined;
    const window = meta ? { boundary: meta.boundary, from: meta.callStart } : root.kind === 'fragment' ? this.readerWindow(root) : undefined;
    const boundary = window?.boundary;
    if (!boundary || !within(site, boundary)) return [];
    const from = window!.from;
    // An element renders after the function returns: every write while it renders comes before.
    const k = this.kind;
    let element = false;
    for (let node: Ast.Node | undefined = site; node && !same(node, boundary) && !this.isFunctionBoundary(node); node = node.parent) {
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement || node.kind === k.JsxElement) { element = true; break; }
    }
    return this.ambientWritesIn(boundary, from, (write) => (!!meta && within(write.site, meta.call)) || (!element && write.site.pos >= site.pos));
  }

  /**
   * The writes to module-level values a function does while it renders, anywhere in it:
   * for an element rendered through it (a component it is the children of, a function it
   * is handed to), which renders after it returns (see `renderedAround`).
   */
  renderWrites(fn: FnNode): AmbientWrite[] {
    if (!fn.body) return [];
    return this.ambientWritesIn(fn, fn.pos, () => false).map((write) => ({ ...write, file: this.file }));
  }

  /** The writes to module-level values in `boundary` from `from` on, while it renders, but those `skip` leaves out. */
  private ambientWritesIn(boundary: Ast.Node, from: number, skip: (write: FieldSite) => boolean): AmbientWrite[] {
    const out: AmbientWrite[] = [];
    for (const write of this.fieldSitesIn(boundary).sites) {
      if (write.binding || write.assumed || write.later || !within(write.site, boundary) || write.site.pos < from || skip(write)) continue;
      if (this.runsAfterRender(write.at, boundary)) continue;
      const place = this.sitePlace(write);
      const binding = place && this.moduleBindingKey(place);
      if (!binding) continue;
      out.push({
        binding, path: place.path, names: write.names.any || write.names.index ? '*' : [...write.names.names],
        text: this.codeLine(write.at) + (write.inner ? ` (it runs ${write.inner})` : ''),
        start: write.at.getStart(this.sourceFile), end: write.at.end,
      });
    }
    return out;
  }

  /**
   * What is on the way from where `root`'s query starts to what renders at `site`, for
   * the ambient values a fragment spread there reads: the context providers it renders
   * inside (see `providersAround`), the writes `root`'s function does after the start
   * and before it (see `writesBefore`), and the writes of the functions it is rendered
   * through, which run before it renders (see `renderWrites`). One walk for TACTIQL1137
   * and TACTIQL1004 (see `checkProviders` and `checkWrites` in operation-link.ts).
   */
  protected renderedAround(site: Ast.Node, root: RootIR): { providers: ProviderSite[]; writes: AmbientWrite[] } {
    const through: FnNode[] = [];
    const providers = this.providersAround(site, 0, through);
    const writes = this.writesBefore(site, root);
    for (const fn of through) {
      for (const write of this.host.renderWritesFor(fn)) {
        if (!writes.some((other) => other.start === write.start && (other.file ?? this.file) === (write.file ?? this.file))) writes.push(write);
      }
    }
    return { providers, writes };
  }

  /**
   * The context providers a call or JSX element is rendered inside: in the function it is
   * written in (callbacks included), and, where the compiler can see it, in what renders
   * it there: a project function it is handed to (`wrap(element)`), a component it is
   * the children of (`<Layout>{element}</Layout>`), also through a `const` holding it.
   * `<Ctx.Provider value>` and `<Ctx value>` of a module-level context (see
   * `checkProviders` in operation-link.ts).
   */
  private providersAround(site: Ast.Node, depth = 0, through: FnNode[] = []): ProviderSite[] {
    const k = this.kind;
    const out: ProviderSite[] = [];
    const add = (more: readonly ProviderSite[]) => {
      for (const provider of more) if (!out.some((other) => other.start === provider.start && other.file === provider.file)) out.push(provider);
    };
    // Whether what is walked up from is an element yet: data handed to a component as a prop is not rendered by it.
    const isElement = (node: Ast.Node) => node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement || node.kind === k.JsxFragment;
    let element = isElement(site) || site.kind === k.JsxOpeningElement;
    for (let node = site.parent, child: Ast.Node = site; node; child = node, node = node.parent) {
      if (node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration || node.kind === k.SourceFile) break;
      if (isElement(node)) element = true;
      // A function literal is a callback rendered where it is written (`items.map(...)`, a render prop); a `const` holding one is a component.
      if ((node.kind === k.ArrowFunction || node.kind === k.FunctionExpression) && node.parent?.kind === k.VariableDeclaration) break;
      if (depth < 4 && node.kind === k.VariableDeclaration && same((node as Ast.VariableDeclaration).initializer, child)) {
        // Rendered where the `const` holding it is used.
        const name = (node as Ast.VariableDeclaration).name;
        if (name.kind === k.Identifier && this.isConstName(name)) for (const use of this.usesOf(name as Ast.Identifier)) add(this.providersAround(use, depth + 1, through));
        break;
      }
      if (depth < 4 && node.kind === k.CallExpression) {
        const index = (node as Ast.CallExpression).arguments.findIndex((arg) => same(arg, child));
        if (index >= 0) for (const fn of this.calleeBodies(node as Ast.CallExpression)) add(this.providersOfParameter(fn, index, undefined, depth + 1, through));
        continue;
      }
      if (node.kind === k.JsxAttribute && child.kind === k.JsxExpression && element) {
        // An element handed to a component as a prop (`<Layout header={element} />`), rendered where the component puts it.
        const attribute = node as Ast.JsxAttribute;
        const element = attribute.parent?.parent as Ast.JsxOpeningElement | undefined;
        const prop = attribute.name.kind === k.Identifier ? (attribute.name as Ast.Identifier).text : undefined;
        if (depth < 4 && element && prop !== undefined && prop !== 'key' && prop !== 'ref' && !this.providedBy(element)) {
          const fn = this.componentOf(element);
          if (fn) add(this.providersOfParameter(fn, 0, prop, depth + 1, through));
        }
        continue;
      }
      if (node.kind !== k.JsxElement || same(child, (node as Ast.JsxElement).openingElement) || same(child, (node as Ast.JsxElement).closingElement)) continue;
      const opening = (node as Ast.JsxElement).openingElement;
      const provider = this.providedBy(opening);
      if (provider) {
        add([provider]);
        continue;
      }
      // A component it is the children of, which renders them inside a provider.
      const fn = depth < 4 ? this.componentOf(opening) : undefined;
      if (fn) add(this.providersOfParameter(fn, 0, 'children', depth + 1, through));
    }
    return out;
  }

  /**
   * The context a JSX element provides, as a provider site: `<Ctx.Provider>` and `<Ctx>`
   * of a module-level context, with a `value`, without one (it provides `undefined`) or
   * with its props spread (`<Ctx {...rest}>`), which provides whatever they hold.
   */
  protected providedBy(element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): ProviderSite | undefined {
    const k = this.kind;
    let tag = this.skipOuter(element.tagName);
    if (tag.kind === k.PropertyAccessExpression && (tag as Ast.PropertyAccessExpression).name.text === 'Provider') tag = (tag as Ast.PropertyAccessExpression).expression;
    if (tag.kind !== k.Identifier && tag.kind !== k.PropertyAccessExpression) return undefined;
    const context = this.contextBinding(tag);
    if (!context) return undefined;
    const source = element.getSourceFile();
    const spread = element.attributes.properties.some((attribute) => attribute.kind === k.JsxSpreadAttribute);
    return {
      context: ambientBindingKey(context), name: context.local, start: element.getStart(source), end: element.end,
      ...(source.fileName !== this.file ? { file: source.fileName } : {}), ...(spread ? { spread: true as const } : {}),
    };
  }

  /** The project component a JSX element renders, when the compiler finds its code. */
  protected componentOf(element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): FnNode | undefined {
    const tag = this.skipOuter(element.tagName);
    if (tag.kind === this.kind.Identifier && !/^[A-Z]/.test((tag as Ast.Identifier).text)) return undefined;
    return this.functionFromExpression(tag);
  }

  /**
   * The providers a function renders a parameter inside: the parameter itself, or for a
   * component the prop `prop` of it (its `children`, or an element handed as another
   * prop): see `providersAround`.
   */
  protected providersOfParameter(fn: FnNode, index: number, prop: string | undefined, depth: number, through: FnNode[]): ProviderSite[] {
    const k = this.kind;
    const parameter = fn.parameters[index];
    if (!parameter || !fn.body) return [];
    if (!through.some((other) => same(other, fn))) through.push(fn);
    const sites: Ast.Node[] = [];
    if (prop !== undefined && parameter.name.kind === k.ObjectBindingPattern) {
      for (const element of (parameter.name as Ast.ObjectBindingPattern).elements) {
        const name = element.name;
        if (name?.kind !== k.Identifier) continue;
        const key = element.propertyName ? this.nameOfProperty(element.propertyName) : (name as Ast.Identifier).text;
        if (key === prop) sites.push(...this.usesOf(name as Ast.Identifier));
      }
    } else if (parameter.name.kind === k.Identifier) {
      for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
        if (prop === undefined) sites.push(use);
        else if (use.parent?.kind === k.PropertyAccessExpression && (use.parent as Ast.PropertyAccessExpression).name.text === prop) sites.push(use.parent);
      }
    }
    const out: ProviderSite[] = [];
    for (const site of sites) for (const provider of this.providersAround(site, depth, through)) if (!out.some((other) => other.start === provider.start && other.file === provider.file)) out.push(provider);
    return out;
  }

  /** The references to a binding in its module, but its declaration. */
  protected usesOf(name: Ast.Identifier): Ast.Node[] {
    const symbol = this.symbolAt(name);
    if (!symbol) return [];
    return this.referencesTo(symbol, name.getSourceFile().fileName)
      .map((handle) => handle.resolve())
      .filter((use): use is Ast.Node => !!use && !same(use, name));
  }

  /** TACTIQL1138 at analysis: a read of a definition's data whose argument reads a context, which a definition cannot. */
  private ambientContextOutside(expression: Ast.Node, read: AmbientValueRead, definition: string): void {
    this.report('error', codes.ambientContextOutsideRender, expression,
      `"${this.text(expression)}" reads ${read.contexts.join(', ')}, and the definition "${definition}" starts its query outside components, ` +
      'where no context can be read. Make the value part of the definition\'s argument, (query, { value }) => ..., read the field with it ' +
      `there, and pass it where the definition runs: startQuery(${definition}, { value }).`);
  }
}
