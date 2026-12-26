/**
 * The arguments of a field call: constants and folded values, ambient values (a module-level
 * binding, a context's value), and where those are written and provided.
 */
import { getNullableType, isEnumType, isInputObjectType, isListType, isNonNullType, isScalarType, type GraphQLInputType } from 'graphql';
import type { ArgumentSite } from './analysis-results.ts';
import type { AmbientRead, AmbientValueRead, FieldSite, FnNode, OperationMeta, PagesMeta, Place } from './analysis-types.ts';
import { constant, within } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { DEFINE_QUERY, START_PAGES, START_QUERY } from '../schema/codegen.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { ambientBindingKey, ambientKey, mixedArgumentAdvice, type AmbientPlace, type AmbientValue, type AmbientWrite, type ArgValue, type FragmentIR, type OperationIR, type ProviderSite, type RootIR, type VariableDef } from '../ir.ts';
import { literalToValue, placeholderFor } from '../shared/literal.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from './checker-access.ts';
import { isEffectFree } from './operations/executor-calls.ts';
import { isFunctionBoundary, literalKey, reportAt, skipOuter, textOf } from './syntax-helpers.ts';
import { callNotHoisted, declaredAfter, firstImpureCall, importedLet, isConstName, moduleLet, queryDataIn, reassignedBinding, unknownLeaf } from './bindings/assignments.ts';
import { ambientModuleMember, ambientOf, contextBinding, moduleBinding } from './ambient-values.ts';
import { mayBeNullish, testedReferences } from './places/passed-arguments.ts';
import { nestedPageAround, pageDefault } from './operations/pages-operations.ts';
import { calleeBodies, functionOf, loopAdvice, referenceText, referencesIn, slotOf } from './fragment-arguments.ts';
import { computedArgument, literalOf, valueArgument } from './places/defaults.ts';
import { functionName, nameOfProperty } from './module-syntax.ts';
import { foreignDataIn } from './resolution/pages-data.ts';
import { resolve } from './resolution/traced-values.ts';
import { hoistedText, pureCall } from './hoisting/pure-calls.ts';
import { changedInCallback } from './hoisting/callback-locals.ts';
import { canHoist } from './hoisting/hoisted-arguments.ts';
import { readPlace, writtenAfter } from './writes/stale-writes.ts';
import { describeStale, sitePlace } from './writes/write-window.ts';
import { notKnownWhenSent } from './contexts/argument-values.ts';
import { copiesThis, thisOwner, wholeCaptureIn } from './module/captures.ts';
import { addVariable, foreignName, thisIn } from './hoisting/page-parameters.ts';
import { lineOf } from './resolution/lost-reads.ts';
import { codeLine } from './places/storage.ts';
import { guardsOnPath } from './hoisting/root-guards.ts';
import { guardText } from './places/fragment-guards.ts';
import { isSignalMember, signalRead } from './returns/settled-bindings.ts';
import { isModuleLevel } from './operations/definition-operations.ts';
import { fieldSitesIn } from './places/field-sites.ts';
import { runsAfterRender } from './places/run-order.ts';
import { functionFromExpression } from './spreads/actions.ts';

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

