/**
 * What every operation can compute for itself (a module-level const or signal, a context's value,
 * an import).
 */
import type { AmbientFail, AmbientRead } from './analysis-types.ts';
import { joinParts } from './analyze-functions.ts';
import type { Ast } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { ambientBindingKey, type AmbientBinding, type AmbientLive } from '../ir.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { liveBehind } from './queries-as-signals.ts';
import { skipOuter, textOf } from './syntax-helpers.ts';
import { calleeTarget, signalRead } from './returns/settled-bindings.ts';
import { dataContext } from './contexts/context-shapes.ts';
import { declarationOf, symbolAt, typeAt } from './checker-access.ts';
import { isConstName } from './bindings/assignments.ts';
import { isModuleLevel } from './operations/definition-operations.ts';
import { nameOfProperty } from './module-syntax.ts';
import { outOfSight } from './writes/opaque-calls.ts';

// ---------------------------------------------------------------------------
// Ambient values: what every operation can compute for itself
// ---------------------------------------------------------------------------

/**
 * A value in a fragment (or a read merged into a hook's or definition's query) that
 * every operation including it can compute where its query starts, the same as at the
 * read: a module-level `const`, a read of a module-level signal (`currency.value`,
 * `currency.peek()`), a context read (`useContext(Ctx)`, `use(Ctx)`, with `Ctx` a
 * module-level `const`), member reads of those, `const` locals holding them, and
 * operators over them and literals, without other calls. Undefined when it is anything
 * else; `fail` when it reads a context the compiler cannot name (TACTIQL1136).
 */
export function ambientOf(mod: ModuleAnalysis, expression: Ast.Node): AmbientRead | undefined {
  const key = keyOf(expression);
  if (mod.ambientReads.has(key)) return mod.ambientReads.get(key);
  const bindings: AmbientBinding[] = [];
  const contexts: string[] = [];
  const contextKeys: string[] = [];
  const lives: AmbientLive[] = [];
  let fail: AmbientFail | undefined;
  const bind = (binding: AmbientBinding, declaration?: Ast.VariableDeclaration): number => {
    const live = declaration && liveBehind(mod, declaration);
    if (live && !lives.some((other) => other.name === live.name && other.at === live.fn.pos)) {
      lives.push({ name: live.name, file: live.fn.getSourceFile().fileName, at: live.fn.pos });
    }
    const id = ambientBindingKey(binding);
    const index = bindings.findIndex((other) => ambientBindingKey(other) === id);
    if (index >= 0) return index;
    bindings.push(binding);
    return bindings.length - 1;
  };
  const build = (node: Ast.Node, depth: number): (string | number)[] | undefined => (fail || depth > 32 ? undefined : ambientParts(mod, node, depth, bind, (context) => {
    if (!contextKeys.includes(context.key)) {
      contextKeys.push(context.key);
      contexts.push(context.name);
    }
  }, (problem) => void (fail ??= problem), build));
  const parts = build(expression, 0);
  let result: AmbientRead | undefined;
  if (fail) result = { fail };
  // Literals alone are constants, folded before this is asked.
  else if (parts && bindings.length) result = { template: joinParts(parts), bindings, contexts, contextKeys, lives };
  mod.ambientReads.set(key, result);
  return result;
}

