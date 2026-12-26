/**
 * The place a value is kept in (`placeOf`): a binding, an element of a list, a member written in a literal, a call's
 * result; and whether two places overlap.
 */
import type { FnNode, Place } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { INDEX_NAME } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, isExternalPath, RETURNS_RECEIVER, RETURNS_TARGET } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFunctionLiteral, isWrapper, literalKey, skipOuter, textOf } from '../syntax-helpers.ts';
import { calleeBodies, functionOf, mayBeList } from '../fragment-arguments.ts';
import { declarationOf } from '../checker-access.ts';
import { isConstName, writesOf } from '../bindings/assignments.ts';
import { isListValue } from '../resolution/member-types.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { isCollection } from './called-classes.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';

// ---------------------------------------------------------------------------
// Places: which object an expression reaches, where the compiler can tell for certain
// ---------------------------------------------------------------------------

/**
 * The place of the value at `path` below an expression (see `Place`), following only
 * names that cannot hold another object: a binding never assigned again, through what
 * it was declared with; a destructured binding; a member of a literal; what a project
 * function returns of a parameter; what a built-in returns of its receiver or target.
 * Undefined: a new object, or one the compiler cannot name.
 */
export function placeOf(mod: ModuleAnalysis, expression: Ast.Node, path: readonly string[] = [], depth = 0): Place | undefined {
  if (depth > 12) return undefined;
  const key = `${keyOf(expression)}|${path.join('\0')}`;
  const known = mod.places.get(key);
  if (known !== undefined) return known ?? undefined;
  const found = findPlace(mod, expression, path, depth);
  mod.places.set(key, found ?? null);
  return found;
}

function findPlace(mod: ModuleAnalysis, expression: Ast.Node, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  switch (node.kind) {
    case k.PropertyAccessExpression: {
      const access = node as Ast.PropertyAccessExpression;
      return placeOf(mod, access.expression, [access.name.text, ...path], depth + 1);
    }
    case k.ElementAccessExpression: {
      const access = node as Ast.ElementAccessExpression;
      return placeOf(mod, access.expression, [literalKey(mod, access.argumentExpression) ?? '*', ...path], depth + 1);
    }
    case k.ThisKeyword: {
      // An arrow's `this` is its maker's; a class field's, the instance's.
      let owner = functionOf(mod, node);
      while (owner && owner.kind === k.ArrowFunction) {
        if (owner.parent?.kind === k.PropertyDeclaration) return { root: `this:${keyOf(owner.parent.parent!)}`, path };
        owner = functionOf(mod, owner);
      }
      return owner ? { root: `this:${keyOf(owner)}`, path } : undefined;
    }
    case k.ObjectLiteralExpression:
    case k.ArrayLiteralExpression:
      return path.length ? literalPlace(mod, node, path, depth) : undefined;
    case k.CallExpression:
      return returnedPlace(mod, node as Ast.CallExpression, path, depth);
    case k.Identifier:
      return bindingPlace(mod, node as Ast.Identifier, path, depth);
  }
  return undefined;
}

/** A binding's place: its own, or, for one never assigned again, that of what it was declared with. */
function bindingPlace(mod: ModuleAnalysis, identifier: Ast.Identifier, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, identifier);
  if (!declaration) return undefined;
  const own: Place = { root: keyOf(declaration), path };
  mod.rootDeclarations.set(own.root, declaration);
  if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return own;
  const name = (declaration as Ast.VariableDeclaration).name;
  // Assigned again: which object it holds at the write depends on the way there.
  if (name.kind !== k.Identifier) return own;
  // A parameter of another module's function, as it is when the function starts.
  if (declaration.kind === k.Parameter && declaration.getSourceFile().fileName !== mod.file) return own;
  if (!isConstName(mod, name) && (declaration.getSourceFile().fileName !== mod.file || writesOf(mod, name).length)) return undefined;
  if (declaration.kind === k.Parameter) return elementPlace(mod, declaration as Ast.ParameterDeclaration, path, depth) ?? own;
  if (declaration.kind === k.BindingElement) return patternPlace(mod, declaration as Ast.BindingElement, path, depth) ?? own;
  return declaredPlace(mod, declaration as Ast.VariableDeclaration, path, depth) ?? own;
}

