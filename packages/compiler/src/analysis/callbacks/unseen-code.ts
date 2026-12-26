/**
 * Data handed to code the compiler does not see, a package's or a declaration's (`unseen`): what is said there, and
 * the recipe that fits the call.
 */
import { basename } from 'node:path';
import type { FnNode, SinkContext } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes, type RecipeId } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { projectionBlocked, withoutNullish } from './expected-types.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { actionsOf, functionFromDeclaration, functionFromExpression, isActionRun, isUseAction, wrapperOf } from '../spreads/actions.ts';
import { functionName } from '../module-syntax.ts';
import { recordValues, unionPropWhy } from '../owners/record-slots.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { pickHint, shortText } from '../provenance.ts';
import { pickedFromWritten } from './parameter-paths.ts';

/** Of a function or component of the project whose parameter is a type of its own (`unseenAt`): what the type names is selected. */
export const TAKES_INSIDE = "does not get a fragment for it: it takes the data inside a type of the project's own";

/** Why the reads at a call cannot be seen, for errors. */
export function unseenAt(mod: ModuleAnalysis, context: SinkContext, prop?: { index: number; name: string | undefined }): string {
  const { node, fn } = context;
  const k = mod.kind;
  const blocked = prop ? projectionBlocked(mod, context, prop.index, prop.name) : undefined;
  if (blocked) return blocked;
  const local = isCallLike(mod, node) ? undefined : localContextWhy(mod, node.tagName);
  if (local) return local;
  const callee = textOf(mod, isCallLike(mod, node) ? node.expression : node.tagName);
  if (!isCallLike(mod, node)) mod.unknownTags.set(node.getStart(mod.sourceFile), callee);
  const hoc = wrapperOf(mod, isCallLike(mod, node) ? node.expression : node.tagName);
  // Called, not rendered (`const flip = produce((d: Todo[]) => ...)`, `flip(todos)`): a function a library made from a
  // function, which is no component and cannot be rendered.
  if (hoc && node.kind === k.CallExpression) {
    const maker = hoc.call.replace(/[<(][^]*$/, '');
    return `"${callee}" is what ${hoc.call} returns, a function "${maker}" made from "${hoc.wrapped}", and the compiler does not follow ` +
      `the data from a call of it into "${hoc.wrapped}". Hand "${maker}" the data and the function in one call where it takes both ` +
      `(immer's produce(data, recipe)), or call a function of this project with the data by its name.`;
  }
  if (hoc) {
    return `"${callee}" is what the higher-order component ${hoc.call} returns, and the compiler cannot see through it to "${hoc.wrapped}" ` +
      `(it does not render "${hoc.wrapped}" with the same props, or its code is out of sight). Render "${hoc.wrapped}" where the data is ` +
      `passed to it, inside what the wrapper adds, or have the wrapper render it with the props it is given (<Inner {...props} />).`;
  }
  // `isSession(value) && value.viewer`: a type guard tells which type the value is, and nothing of what is read after it.
  if (fn?.type?.kind === k.TypePredicate) {
    return `"${callee}" is a type guard, and the compiler does not follow data into one: narrow the value with typeof instead ` +
      `(typeof value === 'object', typeof value !== 'string'), which the compiler follows to what is read after it.`;
  }
  if (fn && functionName(mod, fn)) {
    const parameter = prop && fn.parameters[prop.index] && !fn.parameters[prop.index]!.dotDotDotToken ? fn.parameters[prop.index] : undefined;
    const member = parameter && prop!.name !== undefined ? unionPropWhy(mod, typeAt(mod, parameter), prop!.name) : undefined;
    if (member) return `"${callee}" does not get a fragment for it: ${member}.`;
    // `first(g: Record<string, Todo>)`: the values of a record get no fragment.
    const values = parameter ? recordValues(mod, typeAt(mod, parameter)) : undefined;
    if (values) {
      return `"${callee}" does not get a fragment for it: it takes the data as the values of a record (${mod.checker.typeToString(typeAt(mod, parameter!))}), ` +
        `and the compiler makes a fragment for a parameter that is a schema type or a list of one, not for the values of a record. Take a list ` +
        `(${shortText(mod, parameter!.name)}: readonly ${values.join(' | ')}[]) and pass Object.values(...) here.`;
    }
    return `"${callee}" ${TAKES_INSIDE}, and only a parameter typed ` +
      'by a schema type or by some of its fields (Pick<>, Omit<>), or a prop typed so, gets one';
  }
  if (fn) return `"${callee}" does not get a fragment for it (only named functions do)`;
  const declaration = signatureOf(mod, node).declaration;
  if (!declaration) return `the compiler cannot tell which function "${callee}" is`;
  if (declaration.kind === k.FunctionType && isActionRun(mod, declaration.resolve())) {
    const given = isCallLike(mod, node) ? actionGiven(mod, node.expression) : undefined;
    if (given) return given;
    return `"${callee}" runs a useAction() function, and the compiler cannot follow "${callee}" back to the useAction() call ` +
      '(it follows run destructured where useAction() is called, the tuple indexed or destructured later, a hook returning them, also one of several, and the value of a provider of a context). ' +
      `Destructure run where useAction is called (const [run] = useAction(fn)) and call it, or hand it on, from there; or pass the id instead of the object.`;
  }
  if (isExternalPath(declaration.path) || declaration.kind === k.FunctionDeclaration || declaration.kind === k.MethodDeclaration) {
    return builtPackage(mod, callee, declaration) ?? `"${callee}" is declared without a body the compiler can see`;
  }
  if (declaration.kind === k.FunctionType || declaration.kind === k.CallSignature || declaration.kind === k.MethodSignature) {
    // `ref.current(todo)` of `useRef(onSelect)`: a callback kept from an earlier render.
    const held = isCallLike(mod, node) ? refHolding(mod, node.expression) : undefined;
    if (held) {
      return `"${callee}" holds "${held}" as it was in an earlier render, so the compiler cannot see which function runs. ` +
        `Call "${held}" where it is passed in instead (${held}(...)), which the compiler follows to every function passed for it.`;
    }
    // `cells[column]?.(todo)` of a `const cells: Record<string, (todo: Todo) => string> = { ... }`: the functions are written
    // here, and the object's type hides which they are.
    const picked = isCallLike(mod, node) ? pickedFromWritten(mod, node.expression) : undefined;
    if (picked) {
      return `"${callee}" is picked from "${picked.object}" by a key that ${picked.typed ? `"${picked.object}" is typed to have whatever it is` : 'does not say which of its functions runs'}. ` +
        `${picked.typed ? `Declare "${picked.object}" without its type, with each function's parameter typed instead, and pick` : 'Pick'} ` +
        `${picked.object}[${picked.key} as keyof typeof ${picked.object}]: the compiler then adds what each function it may be reads.`;
    }
    return `"${callee}" is a value of a function type, so the compiler cannot see which function runs`;
  }
  // `new TodoView(todo).title`: a class of the project that keeps what its constructor is given in a field.
  if (node.kind === k.NewExpression && (declaration.kind === k.Constructor || declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression)) {
    return `"${callee}" keeps what its constructor is given, and the compiler does not follow data into the fields of an instance ` +
      `to where they are read. Hand the data to the method that reads it (\`title(todo: Todo) { return todo.text; }\`, ` +
      `\`new ${callee}().title(todo)\`), or to a function`;
  }
  return `the compiler cannot see the code of "${callee}"`;
}

/**
 * A component or function of a package built to `dist/`: its declaration is in a `.d.ts` and its parameters
 * name a schema type, which a library's cannot (lodash's take a `T`), so it is the project's own package,
 * consumed built. Its code is not in the program; what to do instead, for TACTIQL1007.
 */
function builtPackage(mod: ModuleAnalysis, callee: string, declaration: NonNullable<Sync.Signature['declaration']>): string | undefined {
  if (!/\.d\.[cm]?ts$/.test(declaration.path)) return undefined;
  const node = declaration.resolve() as Ast.SignatureDeclaration | undefined;
  const source = node?.getSourceFile();
  const typed = source ? (node!.parameters ?? []).map((parameter) => (parameter.type ? source.text.slice(parameter.type.getStart(source), parameter.type.end) : '')).join(' ') : '';
  const named = [...typed.matchAll(/\b[A-Z][A-Za-z0-9_]*/g)].map(([name]) => name).find((name) => mod.schema.isComposite(name));
  if (!named) return undefined;
  const from = importedFrom(mod, callee.split('.')[0]!);
  // The checker's path is case-folded on a case-insensitive volume; the source file keeps the name.
  return `"${callee}" comes from ${from ? `the package ${from}` : 'a package'} as built code (${basename(source!.fileName)}): its code is not in ` +
    'the program, only its types, so the compiler cannot see what it reads. Consume the package as source: point its package.json ' +
    '"exports" (or a tsconfig "paths" entry) at its src/, which Vite and Next.js then compile with the app ("Monorepos" in the setup guide). ' +
    `Or have it declare what it reads: type the parameter with only those fields, like ${pickHint(mod, named)} with each field it reads ` +
    'in place of <field>, and a Pick for each object it reads further.';
}

/** The module an identifier of this module is imported from, as the import names it. */
export function importedFrom(mod: ModuleAnalysis, name: string): string | undefined {
  const k = mod.kind;
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    const clause = declaration.importClause;
    const bindings = clause?.namedBindings;
    const names = [
      clause?.name?.text,
      ...(bindings?.kind === k.NamedImports ? (bindings as Ast.NamedImports).elements.map((element) => element.name.text) : []),
      ...(bindings?.kind === k.NamespaceImport ? [(bindings as Ast.NamespaceImport).name.text] : []),
    ];
    if (names.includes(name) && declaration.moduleSpecifier.kind === k.StringLiteral) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
  }
  return undefined;
}

