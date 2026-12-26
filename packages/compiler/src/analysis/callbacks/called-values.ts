/**
 * Calls through a value: every function it may be gets the arguments' data (`spreadEach`, `spreadCallees`), a tagged
 * template and a memo comparator are such calls, and a value that cannot be followed is reported (`reportUnresolved`).
 */
import { hidesInMembers } from '../packages/unnamed-members.ts';
import { basename } from 'node:path';
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, ParamPath, SinkContext, Value } from '../analysis-types.ts';
import { CALLS_DEEP, EMPTY, PROTOTYPE, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { fixedDataParameters, spreadFunctions } from './parameter-paths.ts';
import { declarationOf, prefetchTypes, primitiveOnly, signatureOf, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { followedFunctions, functionsCalled, mayBeProjectFunction, typeOnlyCallee } from './function-values.ts';
import { actionsOf, calleeFunction, isActionRun, isExternalCall, transparentlyWrapped, wrapperOf } from '../spreads/actions.ts';
import { dispatchesByType, hiddenByAny, memberImplementations, memberWrite, writtenOnto } from './member-writes.ts';
import { isConstName } from '../bindings/assignments.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { outOfSight } from '../writes/opaque-calls.ts';
import { constraintOf, expectedAt, withoutNullish } from './expected-types.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema } from './passed-through.ts';
import { argumentsAt, functionsRun, passedIn, reportTooManyHops } from './bound-callbacks.ts';
import { calleeBodies } from '../fragment-arguments.ts';
import { unreadLoader, unreadLoaderWhy } from './loaded-components.ts';
import { codeLine, foreignText } from '../places/storage.ts';
import { shortText } from '../provenance.ts';
import { dataReach } from '../positions/data-reach.ts';
import { whyAny } from '../positions/untyped-calls.ts';
import { contextFactoryWhy, untraceable } from '../resolution/untraced-reasons.ts';
import { primitiveType } from '../module/captures.ts';
import { mergeLost, resolve, union } from '../resolution/traced-values.ts';
import { isGlobalObject, isIterable, jsxChildren } from '../spreads/held-values.ts';
import { isModuleLevel } from '../operations/definition-operations.ts';
import { libraryHook } from '../hoisting/quiet-code.ts';
import { memoized } from '../contexts/context-readers.ts';
import { isListValue, memberOf } from '../resolution/member-types.ts';
import { slotTarget } from '../owners/owner-guards.ts';
import { laterAround } from '../spreads/later-parts.ts';
import { addSpread } from '../spreads/returned-items.ts';
import { callInputs } from '../spreads/call-spreads.ts';
import { anyParameter, checkErasedArgument } from '../positions/erased-types.ts';
import { projectionHoldsWhole, sink, sinkValue, untracedProjection } from '../packages/sinks.ts';
import { unseenAt } from './unseen-code.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { isLoose } from '../packages/selected-types.ts';
import { madeHere } from '../resolution/written-objects.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { changedAt } from '../spreads/picked-values.ts';

/**
 * A call with schema data of fixed types whose callee is no parameter, nor a function
 * the call names alone: `cellByKey[key](todo)`, `columns[i]!.cell(todo)`, `(compact ?
 * short : long)(todo)`, `cell(todo)` with `cell` bound by a pattern or a loop over a
 * list or object written out. What each function it may be reads is added
 * (`spreadFunctions`); one the compiler cannot find is an error, rather than the one
 * the checker names (the first of a list of function literals). Undefined for a call
 * the caller handles as a call of one function.
 */
export function spreadCallees(mod: ModuleAnalysis, node: CallLike): { fixed: readonly number[]; tagged?: true } | undefined {
  if (node.kind === mod.kind.JsxSelfClosingElement || node.kind === mod.kind.JsxOpeningElement) {
    return spreadTagged(mod, node as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement);
  }
  if (node.kind !== mod.kind.CallExpression) return undefined;
  const call = node as Ast.CallExpression;
  // `cell.call(undefined, todo)`, `cell.apply(undefined, [todo])`: a call the compiler does not follow as one of `cell`.
  const member = calleeMember(mod, call.expression);
  if ((member?.name === 'call' || member?.name === 'apply') && fixedDataParameters(mod, typeAt(mod, member.receiver)).length) {
    const declaration = symbolAt(mod, member.nameNode)?.declarations[0];
    if (declaration && isExternalPath(declaration.path)) {
      const fn = textOf(mod, member.receiver);
      // (`spreadInvoked` follows a function of the project run so, with a list written out.)
      const unseen = member.name === 'apply' && !!followedFunctions(mod, member.receiver) ? ' with a list whose items it cannot see' : '';
      reportAt(mod, 'error', codes.callbackUnbound, call.expression,
        `"${fn}" is called with schema data through .${member.name}()${unseen}, which the compiler does not follow as a call of "${fn}", so what it reads ` +
        `cannot be added to the query. Call it directly: \`${fn}(${member.name === 'call' ? '...' : '...args'})\`.`, { recipe: 'call-directly' });
      return { fixed: call.arguments.map((_, index) => index) };
    }
  }
  const fixed = fixedDataParameters(mod, typeAt(mod, call.expression));
  if (!fixed.length) return undefined;
  // The `run` of a `useAction()` kept where the action code does not follow it back (`useMemo(() => run)`): its own error (see `unseen`).
  const run = signatureOf(mod, call).declaration;
  if (run?.kind === mod.kind.FunctionType && isActionRun(mod, run.resolve()) && !actionsOf(mod, skipOuter(mod, call.expression))?.length) return undefined;
  // `base.render(todo)` of a parameter: the method of every class of the project its receiver may be.
  // Otherwise what the receiver is followed to holds, and where that cannot be told
  // (`const r: Renderer = make()`), what every implementation of its type does.
  let found = dispatchesByType(mod, call.expression) ? memberImplementations(mod, call.expression)! : functionsCalled(mod, call.expression);
  // (Not past a write the receiver was followed to: what it puts there need not be an implementation of the type, `{ get: () => f }`.)
  const patched = !!found.unknown && (found.unknown.kind === mod.kind.Constructor ||
    !!memberWrite(mod, skipOuter(mod, found.unknown)) || hiddenByAny(mod, found.unknown));
  if (!patched && (found.unknown || (!found.fns.length && !found.params.length))) {
    // (Where both stop, the place following the receiver stopped at names what to change.)
    // (A value written onto the member, `r.render = external`, is no implementation of the type: it stays unknown.)
    const typed = memberImplementations(mod, call.expression);
    if (typed) found = found.unknown && (typed.unknown || writtenOnto(mod, found.unknown)) ? { ...typed, unknown: found.unknown } : typed;
  }
  const fns = [...found.fns];
  let unknown = found.unknown;
  let far = false;
  for (const param of found.params) {
    const binders = mod.host.bindersOf(param.fn, param.index, param.path);
    fns.push(...binders.fns);
    unknown ??= binders.unknown;
    far ||= binders.overflow;
  }
  if (unknown && !mayBeProjectFunction(mod, call.expression)) unknown = undefined;
  if (far && !unknown) {
    reportTooManyHops(mod, call.expression);
    spreadFunctions(mod, call, fns, fixed);
    return { fixed };
  }
  // The function the checker resolves the call to is the one that runs only where the callee names it (`renderDone(todo)`,
  // an overload, a global a script implements, a method): of any other value (`fns.values().next().value`, an item, what
  // a call returns) it is only the first of the functions the value's type was made from. Following the value found
  // none there, nor anything it cannot see: the value is what the compiler cannot see.
  const typeOnly = !fns.length && !found.params.length ? typeOnlyCallee(mod, call) : undefined;
  if (!unknown && typeOnly) unknown = typeOnly;
  if (!unknown) {
    if (!fns.length && !found.params.length) return undefined;
    if (fns.length === 1 && !found.params.length) {
      const declared = calleeFunction(mod, node);
      if (declared && same(declared, fns[0]!)) return undefined;
    }
    spreadFunctions(mod, call, fns, fixed);
    return { fixed };
  }
  // A function value the checker names none for: see `sink`.
  const declared = !fns.length && !found.params.length ? calleeFunction(mod, node) : undefined;
  if (!fns.length && !found.params.length && !typeOnly &&
      !(declared && (isFunctionLiteral(mod, declared) || declared.parent?.kind === mod.kind.ObjectLiteralExpression)) && !changedHolder(mod, unknown) &&
      !mod.keptLost.has(keyOf(unknown)) && !hiddenByAny(mod, unknown)) return undefined;
  reportUnresolved(mod, call, unknown);
  return { fixed };
}

/**
 * The `const` object or list of the project a callee is read from (`cells` of `cells[key]`)
 * when some module changes what it holds (`cells.done = ...`, `Object.assign`, `import()`),
 * with where it does.
 */
function changedHolder(mod: ModuleAnalysis, unknown: Ast.Node): { writer: Ast.Node; holder: Ast.Node } | undefined {
  const k = mod.kind;
  let holder: Ast.Node | undefined = skipOuter(mod, unknown);
  for (let depth = 0; holder && depth < 8; depth++) {
    const name = holder.kind === k.Identifier ? holder : holder.kind === k.PropertyAccessExpression ? (holder as Ast.PropertyAccessExpression).name : undefined;
    const declared = name && declarationOf(mod, name);
    const writer = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).name.kind === k.Identifier &&
      isConstName(mod, (declared as Ast.VariableDeclaration).name) ? mod.host.listWriter(declared as Ast.VariableDeclaration) : undefined;
    if (writer) return { writer, holder };
    holder = holder.kind === k.PropertyAccessExpression || holder.kind === k.ElementAccessExpression || holder.kind === k.NonNullExpression
      ? skipOuter(mod, (holder as Ast.PropertyAccessExpression).expression) : undefined;
  }
  return undefined;
}

/**
 * A JSX element is a call of what its tag may be (`functionsRun`): `<Widget todo={todo} />`
 * with `const Widget = widgets[kind]`, a conditional, a `let`, a pick: what each component it
 * may render reads is spread on what the element passes it, or the tag the compiler cannot
 * follow is TACTIQL1055. Undefined for a tag that names one component (or an element).
 */
function spreadTagged(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): { fixed: readonly number[]; tagged: true } | undefined {
  const k = mod.kind;
  const tag = skipOuter(mod, node.tagName);
  let provider: Sync.Type | undefined;
  // `<div>`, `<Item>` of a function declaration, `<Ctx.Provider>`, `<Ctx value={...}>`: what the checker names is what renders.
  if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
  // (A context's provider, also through a namespace import: no function of the project to choose from.)
  if (tag.kind === k.PropertyAccessExpression && ['Provider', 'Consumer'].includes((tag as Ast.PropertyAccessExpression).name.text)) return undefined;
  if (tag.kind === k.Identifier) {
    const declaration = declarationOf(mod, tag);
    // A parameter too (`list.map((Read) => <Read todo={todo} />)`): any component its callers pass, not the one its type names.
    if (!declaration || (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter)) return undefined;
    if (declaration.kind === k.BindingElement && declaration.getSourceFile().fileName === mod.file) {
      const binding = declaration as Ast.BindingElement;
      const variable = binding.parent?.parent;
      const source = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
      if (source && binding.name && !binding.initializer && nameOfProperty(mod, binding.propertyName ?? binding.name) === 'Provider' &&
        isConstName(mod, binding.name) && mod.facts.isContext(typeAt(mod, source))) provider = mod.facts.providerValue(typeAt(mod, tag));
    }
    // A `const` declared without a value (`declare const Bar: <T>(props: BarProps<T>) => JSX.Element`, as recharts 3 declares
    // its components): only a declaration can be one, so it is the one component its type names, as a declared function is.
    // (Typed any or unknown it may still be any component.)
    if (declaration.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer &&
      isConstName(mod, (declaration as Ast.VariableDeclaration).name) && mod.facts.callSignaturesOf(typeAt(mod, tag)).length > 0) return undefined;
  } else if (tag.kind !== k.PropertyAccessExpression) return undefined;
  else {
    // A member of a package's type typed as a component: the one component its type names, declared without code, as a
    // package's declared function is. (Typed any it may be any.) Of an object a package made of the data (`<table.FlexRender
    // cell={cell} />` of TanStack Table 9's `useTable`), it renders what that object was given: the cell, header or row it
    // hands back is the object's, whose columns are followed where it is made (`libraryKeys`), so nothing is said of it here.
    const member = symbolAt(mod, tag);
    if (member && outOfSight(mod, member.declarations) && !(typeAt(mod, tag).flags & mod.host.backend.sync.TypeFlags.Any) &&
      mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, tag))).length > 0) {
      // (The object's type is given the data's type: `ReactTable<TFeatures, Todo>`.)
      const owner = withoutNullish(mod, typeAt(mod, skipOuter(mod, (tag as Ast.PropertyAccessExpression).expression)));
      const given = [...owner.getAliasTypeArguments(), ...mod.facts.typeArguments(owner)];
      return given.some((each) => mod.facts.carried(each).length > 0) ? { fixed: [0], tagged: true } : undefined;
    }
  }
  if (mod.facts.propertySymbol(withoutNullish(mod, typeAt(mod, tag)), 'Provider')) return undefined;
  if (!carriedAt(mod, node).length && !jsxChildren(mod, node).some((child) => carriedAt(mod, child).length > 0 || mayHoldSchema(mod, child)) &&
    !node.attributes.properties.some((attribute) => {
    const expression = attribute.kind === k.JsxSpreadAttribute ? (attribute as Ast.JsxSpreadAttribute).expression
      : (attribute as Ast.JsxAttribute).initializer?.kind === k.JsxExpression ? ((attribute as Ast.JsxAttribute).initializer as Ast.JsxExpression).expression : undefined;
    if (!expression) return false;
    if (carriedAt(mod, expression).length) return true;
    if (provider && attribute.kind === k.JsxAttribute && nameOfProperty(mod, (attribute as Ast.JsxAttribute).name) === 'value' &&
      plainSettings(mod, expression, provider)) return false;
    return mayHoldSchema(mod, expression);
  })) return undefined;
  const found = functionsRun(mod, tag);
  const fns = [...found.fns];
  let unknown = found.unknown;
  let far = false;
  for (const param of found.params) {
    const binders = mod.host.bindersOf(param.fn, param.index, param.path);
    fns.push(...binders.fns);
    // A value typed any passed for it (`<Show Read={passAny(A)} />`): any component, not the one the parameter's type names.
    unknown ??= binders.unknown ?? binders.untyped;
    far ||= binders.overflow;
  }
  if (far && !unknown) {
    reportTooManyHops(mod, node.tagName);
    spreadEach(mod, node, fns, [0]);
    return { fixed: [0], tagged: true };
  }
  // A component written for `memo()` or a wrapper the compiler sees through, or one of the project's: as before.
  if (!unknown && fns.length <= 1) {
    const declared = calleeFunction(mod, node);
    if (!fns.length || (declared && same(declared, fns[0]!))) return undefined;
  }
  // A higher-order component of the project that does not render what it wraps with the same props: its own error (see `unseen`).
  // (Unless the wrapper's code is in sight and the checker names a component of the project it does not make, which would be
  // taken for the one that renders: `passOnLast<typeof TextWidget>(TextWidget, DoneWidget)` of a function that may return another
  // argument. `memo(Card)`, `forwardRef(...)`, a wrapper declared without code: what renders is what it is given, as before.)
  if (unknown && wrapperOf(mod, node.tagName)) {
    const wrapper = skipOuter(mod, (declarationOf(mod, tag) as Ast.VariableDeclaration).initializer!) as Ast.CallExpression;
    const bodies = isExternalCall(mod, wrapper) ? [] : calleeBodies(mod, wrapper);
    const declared = bodies.length ? calleeFunction(mod, node) : undefined;
    const made = declared && bodies.some((fn) =>
      fn.getSourceFile().fileName === declared.getSourceFile().fileName && fn.pos <= declared.pos && declared.end <= fn.end);
    if (!declared || made || transparentlyWrapped(mod, wrapper)) return undefined;
  }
  if (unknown) {
    const text = textOf(mod, node.tagName);
    mod.unknownTags.set(node.getStart(mod.sourceFile), text);
    const local = unknown.getSourceFile().fileName === mod.file;
    const made = skipOuter(mod, unknown);
    if (made.kind === k.CallExpression && unreadLoader(mod, made as Ast.CallExpression)) {
      // `lazy(() => import(path))`: a loader the compiler cannot read (one it reads is followed, see `lazyComponent`).
      reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
        `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
        `query, but "${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}" loads it with a loader the compiler cannot read: ` +
        `${unreadLoaderWhy(mod, made as Ast.CallExpression)}. The compiler reads a loader written in the call or in a \`const\`, ` +
        "`() => import('./Details')` (its default export), `.then((module) => module.Details)` or `({ default: module.Details })`, " +
        'and selects what the component reads in this query, as for a static import; the code still loads later. Write the loader ' +
        'that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id and start its own query there (`startQuery().todo({ id })`).',
        { recipe: 'write-loader-in-place' });
      return { fixed: [0], tagged: true };
    }
    const maker = made.kind === k.CallExpression ? skipOuter(mod, (made as Ast.CallExpression).expression) : undefined;
    if (maker && typeAt(mod, maker).flags & mod.host.backend.sync.TypeFlags.Any) {
      // What a function typed any returns (`passAny(flag ? A : B)`): any component.
      reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
        `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
        `query, but it is what "${shortText(mod, maker)}" returns in "${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}", and "${shortText(mod, maker)}" ` +
        `is typed any here (${whyAny(mod, maker)}): it may return any component. Give "${shortText(mod, maker)}" a type, or render each component by its name ` +
        "where it is picked (`flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />`).", { recipe: 'render-typed-component' });
      return { fixed: [0], tagged: true };
    }
    if (made.kind === k.CallExpression && isExternalCall(mod, made as Ast.CallExpression)) {
      // A library function made it from a function that does not take the props.
      reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
        `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
        `query, but "${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}" is made by a library function from a function that does not take ` +
        'the props (a loader, say), which the compiler does not follow to the component. Import the component and render it by its name, ' +
        'or pass it the data from a component it renders by name.', { recipe: 'render-each-by-name' });
      return { fixed: [0], tagged: true };
    }
    const what = `"${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}"`;
    // (Picked from a list or object written out whose const is typed, `const steps: ComponentType<P>[] = [Owner, Summary]`:
    // the type lets it hold any component, so what is written in it is not taken for what it holds. Without the type it is.)
    const typedHolder = typedComponentHolder(mod, node.tagName);
    if (typedHolder) {
      reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
        `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
          `query, but "${typedHolder.name}" is typed ${typedHolder.type}, which lets it hold any component of that type, so the compiler does not ` +
          `take the components written in it for the ones it holds. Drop the type, const ${typedHolder.name} = ${typedHolder.value}, and each of them is rendered.`,
        { recipe: 'drop-the-holder-type' });
      return { fixed: [0], tagged: true };
    }
    // (A provider a function of the project made with the context inside it: the context made at the module's top level.)
    const factory = contextFactoryWhy(mod, node.tagName);
    if (factory) {
      reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
        `Cannot see what reads the data given to "<${text}>": ${factory}.`, { recipe: 'context-at-module-level' });
      return { fixed: [0], tagged: true };
    }
    reportAt(mod, 'error', codes.callbackUnbound, node.tagName,
      `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
      `query, but ${made.kind === k.CallExpression ? `${what} is a component that call returns, which the compiler does not follow to every component it may return` : `${what} may be any component`}. Render each one by its name where it is ` +
      `picked (\`kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />\`), or pick it from an object or list of the project written out ` +
      `(\`const Widget = widgets[kind]\`).`, { recipe: 'render-each-by-name' });
    return { fixed: [0], tagged: true };
  }
  spreadEach(mod, node, fns, [0]);
  return { fixed: [0], tagged: true };
}

