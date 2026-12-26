/**
 * Whether two expressions are one object: chains of members, copies, objects made after the start, and what a built-in
 * keeps of its arguments.
 */
import type { DiffersContext, FieldSite, FnNode } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import { ELEMENT, INDEX_NAME, NO_ROOTS } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ARRAY_CALLBACKS, copyOf, isExternalPath, OBJECT_MUTATORS, REFLECT_MUTATORS, RETURNS_RECEIVER } from '../builtins.ts';
import { type FieldWrite, type HandedArg, type HandedRun } from '../field-writes.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { afterSuspension, assignedBefore, calleeBodies, functionOf } from '../fragment-arguments.ts';
import { declarationOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { ownParamPath, paramPathOf } from '../callbacks/parameter-paths.ts';
import { placeOf } from './storage.ts';
import { scopeNode } from './run-order.ts';
import { callOf, calleeMember, isFunctionBoundary, isFunctionLiteral, isWrapper, literalKey, skipOuter } from '../syntax-helpers.ts';
import { isListValue } from '../resolution/member-types.ts';
import { invokedBy } from './called-classes.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { builtins } from '../writes/hidden-holders.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { isAssignment, isConstName, writesOf } from '../bindings/assignments.ts';
import { mayBeObject, memberWritten, onlyTested, resultUnused } from './defaults.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';

/**
 * The object a write in `fn` lands on, as its callers can name it: under a parameter,
 * under `this`, `new` for one `fn` makes itself (see `differs`), or undefined.
 */
export function writeTarget(mod: ModuleAnalysis, fn: FnNode, site: FieldSite, later: boolean): FieldWrite['target'] | 'new' {
  const k = mod.kind;
  if (!site.receiver) return site.place && { binding: site.place.root, path: site.place.path };
  const path = site.path ?? [];
  const context: DiffersContext = later ? { roots: NO_ROOTS, at: site.site } : { roots: NO_ROOTS, at: site.site, boundary: fn, start: fn.pos };
  if (differs(mod, site.receiver, path, context)) return 'new';
  const { root, steps } = chainOf(mod, site.receiver);
  const full = [...steps, ...path];
  if (root.kind === k.ThisKeyword) {
    let owner = functionOf(mod, root);
    while (owner && owner.kind === k.ArrowFunction && owner.parent?.kind !== k.PropertyDeclaration) owner = functionOf(mod, owner);
    // An arrow's `this` is its maker's, unless it is a class field (then the instance).
    const receives = fn.kind !== k.ArrowFunction || fn.parent?.kind === k.PropertyDeclaration;
    return owner && same(owner, fn) && receives ? { self: full } : undefined;
  }
  if (root.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, root);
  if (declaration?.kind === k.Parameter && (declaration as Ast.ParameterDeclaration).dotDotDotToken && same(declaration.parent, fn)) {
    // A rest parameter: element `n` is argument `index + n`; the list itself is new.
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    const head = full[0];
    if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return 'new';
    return head === '*' ? { param: index, path: full.slice(1), rest: true } : { param: index + Number(head), path: full.slice(1) };
  }
  const param = paramPathOf(mod, root);
  // A parameter path names an element `[*]`; a place, `*` (see `Place`).
  if (param && same(param.fn, fn)) return { param: param.index, path: [...param.path.map((step) => (step === ELEMENT ? '*' : step)), ...full] };
  // Under a parameter through another name, or a module-level object its callers name the same way.
  const place = placeOf(mod, site.receiver, path);
  const held = place && mod.rootDeclarations.get(place.root);
  if (!place || !held) return undefined;
  if (held.kind === k.Parameter) {
    const index = fn.parameters.findIndex((parameter) => same(parameter, held));
    if (index < 0) return undefined;
    if (!(held as Ast.ParameterDeclaration).dotDotDotToken) return { param: index, path: place.path };
    // A rest parameter: element `n` is argument `index + n`.
    const [head, ...rest] = place.path;
    if (head === '*') return { param: index, path: rest, rest: true };
    return head !== undefined && INDEX_NAME.test(head) ? { param: index + Number(head), path: rest } : undefined;
  }
  return scopeNode(mod, held).kind === k.SourceFile ? { binding: place.root, path: place.path } : undefined;
}

/** The node a chain of member reads starts from, and the names read from it (`*` for a key that is not a literal). */
export function chainOf(mod: ModuleAnalysis, expression: Ast.Node): { root: Ast.Node; steps: string[] } {
  const k = mod.kind;
  const steps: string[] = [];
  let node = skipOuter(mod, expression);
  while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
    steps.unshift(node.kind === k.PropertyAccessExpression
      ? (node as Ast.PropertyAccessExpression).name.text
      : literalKey(mod, (node as Ast.ElementAccessExpression).argumentExpression) ?? '*');
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  return { root: node, steps };
}

/**
 * The parameters (and paths into them) a function may call before it returns: directly,
 * or by handing them to an array method or a project function that does (any of those
 * the call may run: `this.each(f)` where an override calls `f`).
 */
export function callsNowIn(mod: ModuleAnalysis, fn: FnNode): { index: number; path: readonly string[] }[] {
  const k = mod.kind;
  if (!fn.body || (fn as Ast.FunctionDeclaration).asteriskToken) return [];
  const out: { index: number; path: readonly string[] }[] = [];
  const slot = (expression: Ast.Node) => {
    const node = skipOuter(mod, expression);
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
    return ownParamPath(mod, node, fn);
  };
  const visit = (node: Ast.Node) => {
    if (isFunctionBoundary(mod, node)) return;
    if (node.kind === k.CallExpression && !afterSuspension(mod, fn, node)) {
      const call = node as Ast.CallExpression;
      const own = slot(call.expression);
      if (own) out.push(own);
      call.arguments.forEach((arg, index) => {
        const passed = slot(arg);
        if (!passed) return;
        const member = calleeMember(mod, call.expression);
        const now = (member && ARRAY_CALLBACKS.has(member.name ?? '') && isListValue(mod, member.receiver)) || (() => {
          const callees = calleeBodies(mod, call);
          return callees.some((callee) => mod.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && !entry.path.length));
        })();
        if (now) out.push(passed);
      });
    }
    node.forEachChild(visit);
  };
  fn.body.forEachChild(visit);
  return out;
}

