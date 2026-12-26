/**
 * Data awaited: promises handed on, `use()`, `Promise.all`, and those that cannot be followed.
 */
import { PROMISE_OWN_MEMBERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { globalPromiseCall, promiseMemberName } from './operation-starts.ts';
import { typeAt } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { usesOf } from '../argument-sites.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { functionOf, reassigned } from '../fragment-arguments.ts';
import { ownNameNode } from './start-places.ts';

/**
 * A field of a mutation's result read off a value typed as the promise of it, where following the promise did not
 * reach (a ref's `current`, state): undefined as well (QA13 #11). Only fields of the call's result type are looked
 * at, and only where the value's type is a promise of schema data that has no member of that name.
 */
export function promiseTyped(mod: ModuleAnalysis, call: Ast.CallExpression): void {
  const k = mod.kind;
  const executor = mod.operationMeta.get(mod.operationsByCall.get(keyOf(call))!)?.executor;
  const target = executor?.target && mod.schema.schema.getType(executor.target.type);
  const fields = target && 'getFields' in target ? new Set(Object.keys((target as { getFields(): object }).getFields())) : undefined;
  if (!fields?.size) return;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.PropertyAccessExpression || (node.kind === k.ElementAccessExpression &&
        skipOuter(mod, (node as Ast.ElementAccessExpression).argumentExpression).kind === k.StringLiteral)) {
      const name = promiseMemberName(mod, node);
      if (name !== undefined && fields.has(name) && !mod.promiseReported.has(keyOf(node))) {
        const receiver = (node as Ast.PropertyAccessExpression).expression;
        const type = mod.checker.getNonNullableType(typeAt(mod, receiver));
        // Each type it may be a promise without that member, one of schema data: a `let` that may hold something else is a warning where it is followed.
        const members = type.flags & mod.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
        const awaited = members.map((member) => mod.checker.getAwaitedType(member));
        if (members.every((member, index) => awaited[index] && awaited[index]!.id !== member.id && !mod.facts.propertySymbol(member, name)) &&
            awaited.some((each) => each && mod.facts.direct(mod.checker.getNonNullableType(each)).length)) {
          mod.promiseReported.add(keyOf(node));
          const text = textOf(mod, receiver);
          const access = /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
          reportAt(mod, 'error', codes.mutationPromiseMember, node,
            `"${name}" is read off "${text}", which holds a promise (${mod.checker.typeToString(type)}), as a mutation's call returns, not its result: ` +
            `it is undefined, whatever the mutation selects. Await it first, (await ${text})${access}, ` +
            `or take it in .then((result) => result${access}).`, { recipe: 'await-first' });
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
}

/**
 * TACTIQL1350: a member read off the promise a mutation's call returns (`mutation.addTodo(...).author`,
 * `const { author } = mutation.addTodo(...)`): undefined whatever is selected, so nothing to select. The promise
 * is followed where it goes in the module (QA12 #4): a `const` holding it, a function returning it and its calls,
 * either side of `?:`, `??`, `||`, `&&`, `Promise.all([...])` and its kin, which are promises too. `await` and
 * an argument of another call (`use(promise)`) end it; `.then`, `.catch`, `.finally` are the promise's own, also
 * written `['then']` (QA12 #5), as is what every object has (`toString`, a symbol: QA13 #12). A `let` set again later
 * may hold the promise or what replaced it: said, a warning. Followed too (QA13 #11): `Promise.resolve(promise)`,
 * `.finally(...)`, an element of an array it was put in (`const [pending] = [promise]`), a function called on the
 * spot that returns it. Where it goes beyond that (a ref, state), a read of a field of the result off a value typed
 * as the promise is reported by that type (`promiseTyped`). `Promise` is the library's only when it is the global.
 */
export function followPromise(mod: ModuleAnalysis, promise: Ast.Node, call: Ast.CallExpression, holder: string | undefined, depth: number, seen: Set<string>): void {
  const k = mod.kind;
  const key = keyOf(promise);
  if (depth > 8 || seen.has(key)) return;
  seen.add(key);
  let node: Ast.Node = promise;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parent = node.parent;
  if (!parent) return;
  const next = (to: Ast.Node, through?: string) => followPromise(mod, to, call, through ?? holder, depth + 1, seen);
  // Either side of a choice: what the expression may give.
  if (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, node)) return next(parent);
  if (parent.kind === k.BinaryExpression) {
    const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
    if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) return next(parent);
    return;
  }
  // `Promise.all([call])` and its kin: a promise of a list of results.
  if (parent.kind === k.ArrayLiteralExpression && parent.parent?.kind === k.CallExpression &&
      globalPromiseCall(mod, (parent.parent as Ast.CallExpression).expression, /^(all|allSettled|race|any)$/)) {
    return next(parent.parent, textOf(mod, parent.parent as Ast.Node));
  }
  // `Promise.resolve(promise)`: the same promise (QA13 #11).
  if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) &&
      globalPromiseCall(mod, (parent as Ast.CallExpression).expression, /^resolve$/)) {
    return next(parent, `Promise.resolve(${textOf(mod, node)})`);
  }
  // An element of an array it was put in: `const [pending] = [promise]`, or `list[0]` of `const list = [promise]`.
  if (parent.kind === k.ArrayLiteralExpression) {
    const elements = (parent as Ast.ArrayLiteralExpression).elements;
    const index = elements.findIndex((element) => same(element, node));
    if (index < 0 || elements.slice(0, index).some((element) => element.kind === k.SpreadElement)) return;
    let list: Ast.Node = parent;
    while (list.parent && isWrapper(mod, list.parent)) list = list.parent;
    const declaration = list.parent?.kind === k.VariableDeclaration && same((list.parent as Ast.VariableDeclaration).initializer, list)
      ? list.parent as Ast.VariableDeclaration : undefined;
    if (!declaration || !isConstName(mod, declaration.name)) return;
    if (declaration.name.kind === k.ArrayBindingPattern) {
      const element = (declaration.name as Ast.ArrayBindingPattern).elements[index] as Ast.BindingElement | undefined;
      if (!element || element.kind !== k.BindingElement || element.dotDotDotToken || element.name?.kind !== k.Identifier) return;
      for (const use of usesOf(mod, element.name as Ast.Identifier)) next(use, (element.name as Ast.Identifier).text);
    } else if (declaration.name.kind === k.Identifier) {
      const name = declaration.name as Ast.Identifier;
      for (const use of usesOf(mod, name)) {
        const user = use.parent;
        if (user?.kind !== k.ElementAccessExpression || !same((user as Ast.ElementAccessExpression).expression, use)) continue;
        const at = skipOuter(mod, (user as Ast.ElementAccessExpression).argumentExpression);
        if (at.kind === k.NumericLiteral && Number((at as Ast.NumericLiteral).text) === index) next(user, `${name.text}[${index}]`);
      }
    }
    return;
  }
  const members: { name: string; at: Ast.Node }[] = [];
  if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
    const name = (parent as Ast.PropertyAccessExpression).name;
    members.push({ name: nameOfProperty(mod, name) ?? textOf(mod, name), at: parent });
  } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
    const name = promiseMemberName(mod, parent);
    if (name !== undefined) members.push({ name, at: parent });
  } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
    const declaration = parent as Ast.VariableDeclaration;
    if (declaration.name.kind === k.ObjectBindingPattern) {
      for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
        const name = (element.propertyName ?? element.name) as Ast.Node;
        members.push({ name: name.kind === k.StringLiteral ? (name as Ast.StringLiteral).text : textOf(mod, name), at: element });
      }
    } else if (declaration.name.kind === k.ArrayBindingPattern) {
      (declaration.name as Ast.ArrayBindingPattern).elements.forEach((element, index) => {
        if ((element as Ast.Node).kind !== k.OmittedExpression) members.push({ name: String(index), at: element });
      });
    } else if (declaration.name.kind === k.Identifier) {
      // A name holding it: each place it is read. A `let` set again may hold something else there.
      const name = declaration.name as Ast.Identifier;
      const again = reassigned(mod, declaration);
      const settled = again === undefined || (Array.isArray(again) && !again.length);
      for (const use of usesOf(mod, name)) {
        if (settled) next(use, name.text);
        else followMaybePromise(mod, use, call, name.text);
      }
    }
  } else if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
    // Returned: each call of the function in the module gives the promise (an async function's, a promise of it, the same).
    const fn = parent.kind === k.ArrowFunction ? parent : functionOf(mod, parent);
    const name = fn && ownNameNode(mod, fn);
    // Called on the spot: `(async () => mutation.addTodo(...))()` (QA13 #11).
    let called: Ast.Node | undefined = fn;
    while (called?.parent && isWrapper(mod, called.parent)) called = called.parent;
    if (fn && !name && called?.parent?.kind === k.CallExpression && same((called.parent as Ast.CallExpression).expression, called)) {
      next(called.parent, textOf(mod, called.parent));
    }
    if (name) {
      for (const use of usesOf(mod, name)) {
        const user = use.parent;
        if (user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, use)) next(user, `${name.text}()`);
      }
    }
  }
  for (const member of members) {
    if (PROMISE_OWN_MEMBERS.has(member.name)) {
      // `.finally(...)` gives a promise of the same result.
      const user = member.at.parent;
      if (member.name === 'finally' && user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, member.at)) next(user, textOf(mod, user));
      continue;
    }
    if (mod.promiseReported.has(keyOf(member.at))) continue;
    mod.promiseReported.add(keyOf(member.at));
    const callText = `${textOf(mod, call.expression)}(...)`;
    const off = !holder ? `the promise ${callText} returns`
      : /^Promise\./.test(holder) ? `"${holder}", a promise of what ${callText} resolves to` : `"${holder}", the promise ${callText} returns`;
    const awaited = holder ?? callText;
    const access = /^[A-Za-z_$][\w$]*$/.test(member.name) ? `.${member.name}` : `[${/^\d+$/.test(member.name) ? member.name : JSON.stringify(member.name)}]`;
    reportAt(mod, 'error', codes.mutationPromiseMember, member.at,
      `"${member.name}" is read off ${off} (a mutation's call is sent and resolves later), not off its result: it is undefined, ` +
      `whatever the mutation selects. Await it first, (await ${awaited})${access}, or take it in .then((result) => result${access}).`,
      { recipe: 'await-first' });
  }
}

/** A read of a `let` that held a mutation's promise and is set again: the compiler cannot tell which it holds there (see `followPromise`). */
function followMaybePromise(mod: ModuleAnalysis, use: Ast.Node, call: Ast.CallExpression, name: string): void {
  const k = mod.kind;
  const parent = use.parent;
  const member = (parent?.kind === k.PropertyAccessExpression || parent?.kind === k.ElementAccessExpression) &&
    same((parent as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression, use) ? promiseMemberName(mod, parent) : undefined;
  if (member === undefined || PROMISE_OWN_MEMBERS.has(member) || mod.promiseReported.has(keyOf(parent!))) return;
  mod.promiseReported.add(keyOf(parent!));
  const callText = `${textOf(mod, call.expression)}(...)`;
  reportAt(mod, 'warning', codes.mutationPromiseMember, parent!,
    `"${member}" is read off "${name}", which holds the promise ${callText} returns or what it is set to later: the compiler cannot tell which ` +
    `here, and off the promise it is undefined, whatever the mutation selects. Await the call where it is made (let ${name} = await ${callText}), ` +
    `or read it in .then((result) => result.${member}).`, { recipe: 'await-first' });
}