/**
 * Why the function `useAction()` is given cannot be followed, when `callee` is the `run` destructured
 * where it is called: a binding that changes the call (`actions.run.bind(actions, 'urgent')`,
 * `actions.run.bind(other)`), or a value the compiler cannot tell the function of; with a function
 * written out that makes the same call, its parameters those of `run`.
 */
function actionGiven(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const k = mod.kind;
  const name = skipOuter(mod, callee);
  const declaration = name.kind === k.Identifier ? declarationOf(mod, name) : undefined;
  const pattern = declaration?.kind === k.BindingElement ? declaration.parent : undefined;
  if (pattern?.kind !== k.ArrayBindingPattern || (pattern as Ast.ArrayBindingPattern).elements[0] !== declaration) return undefined;
  const variable = pattern.parent;
  const call = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer ? skipOuter(mod, (variable as Ast.VariableDeclaration).initializer!) : undefined;
  if (call?.kind !== k.CallExpression || !isUseAction(mod, call as Ast.CallExpression)) return undefined;
  const argument = (call as Ast.CallExpression).arguments[0];
  if (!argument) return undefined;
  const action = skipOuter(mod, argument);
  const bound = action.kind === k.CallExpression ? calleeMember(mod, (action as Ast.CallExpression).expression) : undefined;
  // What `run` takes, written out: `(todo: Todo)`, of the function a binding is made of (less what it binds) or of the value's type.
  const boundFn = bound?.name === 'bind' ? functionFromExpression(mod, bound.receiver) ?? functionFromDeclaration(mod, declarationOf(mod, calleeMember(mod, bound.receiver)?.nameNode ?? bound.receiver)) : undefined;
  const kept = boundFn?.parameters.slice(Math.max(0, (action as Ast.CallExpression).arguments.length - 1));
  const [signature] = kept ? [] : mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, argument)));
  const names = kept
    ? (kept.every((parameter) => parameter.name.kind === k.Identifier && !parameter.dotDotDotToken) ? kept.map((parameter) => textOf(mod, parameter.name)) : [''])
    : signature?.getParameters().map((parameter) => parameter.name) ?? [''];
  const takes = names.every((parameter) => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(parameter))
    ? names.map((parameter, index) => `${parameter}: ${mod.checker.typeToString(kept ? typeAt(mod, kept[index]!) : mod.facts.parameterType(signature!, index))}`).join(', ')
    : undefined;
  if (bound?.name === 'bind') {
    const [self, ...rest] = (action as Ast.CallExpression).arguments;
    const method = calleeMember(mod, bound.receiver);
    // The call the binding makes: the method on the object it is bound to (when that object has the same
    // method), or the function, with the bound arguments first.
    const sameMethod = method && self && method.name !== undefined && textOf(mod, skipOuter(mod, self)) !== textOf(mod, method.receiver) &&
      same(mod.facts.propertySymbol(typeAt(mod, self), method.name)?.valueDeclaration?.resolve(), declarationOf(mod, method.nameNode));
    const target = !method ? textOf(mod, bound.receiver)
      : !self || textOf(mod, skipOuter(mod, self)) === textOf(mod, method.receiver) ? textOf(mod, bound.receiver)
      : sameMethod ? `${textOf(mod, self)}.${method.name}`
      : undefined;
    const changes = rest.length ? `binds arguments too (${rest.map((arg) => textOf(mod, arg)).join(', ')}), so what a call of "${textOf(mod, callee)}" passes lands on later parameters`
      : `runs "${textOf(mod, bound.receiver)}" with \`this\` being "${textOf(mod, self!)}", another object than the one it is taken from`;
    const rewrite = target && takes !== undefined
      ? `useAction((${takes}) => ${target}(${[...rest.map((arg) => textOf(mod, arg)), ...names].join(', ')}))`
      : `useAction((${takes ?? '...'}) => ...), the call written out.`;
    return `"${textOf(mod, callee)}" runs what useAction() is given, ${textOf(mod, argument)}, and the compiler does not follow that binding: it ${changes}. ` +
      `It follows a function, a function written out, and a method bound to the object it is taken from (${method ? `${textOf(mod, method.receiver)}.${method.name}.bind(${textOf(mod, method.receiver)})` : `${textOf(mod, bound.receiver)}.bind(null)`}). ` +
      `Give useAction() a function written out that makes the call: ${rewrite}${rewrite.endsWith('.') ? '' : '.'}`;
  }
  if (isFunctionLiteral(mod, action) || actionsOf(mod, call, [0])?.length) return undefined;
  return `"${textOf(mod, callee)}" runs what useAction() is given, ${textOf(mod, argument)}, and the compiler cannot tell which function that is ` +
    `(it follows a function, a function written out, and a method bound to the object it is taken from). ` +
    `Give useAction() a function written out that calls the one it runs: useAction((${takes ?? '...'}) => ...).`;
}