/**
 * The calls `fn` makes of functions it is handed (see `HandedRun`): a parameter it calls
 * (`done(box)`, `options.cb(box)`, `done.call(self, box)`), or one it hands to an array
 * method of a list (with an element) or to a project function that calls it (with what
 * that one calls it with, as `fn` passed it). Anywhere in `fn`: in a function it makes
 * or after it first suspends, later.
 */
export function runsIn(mod: ModuleAnalysis, fn: FnNode, pending: Set<string>): HandedRun[] {
  const k = mod.kind;
  if (!fn.body) return [];
  const out = new Map<string, HandedRun>();
  const push = (run: HandedRun) => {
    const id = JSON.stringify(run);
    if (!out.has(id)) out.set(id, run);
  };
  const own = (expression: Ast.Node) => {
    const node = skipOuter(mod, expression);
    if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
    return ownParamPath(mod, node, fn);
  };
  // What a value passed is, as callers of `fn` can name it.
  const handed = (arg: Ast.Node | undefined, path: readonly string[] = []): HandedArg | undefined => {
    if (!arg || arg.kind === k.SpreadElement) return undefined;
    const place = placeOf(mod, arg, path);
    const held = place && mod.rootDeclarations.get(place.root);
    if (!place || !held) return undefined;
    if (held.kind === k.Parameter) {
      const index = fn.parameters.findIndex((parameter) => same(parameter, held));
      return index >= 0 && !(held as Ast.ParameterDeclaration).dotDotDotToken ? { param: index, path: place.path } : undefined;
    }
    return scopeNode(mod, held).kind === k.SourceFile ? { binding: place.root, path: place.path } : undefined;
  };
  // From a spread on, which argument is which is not counted.
  const passedAll = (args: readonly Ast.Node[]) => {
    const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
    return args.map((arg, index) => (spread >= 0 && index >= spread ? undefined : handed(arg)));
  };
  const laterAt = (node: Ast.Node) => !same(functionOf(mod, node), fn) || afterSuspension(mod, fn, node);
  const visit = (node: Ast.Node) => {
    if (node.kind === k.TaggedTemplateExpression) {
      // `done\`${box}\``: the strings, then each substitution.
      const tagged = node as Ast.TaggedTemplateExpression;
      const called = own(tagged.tag);
      const values = tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
      if (called) push({ ...called, args: [undefined, ...passedAll(values)], ...(laterAt(tagged) ? { later: true as const } : {}) });
    }
    if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
      const call = node as Ast.CallExpression;
      const later = laterAt(call) ? { later: true as const } : {};
      const args = call.arguments ?? [];
      const invoked = invokedBy(mod, call);
      const called = invoked ? own(invoked.fn) : node.kind === k.CallExpression ? own(call.expression) : undefined;
      if (called) push({ ...called, args: invoked ? (invoked.args ? passedAll(invoked.args) : []) : passedAll(args), ...later });
      const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
      args.forEach((arg, index) => {
        const passed = spread >= 0 && index >= spread ? undefined : own(arg);
        if (!passed) return;
        const member = calleeMember(mod, call.expression);
        if (index === 0 && member && ARRAY_CALLBACKS.has(member.name ?? '') && isListValue(mod, member.receiver)) {
          const element = handed(member.receiver, ['*']);
          const list = handed(member.receiver);
          const name = member.name!;
          const given = name.startsWith('reduce') ? [undefined, element, undefined, list]
            : name === 'sort' || name === 'toSorted' ? [element, element]
            : [element, undefined, list];
          push({ ...passed, args: given, ...later });
          return;
        }
        for (const callee of calleeBodies(mod, call)) {
          const summary = mod.host.fieldWritesFor(callee);
          for (const key of summary.pending ?? []) pending.add(key);
          for (const run of summary.runs ?? []) {
            if (run.index !== index) continue;
            const through = run.args.map((inner) => {
              if (!inner || 'binding' in inner) return inner;
              if (spread >= 0 && spread <= inner.param) return undefined;
              const outer = handed(args[inner.param], inner.path);
              return outer && inner.deep ? { ...outer, deep: true as const } : outer;
            });
            push({
              index: passed.index, path: [...passed.path, ...run.path], args: through,
              ...(run.later ? { later: true as const } : later), ...(run.deep ? { deep: true as const } : {}),
            });
          }
        }
      });
    }
    node.forEachChild(visit);
  };
  fn.body.forEachChild(visit);
  return [...out.values()];
}