/** What a variable holds: what it is declared with, or, for a `for...of` variable, an element of the list. */
function declaredPlace(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  if (variable.initializer) return placeOf(mod, variable.initializer, path, depth + 1);
  const loop = variable.parent?.parent;
  if (loop?.kind !== k.ForOfStatement || (loop as Ast.ForOfStatement).awaitModifier) return undefined;
  const list = (loop as Ast.ForOfStatement).expression;
  return mayBeList(mod, list) ? placeOf(mod, list, ['*', ...path], depth + 1) : undefined;
}

/** What the element parameter of an array method's callback holds: an element of the list (`items.forEach((item) => ...)`). */
function elementPlace(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  let fn: Ast.Node = parameter.parent;
  if (!isFunctionLiteral(mod, fn)) return undefined;
  while (fn.parent && isWrapper(mod, fn.parent)) fn = fn.parent;
  const call = fn.parent;
  if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], fn)) return undefined;
  const member = calleeMember(mod, (call as Ast.CallExpression).expression);
  if (!member || !ARRAY_CALLBACKS.has(member.name ?? '') || !isListValue(mod, member.receiver)) return undefined;
  const index = (parameter.parent as FnNode).parameters.findIndex((other) => same(other, parameter));
  const element = member.name!.startsWith('reduce') ? index === 1 : member.name === 'sort' || member.name === 'toSorted' ? index <= 1 : index === 0;
  return element ? placeOf(mod, member.receiver, ['*', ...path], depth + 1) : undefined;
}

/** The place of what a destructured binding holds: through the pattern, at what it destructures. */
function patternPlace(mod: ModuleAnalysis, element: Ast.BindingElement, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  const full = [...path];
  let node: Ast.Node = element;
  while (node.kind === k.BindingElement) {
    const binding = node as Ast.BindingElement;
    // A default may stand in for what is there.
    if (binding.initializer) return undefined;
    const pattern = binding.parent;
    if (pattern.kind === k.ObjectBindingPattern) {
      if (binding.dotDotDotToken) {
        // `...rest`: a new object with the other properties of the same object.
        const elements = (pattern as Ast.ObjectBindingPattern).elements;
        if (!full.length || elements.some((other) => !other.dotDotDotToken && nameOfProperty(mod, other.propertyName ?? other.name) === full[0])) return undefined;
      } else {
        const name = nameOfProperty(mod, binding.propertyName ?? binding.name);
        if (name === undefined) return undefined;
        full.unshift(name);
      }
    } else {
      const index = (pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, binding));
      if (binding.dotDotDotToken) {
        // `...rest`: a new list of the elements from `index` on.
        const head = full[0];
        if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return undefined;
        if (head !== '*') full[0] = String(index + Number(head));
      } else full.unshift(String(index));
    }
    node = pattern.parent;
  }
  if (node.kind === k.Parameter) {
    mod.rootDeclarations.set(keyOf(node), node);
    return elementPlace(mod, node as Ast.ParameterDeclaration, full, depth) ?? { root: keyOf(node), path: full };
  }
  return node.kind === k.VariableDeclaration ? declaredPlace(mod, node as Ast.VariableDeclaration, full, depth) : undefined;
}