/** `onSelect` of `ref.current` where `const ref = useRef(onSelect)`. */
function refHolding(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const k = mod.kind;
  const access = skipOuter(mod, callee);
  if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== 'current') return undefined;
  const receiver = skipOuter(mod, (access as Ast.PropertyAccessExpression).expression);
  const declaration = receiver.kind === k.Identifier ? declarationOf(mod, receiver as Ast.Identifier) : undefined;
  const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  const call = initializer && skipOuter(mod, initializer);
  if (call?.kind !== k.CallExpression || !/(^|\.)useRef$/.test(textOf(mod, (call as Ast.CallExpression).expression))) return undefined;
  const [held] = (call as Ast.CallExpression).arguments;
  return held && skipOuter(mod, held).kind === k.Identifier ? textOf(mod, held) : undefined;
}

/** The recipe of TACTIQL1007 for a reason `unseenAt` gives. */
/**
 * `<Ctx.Provider value={row}>` of a context made with createContext() inside a function (Preact types its Provider as a
 * component): no component to rewrite or type, the context to make at the top level of a module.
 */
function localContextWhy(mod: ModuleAnalysis, tag: Ast.Node): string | undefined {
  const k = mod.kind;
  if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Provider') return undefined;
  const object = skipOuter(mod, (tag as Ast.PropertyAccessExpression).expression);
  const declaration = object.kind === k.Identifier ? declarationOf(mod, object) : undefined;
  const made = declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer
    ? skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!) : undefined;
  if (made?.kind !== k.CallExpression || !/(^|\.)createContext$/.test(textOf(mod, skipOuter(mod, (made as Ast.CallExpression).expression)))) return undefined;
  let fn: Ast.Node | undefined = declaration!.parent;
  while (fn && fn.kind !== k.SourceFile && !isFnNode(mod, fn)) fn = fn.parent;
  if (!fn || fn.kind === k.SourceFile) return undefined;
  const maker = functionName(mod, fn as FnNode);
  const typed = (made as Ast.CallExpression).typeArguments?.[0];
  const named = (maker ?? '').replace(/^(make|create|use)/, '').replace(/(Provider|Context|Ctx)$/, '') || 'Data';
  const context = `${named.charAt(0).toUpperCase()}${named.slice(1)}Context`;
  return `"${textOf(mod, tag)}" provides a context made with createContext() inside ${maker ? `"${maker}"` : 'a function'} ` +
    `(\`${shortText(mod, made)}\`), and the compiler follows the data a context is given only where createContext() is called at the top ` +
    `level of a module and read with useContext() of it. Make the context there, \`const ${context} = createContext${typed ? `<${textOf(mod, typed)}>` : ''}(null)\`, ` +
    `provide it with <${context}.Provider value={...}>, and read it with useContext(${context}).`;
}