/** The template of one node of an ambient value (see `ambientOf`). */
function ambientParts(mod: ModuleAnalysis, 
  node: Ast.Node,
  depth: number,
  bind: (binding: AmbientBinding, declaration?: Ast.VariableDeclaration) => number,
  context: (context: { key: string; name: string }) => void,
  fail: (problem: AmbientFail) => void,
  build: (node: Ast.Node, depth: number) => (string | number)[] | undefined,
): (string | number)[] | undefined {
  const k = mod.kind;
  const sub = (child: Ast.Node) => build(child, depth + 1);
  const source = (from: Ast.Node) => from.getSourceFile().text.slice(from.getStart(from.getSourceFile()), from.end);
  switch (node.kind) {
    case k.ParenthesizedExpression:
    case k.NonNullExpression:
    case k.AsExpression:
    case k.SatisfiesExpression:
    case k.TypeAssertionExpression: {
      const inner = sub((node as Ast.ParenthesizedExpression).expression);
      return inner && ['(', ...inner, ')'];
    }
    case k.NumericLiteral:
    case k.BigIntLiteral:
    case k.StringLiteral:
    case k.NoSubstitutionTemplateLiteral:
    case k.TrueKeyword:
    case k.FalseKeyword:
    case k.NullKeyword:
      return [source(node)];
    case k.Identifier:
      return ambientName(mod, node as Ast.Identifier, depth, bind, build);
    case k.PropertyAccessExpression: {
      const access = node as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      const member = ambientModuleMember(mod, access, bind);
      if (member) return member;
      const base = sub(access.expression);
      return base && [...base, access.questionDotToken ? '?.' : '.', (access.name as Ast.Identifier).text];
    }
    case k.ElementAccessExpression: {
      const access = node as Ast.ElementAccessExpression;
      const argument = skipOuter(mod, access.argumentExpression);
      // A literal key, or one every query computes too (`CFG[KEY]`, `prices[currency.value]`).
      const key = argument.kind === k.StringLiteral || argument.kind === k.NumericLiteral || argument.kind === k.NoSubstitutionTemplateLiteral
        ? [source(argument)]
        : sub(argument);
      const base = key && sub(access.expression);
      return base && key && [...base, access.questionDotToken ? '?.[' : '[', ...key, ']'];
    }
    case k.CallExpression: {
      const call = node as Ast.CallExpression;
      if (signalRead(mod, call)) {
        // Read as `.value` where the query starts: the component starting it subscribes, so a change starts
        // it again with the value this read then peeks (the argument check compares the two).
        const callee = skipOuter(mod, call.expression) as Ast.PropertyAccessExpression;
        const base = sub(callee.expression);
        return base && [...base, '.value'];
      }
      const hook = contextHook(mod, call);
      if (!hook) return undefined;
      const argument = call.arguments[0]!;
      // A context holding schema data has its providers' value at the read, not the one where a query starts.
      if (dataContext(mod, argument)) return undefined;
      const target = contextBinding(mod, argument);
      if (!target) {
        fail({
          node: argument,
          message:
            `"${textOf(mod, argument)}" is not a module-level const made with createContext(), so the query cannot read the same context where ` +
            `it starts. Declare it once at the top of a module, export const ${/^[A-Za-z_$][\w$]*$/.test(textOf(mod, argument)) ? textOf(mod, argument) : 'MyContext'} = createContext(...), ` +
            `and read it with ${hook.name}() of that const. Provide it, if at all, above the component that starts the query, where the query reads ` +
            'it: a provider in that component, around this one, gives this read another value (or pass the value as a prop).',
        });
        return undefined;
      }
      context({ key: ambientBindingKey(target), name: target.local });
      return [bind(hook.binding), '(', bind(target), ')'];
    }
    case k.PrefixUnaryExpression: {
      const unary = node as Ast.PrefixUnaryExpression;
      if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) return undefined;
      const operand = sub(unary.operand);
      const operator = unary.operator === k.ExclamationToken ? '!' : unary.operator === k.MinusToken ? '-' : unary.operator === k.PlusToken ? '+' : unary.operator === k.TildeToken ? '~' : undefined;
      // (`- -size` stays two operators: `--size` would write it.)
      return operand && operator !== undefined ? [operator, ...(operand[0] === operator ? [' '] : []), ...operand] : undefined;
    }
    case k.TypeOfExpression: {
      const operand = sub((node as Ast.TypeOfExpression).expression);
      return operand && ['typeof ', ...operand];
    }
    case k.BinaryExpression: {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      // Assignments and commas have effects; `in` and `instanceof` can throw.
      if ((operator >= k.FirstAssignment && operator <= k.LastAssignment) || operator === k.CommaToken ||
          operator === k.InKeyword || operator === k.InstanceOfKeyword) return undefined;
      const left = sub(binary.left);
      const right = left && sub(binary.right);
      return left && right && [...left, ` ${source(binary.operatorToken)} `, ...right];
    }
    case k.ConditionalExpression: {
      const conditional = node as Ast.ConditionalExpression;
      const condition = sub(conditional.condition);
      const whenTrue = condition && sub(conditional.whenTrue);
      const whenFalse = whenTrue && sub(conditional.whenFalse);
      return condition && whenTrue && whenFalse && [...condition, ' ? ', ...whenTrue, ' : ', ...whenFalse];
    }
    case k.TemplateExpression: {
      const template = node as Ast.TemplateExpression;
      const file = node.getSourceFile();
      const out: (string | number)[] = [];
      let at = template.getStart(file);
      for (const span of template.templateSpans) {
        out.push(file.text.slice(at, span.expression.getStart(file)));
        const part = sub(span.expression);
        if (!part) return undefined;
        out.push(...part);
        at = span.expression.end;
      }
      out.push(file.text.slice(at, template.end));
      return out;
    }
  }
  return undefined;
}