/** A value the checker knows exactly (`const PAGE = 5`) is as good as a literal. */
export function constantValue(mod: ModuleAnalysis, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const nullable = getNullableType(type) as GraphQLInputType;
  if (isListType(nullable) || isInputObjectType(nullable)) return undefined;
  const known = typeAt(mod, expression);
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
function constantMember(mod: ModuleAnalysis, expression: Ast.Node, member: string, type: GraphQLInputType): ArgValue | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const nullable = getNullableType(type) as GraphQLInputType;
  if (isListType(nullable) || isInputObjectType(nullable) || !isEffectFree(mod, expression)) return undefined;
  const object = typeAt(mod, expression);
  if (object.flags & TypeFlags.Union) return undefined;
  const property = mod.checker.getPropertyOfType(object, member);
  const known = property && mod.checker.getTypeOfSymbol(property);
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
export function foldedValue(mod: ModuleAnalysis, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
  const nullable = getNullableType(type) as GraphQLInputType;
  if (!isScalarType(nullable) && !isEnumType(nullable)) return undefined;
  const value = fold(mod, expression, 0);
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
export function fold(mod: ModuleAnalysis, expression: Ast.Node, depth: number): string | number | undefined {
  const k = mod.kind;
  if (depth > 16) return undefined;
  const node = skipOuter(mod, expression);
  switch (node.kind) {
    case k.NumericLiteral:
      return Number((node as Ast.NumericLiteral).text);
    case k.StringLiteral:
    case k.NoSubstitutionTemplateLiteral:
      return (node as Ast.StringLiteral).text;
    case k.PrefixUnaryExpression: {
      const unary = node as Ast.PrefixUnaryExpression;
      const operand = fold(mod, unary.operand, depth + 1);
      if (typeof operand !== 'number') return undefined;
      if (unary.operator === k.MinusToken) return -operand;
      return unary.operator === k.PlusToken ? operand : undefined;
    }
    case k.TemplateExpression: {
      const template = node as Ast.TemplateExpression;
      let text = template.head.text;
      for (const span of template.templateSpans) {
        const part = fold(mod, span.expression, depth + 1);
        if (part === undefined) return undefined;
        text += String(part) + span.literal.text;
      }
      return text;
    }
    case k.BinaryExpression: {
      const binary = node as Ast.BinaryExpression;
      const left = fold(mod, binary.left, depth + 1);
      const right = left === undefined ? undefined : fold(mod, binary.right, depth + 1);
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
      const declaration = declarationOf(mod, node);
      if (declaration?.kind === k.VariableDeclaration && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.name.kind === k.Identifier && variable.initializer) {
          const folded = fold(mod, variable.initializer, depth + 1);
          if (folded !== undefined) return folded;
        }
      }
      const { TypeFlags } = mod.host.backend.sync;
      const known = typeAt(mod, node);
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
function ambientMember(mod: ModuleAnalysis, expression: Ast.Node, member: string): AmbientRead | undefined {
  const read = ambientOf(mod, expression);
  if (!read || 'fail' in read) return read;
  if (mayBeNullish(mod, expression)) return undefined;
  return { ...read, template: ['(', ...read.template, `).${member}`] };
}

/** TACTIQL1005 for an argument that reads a module's `let`: false where `node` reads none. */
function reportModuleLet(mod: ModuleAnalysis, node: Ast.Node, owner: string): boolean {
  const changing = moduleLet(mod, node);
  if (!changing) return false;
  reportAt(mod, 'error', codes.dynamicInFragment, node,
    `"${changing}" is not a const: its module may change it at any time, so no query can compute it for itself. ` +
    `Declare it with const if it never changes. If it does, pass it to ${owner} as a prop, or keep it in a module-level signal (${changing}.value).`,
    { recipe: 'take-as-prop' });
  return true;
}

export function dynamicValue(mod: ModuleAnalysis, expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR, member?: string): ArgValue | undefined {
  const hint = path[path.length - 1]!;
  // A nested feed's page parameter where page one is read: its default, written into the parent's document.
  const page = pageDefault(mod, expression, root);
  if (page !== undefined) {
    const printed = page ? literalToValue(page.value, type) : undefined;
    if (printed?.kind === 'constant') recordArgument(mod, expression, root, path, { literal: printed.text });
    return printed;
  }
  // Inlining drops the expression, so only one that cannot have effects (`next()` typed 'fixed' can).
  // (A member of an arguments object, `member`, is a variable read from it: see `argumentsOfObject`.)
  const constant = member !== undefined ? (root.kind !== 'operation' ? constantMember(mod, expression, member, type) : undefined)
    : (isEffectFree(mod, expression) ? constantValue(mod, expression, type) : undefined) ?? foldedValue(mod, expression, type);
  if (constant !== undefined) {
    if (constant.kind === 'constant') recordArgument(mod, expression, root, path, { literal: constant.text });
    return constant;
  }
  if (root.kind !== 'operation') {
    const hook = mod.consumers.get(root);
    // A value every operation computes for itself needs no argument: see `ambientOf`. (A member of an arguments object
    // that is one, `user.avatar(SMALL)` of a module-level `const SMALL = { size: 16 }`: that member of it, `SMALL.size`.)
    const ambient = member === undefined ? ambientOf(mod, expression) : ambientMember(mod, expression, member);
    if (ambient && 'fail' in ambient) {
      reportAt(mod, 'error', codes.ambientContext, ambient.fail.node, ambient.fail.message);
      return undefined;
    }
    if (ambient) {
      if (hook !== undefined && mod.definitionConsumers.has(root) && ambient.contexts.length) {
        ambientContextOutside(mod, expression, ambient, hook);
        return undefined;
      }
      if (ambientWritten(mod, expression, root)) return undefined;
      const name = ambientArgument(mod, root, ambient, expression, String(type), variableHint(mod, expression, path));
      recordAmbientArgument(mod, expression, root, path, name);
      return { kind: 'variable', name };
    }
    const context = mod.contextReaders.get(root);
    if (context !== undefined) {
      reportAt(mod, 'error', codes.dynamicInFragment, expression,
        `"${textOf(mod, expression)}" is not a constant, and the fields read from ${context} are added to the query of every provider ` +
        'of it, which starts before this value is known. Read the field where the provided data comes from and put the result in ' +
        'the context\'s value, or use a value every query can compute for itself: a module-level const, a module-level signal\'s ' +
        'value, useContext() of a module-level context.', { recipe: 'into-context-value' });
      return undefined;
    }
    if (hook !== undefined && mod.definitionConsumers.has(root)) {
      reportAt(mod, 'error', codes.dynamicInFragment, expression,
        `"${textOf(mod, expression)}" is not a constant, and the definition "${hook}" starts its query before it is known: reads of ` +
        'what a definition returns take constant arguments only. Make the value part of the definition\'s argument, ' +
        `(query, arg) => ..., read the field with it there, and pass it where the definition runs: startQuery(${hook}, arg).`, { recipe: 'definition-argument' });
      return undefined;
    }
    if (hook !== undefined) {
      reportAt(mod, 'error', codes.dynamicInFragment, expression,
        `"${textOf(mod, expression)}" is not a constant, and "${hook}" starts the query this data comes from before it is known. ` +
        `Move the argument into "${hook}" (read the field there, with the value passed to it as a parameter) and return the result. ` +
        'A value every query can compute for itself is fine here: a module-level const, a module-level signal\'s value, useContext() of a module-level context.',
        { recipe: 'move-into-hook' });
      return undefined;
    }
    const fn = mod.fragmentFns.get(root);
    const param = fn && slotOf(mod, expression, fn);
    if (param) return valueArgument(mod, root, member === undefined ? param : { ...param, path: [...param.path, member] }, expression, type);
    const owner = (fn && functionName(mod, fn)) ?? 'this function';
    const reference = skipOuter(mod, expression);
    const around = nestedPageAround(mod, expression);
    // Schema data from outside the page function is TACTIQL1170, reported once by checkNested.
    if (around && foreignDataIn(mod, expression, around).length) return undefined;
    if (around) {
      reportAt(mod, 'error', codes.nestedCapture, expression,
        `"${textOf(mod, expression)}" is not something the parent can supply, and the first page of this list is part of the parent's ` +
        `query: values the page function captures are what a fragment argument may be, props of ${owner}, literals, or values every ` +
        `query computes for itself. A list filtered by local state is its own query: ${START_PAGES}((query, after = null) => …).`);
      return undefined;
    }
    // Each item of a list in a loop: no one value the callers can pass.
    const loop = loopAdvice(mod, expression);
    if (loop) {
      reportAt(mod, 'error', codes.dynamicInFragment, loop.at, loop.message, { recipe: 'one-call-per-value' });
      return undefined;
    }
    if (fn && (reference.kind === mod.kind.Identifier || reference.kind === mod.kind.PropertyAccessExpression) &&
        same(resolve(mod, reference).param?.fn, fn)) {
      reportAt(mod, 'error', codes.dynamicInFragment, expression,
        `"${textOf(mod, expression)}" is a parameter of ${owner}, but ${owner} assigns to it or changes it through an alias, so it may not ` +
        'hold what the caller passed when the query starts. Read the parameter without changing it, or compute the value in the parent and pass it in.',
        { recipe: 'unchanged-parameter' });
      return undefined;
    }
    const values = 'A value every query can compute for itself needs no prop: a module-level const, a module-level signal ' +
      '(currency.value), useContext(Ctx) of a module-level context, and operators over them, without other calls.';
    // Computed from props (`n * 2`): a fragment argument each spread computes.
    const computed = fn ? computedArgument(mod, root, fn, expression, type, path, member) : undefined;
    if (computed && 'kind' in computed) return computed;
    if (computed) {
      const part = textOf(mod, computed.fail);
      const isProp = !!fn && !!slotOf(mod, computed.fail, fn);
      const failed = skipOuter(mod, computed.fail);
      const call = failed.kind === mod.kind.CallExpression || failed.kind === mod.kind.NewExpression
        ? `the call ${textOf(mod, (failed as Ast.CallExpression).expression)}()${pureCall(mod, failed) === 'throws' ? ' (it may throw on what it is given)' : ''}` : undefined;
      const why = computed.ambient
        ? `"${part}", a value every query computes for itself: ` + mixedArgumentAdvice(part, computed.prop)
        : `${isProp ? `"${part}", a prop holding an object or with a default that is not a literal` : call ?? `"${part}"`}, which the query cannot ` +
          'compute where the fragment is spread: a value computed from props may use primitive props (with literal defaults, if any), ' +
          'literals, constants, and the operators that run no code of the program (arithmetic, comparison, logical, ?:, ??, template ' +
          "literals) and the language's conversions that cannot throw (Number(n), label.trim()), not other calls, locals or other values. " +
          `Compute the value in the parent and pass the result as a prop of ${owner}.`;
      reportAt(mod, 'error', codes.dynamicInFragment, computed.fail,
        `"${textOf(mod, expression)}" computes a value from the prop "${computed.prop}" of ${owner} with ${why}`, { recipe: 'compute-in-parent' });
      return undefined;
    }
    // A parameter assigned to (`first = first + 1`): not what the caller passed.
    const assigned = fn && reassignedBinding(mod, expression);
    const declaration = assigned && declarationOf(mod, assigned);
    if (fn && assigned && declaration && within(declaration, fn) && fn.parameters.some((parameter) => within(declaration, parameter))) {
      reportAt(mod, 'error', codes.dynamicInFragment, expression,
        `"${textOf(mod, expression)}" reads the parameter "${assigned.text}" of ${owner}, but ${owner} assigns to it, so it may not hold what the ` +
        'caller passed when the query starts. Read the parameter without changing it, and write the change in the argument itself ' +
        `(${assigned.text} + 1, say), or compute the value in the parent and pass it in.`, { recipe: 'unchanged-parameter' });
      return undefined;
    }
    // Which part is the problem: something other than a prop (a local, a call).
    const leaf = unknownLeaf(mod, expression, fn);
    const part = leaf && !same(skipOuter(mod, leaf.node), skipOuter(mod, expression)) ? `"${textOf(mod, leaf.node)}" in ` : '';
    if (leaf && reportModuleLet(mod, leaf.node, owner)) return undefined;
    reportAt(mod, 'error', codes.dynamicInFragment, leaf && part ? leaf.node : expression,
      `${part}"${textOf(mod, expression)}" is neither a constant nor a parameter of ${owner}, so the query cannot know it when it starts. ` +
      `Pass it in as a prop (a parameter of ${owner}), or compute it in the parent and pass the result. ${values}`, { recipe: 'take-as-prop' });
    return undefined;
  }
  // A context read of the component's own, after the query starts (`const settings = useContext(Ctx)`): read again where it starts.
  const ownContext = !canHoist(mod, expression, root) ? ownContextValue(mod, expression, root) : undefined;
  if (ownContext) {
    const name = addAmbientVariable(mod, root, ownContext, expression, String(type), variableHint(mod, expression, path));
    recordArgument(mod, expression, root, path, { variable: name });
    return { kind: 'variable', name };
  }
  if (!canHoist(mod, expression, root)) {
    const written = writtenAfter(mod, expression, mod.operationMeta.get(root)!, 'argument');
    const imported = importedLet(mod, expression);
    const change = imported
      ? ` "${imported}" is a \`let\` its module can change at any time. Export it as a const, or read it into a const before the query starts.`
      : written && ` ${describeStale(mod, written)}`;
    // A write that makes the value stale is what to change: the error is there, and the argument is related.
    const stale = !imported && written ? written.site.at : undefined;
    const at = stale ?? expression;
    const extra = stale && {
      related: [mod.host.locate(mod.file, expression.getStart(mod.sourceFile), expression.end, `the argument "${textOf(mod, expression)}" it makes stale`)],
    };
    const pages = mod.operationMeta.get(root)!.pages;
    // A call is never moved to where the query starts, whatever it calls: that is the
    // reason to give, not what its callee is bound to.
    // (Not a call that reads the query's own data, `q.todos(...).length`: that is known only once the query has run.)
    const call = root.operation === 'query' && !(!change && queryDataIn(mod, expression)) ? firstImpureCall(mod, expression) : undefined;
    if (root.operation !== 'query') notKnownWhenSent(mod, expression, root, change, at, extra);
    else if (pages?.kind === 'definition') definitionReads(mod, expression, pages);
    else if (call) callNotHoisted(mod, expression, call, hint, pages?.kind);
    else if (pages?.kind === 'adhoc' && wholeCaptureIn(mod, expression, mod.operationMeta.get(root)!)) {
      const { name, use } = wholeCaptureIn(mod, expression, mod.operationMeta.get(root)!)!;
      const label = textOf(mod, name);
      reportAt(mod, 'error', codes.notHoistable, expression,
        `"${textOf(mod, expression)}" must be known when api.query() is called, and it reads "${label}", which the function given to ` +
        `api.query() also uses whole ("${textOf(mod, use).split('\n')[0]}"), so the properties it reads are not copied when the call is made: ` +
        `the read would see "${label}" as it is when the response is in. Read the value into a const before api.query() ` +
        `(const ${hint} = ${textOf(mod, expression)};) and pass that.`, { recipe: 'read-into-const' });
    } else if (pages?.kind === 'adhoc' && changedInCallback(mod, expression, pages.page)) {
      const { text } = changedInCallback(mod, expression, pages.page)!;
      reportAt(mod, 'error', codes.notHoistable, expression,
        `"${textOf(mod, expression)}" must be known when api.query() is called, and the function given to api.query() changes "${text}" before ` +
        `it reads it, so the request would have the value of before the change. Compute the final value before api.query() ` +
        `(const ${hint} = ...;) and pass that.`, { recipe: 'read-into-const' });
    } else if (pages?.kind === 'adhoc' && thisIn(mod, expression)) {
      const member = skipOuter(mod, expression);
      const name = member.kind === mod.kind.PropertyAccessExpression ? (member as Ast.PropertyAccessExpression).name.text : hint;
      const local = `const { ${name} } = this; and pass ${name}.`;
      const callback = pages.page;
      if (callback.kind !== mod.kind.ArrowFunction) {
        // A `function` has its own `this`; an arrow sees the one around the call, which is copied in a class or an object literal.
        const arrow = copiesThis(mod, thisOwner(mod, callback)) ? 'Write it as an arrow function, (query) => ..., whose "this" is the one around the call, or read' : 'Read';
        reportAt(mod, 'error', codes.notHoistable, expression,
          `"${textOf(mod, expression)}" must be known when api.query() is called, and it reads the "this" of the function given to api.query(), ` +
          `which is what api.query() calls it with, not the "this" around the call. ${arrow} it into a const before api.query(): ${local}`, { recipe: 'read-into-const' });
      } else {
        reportAt(mod, 'error', codes.notHoistable, expression,
          `"${textOf(mod, expression)}" must be known when api.query() is called, and it reads "this", which is copied at the call only in a ` +
          `method, an accessor or a field of a class or an object literal: here it is what the caller of the function around it makes it. ` +
          `Read it into a const before api.query(): ${local}`, { recipe: 'read-into-const' });
      }
    } else if (pages?.kind === 'adhoc') {
      reportAt(mod, 'error', codes.notHoistable, expression,
        `"${textOf(mod, expression)}" must be known when api.query() is called: use values from around the call, and property reads ` +
        "of them, without declaring variables in the function it is given or calling functions other than the language's conversions of " +
        'primitives (Number(x), text.trim()).', { recipe: 'read-into-const' });
    } else if (pages) {
      const param = pages.param ? `the page parameter ("${textOf(mod, pages.param.name)}"), ` : '';
      reportAt(mod, 'error', codes.notHoistable, at,
        `"${textOf(mod, expression)}" must be known when a page is requested, before the page function runs: use ${param}values ` +
        `declared before ${START_PAGES}(), and property reads and the language's conversions of them (Number(x), text.trim()), without ` +
        `calling other functions or declaring variables in the page function.${change ?? ''}`, { ...extra, recipe: written ? 'compute-final-value' : 'declare-before-pages' });
    } else {
      const reassigned = reassignedBinding(mod, expression);
      const data = !reassigned && !change ? queryDataIn(mod, expression) : undefined;
      const late = !reassigned && !change && !data ? declaredAfter(mod, expression, mod.operationMeta.get(root)!) : undefined;
      if (data) {
        reportAt(mod, 'error', codes.notHoistable, expression,
          `"${textOf(mod, expression)}" must be known when ${START_QUERY}() runs, but it is computed from data of the query ("${textOf(mod, data)}"), ` +
          'which is there only once the query has run. Pass the value to a child component that starts a query of its own and reads ' +
          `the field there: <Child ${hint}={${textOf(mod, expression)}} />.`, { recipe: 'second-query' });
      } else if (late) {
        reportAt(mod, 'error', codes.notHoistable, expression,
          `"${textOf(mod, expression)}" must be known when ${START_QUERY}() runs, but "${textOf(mod, late.name)}" is declared after the query starts ` +
          `(line ${lineOf(mod, late)}). Declare it before ${START_QUERY}(): move "${codeLine(mod, late)}" above it.`, { recipe: 'declare-before' });
      } else if (!reassigned && !change && loopAdvice(mod, expression)) {
        const loop = loopAdvice(mod, expression)!;
        reportAt(mod, 'error', codes.notHoistable, loop.at, loop.message, { recipe: 'one-call-per-value' });
      } else {
        reportAt(mod, 'error', codes.notHoistable, reassigned ? expression : at,
          `"${textOf(mod, expression)}" must be known when ${START_QUERY}() runs: use values declared before the query starts, and the language's ` +
          'conversions of them (Number(x), text.trim()), without calling other functions' +
          (reassigned
            ? `, and bindings that are never assigned again ("${reassigned.text}" is; declare it with const, or compute the final value before ${START_QUERY}()).`
            : change ? `.${change}` : '.'), reassigned ? { recipe: 'compute-final-value' } : { ...extra, recipe: written || imported ? 'compute-final-value' : 'declare-before' });
      }
    }
    return undefined;
  }
  const whole = hoistedText(mod, expression, root, true);
  if (!whole) return undefined;
  const hoisted = member === undefined ? whole : memberText(mod, expression, root, whole, member);
  const named = member ?? variableHint(mod, expression, path);
  if (!hoisted.guarded || !isNonNullType(type)) {
    const name = addVariable(mod, root, named, String(type), hoisted.text, expression);
    recordArgument(mod, expression, root, path, { variable: name });
    return { kind: 'variable', name };
  }
  // When the guard does not hold the value is undefined and nothing reads the field,
  // but a required variable must still be given: it falls back to a placeholder.
  const value = placeholderFor(type);
  const printed = value === undefined ? undefined : literalToValue(value, type);
  const placeholder = printed?.kind === 'constant' ? printed.text : undefined;
  if (placeholder === undefined) {
    reportAt(mod, 'error', codes.guardNotHoistable, expression,
      `"${textOf(mod, expression)}" is only known when its guard holds, and ${String(type)} has no value to send otherwise. ` +
      'Move the read into a child component that receives the value as a prop.', { recipe: 'child-with-value' });
    return undefined;
  }
  // `null` would be sent as is (and rejected); `undefined` leaves the variable out.
  const text = `${/^[\w$.]+$/.test(hoisted.text) ? hoisted.text : `(${hoisted.text})`} ?? undefined`;
  const name = addVariable(mod, root, named, String(type.ofType), text, expression, placeholder);
  recordArgument(mod, expression, root, path, { variable: name });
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
function memberText(mod: ModuleAnalysis, expression: Ast.Node, root: OperationIR, whole: { text: string; guarded: boolean }, member: string): { text: string; guarded: boolean } {
  const object = /^[\w$.]+$/.test(whole.text) ? whole.text : `(${whole.text})`;
  if (!whole.guarded) return { ...whole, text: `${object}.${member}` };
  const guards = guardsOnPath(mod, expression, root, true);
  const usable = guards && !guards.unmodeled && !guards.blocked && guards.hoisted.length &&
    guards.hoisted.every(({ expression: guard }) => guardText(mod, guard) !== undefined);
  if (!usable) return { ...whole, text: `${object}?.${member}` };
  const proven = new Set<string>();
  for (const { expression: guard, positive, nullish } of guards.hoisted) {
    if (positive && !nullish) for (const ref of testedReferences(mod, guard)) proven.add(ref);
  }
  const condition = guards.hoisted
    .map(({ expression: guard, positive, nullish }) => {
      const inner = guardText(mod, guard)!;
      const simple = /^[\w$.?]+$/.test(inner);
      if (nullish) return `${simple ? inner : `(${inner})`} == null`;
      return positive ? (simple ? inner : `(${inner})`) : `!${simple ? inner : `(${inner})`}`;
    })
    .join(' && ');
  const read = proven.has(referenceText(mod, skipOuter(mod, expression))) ? `${object}.${member}` : `${object}?.${member}`;
  return { text: `${condition} ? ${read} : undefined`, guarded: true };
}

/**
 * The name of the variable an argument value becomes: that of the expression when it
 * is a plain name or member (`continent`, `props.continent`, a signal's `.value`),
 * else the path of input fields it is written at (`filter_continent_eq`).
 */
export function variableHint(mod: ModuleAnalysis, expression: Ast.Node, path: readonly string[]): string {
  return nameOfValue(mod, expression) ?? path.join('_');
}

export function recordArgument(mod: ModuleAnalysis, expression: Ast.Node, root: RootIR, path: readonly string[], value: { literal: string } | { variable: string }): void {
  const node = skipOuter(mod, expression);
  const start = node.getStart(mod.sourceFile), end = node.end;
  if (mod.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
  const site: ArgumentSite = { start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.') };
  if ('literal' in value) site.literal = value.literal;
  else {
    const variable = (root as OperationIR).variables.find((candidate) => candidate.name === value.variable)!;
    site.variable = { name: variable.name, type: variable.type, expr: variable.expr };
  }
  mod.argumentSites.push(site);
}

/** `tactiql why` on an ambient value: the fragment's variable, and where every operation computes it. */
function recordAmbientArgument(mod: ModuleAnalysis, expression: Ast.Node, root: FragmentIR, path: readonly string[], name: string): void {
  const node = skipOuter(mod, expression);
  const start = node.getStart(mod.sourceFile), end = node.end;
  if (mod.argumentSites.some((site) => site.start === start && site.end === end && site.root.name === root.name)) return;
  const value = root.ambient!.find((each) => each.name === name)!;
  mod.argumentSites.push({ start, end, root: { kind: root.kind, name: root.name }, argument: path.join('.'), ambient: { name, type: value.type, expr: value.expr } });
}

/** The argument expressions within a range, innermost first. */
export function argumentsIn(mod: ModuleAnalysis, start: number, end: number): ArgumentSite[] {
  return mod.argumentSites.filter((site) => site.start <= end && site.end >= start).sort((a, b) => a.end - a.start - (b.end - b.start));
}

/** The name a plain name or member reads (`continent`, `props.continent`, `shown.value`). */
export function nameOfValue(mod: ModuleAnalysis, expression: Ast.Node): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const signal = signalRead(mod, node);
  if (signal) return nameOfValue(mod, signal);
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
export function moduleConstMember(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  let current = skipOuter(mod, node);
  let inner: Ast.Node | undefined;
  while (current.kind === k.PropertyAccessExpression || current.kind === k.ElementAccessExpression) {
    if (current.kind === k.PropertyAccessExpression) {
      if (isSignalMember(mod, (current as Ast.PropertyAccessExpression).name)) return false;
    } else if (literalKey(mod, (current as Ast.ElementAccessExpression).argumentExpression) === undefined) return false;
    inner = current;
    current = skipOuter(mod, (current as Ast.PropertyAccessExpression).expression);
  }
  if (current.kind !== k.Identifier) return false;
  // A const read through a namespace import, a static of a module-level class, a member of a default export
  // (`settings.AVATAR.size`, `Config.size`, `defaults.size`): read in the definition's module, as a component reads it.
  if (inner?.kind === k.PropertyAccessExpression && ambientModuleMember(mod, inner as Ast.PropertyAccessExpression, () => 0)) return true;
  const declaration = declarationOf(mod, current);
  if (declaration?.kind !== k.VariableDeclaration || isExternalPath(declaration.getSourceFile().fileName)) return false;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || !isModuleLevel(mod, variable)) return false;
  // One its module writes to is a store: it may hold something else when the definition runs again.
  if (variable.getSourceFile().fileName !== mod.file) return true;
  const root = keyOf(variable);
  return !fieldSitesIn(mod, mod.sourceFile).sites.some((site) => !site.binding && sitePlace(mod, site)?.root === root);
}

export function definitionReads(mod: ModuleAnalysis, expression: Ast.Node, pages: PagesMeta): void {
  const foreign = foreignName(mod, expression, pages);
  const named = foreign && textOf(mod, foreign);
  // A feed definition's `param` is its page parameter, and its argument comes after it.
  const feed = !!pages.next;
  const arg = feed
    ? `its page parameter${pages.param ? ` ("${textOf(mod, pages.param.name)}")` : ''}, its argument${pages.arg ? ` ("${textOf(mod, pages.arg.name)}")` : ''}`
    : pages.param ? `its argument ("${textOf(mod, pages.param.name)}")` : 'an argument';
  // A signal's value is named after the signal (`limit.value`: `limit`).
  const signal = signalRead(mod, expression) ? expression : foreign && signalRead(mod, foreign) ? foreign : undefined;
  const key = (signal && nameOfValue(mod, signal)) || (/[A-Za-z_$][\w$]*$/.exec(named ?? '')?.[0] ?? 'value');
  const after = feed && pages.param ? `${textOf(mod, pages.param.name)} = null, ` : '';
  const runs = feed
    ? `startPages(definition, { ${key} }), api.pages(definition, { ${key} })`
    : `startQuery(definition, { ${key} }), api.preload(definition, { ${key} })`;
  reportAt(mod, 'error', codes.definitionReads, expression,
    `"${textOf(mod, expression)}" must be known when the definition "${pages.name ?? DEFINE_QUERY}" runs, from ${arg} and module constants alone` +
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
function ownContextValue(mod: ModuleAnalysis, expression: Ast.Node, root: OperationIR): AmbientValueRead | undefined {
  const meta = mod.operationMeta.get(root)!;
  if (root.operation !== 'query' || meta.pages) return undefined;
  const read = ambientOf(mod, expression);
  if (!read || 'fail' in read || !read.contexts.length) return undefined;
  return writtenAfter(mod, expression, meta, 'argument') ? undefined : read;
}

/** An operation variable computed from an ambient value (see `ambientVariables`). */
function addAmbientVariable(mod: ModuleAnalysis, operation: OperationIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string): string {
  const key = ambientKey({ template: read.template, bindings: read.bindings, type });
  const existing = operation.variables.find((variable) => variable.ambient && ambientKey({ ...variable.ambient, type: variable.type }) === key);
  if (existing) return existing.name;
  const base = graphqlName(hint);
  let name = base;
  for (let suffix = 2; operation.variables.some((variable) => variable.name === name); suffix++) name = `${base}_${suffix}`;
  const node = skipOuter(mod, expression);
  const { template, bindings, contexts, contextKeys } = read;
  const variable: VariableDef = {
    name, type, expr: textOf(mod, expression),
    ambient: { template, bindings, contexts, contextKeys, file: mod.file, start: node.getStart(mod.sourceFile), end: node.end },
  };
  operation.variables.push(variable);
  mod.variableNodes.set(variable, expression);
  return name;
}

/**
 * Where what a fragment reads runs after its query started, while it renders: the
 * function the fragment belongs to, from its start; for what a hook's caller reads, the
 * caller from the call of the hook; for a context's reader, the reader from its start
 * (the providers' queries started above it).
 */
function readerWindow(mod: ModuleAnalysis, root: FragmentIR): { boundary: Ast.Node; from: number } | undefined {
  const fn = mod.fragmentFns.get(root);
  if (fn) return { boundary: fn, from: fn.pos };
  const start = mod.readerStarts.get(root);
  const boundary = start && functionOf(mod, start.node);
  if (!start || !boundary) return undefined;
  return { boundary, from: start.context ? boundary.pos : start.node.getStart(mod.sourceFile) };
}

/**
 * TACTIQL1004 at a write, in the function reading a fragment's data, that runs while it
 * renders and before an ambient value of it is read (`CFG.size = 64; user.avatar({ size:
 * CFG.size })`): every query including the fragment computes the value where it
 * starts, before this function runs, so it would send the value from before the write.
 * The same in a hook's caller after the call, and in a context's reader. Writes in event
 * handlers and effects run after rendering, and are not counted.
 */
export function ambientWritten(mod: ModuleAnalysis, expression: Ast.Node, root: FragmentIR): boolean {
  const window = readerWindow(mod, root);
  const inside = window && within(expression, window.boundary) ? window : undefined;
  const boundary = inside?.boundary ?? functionOf(mod, expression);
  if (!boundary) return false;
  const meta: OperationMeta = { call: expression as Ast.CallExpression, callStart: inside?.from ?? boundary.pos, boundary, render: true };
  const written = writtenAfter(mod, expression, meta, 'argument');
  if (!written) return false;
  const owner = functionName(mod, boundary as FnNode) ?? 'this component';
  const start = inside && mod.readerStarts.get(root);
  const where = !start ? `each query including ${owner} starts, before ${owner} renders`
    : start.context ? `each query providing ${mod.contextReaders.get(root)} starts, before ${owner} renders`
    : `${mod.consumers.get(root)}() starts its query, before ${owner} reads what it returns`;
  reportAt(mod, 'error', codes.notHoistable, written.site.at,
    `"${textOf(mod, expression)}" is computed where ${where}, but ${describeStale(mod, written)}`,
    { related: [mod.host.locate(mod.file, expression.getStart(mod.sourceFile), expression.end, `the read of "${textOf(mod, expression)}" it makes stale`)], recipe: 'compute-final-value' });
  return true;
}

export function ambientArgument(mod: ModuleAnalysis, root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string, expr = textOf(mod, expression), guard = false): string {
  const ambient = (root.ambient ??= []);
  const key = ambientKey({ template: read.template, bindings: read.bindings, type });
  const existing = ambient.find((value) => ambientKey(value) === key);
  if (existing) return existing.name;
  const base = `ambient_${graphqlName(hint)}`;
  let name = base;
  for (let suffix = 2; ambient.some((value) => value.name === name); suffix++) name = `${base}_${suffix}`;
  ambient.push({ name, type, ...ambientSource(mod, root, read, expression, hint, expr), ...(guard ? { guard } : {}) });
  return name;
}

/** An ambient value as an operation computes it where it starts, and where it is read (see `AmbientValue`). */
export function ambientSource(mod: ModuleAnalysis, _root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, hint: string, expr = textOf(mod, expression)): Omit<AmbientValue, 'name' | 'type'> {
  const node = skipOuter(mod, expression);
  return {
    text: textOf(mod, expression),
    expr,
    hint,
    template: read.template,
    bindings: read.bindings,
    contexts: read.contexts,
    contextKeys: read.contextKeys,
    ...(read.lives.length ? { lives: read.lives } : {}),
    file: mod.file,
    start: node.getStart(mod.sourceFile),
    end: node.end,
    ...ambientPlaces(mod, node),
  };
}

/**
 * The first part of a value passed on that no query can compute where it starts (a
 * local, a call, a prop the function does not pass on as a slot), when the value has
 * others; undefined when it is all of it or the compiler cannot tell.
 */
export function unknownPart(mod: ModuleAnalysis, expression: Ast.Node, fn: FnNode | undefined): string | undefined {
  const whole = skipOuter(mod, expression);
  for (const reference of referencesIn(mod, whole)) {
    if (same(skipOuter(mod, reference), whole)) return undefined;
    // A prop of the function passes on (`n` of `n + base`): not the part no query knows.
    if (literalOf(mod, reference) || ambientOf(mod, reference) || (fn && slotOf(mod, reference, fn))) continue;
    return textOf(mod, reference);
  }
  return undefined;
}

/** The module-level values an ambient value reads (see `AmbientValue.places`). */
function ambientPlaces(mod: ModuleAnalysis, expression: Ast.Node): { places?: readonly AmbientPlace[] } {
  const places: AmbientPlace[] = [];
  for (const reference of referencesIn(mod, expression)) {
    const place = readPlace(mod, reference);
    const binding = place && moduleBindingKey(mod, place);
    if (binding) places.push({ binding, path: place.path });
  }
  return places.length ? { places } : {};
}

/** The binding a place starts from, when it is a module-level `const` (by `ambientBindingKey`). */
function moduleBindingKey(mod: ModuleAnalysis, place: Place): string | undefined {
  const k = mod.kind;
  const declaration = mod.rootDeclarations.get(place.root);
  if (declaration?.kind !== k.VariableDeclaration || declaration.parent?.parent?.parent?.kind !== k.SourceFile) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier) return undefined;
  const binding = moduleBinding(mod, variable.name as Ast.Identifier, variable);
  return binding && ambientBindingKey(binding);
}

/**
 * The writes to module-level values `root`'s function does while it renders, after its
 * query starts (for an operation) and, for a site called right away, before `site`:
 * what a fragment spread there would read of them was computed before (see
 * `SpreadNode.writes`). Writes in event handlers and effects run after rendering.
 */
export function writesBefore(mod: ModuleAnalysis, site: Ast.Node, root: RootIR): AmbientWrite[] {
  const meta = root.kind === 'operation' ? mod.operationMeta.get(root) : undefined;
  const window = meta ? { boundary: meta.boundary, from: meta.callStart } : root.kind === 'fragment' ? readerWindow(mod, root) : undefined;
  const boundary = window?.boundary;
  if (!boundary || !within(site, boundary)) return [];
  const from = window!.from;
  // An element renders after the function returns: every write while it renders comes before.
  const k = mod.kind;
  let element = false;
  for (let node: Ast.Node | undefined = site; node && !same(node, boundary) && !isFunctionBoundary(mod, node); node = node.parent) {
    if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement || node.kind === k.JsxElement) { element = true; break; }
  }
  return ambientWritesIn(mod, boundary, from, (write) => (!!meta && within(write.site, meta.call)) || (!element && write.site.pos >= site.pos));
}

/**
 * The writes to module-level values a function does while it renders, anywhere in it:
 * for an element rendered through it (a component it is the children of, a function it
 * is handed to), which renders after it returns (see `renderedAround`).
 */
export function renderWrites(mod: ModuleAnalysis, fn: FnNode): AmbientWrite[] {
  if (!fn.body) return [];
  return ambientWritesIn(mod, fn, fn.pos, () => false).map((write) => ({ ...write, file: mod.file }));
}

/** The writes to module-level values in `boundary` from `from` on, while it renders, but those `skip` leaves out. */
function ambientWritesIn(mod: ModuleAnalysis, boundary: Ast.Node, from: number, skip: (write: FieldSite) => boolean): AmbientWrite[] {
  const out: AmbientWrite[] = [];
  for (const write of fieldSitesIn(mod, boundary).sites) {
    if (write.binding || write.assumed || write.later || !within(write.site, boundary) || write.site.pos < from || skip(write)) continue;
    if (runsAfterRender(mod, write.at, boundary)) continue;
    const place = sitePlace(mod, write);
    const binding = place && moduleBindingKey(mod, place);
    if (!binding) continue;
    out.push({
      binding, path: place.path, names: write.names.any || write.names.index ? '*' : [...write.names.names],
      text: codeLine(mod, write.at) + (write.inner ? ` (it runs ${write.inner})` : ''),
      start: write.at.getStart(mod.sourceFile), end: write.at.end,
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
export function renderedAround(mod: ModuleAnalysis, site: Ast.Node, root: RootIR): { providers: ProviderSite[]; writes: AmbientWrite[] } {
  const through: FnNode[] = [];
  const providers = providersAround(mod, site, 0, through);
  const writes = writesBefore(mod, site, root);
  for (const fn of through) {
    for (const write of mod.host.renderWritesFor(fn)) {
      if (!writes.some((other) => other.start === write.start && (other.file ?? mod.file) === (write.file ?? mod.file))) writes.push(write);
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
function providersAround(mod: ModuleAnalysis, site: Ast.Node, depth = 0, through: FnNode[] = []): ProviderSite[] {
  const k = mod.kind;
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
      if (name.kind === k.Identifier && isConstName(mod, name)) for (const use of usesOf(mod, name as Ast.Identifier)) add(providersAround(mod, use, depth + 1, through));
      break;
    }
    if (depth < 4 && node.kind === k.CallExpression) {
      const index = (node as Ast.CallExpression).arguments.findIndex((arg) => same(arg, child));
      if (index >= 0) for (const fn of calleeBodies(mod, node as Ast.CallExpression)) add(providersOfParameter(mod, fn, index, undefined, depth + 1, through));
      continue;
    }
    if (node.kind === k.JsxAttribute && child.kind === k.JsxExpression && element) {
      // An element handed to a component as a prop (`<Layout header={element} />`), rendered where the component puts it.
      const attribute = node as Ast.JsxAttribute;
      const element = attribute.parent?.parent as Ast.JsxOpeningElement | undefined;
      const prop = attribute.name.kind === k.Identifier ? (attribute.name as Ast.Identifier).text : undefined;
      if (depth < 4 && element && prop !== undefined && prop !== 'key' && prop !== 'ref' && !providedBy(mod, element)) {
        const fn = componentOf(mod, element);
        if (fn) add(providersOfParameter(mod, fn, 0, prop, depth + 1, through));
      }
      continue;
    }
    if (node.kind !== k.JsxElement || same(child, (node as Ast.JsxElement).openingElement) || same(child, (node as Ast.JsxElement).closingElement)) continue;
    const opening = (node as Ast.JsxElement).openingElement;
    const provider = providedBy(mod, opening);
    if (provider) {
      add([provider]);
      continue;
    }
    // A component it is the children of, which renders them inside a provider.
    const fn = depth < 4 ? componentOf(mod, opening) : undefined;
    if (fn) add(providersOfParameter(mod, fn, 0, 'children', depth + 1, through));
  }
  return out;
}

/**
 * The context a JSX element provides, as a provider site: `<Ctx.Provider>` and `<Ctx>`
 * of a module-level context, with a `value`, without one (it provides `undefined`) or
 * with its props spread (`<Ctx {...rest}>`), which provides whatever they hold.
 */
export function providedBy(mod: ModuleAnalysis, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): ProviderSite | undefined {
  const k = mod.kind;
  let tag = skipOuter(mod, element.tagName);
  if (tag.kind === k.PropertyAccessExpression && (tag as Ast.PropertyAccessExpression).name.text === 'Provider') tag = (tag as Ast.PropertyAccessExpression).expression;
  if (tag.kind !== k.Identifier && tag.kind !== k.PropertyAccessExpression) return undefined;
  const context = contextBinding(mod, tag);
  if (!context) return undefined;
  const source = element.getSourceFile();
  const spread = element.attributes.properties.some((attribute) => attribute.kind === k.JsxSpreadAttribute);
  return {
    context: ambientBindingKey(context), name: context.local, start: element.getStart(source), end: element.end,
    ...(source.fileName !== mod.file ? { file: source.fileName } : {}), ...(spread ? { spread: true as const } : {}),
  };
}

/** The project component a JSX element renders, when the compiler finds its code. */
export function componentOf(mod: ModuleAnalysis, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): FnNode | undefined {
  const tag = skipOuter(mod, element.tagName);
  if (tag.kind === mod.kind.Identifier && !/^[A-Z]/.test((tag as Ast.Identifier).text)) return undefined;
  return functionFromExpression(mod, tag);
}

/**
 * The providers a function renders a parameter inside: the parameter itself, or for a
 * component the prop `prop` of it (its `children`, or an element handed as another
 * prop): see `providersAround`.
 */
export function providersOfParameter(mod: ModuleAnalysis, fn: FnNode, index: number, prop: string | undefined, depth: number, through: FnNode[]): ProviderSite[] {
  const k = mod.kind;
  const parameter = fn.parameters[index];
  if (!parameter || !fn.body) return [];
  if (!through.some((other) => same(other, fn))) through.push(fn);
  const sites: Ast.Node[] = [];
  if (prop !== undefined && parameter.name.kind === k.ObjectBindingPattern) {
    for (const element of (parameter.name as Ast.ObjectBindingPattern).elements) {
      const name = element.name;
      if (name?.kind !== k.Identifier) continue;
      const key = element.propertyName ? nameOfProperty(mod, element.propertyName) : (name as Ast.Identifier).text;
      if (key === prop) sites.push(...usesOf(mod, name as Ast.Identifier));
    }
  } else if (parameter.name.kind === k.Identifier) {
    for (const use of usesOf(mod, parameter.name as Ast.Identifier)) {
      if (prop === undefined) sites.push(use);
      else if (use.parent?.kind === k.PropertyAccessExpression && (use.parent as Ast.PropertyAccessExpression).name.text === prop) sites.push(use.parent);
    }
  }
  const out: ProviderSite[] = [];
  for (const site of sites) for (const provider of providersAround(mod, site, depth, through)) if (!out.some((other) => other.start === provider.start && other.file === provider.file)) out.push(provider);
  return out;
}

/** The references to a binding in its module, but its declaration. */
export function usesOf(mod: ModuleAnalysis, name: Ast.Identifier): Ast.Node[] {
  const symbol = symbolAt(mod, name);
  if (!symbol) return [];
  return symbolReferences(mod, symbol, name.getSourceFile().fileName)
    .map((handle) => handle.resolve())
    .filter((use): use is Ast.Node => !!use && !same(use, name));
}

/** TACTIQL1138 at analysis: a read of a definition's data whose argument reads a context, which a definition cannot. */
function ambientContextOutside(mod: ModuleAnalysis, expression: Ast.Node, read: AmbientValueRead, definition: string): void {
  reportAt(mod, 'error', codes.ambientContextOutsideRender, expression,
    `"${textOf(mod, expression)}" reads ${read.contexts.join(', ')}, and the definition "${definition}" starts its query outside components, ` +
    'where no context can be read. Make the value part of the definition\'s argument, (query, { value }) => ..., read the field with it ' +
    `there, and pass it where the definition runs: startQuery(${definition}, { value }).`);
}