/**
 * Whether the object at `path` below `node` (where the write is) is provably another
 * than any a read reaches: one made after the read value was taken (a literal, `new`,
 * a copy a built-in makes: the container only, and what is inside it only when it
 * was made new too), or one made earlier that no other code can reach (see
 * `contained`). A declaration the read starts from never is.
 */
export function differs(mod: ModuleAnalysis, node: Ast.Node, path: readonly string[], context: DiffersContext, depth = 0): boolean {
  const k = mod.kind;
  if (depth > 12) return false;
  const value = skipOuter(mod, node);
  switch (value.kind) {
    case k.ObjectLiteralExpression:
    case k.ArrayLiteralExpression:
      return !path.length || memberDiffers(mod, value, path, context, depth);
    case k.ArrowFunction:
    case k.FunctionExpression:
    case k.ClassExpression:
    case k.RegularExpressionLiteral:
      return !path.length;
    case k.NewExpression:
      return !path.length && !constructorReturns(mod, value as Ast.NewExpression);
    case k.ConditionalExpression: {
      const conditional = value as Ast.ConditionalExpression;
      return differs(mod, conditional.whenTrue, path, context, depth + 1) && differs(mod, conditional.whenFalse, path, context, depth + 1);
    }
    case k.CallExpression:
      return copyDiffers(mod, value as Ast.CallExpression, path, context, depth);
    case k.PropertyAccessExpression: {
      const access = value as Ast.PropertyAccessExpression;
      return differs(mod, access.expression, [access.name.text, ...path], context, depth + 1);
    }
    case k.ElementAccessExpression: {
      const access = value as Ast.ElementAccessExpression;
      return differs(mod, access.expression, [literalKey(mod, access.argumentExpression) ?? '*', ...path], context, depth + 1);
    }
    case k.Identifier:
      return bindingDiffers(mod, value as Ast.Identifier, path, context, depth);
  }
  return false;
}

/** What is at `path` in a literal, made when the literal is. */
function memberDiffers(mod: ModuleAnalysis, literal: Ast.Node, path: readonly string[], context: DiffersContext, depth: number): boolean {
  const k = mod.kind;
  const [head, ...rest] = path;
  if (literal.kind === k.ArrayLiteralExpression) {
    const elements = (literal as Ast.ArrayLiteralExpression).elements;
    const fresh = (element: Ast.Node | undefined) =>
      !!element && element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression && differs(mod, element, rest, context, depth + 1);
    if (head === '*') return elements.every(fresh);
    if (!INDEX_NAME.test(head!)) return false;
    const index = Number(head);
    return !elements.slice(0, index).some((element) => element.kind === k.SpreadElement) && fresh(elements[index]);
  }
  if (head === '*') return false;
  let value: Ast.Node | undefined;
  let method = false;
  for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
    // A spread or a computed key after the property may replace it.
    const name = property.kind === k.SpreadAssignment ? undefined : nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
    if (name === undefined) {
      value = undefined;
      continue;
    }
    if (name !== head) continue;
    method = property.kind === k.MethodDeclaration;
    value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
      : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
      : method ? property
      : undefined;
  }
  if (!value) return false;
  return method ? !rest.length : differs(mod, value, rest, context, depth + 1);
}

