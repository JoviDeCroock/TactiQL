/**
 * Calls through a value: every function it may be gets the arguments' data (`spreadEach`, `spreadCallees`), a tagged
 * template and a memo comparator are such calls, and a value that cannot be followed is reported (`reportUnresolved`).
 */
import { basename } from 'node:path';
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, ParamPath, SinkContext, Value } from '../analysis-types.ts';
import { CALLS_DEEP, EMPTY, PROTOTYPE, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { FunctionValues } from './function-values.ts';

export abstract class CalledValues extends FunctionValues {
  /** Whether a declaration is of a function or member named `useAction` (in `Actions`). */
  protected abstract isActionRun(declaration: Ast.Node | undefined): boolean;
  /** Whether a value may hand out items when iterated, other than a string: a Map, a Set, an iterator, a generator, anything with `[Symbol.iterator]` (in `HeldValues`). */
  protected abstract isIterable(node: Ast.Node): boolean;
  /** The `<Later>` element a JSX element is rendered inside of while the same function renders (through callbacks of array methods, which run right away): what it spreads is a part (in `LaterParts`). */
  protected abstract laterAround(node: Ast.Node): Ast.JsxElement | undefined;
  /** `Titled` held in `const Titled = withTitle(Item)`, where `Item` gets fragments: a higher-order component the compiler does not see through, for messages (in `Actions`). */
  protected abstract wrapperOf(expression: Ast.Node): { call: string; wrapped: string } | undefined;

  /**
   * A call with schema data of fixed types whose callee is no parameter, nor a function
   * the call names alone: `cellByKey[key](todo)`, `columns[i]!.cell(todo)`, `(compact ?
   * short : long)(todo)`, `cell(todo)` with `cell` bound by a pattern or a loop over a
   * list or object written out. What each function it may be reads is added
   * (`spreadFunctions`); one the compiler cannot find is an error, rather than the one
   * the checker names (the first of a list of function literals). Undefined for a call
   * the caller handles as a call of one function.
   */
  protected spreadCallees(node: CallLike): { fixed: readonly number[]; tagged?: true } | undefined {
    if (node.kind === this.kind.JsxSelfClosingElement || node.kind === this.kind.JsxOpeningElement) {
      return this.spreadTagged(node as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement);
    }
    if (node.kind !== this.kind.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    // `cell.call(undefined, todo)`, `cell.apply(undefined, [todo])`: a call the compiler does not follow as one of `cell`.
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'call' || member?.name === 'apply') && this.fixedDataParameters(this.typeAt(member.receiver)).length) {
      const declaration = this.symbolAt(member.nameNode)?.declarations[0];
      if (declaration && isExternalPath(declaration.path)) {
        const fn = this.text(member.receiver);
        // (`spreadInvoked` follows a function of the project run so, with a list written out.)
        const unseen = member.name === 'apply' && !!this.followedFunctions(member.receiver) ? ' with a list whose items it cannot see' : '';
        this.report('error', codes.callbackUnbound, call.expression,
          `"${fn}" is called with schema data through .${member.name}()${unseen}, which the compiler does not follow as a call of "${fn}", so what it reads ` +
          `cannot be added to the query. Call it directly: \`${fn}(${member.name === 'call' ? '...' : '...args'})\`.`, { recipe: 'call-directly' });
        return { fixed: call.arguments.map((_, index) => index) };
      }
    }
    const fixed = this.fixedDataParameters(this.typeAt(call.expression));
    if (!fixed.length) return undefined;
    // The `run` of a `useAction()` kept where the action code does not follow it back (`useMemo(() => run)`): its own error (see `unseen`).
    const run = this.signatureOf(call).declaration;
    if (run?.kind === this.kind.FunctionType && this.isActionRun(run.resolve()) && !this.actionsOf(this.skipOuter(call.expression))?.length) return undefined;
    // `base.render(todo)` of a parameter: the method of every class of the project its receiver may be.
    // Otherwise what the receiver is followed to holds, and where that cannot be told
    // (`const r: Renderer = make()`), what every implementation of its type does.
    let found = this.dispatchesByType(call.expression) ? this.memberImplementations(call.expression)! : this.functionsCalled(call.expression);
    // (Not past a write the receiver was followed to: what it puts there need not be an implementation of the type, `{ get: () => f }`.)
    const patched = !!found.unknown && (found.unknown.kind === this.kind.Constructor ||
      !!this.memberWrite(this.skipOuter(found.unknown)) || this.hiddenByAny(found.unknown));
    if (!patched && (found.unknown || (!found.fns.length && !found.params.length))) {
      // (Where both stop, the place following the receiver stopped at names what to change.)
      // (A value written onto the member, `r.render = external`, is no implementation of the type: it stays unknown.)
      const typed = this.memberImplementations(call.expression);
      if (typed) found = found.unknown && (typed.unknown || this.writtenOnto(found.unknown)) ? { ...typed, unknown: found.unknown } : typed;
    }
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    // The function the checker resolves the call to is the one that runs only where the callee names it (`renderDone(todo)`,
    // an overload, a global a script implements, a method): of any other value (`fns.values().next().value`, an item, what
    // a call returns) it is only the first of the functions the value's type was made from. Following the value found
    // none there, nor anything it cannot see: the value is what the compiler cannot see.
    const typeOnly = !fns.length && !found.params.length ? this.typeOnlyCallee(call) : undefined;
    if (!unknown && typeOnly) unknown = typeOnly;
    if (!unknown) {
      if (!fns.length && !found.params.length) return undefined;
      if (fns.length === 1 && !found.params.length) {
        const declared = this.calleeFunction(node);
        if (declared && same(declared, fns[0]!)) return undefined;
      }
      this.spreadFunctions(call, fns, fixed);
      return { fixed };
    }
    // A function value the checker names none for: see `sink`.
    const declared = !fns.length && !found.params.length ? this.calleeFunction(node) : undefined;
    if (!fns.length && !found.params.length && !typeOnly &&
        !(declared && (this.isFunctionLiteral(declared) || declared.parent?.kind === this.kind.ObjectLiteralExpression)) && !this.changedHolder(unknown) &&
        !this.keptLost.has(keyOf(unknown)) && !this.hiddenByAny(unknown)) return undefined;
    this.reportUnresolved(call, unknown);
    return { fixed };
  }

  /**
   * The `const` object or list of the project a callee is read from (`cells` of `cells[key]`)
   * when some module changes what it holds (`cells.done = ...`, `Object.assign`, `import()`),
   * with where it does.
   */
  private changedHolder(unknown: Ast.Node): { writer: Ast.Node; holder: Ast.Node } | undefined {
    const k = this.kind;
    let holder: Ast.Node | undefined = this.skipOuter(unknown);
    for (let depth = 0; holder && depth < 8; depth++) {
      const name = holder.kind === k.Identifier ? holder : holder.kind === k.PropertyAccessExpression ? (holder as Ast.PropertyAccessExpression).name : undefined;
      const declared = name && this.declarationOf(name);
      const writer = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).name.kind === k.Identifier &&
        this.isConstName((declared as Ast.VariableDeclaration).name) ? this.host.listWriter(declared as Ast.VariableDeclaration) : undefined;
      if (writer) return { writer, holder };
      holder = holder.kind === k.PropertyAccessExpression || holder.kind === k.ElementAccessExpression || holder.kind === k.NonNullExpression
        ? this.skipOuter((holder as Ast.PropertyAccessExpression).expression) : undefined;
    }
    return undefined;
  }

  /**
   * A JSX element is a call of what its tag may be (`functionsRun`): `<Widget todo={todo} />`
   * with `const Widget = widgets[kind]`, a conditional, a `let`, a pick: what each component it
   * may render reads is spread on what the element passes it, or the tag the compiler cannot
   * follow is TACTIQL1055. Undefined for a tag that names one component (or an element).
   */
  private spreadTagged(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): { fixed: readonly number[]; tagged: true } | undefined {
    const k = this.kind;
    const tag = this.skipOuter(node.tagName);
    let provider: Sync.Type | undefined;
    // `<div>`, `<Item>` of a function declaration, `<Ctx.Provider>`, `<Ctx value={...}>`: what the checker names is what renders.
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
    // (A context's provider, also through a namespace import: no function of the project to choose from.)
    if (tag.kind === k.PropertyAccessExpression && ['Provider', 'Consumer'].includes((tag as Ast.PropertyAccessExpression).name.text)) return undefined;
    if (tag.kind === k.Identifier) {
      const declaration = this.declarationOf(tag);
      // A parameter too (`list.map((Read) => <Read todo={todo} />)`): any component its callers pass, not the one its type names.
      if (!declaration || (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter)) return undefined;
      if (declaration.kind === k.BindingElement && declaration.getSourceFile().fileName === this.file) {
        const binding = declaration as Ast.BindingElement;
        const variable = binding.parent?.parent;
        const source = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
        if (source && binding.name && !binding.initializer && this.nameOfProperty(binding.propertyName ?? binding.name) === 'Provider' &&
          this.isConstName(binding.name) && this.facts.isContext(this.typeAt(source))) provider = this.facts.providerValue(this.typeAt(tag));
      }
      // A `const` declared without a value (`declare const Bar: <T>(props: BarProps<T>) => JSX.Element`, as recharts 3 declares
      // its components): only a declaration can be one, so it is the one component its type names, as a declared function is.
      // (Typed any or unknown it may still be any component.)
      if (declaration.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer &&
        this.isConstName((declaration as Ast.VariableDeclaration).name) && this.facts.callSignaturesOf(this.typeAt(tag)).length > 0) return undefined;
    } else if (tag.kind !== k.PropertyAccessExpression) return undefined;
    else {
      // A member of a package's type typed as a component: the one component its type names, declared without code, as a
      // package's declared function is. (Typed any it may be any.) Of an object a package made of the data (`<table.FlexRender
      // cell={cell} />` of TanStack Table 9's `useTable`), it renders what that object was given: the cell, header or row it
      // hands back is the object's, whose columns are followed where it is made (`libraryKeys`), so nothing is said of it here.
      const member = this.symbolAt(tag);
      if (member && this.outOfSight(member.declarations) && !(this.typeAt(tag).flags & this.host.backend.sync.TypeFlags.Any) &&
        this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(tag))).length > 0) {
        // (The object's type is given the data's type: `ReactTable<TFeatures, Todo>`.)
        const owner = this.withoutNullish(this.typeAt(this.skipOuter((tag as Ast.PropertyAccessExpression).expression)));
        const given = [...owner.getAliasTypeArguments(), ...this.facts.typeArguments(owner)];
        return given.some((each) => this.facts.carried(each).length > 0) ? { fixed: [0], tagged: true } : undefined;
      }
    }
    if (this.facts.propertySymbol(this.withoutNullish(this.typeAt(tag)), 'Provider')) return undefined;
    if (!this.carriedAt(node).length && !node.attributes.properties.some((attribute) => {
      const expression = attribute.kind === k.JsxSpreadAttribute ? (attribute as Ast.JsxSpreadAttribute).expression
        : (attribute as Ast.JsxAttribute).initializer?.kind === k.JsxExpression ? ((attribute as Ast.JsxAttribute).initializer as Ast.JsxExpression).expression : undefined;
      if (!expression) return false;
      if (this.carriedAt(expression).length) return true;
      if (provider && attribute.kind === k.JsxAttribute && this.nameOfProperty((attribute as Ast.JsxAttribute).name) === 'value' &&
        this.plainSettings(expression, provider)) return false;
      return this.mayHoldSchema(expression) && !this.plainPropLiteral(expression);
    })) return undefined;
    const found = this.functionsRun(tag);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      // A value typed any passed for it (`<Show Read={passAny(A)} />`): any component, not the one the parameter's type names.
      unknown ??= binders.unknown ?? binders.untyped;
    }
    // A component written for `memo()` or a wrapper the compiler sees through, or one of the project's: as before.
    if (!unknown && fns.length <= 1) {
      const declared = this.calleeFunction(node);
      if (!fns.length || (declared && same(declared, fns[0]!))) return undefined;
    }
    // A higher-order component of the project that does not render what it wraps with the same props: its own error (see `unseen`).
    // (Unless the wrapper's code is in sight and the checker names a component of the project it does not make, which would be
    // taken for the one that renders: `passOnLast<typeof TextWidget>(TextWidget, DoneWidget)` of a function that may return another
    // argument. `memo(Card)`, `forwardRef(...)`, a wrapper declared without code: what renders is what it is given, as before.)
    if (unknown && this.wrapperOf(node.tagName)) {
      const wrapper = this.skipOuter((this.declarationOf(tag) as Ast.VariableDeclaration).initializer!) as Ast.CallExpression;
      const bodies = this.isExternalCall(wrapper) ? [] : this.calleeBodies(wrapper);
      const declared = bodies.length ? this.calleeFunction(node) : undefined;
      const made = declared && bodies.some((fn) =>
        fn.getSourceFile().fileName === declared.getSourceFile().fileName && fn.pos <= declared.pos && declared.end <= fn.end);
      if (!declared || made || this.transparentlyWrapped(wrapper)) return undefined;
    }
    if (unknown) {
      const text = this.text(node.tagName);
      this.unknownTags.set(node.getStart(this.sourceFile), text);
      const local = unknown.getSourceFile().fileName === this.file;
      const made = this.skipOuter(unknown);
      if (made.kind === k.CallExpression && this.unreadLoader(made as Ast.CallExpression)) {
        // `lazy(() => import(path))`: a loader the compiler cannot read (one it reads is followed, see `lazyComponent`).
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" loads it with a loader the compiler cannot read: ` +
          `${this.unreadLoaderWhy(made as Ast.CallExpression)}. The compiler reads a loader written in the call or in a \`const\`, ` +
          "`() => import('./Details')` (its default export), `.then((module) => module.Details)` or `({ default: module.Details })`, " +
          'and selects what the component reads in this query, as for a static import; the code still loads later. Write the loader ' +
          'that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id and start its own query there (`startQuery().todo({ id })`).',
          { recipe: 'write-loader-in-place' });
        return { fixed: [0], tagged: true };
      }
      const maker = made.kind === k.CallExpression ? this.skipOuter((made as Ast.CallExpression).expression) : undefined;
      if (maker && this.typeAt(maker).flags & this.host.backend.sync.TypeFlags.Any) {
        // What a function typed any returns (`passAny(flag ? A : B)`): any component.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but it is what "${this.shortText(maker)}" returns in "${local ? this.codeLine(unknown) : this.foreignText(unknown)}", and "${this.shortText(maker)}" ` +
          `is typed any here (${this.whyAny(maker)}): it may return any component. Give "${this.shortText(maker)}" a type, or render each component by its name ` +
          "where it is picked (`flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />`).", { recipe: 'render-typed-component' });
        return { fixed: [0], tagged: true };
      }
      if (made.kind === k.CallExpression && this.isExternalCall(made as Ast.CallExpression)) {
        // A library function made it from a function that does not take the props.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" is made by a library function from a function that does not take ` +
          'the props (a loader, say), which the compiler does not follow to the component. Import the component and render it by its name, ' +
          'or pass it the data from a component it renders by name.', { recipe: 'render-each-by-name' });
        return { fixed: [0], tagged: true };
      }
      const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"`;
      // (Picked from a list or object written out whose const is typed, `const steps: ComponentType<P>[] = [Owner, Summary]`:
      // the type lets it hold any component, so what is written in it is not taken for what it holds. Without the type it is.)
      const typedHolder = this.typedComponentHolder(node.tagName);
      if (typedHolder) {
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
            `query, but "${typedHolder.name}" is typed ${typedHolder.type}, which lets it hold any component of that type, so the compiler does not ` +
            `take the components written in it for the ones it holds. Drop the type, const ${typedHolder.name} = ${typedHolder.value}, and each of them is rendered.`,
          { recipe: 'drop-the-holder-type' });
        return { fixed: [0], tagged: true };
      }
      // (A provider a function of the project made with the context inside it: the context made at the module's top level.)
      const factory = this.contextFactoryWhy(node.tagName);
      if (factory) {
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see what reads the data given to "<${text}>": ${factory}.`, { recipe: 'context-at-module-level' });
        return { fixed: [0], tagged: true };
      }
      this.report('error', codes.callbackUnbound, node.tagName,
        `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
        `query, but ${made.kind === k.CallExpression ? `${what} is a component that call returns, which the compiler does not follow to every component it may return` : `${what} may be any component`}. Render each one by its name where it is ` +
        `picked (\`kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />\`), or pick it from an object or list of the project written out ` +
        `(\`const Widget = widgets[kind]\`).`, { recipe: 'render-each-by-name' });
      return { fixed: [0], tagged: true };
    }
    this.spreadEach(node, fns, [0]);
    return { fixed: [0], tagged: true };
  }

  /**
   * The file of another module of the project whose default export is an object written in the export
   * (`export default { summary: ... }`), where `name` is a member of what `receiver` is; undefined otherwise.
   */
  private defaultExportedObject(receiver: Ast.Node, name: string): string | undefined {
    const k = this.kind;
    const symbol = this.facts.propertySymbol(this.withoutNullish(this.typeAt(receiver)), name);
    const handle = symbol?.declarations?.[0];
    if (!handle || isExternalPath(handle.path) || handle.path === this.file) return undefined;
    const declared = handle.resolve();
    let object = declared?.parent;
    if (declared?.kind !== k.PropertyAssignment || object?.kind !== k.ObjectLiteralExpression) return undefined;
    while (object.parent && this.isWrapper(object.parent)) object = object.parent;
    return object.parent?.kind === k.ExportAssignment && !(object.parent as Ast.ExportAssignment).isExportEquals
      ? basename(declared.getSourceFile().fileName) : undefined;
  }

  /**
   * The const a component is picked from by a key (`steps[i]`, `widgets.done`, also through a const, `const Step =
   * steps[i]!`) where it is a list or object written out in this module and typed with an annotation: its name, the
   * type written, and the value. Undefined for anything else.
   */
  private typedComponentHolder(tag: Ast.Node): { name: string; type: string; value: string } | undefined {
    const k = this.kind;
    let picked = this.skipOuter(tag);
    // Each of the list in turn: `STEPS.map((Step) => <Step todo={todo} />)`.
    let each: Ast.Node | undefined;
    if (picked.kind === k.Identifier) {
      const declaration = this.declarationOf(picked);
      const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
      const call = fn && this.isFnNode(fn) && same((fn as Ast.FunctionLikeDeclaration).parameters[0], declaration) && fn.parent?.kind === k.CallExpression &&
        same((fn.parent as Ast.CallExpression).arguments[0], fn) ? fn.parent as Ast.CallExpression : undefined;
      const member = call ? this.calleeMember(call.expression) : undefined;
      if (member && ['map', 'flatMap', 'forEach', 'filter', 'find'].includes(member.name ?? '')) each = this.skipOuter(member.receiver);
      else if (declaration?.kind !== k.VariableDeclaration || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
      else picked = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
    }
    if (!each && picked.kind !== k.ElementAccessExpression && picked.kind !== k.PropertyAccessExpression) return undefined;
    const receiver = each ?? this.skipOuter((picked as Ast.PropertyAccessExpression).expression);
    if (receiver.kind !== k.Identifier) return undefined;
    const holder = this.declarationOf(receiver);
    if (holder?.kind !== k.VariableDeclaration || holder.getSourceFile() !== this.sourceFile || !this.isConstName((holder as Ast.VariableDeclaration).name)) return undefined;
    const { type, initializer } = holder as Ast.VariableDeclaration;
    const value = initializer && this.skipOuter(initializer);
    if (!type || (value?.kind !== k.ArrayLiteralExpression && value?.kind !== k.ObjectLiteralExpression)) return undefined;
    return { name: this.text(receiver), type: this.text(type), value: this.shortText(value) };
  }

  /** A context's destructured Provider can pass scalar settings and setters.
   * A structural view of a query object or a getter is not such a setting. */
  private plainSettings(expression: Ast.Node, expected: Sync.Type): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.ObjectLiteralExpression) return false;
    const { TypeFlags } = this.host.backend.sync;
    const setter = (type: Sync.Type) => {
      const calls = this.facts.callSignaturesOf(type);
      return calls.length > 0 && !this.checker.getPropertiesOfType(type).length && !this.checker.getIndexInfosOfType(type).length &&
        calls.every((s) => this.checker.getReturnTypeOfSignature(s).flags & TypeFlags.Void);
    };
    const target = this.withoutNullish(expected);
    return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
      const item = property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment;
      const name = this.nameOfProperty(item.name);
      const field = name && this.facts.propertyType(target, name);
      if (!field) return false;
      const value = this.skipOuter(property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : item.name);
      const given = this.typeAt(value);
      if (this.primitiveType(field)) {
        if (this.primitiveType(given)) return true;
        if (!(given.flags & TypeFlags.Any)) return false;
        const found = this.resolve(value);
        return !found.targets.length && !found.why;
      }
      return setter(field) && setter(given);
    });
  }

  /** A tree of literals can pass plain UI options to an unknown component without passing query objects. */
  protected plainPropLiteral(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return false;
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        return !!value && this.plainPropLiteral(value, depth + 1);
      });
    }
    if (!depth) return false;
    // A label such as <Message {...messages.title} /> is itself a value.
    // An unknown component can inspect its props, so check those too.
    if (node.kind === k.JsxSelfClosingElement) return (node as Ast.JsxSelfClosingElement).attributes.properties.every((attribute) => {
      if (attribute.kind !== k.JsxSpreadAttribute) {
        const init = (attribute as Ast.JsxAttribute).initializer;
        if (!init || init.kind === k.StringLiteral) return true;
        const value = init.kind === k.JsxExpression && (init as Ast.JsxExpression).expression;
        return !!value && this.plainPropLiteral(value, depth + 1);
      }
      const spread = this.skipOuter((attribute as Ast.JsxSpreadAttribute).expression);
      if (spread.kind === k.ObjectLiteralExpression) return this.plainPropLiteral(spread, depth + 1);
      if (spread.kind !== k.Identifier && spread.kind !== k.PropertyAccessExpression) return false;
      const type = this.typeAt(spread);
      if (!(type.flags & this.host.backend.sync.TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length ||
        this.carriedAt(spread).length || this.mayHoldSchema(spread)) return false;
      const found = this.resolve(spread);
      if (found.targets.length || found.why) return false;
      const properties = this.checker.getPropertiesOfType(type);
      return properties.length > 0 && this.facts.typesOfSymbols(properties).every((field) => this.primitiveType(field));
    });
    if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every(
      (element) => element.kind !== k.SpreadElement && this.plainPropLiteral(element, depth + 1));
    if (node.kind === k.ArrowFunction) {
      // A placeholder callback such as setLocale: () => undefined cannot hand out the data.
      const fn = node as Ast.ArrowFunction;
      if (fn.parameters.length) return false;
      if (fn.body.kind === k.Block) return (fn.body as Ast.Block).statements.length === 0;
      const body = this.skipOuter(fn.body);
      return this.primitiveOnly(body) || this.isGlobalObject(body, 'undefined');
    }
    if (this.primitiveOnly(node) || this.primitiveType(this.typeAt(node))) return true;
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file || declaration.kind !== k.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    // A local constant used only here cannot have had data added to it elsewhere.
    if (!variable.initializer || variable.name.kind !== k.Identifier ||
        !this.isConstName(variable.name) || this.isModuleLevel(variable)) return false;
    const init = this.skipOuter(variable.initializer);
    const literal = init.kind === k.CallExpression && this.libraryHook(init as Ast.CallExpression) === 'useMemo'
      ? this.skipOuter(this.memoized(init)) : init;
    if (literal.kind !== k.ArrayLiteralExpression && literal.kind !== k.ObjectLiteralExpression) return false;
    const symbol = this.symbolAt(variable.name);
    const uses = symbol && this.referencesTo(symbol).map((ref) => ref.resolve()).filter((use) => !same(use, variable.name));
    return uses?.length === 1 && same(uses[0], node) && this.plainPropLiteral(literal, depth + 1);
  }

  /** The expression a JSX element passes a prop in: its last attribute of that name, else the last spread (`{...props}`). */
  private jsxAttributeAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, name: string | undefined): Ast.Node | undefined {
    const k = this.kind;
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

  /** What a JSX element passes for a path of its props (`['todo']`, `['todo', 'author']`): the last attribute of that name, or what a spread before it holds there. */
  private jsxPassedAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, path: readonly string[]): Value {
    const k = this.kind;
    const [name, ...rest] = path;
    if (name === undefined) return EMPTY;
    let value: Value | undefined;
    let at: Ast.Node | undefined;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        const spread = (attribute as Ast.JsxSpreadAttribute).expression;
        const held = this.memberOf(this.resolve(spread), name, spread, undefined);
        if (held.targets.length) {
          value = value ? this.mergeLost([value, held]) : held;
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
      value = this.resolve(expression);
      at = expression;
    }
    if (!value || !at) return EMPTY;
    for (const segment of rest) {
      if (value.why && !value.targets.length) break;
      value = this.memberOf(value, segment, at, undefined);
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
  protected spreadEach(site: CallLike, fns: readonly FnNode[], fixed: readonly number[], argsFor?: (fn: FnNode, index: number) => Ast.Node[]): void {
    const k = this.kind;
    const call = this.isCallLike(site) ? site as Ast.CallExpression : undefined;
    // What the call passes a function's parameter `index`: its argument there, or as a `.call()`, `.apply()` or `.bind()` passes it.
    const argumentsFor = (fn: FnNode, index: number) => (argsFor ? argsFor(fn, index) : this.argumentsAt(call!, index));
    // (The parameters' types of every function, in one round trip.)
    if (call) this.prefetchTypes(fns.flatMap((fn) => fixed.map((index) => fn.parameters[Math.min(index, fn.parameters.length - 1)]).filter((parameter): parameter is Ast.ParameterDeclaration => !!parameter)));
    const seen = new Set<string>();
    for (const fn of fns) {
      const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!fixed.includes(slot.index)) continue;
        const value = call ? this.passedIn(argumentsFor(fn, slot.index), slot.path) : this.jsxPassedAt(site as Ast.JsxSelfClosingElement, slot.path);
        // The caller's own parameter, passed on below a member its type holds the data in (`<Read todo={todo} />` of `{ todo }:
        // { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`): its slot there is the caller's fragment.
        const targets = value.targets.length || !value.param ? value.targets : this.slotTarget(value.param);
        if (!targets.length) continue;
        // Inside `<Later>`: a part of its own for each component the tag may be (`<Read todo={todo} />` of `[Comments, Done].map((Read) => ...)`).
        const passed = !call && this.schema.canDefer && this.laterAround(site) ? this.jsxAttributeAt(site as Ast.JsxSelfClosingElement, slot.path[0]) : undefined;
        if (passed) this.addSpread(targets, slot, entry!, passed, site, true, this.functionName(fn) ?? entry!.name);
        else this.addSpread(targets, slot, entry!, site, site, true);
      }
      if (!call) {
        // A prop of a structural type (`{ todo: { done: boolean } }`) selects what its type names, for each component.
        for (const input of this.callInputs(site).inputs) {
          if (fn.body) this.checkErasedArgument(site, fn, input.expression, input.index, input.name);
          if (input.spread) {
            this.spreadEachSpread(site, fn, entry, input);
            continue;
          }
          const carried = this.carriedAt(input.expression).length > 0;
          const declared = this.expectedAt({ node: site, fn, entry }, input.index, input.name, input.expression);
          if (!declared) continue;
          // A prop typed with some of a schema type's fields that has no slot of the component's (it reads the prop where the
          // compiler does not follow it, see `projectionHeld`): what it reads of a whole schema object it holds is said where
          // the data is passed, as when the component is called by its own name (`sinkInput`). Also where what is passed is the
          // caller's own prop of such a type (`<Step todo={props.todo} />`), which carries no schema type of its own.
          const slotted = entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === input.name);
          const projected = !slotted && this.projectionHoldsWhole(declared);
          // One with slots that nothing the compiler can trace is passed for (`<Step todo={todo} />` of `this.props` in a class
          // component): said as for a prop that is the schema type itself (see `untracedProjection`).
          if (slotted && !carried && this.untracedProjection(input.expression)) {
            this.untraceable(input.expression, undefined);
            continue;
          }
          if (!carried && !projected) continue;
          const unseen = projected ? this.unseen({ node: site, fn, entry }, { index: input.index, name: input.name }) : undefined;
          this.sink(input.expression, this.constraintOf(declared), unseen);
        }
        continue;
      }
      for (const index of fixed) {
        const parameter = fn.parameters[Math.min(index, fn.parameters.length - 1)];
        if (!parameter || (index >= fn.parameters.length && !parameter.dotDotDotToken)) continue;
        let declared = this.constraintOf(this.typeAt(parameter));
        if (parameter.dotDotDotToken) declared = this.facts.isList(declared) ? this.listItemTypes(declared)[0] ?? declared : declared;
        if (fn.body) for (const arg of argumentsFor(fn, index)) {
          if (arg.kind !== k.SpreadElement) this.checkErasedArgument(call, fn, arg, index);
        }
        // A parameter typed `any` of one of them (`flag ? show : showAny`): TACTIQL1160, as where it is called by name (see `sinkInput`).
        if (declared.flags & this.host.backend.sync.TypeFlags.Any && fn.body) {
          for (const arg of argumentsFor(fn, index)) {
            if (arg.kind !== k.SpreadElement && this.carriedAt(arg).length) this.anyParameter({ node: call, fn, entry }, index, arg);
          }
          continue;
        }
        // A parameter of a schema type gets a fragment (above); one typed by what it reads selects that.
        if (this.facts.direct(this.withoutNullish(declared)).length || this.isLoose(declared)) continue;
        for (const arg of argumentsFor(fn, index)) {
          if (arg.kind === k.SpreadElement || !this.carriedAt(arg).length) continue;
          this.sink(arg, declared, undefined);
        }
      }
    }
  }

  /**
   * A spread on an element whose tag is one of several components or a name the compiler resolves through a value
   * (`<Step {...props} />` of `const Step = StepWrapped`): each member it passes, as `spreadPassThrough` does for a tag
   * called by its own name. The slots' fragments are spread above (`spreadEach`); here, a member with a slot that nothing
   * traceable is passed for (`{...this.props}` in a class component), and a member typed with some of a schema type's
   * fields the component has no slot for (it reads it out of sight, see `projectionHeld`), are said where they are passed.
   */
  private spreadEachSpread(site: CallLike, fn: FnNode, entry: Entry | undefined, input: Input): void {
    const context: SinkContext = { node: site, fn, entry };
    const expected = this.expectedAt(context, input.index, undefined, input.expression);
    const wanted = expected && !this.isLoose(expected) ? this.withoutNullish(this.constraintOf(expected)) : undefined;
    if (!wanted) return;
    const given = this.withoutNullish(this.typeAt(input.expression));
    let value: Value | undefined;
    for (const property of this.checker.getPropertiesOfType(given)) {
      const name = property.name;
      const want = this.facts.propertyType(wanted, name);
      if (!want) continue;
      const type = this.facts.propertyType(given, name);
      const carried = type ? this.facts.carried(type) : [];
      const slotted = !!entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === name);
      const projected = !slotted && this.projectionHoldsWhole(want);
      if (!projected && !(slotted && (carried.length || this.projectionHoldsWhole(want)))) continue;
      value ??= this.resolve(input.expression);
      let member: Value;
      if (value.param && !value.members?.has(name)) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
        member = carried.length ? { targets: this.slotTarget(path) } : { targets: EMPTY.targets, param: path };
      } else {
        member = this.memberOf(value, name, input.expression, undefined);
      }
      if (slotted) {
        if (member.targets.length || member.param || member.members || member.lazy || member.why === REPORTED || this.madeHere(input.expression)) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
          `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly after the spread.`, { recipe: 'pass-explicitly' });
        continue;
      }
      this.sinkValue(member, want, input.expression, this.unseen(context, { index: input.index, name }));
    }
  }

  /**
   * For `reportUnresolved`: a name of a `const` of this module that holds an object or list written out and is declared with
   * a type (`Record<string, (todo: Todo) => string>`), with that type, the name of its first member and whether it is a list.
   */
  private typedHolder(node: Ast.Node): { name: string; type: string; key: string; list: boolean } | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (!variable.type || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    const value = this.skipOuter(variable.initializer);
    if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return undefined;
    const first = value.kind === k.ObjectLiteralExpression ? (value as Ast.ObjectLiteralExpression).properties[0] : undefined;
    const named = first && first.kind !== k.SpreadAssignment ? (first as Ast.PropertyAssignment).name : undefined;
    const key = named?.kind === k.Identifier ? this.text(named) : 'key';
    return { name: this.text(variable.name), type: this.text(variable.type), key, list: value.kind === k.ArrayLiteralExpression };
  }

  /** TACTIQL1055 for a call with schema data of a callee that may be a function the compiler does not find. */
  protected reportUnresolved(call: Ast.CallExpression | Ast.TaggedTemplateExpression, unknown: Ast.Node): void {
    const calleeNode = call.kind === this.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
    const callee = this.text(calleeNode);
    const local = unknown.getSourceFile().fileName === this.file;
    const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
    const returned = this.skipOuter(unknown);
    if (returned.kind === this.kind.Constructor) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `The constructor at ${what} can return a different object, so the compiler cannot see which method "${callee}" runs or add its reads to the query. ` +
        'Initialize the instance in the constructor and let it return normally, or call the function that reads the data by name.',
        { recipe: 'declare-method-in-class' });
      return;
    }
    if (this.hiddenByAny(unknown) || (same(this.calleeMember(calleeNode)?.receiver, unknown) && this.isLoose(this.withoutNullish(this.typeAt(unknown))))) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `The type of ${what} does not say which method "${callee}" runs. A cast can hide a different implementation and its reads. ` +
        'Create an instance of the class that declares the method, or call the function that reads the data by name.',
        { recipe: 'declare-method-in-class' });
      return;
    }
    // A member written onto a value, or a prototype set on one, with what the compiler does not follow (see `writtenMembers`).
    const written = this.memberWrite(returned);
    // `C.prototype.render = f` in a function given `C: any`: the class it writes onto cannot be told.
    const onto = written && returned.kind !== this.kind.CallExpression ? this.calleeMember(returned)?.receiver
      : written ? (returned as Ast.CallExpression).arguments[0] : undefined;
    const prototypeOf = onto && this.calleeMember(this.skipOuter(onto))?.name === 'prototype' ? this.calleeMember(this.skipOuter(onto))!.receiver : undefined;
    if (written && prototypeOf && this.isLoose(this.withoutNullish(this.typeAt(prototypeOf)))) {
      const name = prototypeOf.getSourceFile().fileName === this.file ? this.text(prototypeOf) : this.foreignText(prototypeOf);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} writes "${written}" onto the prototype of "${name}", whose type says nothing (\`any\`), so it may be this class's. ` +
        `Give "${name}" the type of the classes it is given (\`${name}: typeof View\`), or declare the method in a class and make an instance of it ` +
        '(`class Done extends View { override render(todo: Todo) { ... } }`).', { recipe: 'declare-method-in-class' });
      return;
    }
    if (written) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} ${written === PROTOTYPE ? 'sets the prototype of a value it may be called on to one' : `writes "${written}" onto a value it may be called on with a value`} ` +
        'the compiler does not follow. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
        '`new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // `r.render = external`: a value written onto the member called, which the compiler cannot tell the function of.
    const assignment = this.writtenOnto(unknown);
    if (assignment) {
      const at = local ? `\`${this.codeLine(assignment)}\` at line ${this.lineOf(assignment)}` : `\`${this.foreignText(assignment)}\` (${this.host.position(assignment)})`;
      const value = returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `what ${what} returns, which the compiler does not follow to every function it may return`
        : `${what}, which may be any function`;
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${at} puts there ${value}, and this call may run it. Declare the method in a class and make an instance of it ` +
        '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or write a function there the compiler ' +
        'sees, one written out or named (`r.render = renderDone`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // What a Map, a ref or state keeps, lost where it is changed or handed on (see `lostKept`).
    const kept = this.keptLost.get(keyOf(unknown));
    if (kept) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${kept}. Keep a key there instead, and pick the function from an object written out: ` +
        '`const renders = { text: renderText, done: renderDone }`, `renders[kind](todo)`.', { recipe: 'keep-a-key' });
      return;
    }
    const { writer, holder } = this.changedHolder(unknown) ?? {};
    if (writer && holder) {
      // (A list another module returns: `return shared` there.)
      const name = holder.getSourceFile().fileName === this.file ? this.text(holder) : this.foreignText(holder);
      // (Declared under a type of its own, `Record<string, (t: Todo) => string>`, and picked from by any key: written out
      // under that type, its functions are still not taken from there (see `typedHolder`), so the fix says all of it at once.)
      const declaration = holder.kind === this.kind.VariableDeclaration ? holder : holder.parent?.kind === this.kind.VariableDeclaration ? holder.parent
        : holder.kind === this.kind.Identifier ? this.declarationOf(holder) : undefined;
      const declared = declaration?.kind === this.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      const picked = this.skipOuter(calleeNode);
      const key = picked.kind === this.kind.ElementAccessExpression ? this.skipOuter((picked as Ast.ElementAccessExpression).argumentExpression) : undefined;
      const anyKey = key && key.kind !== this.kind.StringLiteral && key.kind !== this.kind.NumericLiteral ? this.text(key) : undefined;
      const typename = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments.map((argument) => this.carriedAt(argument)[0]).find((each) => !!each) : undefined;
      const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
      const typed = declared?.type && declared.getSourceFile().fileName === this.file && this.isConstName(declared.name)
        ? `, without its type (${this.text(declared.type)}) and with each function's parameter typed instead ` +
          `(\`const ${name} = { key: (${parameter}) => ... }\`)` + (anyKey ? `, pick ${name}[${anyKey} as keyof typeof ${name}],` : ',')
        : '';
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${this.changedAt(name, writer, false)}. Write every function where "${name}" is declared${typed} and have no module change it ` +
        `(\`{ ...${name}, key: other }\` makes another object instead).`, { recipe: 'write-holder-out' });
      return;
    }
    // A factory that calls itself (`deep(n - 1)` in `deep`): followed so many calls deep, then this.
    // A const of this module written out under a type of its own that lets it hold any function (`const columns:
    // Record<string, (todo: Todo) => string> = { ... }`): what is written there is not all it may hold, so its functions are
    // not taken from there. Iterating it as the advice below says is what the code does already: the type is the cause.
    const typed = local ? this.typedHolder(returned) : undefined;
    if (typed) {
      const passed = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
      const args = passed.length ? passed.map((argument) => this.text(argument)).join(', ') : '...';
      const typename = passed.map((argument) => this.carriedAt(argument)[0]).find((each) => !!each);
      const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
      this.report('error', codes.callbackUnbound, calleeNode,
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
    const member = this.calleeMember(calleeNode);
    const exported = member?.receiver && member.name ? this.defaultExportedObject(member.receiver, member.name) : undefined;
    if (exported) {
      const name = this.text(member!.receiver);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but "${name}" is the object ${exported} exports as default, written in the export, and the compiler takes the functions of ` +
        `another module's object from the const it is declared in. Declare it in a const there and export that: \`const ${name} = { ... }; export default ${name};\`.`,
        { recipe: 'const-before-export' });
      return;
    }
    const own = returned.kind === this.kind.CallExpression && !this.isExternalCall(returned as Ast.CallExpression)
      ? this.calleeBodies(returned as Ast.CallExpression).find((fn) => fn.getSourceFile() === returned.getSourceFile() && fn.pos <= returned.pos && returned.end <= fn.end)
      : undefined;
    const iterated = !this.isFunctionLiteral(unknown) && !this.isListValue(returned) && this.isIterable(returned) &&
      !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(returned))).length;
    const why = this.isFunctionLiteral(unknown)
      ? `the function ${what} gets it from the call it is handed to, which the compiler does not follow back to what is passed`
      : iterated
        ? `what ${what} hands out when iterated is out of sight (the compiler follows the items of a list or a \`const\` Map written out that only reads use)`
      : own
        ? `${what} is a call of "${this.functionName(own) ?? 'the function'}" in itself, and the compiler follows what a call returns only ${CALLS_DEEP} calls deep`
      : returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `${what} is a function that call returns, which the compiler does not follow to every function it may return`
        : `${what} may be any function`;
    this.report('error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${why}. Call each function by its name, or where the list or object of the project that holds them is iterated: ` +
      '`columns.map((column) => column.cell(todo))`, `Object.values(cells).map((cell) => cell(todo))`, `cells[key](todo)`.', { recipe: 'call-function-list' });
  }
}