/**
 * The file of another module of the project whose default export is an object written in the export
 * (`export default { summary: ... }`), where `name` is a member of what `receiver` is; undefined otherwise.
 */
function defaultExportedObject(mod: ModuleAnalysis, receiver: Ast.Node, name: string): string | undefined {
  const k = mod.kind;
  const symbol = mod.facts.propertySymbol(withoutNullish(mod, typeAt(mod, receiver)), name);
  const handle = symbol?.declarations?.[0];
  if (!handle || isExternalPath(handle.path) || handle.path === mod.file) return undefined;
  const declared = handle.resolve();
  let object = declared?.parent;
  if (declared?.kind !== k.PropertyAssignment || object?.kind !== k.ObjectLiteralExpression) return undefined;
  while (object.parent && isWrapper(mod, object.parent)) object = object.parent;
  return object.parent?.kind === k.ExportAssignment && !(object.parent as Ast.ExportAssignment).isExportEquals
    ? basename(declared.getSourceFile().fileName) : undefined;
}

/**
 * The const a component is picked from by a key (`steps[i]`, `widgets.done`, also through a const, `const Step =
 * steps[i]!`) where it is a list or object written out in this module and typed with an annotation: its name, the
 * type written, and the value. Undefined for anything else.
 */
function typedComponentHolder(mod: ModuleAnalysis, tag: Ast.Node): { name: string; type: string; value: string } | undefined {
  const k = mod.kind;
  let picked = skipOuter(mod, tag);
  // Each of the list in turn: `STEPS.map((Step) => <Step todo={todo} />)`.
  let each: Ast.Node | undefined;
  if (picked.kind === k.Identifier) {
    const declaration = declarationOf(mod, picked);
    const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
    const call = fn && isFnNode(mod, fn) && same((fn as Ast.FunctionLikeDeclaration).parameters[0], declaration) && fn.parent?.kind === k.CallExpression &&
      same((fn.parent as Ast.CallExpression).arguments[0], fn) ? fn.parent as Ast.CallExpression : undefined;
    const member = call ? calleeMember(mod, call.expression) : undefined;
    if (member && ['map', 'flatMap', 'forEach', 'filter', 'find'].includes(member.name ?? '')) each = skipOuter(mod, member.receiver);
    else if (declaration?.kind !== k.VariableDeclaration || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
    else picked = skipOuter(mod, (declaration as Ast.VariableDeclaration).initializer!);
  }
  if (!each && picked.kind !== k.ElementAccessExpression && picked.kind !== k.PropertyAccessExpression) return undefined;
  const receiver = each ?? skipOuter(mod, (picked as Ast.PropertyAccessExpression).expression);
  if (receiver.kind !== k.Identifier) return undefined;
  const holder = declarationOf(mod, receiver);
  if (holder?.kind !== k.VariableDeclaration || holder.getSourceFile() !== mod.sourceFile || !isConstName(mod, (holder as Ast.VariableDeclaration).name)) return undefined;
  const { type, initializer } = holder as Ast.VariableDeclaration;
  const value = initializer && skipOuter(mod, initializer);
  if (!type || (value?.kind !== k.ArrayLiteralExpression && value?.kind !== k.ObjectLiteralExpression)) return undefined;
  return { name: textOf(mod, receiver), type: textOf(mod, type), value: shortText(mod, value) };
}

/** A context's destructured Provider can pass scalar settings and setters.
 * A structural view of a query object or a getter is not such a setting. */
function plainSettings(mod: ModuleAnalysis, expression: Ast.Node, expected: Sync.Type): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (node.kind !== k.ObjectLiteralExpression) return false;
  const { TypeFlags } = mod.host.backend.sync;
  const setter = (type: Sync.Type) => {
    const calls = mod.facts.callSignaturesOf(type);
    return calls.length > 0 && !mod.checker.getPropertiesOfType(type).length && !mod.checker.getIndexInfosOfType(type).length &&
      calls.every((s) => mod.checker.getReturnTypeOfSignature(s).flags & TypeFlags.Void);
  };
  const target = withoutNullish(mod, expected);
  return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
    const item = property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment;
    const name = nameOfProperty(mod, item.name);
    const field = name && mod.facts.propertyType(target, name);
    if (!field) return false;
    const value = skipOuter(mod, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : item.name);
    const given = typeAt(mod, value);
    if (primitiveType(mod, field)) {
      if (primitiveType(mod, given)) return true;
      if (!(given.flags & TypeFlags.Any)) return false;
      const found = resolve(mod, value);
      return !found.targets.length && !found.why;
    }
    return setter(field) && setter(given);
  });
}