/** Whether a project constructor `new` runs may return another object than the new one. */
function constructorReturns(mod: ModuleAnalysis, call: Ast.NewExpression): boolean {
  const k = mod.kind;
  return calleeBodies(mod, call).some((fn) => {
    let returns = false;
    const visit = (node: Ast.Node) => {
      if (returns || isFunctionBoundary(mod, node)) return;
      if (node.kind === k.ReturnStatement && (node as Ast.ReturnStatement).expression) returns = true;
      else node.forEachChild(visit);
    };
    fn.body?.forEachChild(visit);
    return returns;
  });
}

/** What a call of a built-in that copies makes new (see `copyOf`). */
function copyDiffers(mod: ModuleAnalysis, call: Ast.CallExpression, path: readonly string[], context: DiffersContext, depth: number): boolean {
  const copy = copyOf(call, builtins(mod));
  if (!copy) return false;
  if (copy.kind === 'deep') return true;
  if (copy.kind === 'assign') return !path.length && differs(mod, call.arguments[0]!, [], context, depth + 1);
  if (!path.length) return true;
  if (copy.kind === 'entries') return path.length === 1;
  if (copy.kind === 'with') {
    return path[0] === copy.index && !!copy.value && differs(mod, copy.value, path.slice(1), context, depth + 1);
  }
  if (copy.kind === 'map' && (path[0] === '*' || INDEX_NAME.test(path[0]!))) {
    const returned = copy.callback && returnedExpressions(mod, copy.callback);
    return !!returned?.length && returned.every((expression) => differs(mod, expression, path.slice(1), context, depth + 1));
  }
  return false;
}

/**
 * Whether a binding holds another object at `path` when the write runs: what it was
 * declared or last assigned with, made after the read value was taken or reached by
 * no other code, and for a path into it, reached by no other code and not replaced.
 */
function bindingDiffers(mod: ModuleAnalysis, identifier: Ast.Identifier, path: readonly string[], context: DiffersContext, depth: number): boolean {
  const k = mod.kind;
  const declaration = declarationOf(mod, identifier);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file || context.roots.has(keyOf(declaration))) return false;
  if (declaration.kind === k.BindingElement) {
    // `const { ...rest } = x`, `const [...rest] = x`: a new object or list of what x holds.
    const element = declaration as Ast.BindingElement;
    if (!element.dotDotDotToken || path.length || !element.name || !isConstName(mod, element.name)) return false;
    return madeAfterStart(mod, element, context) || contained(mod, element, false);
  }
  if (declaration.kind !== k.VariableDeclaration) return false;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier) return false;
  const value = isConstName(mod, variable.name)
    ? variable.initializer
    : assignedBefore(mod, variable, context.at) ?? (writesOf(mod, variable.name).length ? undefined : variable.initializer);
  if (!value) return false;
  const held = skipOuter(mod, value);
  // Another name: whatever that one holds.
  if (held.kind === k.Identifier || held.kind === k.PropertyAccessExpression || held.kind === k.ElementAccessExpression) {
    return differs(mod, held, path, context, depth + 1);
  }
  if (!differs(mod, held, path, context, depth + 1)) return false;
  if (path.length) return contained(mod, variable, true) && !memberWritten(mod, variable, path);
  return madeAfterStart(mod, held, context) || contained(mod, variable, false);
}

/**
 * Whether an object made at `node` was made after the read value was taken: after
 * the start, in the function that starts the query; or in the run of a function that
 * also writes it and cannot pause in between.
 */
function madeAfterStart(mod: ModuleAnalysis, node: Ast.Node, context: DiffersContext): boolean {
  const k = mod.kind;
  const home = functionOf(mod, node);
  if (context.start !== undefined && (home ? same(home, context.boundary) : !context.boundary)) return node.pos >= context.start;
  if (!home || !same(home, functionOf(mod, context.at))) return false;
  const pauses = !!(home as Ast.FunctionDeclaration).asteriskToken || !!(home as FnNode).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
  return !pauses && !(context.boundary && within(context.boundary, home));
}

/**
 * Whether the object a binding holds (`deep`: and everything in it) is reached only
 * through the binding: the binding is not exported, and each use of it reads or
 * writes a property, tests it, copies it or changes it with a built-in, without
 * handing it (or, for `deep`, anything in it) to other code.
 */