/** What is at `path` in a literal: a member it was made with, or what it spreads there. */
function literalPlace(mod: ModuleAnalysis, literal: Ast.Node, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  const head = path[0]!;
  const rest = path.slice(1);
  if (head === '*') return undefined;
  if (literal.kind === k.ArrayLiteralExpression) {
    if (!INDEX_NAME.test(head)) return undefined;
    const elements = (literal as Ast.ArrayLiteralExpression).elements;
    const index = Number(head);
    const spread = elements.findIndex((element) => element.kind === k.SpreadElement);
    if (spread < 0 || index < spread) {
      const element = elements[index];
      return element && element.kind !== k.OmittedExpression ? placeOf(mod, element, rest, depth + 1) : undefined;
    }
    // `[a, ...list]`: from the spread on, element `n` is the list's `n - spread`, when nothing follows it.
    if (spread !== elements.length - 1) return undefined;
    return placeOf(mod, (elements[spread] as Ast.SpreadElement).expression, [String(index - spread), ...rest], depth + 1);
  }
  // The last property that may give `head` its value; a spread only when nothing before it may.
  let found: { value: Ast.Node | undefined; spread?: true } | undefined;
  for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
    if (property.kind === k.SpreadAssignment) {
      found = found ? { value: undefined } : { value: (property as Ast.SpreadAssignment).expression, spread: true };
      continue;
    }
    const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    if (name === undefined) found = { value: undefined };
    else if (name === head) {
      found = {
        value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : undefined,
      };
    }
  }
  if (!found?.value) return undefined;
  return found.spread ? placeOf(mod, found.value, path, depth + 1) : placeOf(mod, found.value, rest, depth + 1);
}

/**
 * The place of what a call returns, when it is something it was given: a built-in's
 * receiver (`list.sort()`) or target (`Object.assign(x, ...)`), the parameter a
 * project function returns (or a module-level object it returns).
 */
function returnedPlace(mod: ModuleAnalysis, call: Ast.CallExpression, path: readonly string[], depth: number): Place | undefined {
  const k = mod.kind;
  const target = calleeTarget(mod, call.expression);
  if (!target) return undefined;
  const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  if (!handle || isExternalPath(handle.path)) {
    const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    if (owner === 'Object' && RETURNS_TARGET.has(target.text) && call.arguments[0]) return placeOf(mod, call.arguments[0], path, depth + 1);
    if (target.receiver && RETURNS_RECEIVER.has(target.text) && (mayBeList(mod, target.receiver) || isCollection(mod, target.receiver))) {
      return placeOf(mod, target.receiver, path, depth + 1);
    }
    // `list.at(0)` is `list[0]`.
    const index = target.text === 'at' && call.arguments.length === 1 ? literalKey(mod, call.arguments[0]!) : undefined;
    if (target.receiver && index !== undefined && INDEX_NAME.test(index) && mayBeList(mod, target.receiver)) {
      return placeOf(mod, target.receiver, [index, ...path], depth + 1);
    }
    return undefined;
  }
  const callees = calleeBodies(mod, call);
  const fn = callees.length === 1 ? callees[0]! : undefined;
  const returned = fn && returnedExpressions(mod, fn);
  if (!fn || returned?.length !== 1) return undefined;
  const inner = placeOf(mod, returned[0]!, path, depth + 1);
  const declaration = inner && mod.rootDeclarations.get(inner.root);
  if (!inner || !declaration) return undefined;
  // A binding from outside the function (a module's, or one it closes over) is the same at every call.
  if (declaration.kind !== k.Parameter || !same(declaration.parent, fn)) return within(declaration, fn) ? undefined : inner;
  const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
  const args = call.arguments;
  if (index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken || !args[index] || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) {
    return undefined;
  }
  return placeOf(mod, args[index]!, inner.path, depth + 1);
}

/** The first line of a node's code, shortened, for messages. */
/** The first line of a node of any module, shortened, for messages. */
export function foreignText(mod: ModuleAnalysis, node: Ast.Node): string {
  const source = node.getSourceFile();
  const first = source.text.slice(node.getStart(source), node.end).split('\n')[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

export function codeLine(mod: ModuleAnalysis, node: Ast.Node): string {
  const first = textOf(mod, node).split('\n')[0]!.trim();
  return first.length > 60 ? `${first.slice(0, 57)}...` : first;
}