/** The operators whose value is one of their sides. */
const EITHER = ['AmpersandAmpersandToken', 'BarBarToken', 'QuestionQuestionToken'] as const;

/** Whether a function takes and gives back only primitives (`(text: string) => Promise<void>`): the data goes neither way through it. */
function plainFunction(mod: ModuleAnalysis, fn: Ast.Node): boolean {
  const signature = mod.facts.declaredSignature(fn);
  const returned = mod.checker.getReturnTypeOfSignature(signature);
  const given = returned.getSymbol()?.name === 'Promise' ? mod.facts.typeArguments(returned) : [returned];
  return [...signature.parameters.map((_, index) => mod.facts.parameterType(signature, index)), ...given].every((type) => primitiveType(mod, type));
}

/** `props.color as string`: a value typed `unknown` that the code says is a primitive, and that is no data known here. */
function plainCast(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  let node = expression;
  while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
  if (node.kind !== k.AsExpression || !primitiveType(mod, typeAt(mod, node))) return false;
  const found = resolve(mod, (node as Ast.AsExpression).expression);
  return !found.targets.length && !found.members;
}

/**
 * Whether a value holds no data by its type (`{ ...to }`, `{...messages.title}`, `style: props.style`, `onBlur`): no member of
 * it, at any depth, is data or may hide some, and no data is known to be typed so (`const row: { text: string } = todo`,
 * also in a member of an object written out).
 */