function contained(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration | Ast.BindingElement, deep: boolean): boolean {
  const k = mod.kind;
  const key = `${keyOf(declaration)}:${deep}`;
  const known = mod.containedBindings.get(key);
  if (known !== undefined) return known;
  let result = false;
  const name = declaration.name;
  if (name && name.kind === k.Identifier && declaration.getSourceFile().fileName === mod.file) {
    let statement: Ast.Node | undefined = declaration;
    while (statement && statement.kind !== k.VariableStatement && !isFunctionBoundary(mod, statement)) statement = statement.parent;
    const exported = statement?.kind === k.VariableStatement &&
      !!(statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword);
    const symbol = exported ? undefined : symbolAt(mod, name);
    result = !!symbol && symbolReferences(mod, symbol).every((handle) => {
      const reference = handle.resolve();
      return !reference || same(reference, name) || keepsInside(mod, reference, deep);
    });
  }
  mod.containedBindings.set(key, result);
  return result;
}

/** Whether a use of a binding keeps its object (`deep`: and what it holds) from other code (see `contained`). */
function keepsInside(mod: ModuleAnalysis, reference: Ast.Node, deep: boolean): boolean {
  const k = mod.kind;
  let node = reference;
  while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
  const parent = node.parent;
  if (!parent) return false;
  // Assigned another value: the binding changes, not the object.
  if (isAssignment(mod, parent) && same(parent.left, node)) return true;
  if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
    if (!deep) {
      const call = callOf(mod, parent);
      return !call || builtinKeeps(mod, call, parent, false);
    }
    let end: Ast.Node = parent;
    for (;;) {
      let up = end.parent;
      while (up && isWrapper(mod, up)) {
        end = up;
        up = end.parent;
      }
      if (up && (up.kind === k.PropertyAccessExpression || up.kind === k.ElementAccessExpression) && same((up as Ast.PropertyAccessExpression).expression, end)) {
        end = up;
        continue;
      }
      break;
    }
    const outer = end.parent;
    if (outer && isAssignment(mod, outer) && same(outer.left, end)) return true;
    if (outer && (outer.kind === k.DeleteExpression ||
        ((outer.kind === k.PrefixUnaryExpression || outer.kind === k.PostfixUnaryExpression) &&
          ((outer as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (outer as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)))) return true;
    const call = callOf(mod, end);
    if (call) return builtinKeeps(mod, call, end, true);
    return !mayBeObject(mod, typeAt(mod, end)) || onlyTested(mod, end);
  }
  if (parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return !deep;
  if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) return !deep;
  if (parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, node)) return true;
  if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
    const call = parent as Ast.CallExpression;
    const index = (call.arguments ?? []).findIndex((arg) => same(arg, node));
    const target = calleeTarget(mod, call.expression);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (!target || index < 0 || (handle && !isExternalPath(handle.path))) return false;
    const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    if (!owner) return target.text === 'structuredClone';
    if (owner === 'JSON') return target.text === 'stringify';
    if (owner !== 'Object' && owner !== 'Reflect') return false;
    if (index === 0 && (OBJECT_MUTATORS.has(target.text) || REFLECT_MUTATORS.has(target.text))) return resultUnused(mod, call);
    if (owner === 'Object' && target.text === 'assign') return !deep;
    if (owner === 'Object' && (target.text === 'keys' || target.text === 'getOwnPropertyNames')) return true;
    if (owner === 'Object' && (target.text === 'values' || target.text === 'entries')) return !deep;
    return false;
  }
  return onlyTested(mod, node);
}

/** Whether a method call of a built-in on a contained object keeps it (`deep`: and what it holds) inside (see `keepsInside`). */
function builtinKeeps(mod: ModuleAnalysis, call: Ast.CallExpression, access: Ast.Node, deep: boolean): boolean {
  const target = calleeTarget(mod, access);
  const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  // A method of the project may keep `this` anywhere.
  if (!target || !handle || !isExternalPath(handle.path)) return false;
  const unused = resultUnused(mod, call);
  if (!unused && RETURNS_RECEIVER.has(target.text)) return false;
  // What it returns may be something the object holds.
  if (deep && !unused && mayBeObject(mod, typeAt(mod, call))) return false;
  // Callbacks are handed what it holds, and an array method's the array itself (their last parameter).
  const most = target.text.startsWith('reduce') ? 3 : 2;
  return (call.arguments ?? []).every((arg) => {
    const value = skipOuter(mod, arg);
    if (isFunctionLiteral(mod, value)) return !deep && value.parameters.length <= most;
    return !mod.facts.callSignaturesOf(typeAt(mod, value)).length;
  });
}