/**
 * A member of a module every query can read as the reader does: a module-level `const`
 * read through a namespace import (`settings.AVATAR`), a static property of a module-level
 * class (`Config.size`, not an accessor, which runs code), or a member of an object a
 * module exports as its default (`defaults.size` of `export default { size: 99 }`).
 */
export function ambientModuleMember(mod: ModuleAnalysis, 
  access: Ast.PropertyAccessExpression,
  bind: (binding: AmbientBinding, declaration?: Ast.VariableDeclaration) => number,
): (string | number)[] | undefined {
  const k = mod.kind;
  const base = skipOuter(mod, access.expression);
  if (base.kind !== k.Identifier || access.questionDotToken) return undefined;
  const owner = declarationOf(mod, base);
  if (!owner) return undefined;
  const name = (access.name as Ast.Identifier).text;
  if (owner.kind === k.SourceFile) {
    const member = declarationOf(mod, access.name);
    if (member?.kind !== k.VariableDeclaration) return undefined;
    const variable = member as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name)) return undefined;
    if (!isModuleLevel(mod, variable) && !isExternalPath(variable.getSourceFile().fileName)) return undefined;
    const binding = moduleBinding(mod, access, variable);
    return binding ? [bind(binding, variable)] : undefined;
  }
  if (isExternalPath(owner.getSourceFile().fileName) || owner.parent?.kind !== k.SourceFile) return undefined;
  if (owner.kind === k.ClassDeclaration) {
    const declared = owner as Ast.ClassDeclaration;
    const member = declarationOf(mod, access.name);
    if (!declared.name || member?.kind !== k.PropertyDeclaration || !same(member.parent, declared)) return undefined;
    const modifiers = (member as Ast.PropertyDeclaration).modifiers ?? [];
    if (!modifiers.some((modifier) => modifier.kind === k.StaticKeyword) || modifiers.some((modifier) => modifier.kind === k.DeclareKeyword)) return undefined;
    const local = declared.name.text;
    const exported = exportedAs(mod, declared);
    return [bind({ file: owner.getSourceFile().fileName, export: exported, local, declares: 'class', ...(exported === undefined ? { exportAt: exportAt(mod, declared) } : {}) }), '.', name];
  }
  if (owner.kind === k.ExportAssignment) {
    const exported = owner as Ast.ExportAssignment;
    if (exported.isExportEquals || skipOuter(mod, exported.expression).kind !== k.ObjectLiteralExpression) return undefined;
    // Named "default", which no declaration can be: the module declaring it imports itself to read it.
    return [bind({ file: owner.getSourceFile().fileName, export: 'default', local: 'default' }), '.', name];
  }
  return undefined;
}

/** A name in an ambient value: a module-level binding, or a `const` local holding an ambient value (inlined). */
function ambientName(mod: ModuleAnalysis, 
  name: Ast.Identifier,
  depth: number,
  bind: (binding: AmbientBinding, declaration?: Ast.VariableDeclaration) => number,
  build: (node: Ast.Node, depth: number) => (string | number)[] | undefined,
): (string | number)[] | undefined {
  const k = mod.kind;
  const declaration = declarationOf(mod, name);
  if (!declaration) return name.text === 'undefined' ? ['undefined'] : undefined;
  if (declaration.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name)) return undefined;
    if (isModuleLevel(mod, variable) || isExternalPath(declaration.getSourceFile().fileName)) {
      const binding = moduleBinding(mod, name, variable);
      return binding ? [bind(binding, variable)] : undefined;
    }
    // A local `const` holding an ambient value is that value, wherever it is computed.
    const inner = variable.initializer && build(variable.initializer, depth + 1);
    return inner && ['(', ...inner, ')'];
  }
  if (declaration.kind === k.BindingElement) {
    // `const { currency } = useContext(ShopContext)`: the property of the value.
    const path: string[] = [];
    let element: Ast.Node = declaration;
    while (element.kind === k.BindingElement) {
      const binding = element as Ast.BindingElement;
      const pattern = binding.parent;
      if (pattern.kind !== k.ObjectBindingPattern || binding.dotDotDotToken || binding.initializer) return undefined;
      const property = nameOfProperty(mod, binding.propertyName ?? binding.name);
      if (property === undefined) return undefined;
      path.unshift(property);
      element = pattern.parent;
    }
    if (element.kind !== k.VariableDeclaration || !isConstName(mod, (declaration as Ast.BindingElement).name!)) return undefined;
    const initializer = (element as Ast.VariableDeclaration).initializer;
    const inner = initializer && build(initializer, depth + 1);
    return inner && ['(', ...inner, ')', ...path.map((property) => (/^[A-Za-z_$][\w$]*$/.test(property) ? `.${property}` : `[${JSON.stringify(property)}]`))];
  }
  return undefined;
}