function holdsNone(mod: ModuleAnalysis, value: Ast.Node, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = typeAt(mod, value);
  // (What a named member typed `unknown` may hide is said where data is put into it, `looseMemberErrors`.)
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown) || !hidesInMembers(mod, type)) return false;
  // (A function is handed data by whoever calls it, and what one typed any gives may be data.)
  for (const signature of mod.facts.callSignaturesOf(withoutNullish(mod, type))) {
    if (mod.checker.getReturnTypeOfSignature(signature).flags & TypeFlags.Any) return false;
    if (signature.parameters.some((_, index) => dataReach(mod, mod.facts.parameterType(signature, index)) === 'data')) return false;
  }
  const found = resolve(mod, value);
  return !found.targets.length && !found.why && [...found.members?.values() ?? []].flat().every((member) => plainPropLiteral(mod, member, depth + 1));
}

/**
 * Whether a value is a function, or untyped, that code out of sight made of nothing of this project (`jest.fn()`,
 * `vi.fn().mockReturnValue(1)`), or a const holding one. What a hook gives (`useLoaderData()`) may be data put there.
 */
function madeOutside(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const type = typeAt(mod, expression);
  const signatures = mod.facts.callSignaturesOf(type);
  if (!(type.flags & mod.host.backend.sync.TypeFlags.Any) && !signatures.length) return false;
  if (carriedAt(mod, expression).length || signatures.some((signature) => mod.facts.carried(mod.checker.getReturnTypeOfSignature(signature)).length)) return false;
  return outside(mod, expression, 0);
}