export function unseenRecipe(mod: ModuleAnalysis, reason: string): RecipeId<'TACTIQL1007'> {
  if (/provides a context made with createContext\(\) inside/.test(reason)) return 'context-at-module-level';
  if (/as it was in an earlier render/.test(reason)) return 'call-where-passed';
  if (/higher-order component/.test(reason)) return 'render-wrapped';
  if (/made from "[^"]*", and the compiler does not follow the data from a call of it/.test(reason)) return 'data-in-one-call';
  if (/is a type guard/.test(reason)) return 'narrow-with-typeof';
  if (/runs what useAction\(\) is given/.test(reason)) return 'write-out-action';
  if (/runs a useAction\(\) function/.test(reason)) return 'destructure-run';
  if (/as built code/.test(reason)) return 'consume-as-source';
  if (/where the compiler follows each read\.$/.test(reason)) return 'read-in-component';
  if (/in a member of the union|in one member of the union and /.test(reason)) return 'type-each-member';
  if (/not for the values of a record/.test(reason)) return 'take-a-list';
  if (/is picked from "[^"]*" by a key that /.test(reason)) return 'pick-by-own-key';
  return 'type-with-fields';
}

/**
 * The type of a callee that says nothing of the function that runs: `Function` (also `unknown` narrowed to it by
 * `typeof value === 'function'`), or every call signature `(...args: any[]) => any`. Undefined for any other: one
 * typed any is TACTIQL1160's (see `anyCallee`).
 */