/**
 * A module-level `const` as another module imports it: by the module of the project
 * declaring it and the name it exports it under, or by the library module the reader
 * imports it from.
 */
export function moduleBinding(mod: ModuleAnalysis, name: Ast.Node, variable: Ast.VariableDeclaration): AmbientBinding | undefined {
  const file = variable.getSourceFile().fileName;
  const local = (variable.name as Ast.Identifier).text;
  if (!isExternalPath(file)) {
    const exported = exportedAs(mod, variable);
    return { file, export: exported, local, ...(exported === undefined ? { exportAt: exportAt(mod, variable) } : {}) };
  }
  const imported = importOf(mod, name);
  return imported && { module: imported.module, export: imported.name, local };
}

/**
 * Where `export ` makes a top-level `const` exported under its own name: the start of its
 * statement, when it declares that one name alone (`const a = 1, b = 2` would export b
 * too) and nothing else in the module is exported under that name.
 */
function exportAt(mod: ModuleAnalysis, variable: Ast.VariableDeclaration | Ast.ClassDeclaration): number | undefined {
  const k = mod.kind;
  const file = variable.getSourceFile();
  let statement: Ast.Node | undefined;
  if (variable.kind === k.ClassDeclaration) {
    // `class Sizes { ... }` of the module's top level, with no modifiers (`export`, `declare`, `abstract`).
    if (variable.parent?.kind !== k.SourceFile || (variable as Ast.ClassDeclaration).modifiers?.length || !(variable as Ast.ClassDeclaration).name) return undefined;
    statement = variable;
  } else {
    const list = variable.parent as Ast.VariableDeclarationList;
    statement = list?.parent as Ast.VariableStatement | undefined;
    if (!statement || statement.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile || list.declarations.length !== 1 || (statement as Ast.VariableStatement).modifiers?.length) return undefined;
  }
  const local = (variable.name as Ast.Identifier).text;
  for (const other of file.statements) {
    if (other.kind !== k.ExportDeclaration) continue;
    const clause = (other as Ast.ExportDeclaration).exportClause;
    if (!clause || clause.kind !== k.NamedExports) return undefined; // export * as ns: leave it to the author
    if ((clause as Ast.NamedExports).elements.some((element) => nameOfProperty(mod, element.name) === local)) return undefined;
  }
  return statement.getStart(file);
}

/** The name a module exports a top-level `const` or class under (`export const`, `export { x as y }`, `export default x`). */
export function exportedAs(mod: ModuleAnalysis, variable: Ast.VariableDeclaration | Ast.ClassDeclaration): string | undefined {
  const k = mod.kind;
  const local = (variable.name as Ast.Identifier).text;
  if (variable.kind === k.ClassDeclaration) {
    const modifiers = (variable as Ast.ClassDeclaration).modifiers ?? [];
    if (modifiers.some((modifier) => modifier.kind === k.ExportKeyword)) return modifiers.some((modifier) => modifier.kind === k.DefaultKeyword) ? 'default' : local;
  }
  const statement = variable.kind === k.VariableDeclaration ? variable.parent?.parent : undefined;
  if (statement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return local;
  for (const other of variable.getSourceFile().statements) {
    if (other.kind === k.ExportAssignment) {
      const expression = (other as Ast.ExportAssignment).expression;
      if (expression.kind === k.Identifier && (expression as Ast.Identifier).text === local && !(other as Ast.ExportAssignment).isExportEquals) return 'default';
      continue;
    }
    if (other.kind !== k.ExportDeclaration) continue;
    const declaration = other as Ast.ExportDeclaration;
    if (declaration.moduleSpecifier || declaration.isTypeOnly || declaration.exportClause?.kind !== k.NamedExports) continue;
    for (const element of (declaration.exportClause as Ast.NamedExports).elements) {
      if (element.isTypeOnly) continue;
      const from = (element.propertyName ?? element.name) as Ast.Node;
      if (from.kind === k.Identifier && (from as Ast.Identifier).text === local) return nameOfProperty(mod, element.name);
    }
  }
  return undefined;
}

/** The library module and exported name an imported name comes from, as this module imports it. */
function importOf(mod: ModuleAnalysis, name: Ast.Node): { module: string; name: string } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, name);
  if (node.kind === k.PropertyAccessExpression) {
    // `React.useContext`: a namespace or default import of the library.
    const access = node as Ast.PropertyAccessExpression;
    const base = importOf(mod, access.expression);
    return base && base.name === '*' ? { module: base.module, name: access.name.text } : undefined;
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = symbolAt(mod, node)?.declarations[0]?.resolve();
  if (!declaration) return undefined;
  let statement: Ast.Node | undefined = declaration;
  while (statement && statement.kind !== k.ImportDeclaration) statement = statement.parent;
  if (!statement) return undefined;
  const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
  if (specifier.kind !== k.StringLiteral) return undefined;
  const module = (specifier as Ast.StringLiteral).text;
  if (declaration.kind === k.ImportSpecifier) {
    const element = declaration as Ast.ImportSpecifier;
    const imported = nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.Node);
    return imported === undefined ? undefined : { module, name: imported };
  }
  // `import * as React` and `import React`: members are read off the namespace.
  if (declaration.kind === k.NamespaceImport || declaration.kind === k.ImportClause) return { module, name: '*' };
  return undefined;
}