/** For `madeOutside`: a name declared out of sight, a member of one, or a call of one that is given only plain values. */
function outside(mod: ModuleAnalysis, expression: Ast.Node, depth: number): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 8) return false;
  if (node.kind === k.PropertyAccessExpression) {
    const { expression: owner, name } = node as Ast.PropertyAccessExpression;
    return !/^use[A-Z]/.test(name.text) && outside(mod, owner, depth + 1);
  }
  if (node.kind === k.CallExpression) {
    const { expression: callee, arguments: given } = node as Ast.CallExpression;
    return given.every((argument) => literalValue(mod, argument)) && outside(mod, callee, depth + 1);
  }
  if (node.kind !== k.Identifier || /^use([A-Z]|$)/.test((node as Ast.Identifier).text)) return false;
  const declaration = declarationOf(mod, node);
  if (!declaration) return false;
  if (isExternalPath(declaration.getSourceFile().fileName)) return true;
  if (declaration.kind === k.FunctionDeclaration) return !(declaration as Ast.FunctionDeclaration).body && ambient(mod, declaration);
  if (declaration.kind !== k.VariableDeclaration) return false;
  const variable = declaration as Ast.VariableDeclaration;
  if (!variable.initializer) return ambient(mod, variable.parent.parent);
  return variable.name.kind === k.Identifier && isConstName(mod, variable.name) && variable.getSourceFile().fileName === mod.file &&
    skipOuter(mod, variable.initializer).kind === k.CallExpression && outside(mod, variable.initializer, depth + 1);
}

/** `declare function fn(): void`, `declare const jest: any`. */
function ambient(mod: ModuleAnalysis, statement: Ast.Node): boolean {
  return !!(statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === mod.kind.DeclareKeyword);
}

/** An argument that says what it is where it is written: a literal, or a function of primitives. */
function literalValue(mod: ModuleAnalysis, argument: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, argument);
  return [k.StringLiteral, k.NumericLiteral, k.TrueKeyword, k.FalseKeyword, k.NullKeyword].includes(node.kind) || isGlobalObject(mod, node, 'undefined') ||
    ((node.kind === k.ArrowFunction || node.kind === k.FunctionExpression) && plainPropLiteral(mod, node, 1));
}

/** A tree of literals can pass plain UI options to an unknown component without passing query objects. */
export function plainPropLiteral(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 8) return false;
  if (node.kind === k.ObjectLiteralExpression) {
    return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
        : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
      if (value && property.kind === k.SpreadAssignment && holdsNone(mod, skipOuter(mod, value), depth)) return true;
      return value ? plainPropLiteral(mod, value, depth + 1) : property.kind === k.MethodDeclaration && plainFunction(mod, property);
    });
  }
  if (!depth) return false;
  if (plainCast(mod, expression)) return true;
  // A label such as <Message {...messages.title} /> is itself a value.
  // An unknown component can inspect its props, so check those too.
  if (node.kind === k.JsxSelfClosingElement) return (node as Ast.JsxSelfClosingElement).attributes.properties.every((attribute) => {
    if (attribute.kind !== k.JsxSpreadAttribute) {
      const init = (attribute as Ast.JsxAttribute).initializer;
      if (!init || init.kind === k.StringLiteral) return true;
      const value = init.kind === k.JsxExpression && (init as Ast.JsxExpression).expression;
      return !!value && plainPropLiteral(mod, value, depth + 1);
    }
    const spread = skipOuter(mod, (attribute as Ast.JsxSpreadAttribute).expression);
    if (spread.kind === k.ObjectLiteralExpression) return plainPropLiteral(mod, spread, depth + 1);
    return holdsNone(mod, spread, depth);
  });
  if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every(
    (element) => element.kind !== k.SpreadElement && plainPropLiteral(mod, element, depth + 1));
  // `{ ...(wide ? { width: 100 } : {}) }`, `{ ...(wide && { width: 100 }) }`: whichever it is.
  if (node.kind === k.ConditionalExpression) {
    const { whenTrue, whenFalse } = node as Ast.ConditionalExpression;
    return plainPropLiteral(mod, whenTrue, depth + 1) && plainPropLiteral(mod, whenFalse, depth + 1);
  }
  if (node.kind === k.BinaryExpression && EITHER.some((operator) => (node as Ast.BinaryExpression).operatorToken.kind === k[operator])) {
    const { left, right } = node as Ast.BinaryExpression;
    return plainPropLiteral(mod, left, depth + 1) && plainPropLiteral(mod, right, depth + 1);
  }
  if (node.kind === k.ArrowFunction || node.kind === k.FunctionExpression) {
    // A placeholder callback such as setLocale: () => undefined cannot hand out the data.
    const fn = node as Ast.ArrowFunction;
    if (!fn.parameters.length && fn.body.kind === k.Block && (fn.body as Ast.Block).statements.length === 0) return true;
    if (!fn.parameters.length && fn.body.kind !== k.Block) {
      const body = skipOuter(mod, fn.body);
      if (primitiveOnly(mod, body) || isGlobalObject(mod, body, 'undefined')) return true;
    }
    return plainFunction(mod, fn);
  }
  if (primitiveOnly(mod, node) || primitiveType(mod, typeAt(mod, node)) || madeOutside(mod, node) || holdsNone(mod, node, depth)) return true;
  if (node.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file || declaration.kind !== k.VariableDeclaration) return false;
  const variable = declaration as Ast.VariableDeclaration;
  // A local constant used only here cannot have had data added to it elsewhere.
  if (!variable.initializer || variable.name.kind !== k.Identifier ||
      !isConstName(mod, variable.name) || isModuleLevel(mod, variable)) return false;
  const init = skipOuter(mod, variable.initializer);
  const literal = init.kind === k.CallExpression && libraryHook(mod, init as Ast.CallExpression) === 'useMemo'
    ? skipOuter(mod, memoized(mod, init)) : init;
  if (literal.kind !== k.ArrayLiteralExpression && literal.kind !== k.ObjectLiteralExpression) return false;
  const symbol = symbolAt(mod, variable.name);
  const uses = symbol && symbolReferences(mod, symbol).map((ref) => ref.resolve()).filter((use) => !same(use, variable.name));
  return uses?.length === 1 && same(uses[0], node) && plainPropLiteral(mod, literal, depth + 1);
}