export function blindCallee(mod: ModuleAnalysis, callee: Ast.Node): string | undefined {
  const k = mod.kind;
  const type = withoutNullish(mod, typeAt(mod, callee));
  if (type.flags & (mod.host.backend.sync.TypeFlags.Any | mod.host.backend.sync.TypeFlags.Unknown)) return undefined;
  const signatures = mod.facts.callSignaturesOf(type);
  if (!signatures.length) return type.getSymbol()?.name === 'Function' ? 'Function' : undefined;
  const blind = signatures.every((signature) => {
    const declaration = signature.declaration?.resolve() as Ast.SignatureDeclaration | undefined;
    const [only, ...others] = declaration?.parameters ?? [];
    const anyList = only?.type && ((only.type.kind === k.ArrayType && (only.type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) ||
      (only.type.kind === k.TypeReference && textOf(mod, (only.type as Ast.TypeReferenceNode).typeName) === 'Array' &&
        (only.type as Ast.TypeReferenceNode).typeArguments?.length === 1 && (only.type as Ast.TypeReferenceNode).typeArguments![0]!.kind === k.AnyKeyword));
    return !!declaration && !others.length && !!only?.dotDotDotToken && !!anyList && declaration.type?.kind === k.AnyKeyword;
  });
  return blind ? '(...args: any[]) => any' : undefined;
}

/**
 * TACTIQL1007 for schema data handed to a callee whose type says nothing of the function that runs (see `blindCallee`):
 * what it reads cannot be added to the query, whatever else the program reads of the data. Whether it was reported.
 */
export function reportBlind(mod: ModuleAnalysis, callee: Ast.Node, expression: Ast.Node, carried: readonly string[]): boolean {
  const type = blindCallee(mod, callee);
  if (!type) return false;
  const name = shortText(mod, callee);
  reportAt(mod, 'error', codes.slotNotTraceable, expression,
    `Cannot see what reads the ${carried.join(' | ')} data passed as "${textOf(mod, expression)}": "${name}" is typed ${type}, which says nothing of ` +
    'the function that runs or what it reads, so the fields it reads cannot be added to the query (what the program reads elsewhere of the data ' +
    `is all that is fetched). Give "${name}" the type of the function it holds, with the fields it reads: ` +
    `\`(${(carried[0] ?? 'data').replace(/^./, (c) => c.toLowerCase())}: ${pickHint(mod, carried[0])}) => string\`, with each field it reads in place of <field>.`,
    { recipe: 'type-the-callee' });
  return true;
}