/**
 * `useContext(x)` or `use(x)` of React or Preact (a library function, not one of the
 * project): the hook, as the module starting the query calls it.
 */
export function contextHook(mod: ModuleAnalysis, call: Ast.CallExpression): { name: string; binding: AmbientBinding } | undefined {
  if (call.arguments.length !== 1 || call.questionDotToken || call.arguments[0]!.kind === mod.kind.SpreadElement) return undefined;
  const target = calleeTarget(mod, call.expression, 'literal');
  const name = target?.symbol?.name ?? target?.text;
  if (name !== 'useContext' && name !== 'use') return undefined;
  const declarations = target?.symbol?.declarations ?? [];
  if (!outOfSight(mod, declarations)) return undefined;
  // `use(promise)` reads no context (see `promiseUse`).
  if (name === 'use' && isThenable(mod, call.arguments[0]!)) return undefined;
  const callee = skipOuter(mod, call.expression);
  const imported = importOf(mod, callee);
  if (imported) return { name, binding: { module: imported.module, export: imported.name, local: name } };
  // A global declaration (`declare function useContext`): called by its name.
  const handles = symbolAt(mod, callee)?.declarations ?? [];
  return callee.kind === mod.kind.Identifier && (!handles.length || outOfSight(mod, handles))
    ? { name, binding: { export: undefined, local: (callee as Ast.Identifier).text } }
    : undefined;
}

/**
 * `use(promise)` of React (a library function): the promise it waits for. A server
 * component may start `api.fetch(definition, arg)` without awaiting it and hand the
 * promise to a client component, which reads it with `use()` under Suspense.
 */
export function promiseUse(mod: ModuleAnalysis, call: Ast.CallExpression): Ast.Node | undefined {
  if (call.arguments.length !== 1 || call.arguments[0]!.kind === mod.kind.SpreadElement) return undefined;
  const target = calleeTarget(mod, call.expression, 'literal');
  if ((target?.symbol?.name ?? target?.text) !== 'use') return undefined;
  const declarations = target?.symbol?.declarations ?? [];
  if (!outOfSight(mod, declarations)) return undefined;
  return isThenable(mod, call.arguments[0]!) ? call.arguments[0] : undefined;
}

/** Whether an expression's type is a promise (something `await` unwraps). */
function isThenable(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const type = typeAt(mod, node);
  const awaited = mod.checker.getAwaitedType(type);
  return !!awaited && awaited.id !== type.id;
}

/** The context a hook reads, when it is a module-level `const` made with `createContext()`. */
export function contextBinding(mod: ModuleAnalysis, argument: Ast.Node): AmbientBinding | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, argument);
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name)) return undefined;
  if (isExternalPath(variable.getSourceFile().fileName)) return moduleBinding(mod, node as Ast.Identifier, variable);
  if (!isModuleLevel(mod, variable) || !isContextCreation(mod, variable.initializer)) return undefined;
  return moduleBinding(mod, node as Ast.Identifier, variable);
}

/** `createContext(...)` of React or Preact (`React.createContext`, `createContext<T>()`). */
export function isContextCreation(mod: ModuleAnalysis, initializer: Ast.Node | undefined): boolean {
  const node = initializer && skipOuter(mod, initializer);
  if (!node || node.kind !== mod.kind.CallExpression) return false;
  const target = calleeTarget(mod, (node as Ast.CallExpression).expression, 'literal');
  const declarations = target?.symbol?.declarations ?? [];
  return (target?.symbol?.name ?? target?.text) === 'createContext' && outOfSight(mod, declarations);
}