/** The expression a JSX element passes a prop in: its last attribute of that name, else the last spread (`{...props}`). */
function jsxAttributeAt(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, name: string | undefined): Ast.Node | undefined {
  const k = mod.kind;
  if (name === undefined) return undefined;
  let at: Ast.Node | undefined;
  let spread: Ast.Node | undefined;
  for (const attribute of node.attributes.properties) {
    if (attribute.kind === k.JsxSpreadAttribute) {
      spread = (attribute as Ast.JsxSpreadAttribute).expression;
      continue;
    }
    const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
    if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
    if (initializer?.kind === k.JsxExpression && (initializer as Ast.JsxExpression).expression) at = (initializer as Ast.JsxExpression).expression;
  }
  return at ?? spread;
}

/**
 * What a JSX element passes for a path of its props (`['todo']`, `['todo', 'author']`): the last attribute of that name, or
 * what a spread before it holds there; for `children`, what is written between its tags, which replaces an attribute.
 */
function jsxPassedAt(mod: ModuleAnalysis, node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, path: readonly string[]): Value {
  const k = mod.kind;
  const [name, ...rest] = path;
  if (name === undefined) return EMPTY;
  let value: Value | undefined;
  let at: Ast.Node | undefined;
  for (const attribute of node.attributes.properties) {
    if (attribute.kind === k.JsxSpreadAttribute) {
      const spread = (attribute as Ast.JsxSpreadAttribute).expression;
      const held = memberOf(mod, resolve(mod, spread), name, spread, undefined);
      if (held.targets.length) {
        value = value ? mergeLost(mod, [value, held]) : held;
        at = spread;
      } else if (held.param && !value?.targets.length) {
        // The caller's own props spread on (`<Read {...props} />`): a path of its parameter, whose slots are its fragments.
        value = held;
        at = spread;
      }
      continue;
    }
    const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
    if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
    const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
    if (!expression) continue;
    value = resolve(mod, expression);
    at = expression;
  }
  const children = name === 'children' ? jsxChildren(mod, node) : [];
  if (children.length) [value, at] = [union(mod, children), children[0]!];
  if (!value || !at) return EMPTY;
  for (const segment of rest) {
    if (value.why && !value.targets.length) break;
    value = memberOf(mod, value, segment, at, undefined);
  }
  return value;
}

/**
 * What each function a call may run reads of what it is passed at `fixed`: its fragments,
 * spread on what the call passes there, and for a parameter of a structural type or a
 * type parameter (`(row: { done: boolean }) => row.done`, `cell(row: Row)` with `Row
 * extends { done: boolean }`), the fields its own type names, as a direct call of it
 * selects them. A JSX element passes its props as argument 0.
 */
export function spreadEach(mod: ModuleAnalysis, site: CallLike, fns: readonly FnNode[], fixed: readonly number[], argsFor?: (fn: FnNode, index: number) => Ast.Node[]): void {
  const k = mod.kind;
  const call = isCallLike(mod, site) ? site as Ast.CallExpression : undefined;
  // What the call passes a function's parameter `index`: its argument there, or as a `.call()`, `.apply()` or `.bind()` passes it.
  const argumentsFor = (fn: FnNode, index: number) => (argsFor ? argsFor(fn, index) : argumentsAt(mod, call!, index));
  // (The parameters' types of every function, in one round trip.)
  if (call) prefetchTypes(mod, fns.flatMap((fn) => fixed.map((index) => fn.parameters[Math.min(index, fn.parameters.length - 1)]).filter((parameter): parameter is Ast.ParameterDeclaration => !!parameter)));
  const { handingTo } = mod;
  const seen = new Set<string>();
  for (const fn of fns) {
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    mod.handingTo = [fn];
    const entry = mod.host.entryFor(fn);
    for (const slot of entry?.slots ?? []) {
      if (!fixed.includes(slot.index)) continue;
      const value = call ? passedIn(mod, argumentsFor(fn, slot.index), slot.path) : jsxPassedAt(mod, site as Ast.JsxSelfClosingElement, slot.path);
      // The caller's own parameter, passed on below a member its type holds the data in (`<Read todo={todo} />` of `{ todo }:
      // { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`): its slot there is the caller's fragment.
      const targets = value.targets.length || !value.param ? value.targets : slotTarget(mod, value.param);
      if (!targets.length) continue;
      // Inside `<Later>`: a part of its own for each component the tag may be (`<Read todo={todo} />` of `[Comments, Done].map((Read) => ...)`).
      const passed = !call && mod.schema.canDefer && laterAround(mod, site) ? jsxAttributeAt(mod, site as Ast.JsxSelfClosingElement, slot.path[0]) : undefined;
      if (passed) addSpread(mod, targets, slot, entry!, passed, site, true, functionName(mod, fn) ?? entry!.name);
      else addSpread(mod, targets, slot, entry!, site, site, true);
    }
    if (!call) {
      // A prop of a structural type (`{ todo: { done: boolean } }`) selects what its type names, for each component.
      for (const input of callInputs(mod, site).inputs) {
        if (fn.body) checkErasedArgument(mod, site, fn, input.expression, input.index, input.name);
        if (input.spread) {
          spreadEachSpread(mod, site, fn, entry, input);
          continue;
        }
        const carried = carriedAt(mod, input.expression).length > 0;
        const declared = expectedAt(mod, { node: site, fn, entry }, input.index, input.name, input.expression);
        if (!declared) continue;
        // A prop typed with some of a schema type's fields that has no slot of the component's (it reads the prop where the
        // compiler does not follow it, see `projectionHeld`): what it reads of a whole schema object it holds is said where
        // the data is passed, as when the component is called by its own name (`sinkInput`). Also where what is passed is the
        // caller's own prop of such a type (`<Step todo={props.todo} />`), which carries no schema type of its own.
        const slotted = entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === input.name);
        const projected = !slotted && projectionHoldsWhole(mod, declared);
        // One with slots that nothing the compiler can trace is passed for (`<Step todo={todo} />` of `this.props` in a class
        // component): said as for a prop that is the schema type itself (see `untracedProjection`).
        if (slotted && !carried && untracedProjection(mod, input.expression)) {
          untraceable(mod, input.expression, undefined);
          continue;
        }
        if (!carried && !projected) continue;
        const unseen = projected ? unseenAt(mod, { node: site, fn, entry }, { index: input.index, name: input.name }) : undefined;
        sink(mod, input.expression, constraintOf(mod, declared), unseen);
      }
      continue;
    }
    for (const index of fixed) {
      const parameter = fn.parameters[Math.min(index, fn.parameters.length - 1)];
      if (!parameter || (index >= fn.parameters.length && !parameter.dotDotDotToken)) continue;
      let declared = constraintOf(mod, typeAt(mod, parameter));
      if (parameter.dotDotDotToken) declared = mod.facts.isList(declared) ? listItemTypes(mod, declared)[0] ?? declared : declared;
      if (fn.body) for (const arg of argumentsFor(fn, index)) {
        if (arg.kind !== k.SpreadElement) checkErasedArgument(mod, call, fn, arg, index);
      }
      // A parameter typed `any` of one of them (`flag ? show : showAny`): TACTIQL1160, as where it is called by name (see `sinkInput`).
      if (declared.flags & mod.host.backend.sync.TypeFlags.Any && fn.body) {
        for (const arg of argumentsFor(fn, index)) {
          if (arg.kind !== k.SpreadElement && carriedAt(mod, arg).length) anyParameter(mod, { node: call, fn, entry }, index, arg);
        }
        continue;
      }
      // A parameter of a schema type gets a fragment (above); one typed by what it reads selects that.
      if (mod.facts.direct(withoutNullish(mod, declared)).length || isLoose(mod, declared)) continue;
      for (const arg of argumentsFor(fn, index)) {
        if (arg.kind === k.SpreadElement || !carriedAt(mod, arg).length) continue;
        sink(mod, arg, declared, undefined);
      }
    }
  }
  mod.handingTo = handingTo;
}

/**
 * A spread on an element whose tag is one of several components or a name the compiler resolves through a value
 * (`<Step {...props} />` of `const Step = StepWrapped`): each member it passes, as `spreadPassThrough` does for a tag
 * called by its own name. The slots' fragments are spread above (`spreadEach`); here, a member with a slot that nothing
 * traceable is passed for (`{...this.props}` in a class component), and a member typed with some of a schema type's
 * fields the component has no slot for (it reads it out of sight, see `projectionHeld`), are said where they are passed.
 */
function spreadEachSpread(mod: ModuleAnalysis, site: CallLike, fn: FnNode, entry: Entry | undefined, input: Input): void {
  const context: SinkContext = { node: site, fn, entry };
  const expected = expectedAt(mod, context, input.index, undefined, input.expression);
  const wanted = expected && !isLoose(mod, expected) ? withoutNullish(mod, constraintOf(mod, expected)) : undefined;
  if (!wanted) return;
  const given = withoutNullish(mod, typeAt(mod, input.expression));
  let value: Value | undefined;
  for (const property of mod.checker.getPropertiesOfType(given)) {
    const name = property.name;
    const want = mod.facts.propertyType(wanted, name);
    if (!want) continue;
    const type = mod.facts.propertyType(given, name);
    const carried = type ? mod.facts.carried(type) : [];
    const slotted = !!entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === name);
    const projected = !slotted && projectionHoldsWhole(mod, want);
    if (!projected && !(slotted && (carried.length || projectionHoldsWhole(mod, want)))) continue;
    value ??= resolve(mod, input.expression);
    let member: Value;
    if (value.param && !value.members?.has(name)) {
      const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
      member = carried.length ? { targets: slotTarget(mod, path) } : { targets: EMPTY.targets, param: path };
    } else {
      member = memberOf(mod, value, name, input.expression, undefined);
    }
    if (slotted) {
      if (member.targets.length || member.param || member.members || member.lazy || member.why === REPORTED || madeHere(mod, input.expression)) continue;
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `Cannot see what "${textOf(mod, input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
        `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly after the spread.`, { recipe: 'pass-explicitly' });
      continue;
    }
    sinkValue(mod, member, want, input.expression, unseenAt(mod, context, { index: input.index, name }));
  }
}

/**
 * For `reportUnresolved`: a name of a `const` of this module that holds an object or list written out and is declared with
 * a type (`Record<string, (todo: Todo) => string>`), with that type, the name of its first member and whether it is a list.
 */
function typedHolder(mod: ModuleAnalysis, node: Ast.Node): { name: string; type: string; key: string; list: boolean } | undefined {
  const k = mod.kind;
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  if (!variable.type || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
  const value = skipOuter(mod, variable.initializer);
  if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return undefined;
  const first = value.kind === k.ObjectLiteralExpression ? (value as Ast.ObjectLiteralExpression).properties[0] : undefined;
  const named = first && first.kind !== k.SpreadAssignment ? (first as Ast.PropertyAssignment).name : undefined;
  const key = named?.kind === k.Identifier ? textOf(mod, named) : 'key';
  return { name: textOf(mod, variable.name), type: textOf(mod, variable.type), key, list: value.kind === k.ArrayLiteralExpression };
}

/** TACTIQL1055 for a call with schema data of a callee that may be a function the compiler does not find. */
export function reportUnresolved(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression, unknown: Ast.Node): void {
  const calleeNode = call.kind === mod.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
  const callee = textOf(mod, calleeNode);
  const local = unknown.getSourceFile().fileName === mod.file;
  const what = `"${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}"${local ? '' : ` (${mod.host.position(unknown)})`}`;
  const returned = skipOuter(mod, unknown);
  if (returned.kind === mod.kind.Constructor) {
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `The constructor at ${what} can return a different object, so the compiler cannot see which method "${callee}" runs or add its reads to the query. ` +
      'Initialize the instance in the constructor and let it return normally, or call the function that reads the data by name.',
      { recipe: 'declare-method-in-class' });
    return;
  }
  if (hiddenByAny(mod, unknown) || (same(calleeMember(mod, calleeNode)?.receiver, unknown) && isLoose(mod, withoutNullish(mod, typeAt(mod, unknown))))) {
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `The type of ${what} does not say which method "${callee}" runs. A cast can hide a different implementation and its reads. ` +
      'Create an instance of the class that declares the method, or call the function that reads the data by name.',
      { recipe: 'declare-method-in-class' });
    return;
  }
  // A member written onto a value, or a prototype set on one, with what the compiler does not follow (see `writtenMembers`).
  const written = memberWrite(mod, returned);
  // `C.prototype.render = f` in a function given `C: any`: the class it writes onto cannot be told.
  const onto = written && returned.kind !== mod.kind.CallExpression ? calleeMember(mod, returned)?.receiver
    : written ? (returned as Ast.CallExpression).arguments[0] : undefined;
  const prototypeOf = onto && calleeMember(mod, skipOuter(mod, onto))?.name === 'prototype' ? calleeMember(mod, skipOuter(mod, onto))!.receiver : undefined;
  if (written && prototypeOf && isLoose(mod, withoutNullish(mod, typeAt(mod, prototypeOf)))) {
    const name = prototypeOf.getSourceFile().fileName === mod.file ? textOf(mod, prototypeOf) : foreignText(mod, prototypeOf);
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${what} writes "${written}" onto the prototype of "${name}", whose type says nothing (\`any\`), so it may be this class's. ` +
      `Give "${name}" the type of the classes it is given (\`${name}: typeof View\`), or declare the method in a class and make an instance of it ` +
      '(`class Done extends View { override render(todo: Todo) { ... } }`).', { recipe: 'declare-method-in-class' });
    return;
  }
  if (written) {
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${what} ${written === PROTOTYPE ? 'sets the prototype of a value it may be called on to one' : `writes "${written}" onto a value it may be called on with a value`} ` +
      'the compiler does not follow. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
      '`new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).', { recipe: 'declare-method-in-class' });
    return;
  }
  // `r.render = external`: a value written onto the member called, which the compiler cannot tell the function of.
  const assignment = writtenOnto(mod, unknown);
  if (assignment) {
    const at = local ? `\`${codeLine(mod, assignment)}\` at line ${lineOf(mod, assignment)}` : `\`${foreignText(mod, assignment)}\` (${mod.host.position(assignment)})`;
    const value = returned.kind === mod.kind.CallExpression || returned.kind === mod.kind.NewExpression
      ? `what ${what} returns, which the compiler does not follow to every function it may return`
      : `${what}, which may be any function`;
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${at} puts there ${value}, and this call may run it. Declare the method in a class and make an instance of it ` +
      '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or write a function there the compiler ' +
      'sees, one written out or named (`r.render = renderDone`).', { recipe: 'declare-method-in-class' });
    return;
  }
  // What a Map, a ref or state keeps, lost where it is changed or handed on (see `lostKept`).
  const kept = mod.keptLost.get(keyOf(unknown));
  if (kept) {
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${kept}. Keep a key there instead, and pick the function from an object written out: ` +
      '`const renders = { text: renderText, done: renderDone }`, `renders[kind](todo)`.', { recipe: 'keep-a-key' });
    return;
  }
  const { writer, holder } = changedHolder(mod, unknown) ?? {};
  if (writer && holder) {
    // (A list another module returns: `return shared` there.)
    const name = holder.getSourceFile().fileName === mod.file ? textOf(mod, holder) : foreignText(mod, holder);
    // (Declared under a type of its own, `Record<string, (t: Todo) => string>`, and picked from by any key: written out
    // under that type, its functions are still not taken from there (see `typedHolder`), so the fix says all of it at once.)
    const declaration = holder.kind === mod.kind.VariableDeclaration ? holder : holder.parent?.kind === mod.kind.VariableDeclaration ? holder.parent
      : holder.kind === mod.kind.Identifier ? declarationOf(mod, holder) : undefined;
    const declared = declaration?.kind === mod.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
    const picked = skipOuter(mod, calleeNode);
    const key = picked.kind === mod.kind.ElementAccessExpression ? skipOuter(mod, (picked as Ast.ElementAccessExpression).argumentExpression) : undefined;
    const anyKey = key && key.kind !== mod.kind.StringLiteral && key.kind !== mod.kind.NumericLiteral ? textOf(mod, key) : undefined;
    const typename = call.kind === mod.kind.CallExpression ? (call as Ast.CallExpression).arguments.map((argument) => carriedAt(mod, argument)[0]).find((each) => !!each) : undefined;
    const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
    const typed = declared?.type && declared.getSourceFile().fileName === mod.file && isConstName(mod, declared.name)
      ? `, without its type (${textOf(mod, declared.type)}) and with each function's parameter typed instead ` +
        `(\`const ${name} = { key: (${parameter}) => ... }\`)` + (anyKey ? `, pick ${name}[${anyKey} as keyof typeof ${name}],` : ',')
      : '';
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${changedAt(mod, name, writer, false)}. Write every function where "${name}" is declared${typed} and have no module change it ` +
      `(\`{ ...${name}, key: other }\` makes another object instead).`, { recipe: 'write-holder-out' });
    return;
  }
  // A factory that calls itself (`deep(n - 1)` in `deep`): followed so many calls deep, then this.
  // A const of this module written out under a type of its own that lets it hold any function (`const columns:
  // Record<string, (todo: Todo) => string> = { ... }`): what is written there is not all it may hold, so its functions are
  // not taken from there. Iterating it as the advice below says is what the code does already: the type is the cause.
  const typed = local ? typedHolder(mod, returned) : undefined;
  if (typed) {
    const passed = call.kind === mod.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
    const args = passed.length ? passed.map((argument) => textOf(mod, argument)).join(', ') : '...';
    const typename = passed.map((argument) => carriedAt(mod, argument)[0]).find((each) => !!each);
    const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but "${typed.name}" is declared with a type of its own (${typed.type}), which lets it hold any function, so the compiler does ` +
      `not take its functions from what is written there. Declare "${typed.name}" without that type, with each function's parameter typed ` +
      `instead (\`const ${typed.name} = ${typed.list ? `[(${parameter}) => ...]` : `{ ${typed.key}: (${parameter}) => ... }`}\`), or call each function by ` +
      `a key written out (\`${typed.name}[${typed.list ? '0' : `'${typed.key}'`}](${args})\`).`,
      { recipe: 'call-function-list' });
    return;
  }
  // A member of an object another module exports as default, written in the export (`export default { summary: (t) => ... }`):
  // the compiler takes the functions of an object of another module from the const it is declared in.
  const member = calleeMember(mod, calleeNode);
  const exported = member?.receiver && member.name ? defaultExportedObject(mod, member.receiver, member.name) : undefined;
  if (exported) {
    const name = textOf(mod, member!.receiver);
    reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but "${name}" is the object ${exported} exports as default, written in the export, and the compiler takes the functions of ` +
      `another module's object from the const it is declared in. Declare it in a const there and export that: \`const ${name} = { ... }; export default ${name};\`.`,
      { recipe: 'const-before-export' });
    return;
  }
  const own = returned.kind === mod.kind.CallExpression && !isExternalCall(mod, returned as Ast.CallExpression)
    ? calleeBodies(mod, returned as Ast.CallExpression).find((fn) => fn.getSourceFile() === returned.getSourceFile() && fn.pos <= returned.pos && returned.end <= fn.end)
    : undefined;
  const iterated = !isFunctionLiteral(mod, unknown) && !isListValue(mod, returned) && isIterable(mod, returned) &&
    !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, returned))).length;
  const why = isFunctionLiteral(mod, unknown)
    ? `the function ${what} gets it from the call it is handed to, which the compiler does not follow back to what is passed`
    : iterated
      ? `what ${what} hands out when iterated is out of sight (the compiler follows the items of a list or a \`const\` Map written out that only reads use)`
    : own
      ? `${what} is a call of "${functionName(mod, own) ?? 'the function'}" in itself, and the compiler follows what a call returns only ${CALLS_DEEP} calls deep`
    : returned.kind === mod.kind.CallExpression || returned.kind === mod.kind.NewExpression
      ? `${what} is a function that call returns, which the compiler does not follow to every function it may return`
      : `${what} may be any function`;
  reportAt(mod, 'error', codes.callbackUnbound, calleeNode,
    `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
    `query, but ${why}. Call each function by its name, or where the list or object of the project that holds them is iterated: ` +
    '`columns.map((column) => column.cell(todo))`, `Object.values(cells).map((cell) => cell(todo))`, `cells[key](todo)`.', { recipe: 'call-function-list' });
}

