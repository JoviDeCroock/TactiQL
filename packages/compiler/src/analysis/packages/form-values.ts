/**
 * Forms a package makes of schema data (react-hook-form, TanStack Form): which hook makes one, the paths its fields
 * are registered under, and the data a submit handler is given back.
 */
import { getNullableType, isListType } from 'graphql';
import type { FnNode, FormKey, FormUses, Input, SinkContext, Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { EMPTY, HOOKS_THAT_DO_NOT_THROW, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, primitiveOnly, signatureOf, typeAt } from '../checker-access.ts';
import { isFnNode, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { libraryHook } from '../hoisting/quiet-code.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { listItemTypes, unionMembers } from './row-types.ts';
import { heldTypenames, partOfSchemaType } from '../resolution/loose-values.ts';
import { isAssignment, isConstName } from '../bindings/assignments.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { mayBeProjectFunction } from '../callbacks/function-values.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { shortText } from '../provenance.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { isDependencyList } from '../bindings/held-state.ts';
import { usesOf } from '../argument-sites.ts';
import { mergeValues, resolve, union } from '../resolution/traced-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { memberOf } from '../resolution/member-types.ts';
import { mayCarry, writtenAnew } from '../resolution/object-members.ts';
import { keyExample, selectPath, selectWritten, unseenFields, unseenNote } from './unnamed-fields.ts';
import { isPlainOperand } from './sinks.ts';
import { outermost } from '../owners/comparators.ts';

// ---------------------------------------------------------------------------
// Forms a package makes of schema data (react-hook-form's `useForm`)
// ---------------------------------------------------------------------------

/**
 * Whether a call of a package makes a form of the data it is given or later takes (react-hook-form's `useForm`): a
 * generic function of code out of sight whose result is an object type written out (not a class nor an interface), that
 * holds no data as a plain member (`{ data: T }` gives it back where it is read, see `consumedWhole`), and has a method
 * that gives data back with no argument (`getValues(): T`). Its methods take the paths of the fields the code shows
 * (`register('text')`) and give back the values, at a path or whole: what the form reads of the data is what those
 * name (see `formUses`), and what it gives back is followed where it is read (see `formValue`).
 */
/**
 * Whether this module may make a package's form: it imports from react-hook-form, or from a package that depends on it
 * (a kit that hands on its `useForm`), by name, by a relative path into it, or by an alias that may lead to one, by the
 * imports' text and `formImports` (the program's files and package.json files, path arithmetic), so a module that
 * imports none, and every module of a program without react-hook-form, asks the checker nothing for the form rule.
 * (react-hook-form's hook re-exported by a module of the app's own package and called here is not followed as a form:
 * what it is given stays TACTIQL1352, see `libraryAny`.)
 */
function formsPossible(mod: ModuleAnalysis): boolean {
  if (mod.formsGate !== undefined) return mod.formsGate;
  const k = mod.kind;
  const specifiers: string[] = [];
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    // (One that imports only types opens it too: a form's method typed by it may be handed here.)
    if (!declaration.importClause || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
    specifiers.push((declaration.moduleSpecifier as Ast.StringLiteral).text);
  }
  mod.formsGate = specifiers.length > 0 && mod.host.formImports(mod.sourceFile.fileName, specifiers);
  return mod.formsGate;
}

function formMade(mod: ModuleAnalysis, node: Ast.Node): boolean {
  if (node.kind !== mod.kind.CallExpression || !formsPossible(mod)) return false;
  const key = keyOf(node);
  const known = mod.formsMade.get(key);
  if (known !== undefined) return known;
  const made = formMadeUncached(mod, node as Ast.CallExpression);
  mod.formsMade.set(key, made);
  return made;
}

function formMadeUncached(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const k = mod.kind;
  const signature = signatureOf(mod, call);
  if (mod.checker.isUnknownSignature(signature) || !signature.declaration) return false;
  const path = signature.declaration.path;
  if (!isExternalPath(path) || path === mod.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
  const declaration = signature.declaration.resolve();
  if (!declaration || !(mod.facts.declaredSignature(declaration).typeParameters ?? []).length) return false;
  const callee = skipOuter(mod, call.expression);
  if (libraryHook(mod, call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, typeAt(mod, call));
  if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || mod.facts.isList(type) ||
    mod.facts.callSignaturesOf(type).length || mod.facts.direct(type).length) return false;
  // What it gives back with no argument (`getValues(): T`), whose members the paths name.
  const properties = mod.checker.getPropertiesOfType(type);
  let names: Set<string> | undefined;
  for (const property of properties) {
    const member = withoutNullish(mod, mod.checker.getTypeOfSymbol(property));
    const signatures = mod.facts.callSignaturesOf(member);
    if (!signatures.length) {
      if (dataTypenames(mod, member).length || (mod.facts.isList(member) && listItemTypes(mod, member).some((item) => dataTypenames(mod, withoutNullish(mod, item)).length))) return false;
      continue;
    }
    for (const each of signatures) {
      if (each.parameters.length) continue;
      const given = withoutNullish(mod, mod.checker.getReturnTypeOfSignature(each));
      if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.callSignaturesOf(given).length || mod.facts.isList(given)) continue;
      const members = mod.checker.getPropertiesOfType(given).map((each) => each.name);
      if (members.length && formHolds(mod, given, 0, new Set())) names = new Set(members);
    }
  }
  if (!names) return false;
  // A method that takes a path of them (`register<TFieldName extends FieldPath<T>>(name: TFieldName)`): the form reads its
  // data by the paths the code gives it.
  const known = names;
  return properties.some((property) => mod.facts.callSignaturesOf(withoutNullish(mod, mod.checker.getTypeOfSymbol(property))).some((each) =>
    each.parameters.some((_, at) => formPathType(mod, mod.facts.parameterType(each, at), known))));
}

/** A type of paths (`FieldPath<Todo>`, or a type parameter constrained to it): string literals and templates, one of whose first steps is a member of `names`. */
function formPathType(mod: ModuleAnalysis, type: Sync.Type, names: ReadonlySet<string>): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, [constraintOf(mod, withoutNullish(mod, type))]);
  return members.length > 1 && members.every((member) => !!(member.flags & (TypeFlags.StringLiteral | TypeFlags.TemplateLiteral))) &&
    members.some((member) => !!(member.flags & TypeFlags.StringLiteral) && String((member as Sync.LiteralType).value).includes('.') &&
      names.has(String((member as Sync.LiteralType).value).split('.')[0]!));
}

/**
 * Whether a value of a type a form gives may hold schema data: it is the data (or a copy of it), a list of it, `any` or
 * `unknown` (which may be anything), or an object with a member that may, 5 levels deep. Not a function.
 */
function formHolds(mod: ModuleAnalysis, type: Sync.Type, depth: number, seen: Set<number>): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const own = withoutNullish(mod, type);
  if (seen.has(own.id) || depth > 5) return false;
  seen.add(own.id);
  if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
  if (own.flags & TypeFlags.Union) return (own as Sync.UnionOrIntersectionType).getTypes().some((member) => formHolds(mod, member, depth, seen));
  if (dataTypenames(mod, own).length) return true;
  if (!(own.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.callSignaturesOf(own).length) return false;
  if (mod.facts.isList(own) || mod.checker.isTupleType(own)) return listItemTypes(mod, own).some((item) => formHolds(mod, item, depth + 1, seen));
  if (mod.checker.getIndexInfosOfType(own).some((info) => formHolds(mod, info.valueType, depth + 1, seen))) return true;
  return mod.checker.getPropertiesOfType(own).some((property) => formHolds(mod, mod.checker.getTypeOfSymbol(property), depth + 1, seen));
}

/** Whether a type holds no object: strings, numbers, booleans, null and undefined, and unions of them. */
function plainType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const loose = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive |
    TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
  return unionMembers(mod, [type]).every((member) => !(member.flags & loose));
}

/**
 * The schema types a type is, as data: itself (`Todo`), or a copy of it that keeps its fields (`DeepPartial<Todo>`), or a
 * copy of such a copy (`Readonly<DeepPartial<Todo>>`): an object type whose alias is given one, every member of which is
 * a field of it.
 */
function dataTypenames(mod: ModuleAnalysis, type: Sync.Type, depth = 0): readonly string[] {
  const direct = mod.facts.direct(type);
  if (direct.length) return direct;
  const part = partOfSchemaType(mod, type);
  const { TypeFlags } = mod.host.backend.sync;
  if (part.length || depth > 3 || !(type.flags & TypeFlags.Object)) return part;
  const source = type.getAliasTypeArguments()[0];
  let typenames = source ? dataTypenames(mod, withoutNullish(mod, source), depth + 1) : [];
  // (A copy with no alias left, as a conditional type resolves it: by the `__typename` it keeps, `"Todo" | undefined`.)
  if (!typenames.length) {
    const typename = mod.checker.getPropertyOfType(type, '__typename');
    const named = typename ? unionMembers(mod, [withoutNullish(mod, mod.checker.getTypeOfSymbol(typename))]) : [];
    typenames = named.length && named.every((member) => member.flags & TypeFlags.StringLiteral && mod.schema.isComposite(String((member as Sync.LiteralType).value)))
      ? named.map((member) => String((member as Sync.LiteralType).value)) : [];
  }
  if (!typenames.length) return [];
  const fields = mod.checker.getPropertiesOfType(type).filter((property) => property.name !== '__typename');
  return fields.length && fields.every((property) => typenames.every((typename) => mod.schema.field(typename, property.name))) ? typenames : [];
}

/**
 * The form an expression is, or a part of (`form`, `form.control`, `register` of `const { register } = useForm(...)`,
 * a `const` of one): the call that made it, and the names from it to the part.
 */
function formPart(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): { made: Ast.CallExpression; path: string[] } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (depth > 6) return undefined;
  if (formMade(mod, node)) return { made: node as Ast.CallExpression, path: [] };
  if (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    if (access.name.kind !== k.Identifier) return undefined;
    const base = formPart(mod, access.expression, depth + 1);
    return base && { made: base.made, path: [...base.path, access.name.text] };
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  if (declaration.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || !variable.initializer) return undefined;
    return formPart(mod, variable.initializer, depth + 1);
  }
  if (declaration.kind !== k.BindingElement || !isConstName(mod, (declaration as Ast.BindingElement).name!)) return undefined;
  const path: string[] = [];
  let element: Ast.Node = declaration;
  while (element.kind === k.BindingElement) {
    const binding = element as Ast.BindingElement;
    if (binding.dotDotDotToken || element.parent?.kind !== k.ObjectBindingPattern) return undefined;
    const name = nameOfProperty(mod, binding.propertyName ?? binding.name);
    if (name === undefined) return undefined;
    path.unshift(name);
    element = element.parent.parent!;
  }
  if (element.kind !== k.VariableDeclaration || !(element as Ast.VariableDeclaration).initializer) return undefined;
  const base = formPart(mod, (element as Ast.VariableDeclaration).initializer!, depth + 1);
  return base && { made: base.made, path: [...base.path, ...path] };
}

/**
 * A call or element of a package given a part of a form beside the path it takes (`useWatch({ control, name: 'tags' })`,
 * `<Controller control={control} name="done" render={...} />`): the form, and the part it is given.
 */
function formHook(mod: ModuleAnalysis, node: Ast.Node): { made: Ast.CallExpression; part: Ast.Node } | undefined {
  const k = mod.kind;
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    if (formMade(mod, call) || formPart(mod, call.expression) || mayBeProjectFunction(mod, call.expression) || !isExternalCall(mod, call)) return undefined;
    for (const argument of call.arguments) {
      const inner = skipOuter(mod, argument);
      if (inner.kind !== k.ObjectLiteralExpression) continue;
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        const part = value && formPart(mod, value);
        if (part) return { made: part.made, part: value! };
      }
    }
    return undefined;
  }
  if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
  const element = node as Ast.JsxOpeningLikeElement;
  if (mayBeProjectFunction(mod, element.tagName)) return undefined;
  for (const attribute of element.attributes.properties) {
    if (attribute.kind !== k.JsxAttribute) continue;
    const initializer = (attribute as Ast.JsxAttribute).initializer;
    const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
    const part = value && formPart(mod, value);
    if (part) return { made: part.made, part: value };
  }
  return undefined;
}

/** The values handed to a call or element, but `except`: its arguments, or its attributes' values. */
function formSiteValues(mod: ModuleAnalysis, site: Ast.Node, except: Ast.Node | undefined): Ast.Node[] {
  const k = mod.kind;
  if (site.kind === k.CallExpression) return (site as Ast.CallExpression).arguments.filter((argument) => !except || !same(argument, except));
  const out: Ast.Node[] = [];
  for (const attribute of (site as Ast.JsxOpeningLikeElement).attributes.properties) {
    if (attribute.kind !== k.JsxAttribute) continue;
    const initializer = (attribute as Ast.JsxAttribute).initializer;
    const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
    if (value && (!except || !same(value, except))) out.push(value);
  }
  return out;
}

/**
 * The paths written in a value handed where a form takes one (`'text'`, `` `tags.${at}` ``, `['author.name']`, the
 * members of an options object), each as its steps with where it is written: a step the program fills in between two
 * others (`comments.${i}.body`) is an item of a list there, and dropped. A value known only when the program runs
 * goes to `runtime`, said where its type takes a path (see `formInput`). `depth`: the consts it was written through, `from`: the first of them. Functions are not looked into: what they are
 * given is followed where they read it (see `formValue`).
 */
function formKeys(mod: ModuleAnalysis, node: Ast.Node, keys: FormKey[], runtime: Ast.Node[], depth: number, from?: Ast.Node): void {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  // (Through more consts than are followed: known only when the program runs, for all the compiler sees.)
  if (depth > 8) return void runtime.push(from ?? inner);
  if (inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral) {
    keys.push({ path: (inner as Ast.StringLiteral).text.split('.'), at: inner });
    return;
  }
  if (inner.kind === k.TemplateExpression) {
    const template = inner as Ast.TemplateExpression;
    const text = [template.head.text, ...template.templateSpans.map((span) => span.literal.text)].join('\u0000');
    const steps = text.split('.');
    if (steps[0]!.includes('\u0000') || steps.some((step) => step !== '\u0000' && step.includes('\u0000'))) runtime.push(inner);
    else keys.push({ path: steps.filter((step) => step !== '\u0000'), at: inner });
    return;
  }
  if (inner.kind === k.ConditionalExpression) {
    formKeys(mod, (inner as Ast.ConditionalExpression).whenTrue, keys, runtime, depth, from);
    formKeys(mod, (inner as Ast.ConditionalExpression).whenFalse, keys, runtime, depth, from);
    return;
  }
  if (inner.kind === k.ArrayLiteralExpression) {
    for (const element of (inner as Ast.ArrayLiteralExpression).elements) formKeys(mod, element, keys, runtime, depth, from);
    return;
  }
  if (inner.kind === k.ObjectLiteralExpression) {
    for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.PropertyAssignment) formKeys(mod, (property as Ast.PropertyAssignment).initializer, keys, runtime, depth, from);
      else if (property.kind === k.ShorthandPropertyAssignment) formKeys(mod, (property as Ast.ShorthandPropertyAssignment).name, keys, runtime, depth, from);
      else if (property.kind === k.SpreadAssignment) runtime.push((property as Ast.SpreadAssignment).expression);
    }
    return;
  }
  if (isFnNode(mod, inner) || primitiveOnly(mod, inner) && inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression &&
    inner.kind !== k.ElementAccessExpression && inner.kind !== k.CallExpression) return;
  // A `const` of this module written as a path: what it is written as.
  if (inner.kind === k.Identifier) {
    const declaration = declarationOf(mod, inner);
    if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === mod.file &&
      isConstName(mod, (declaration as Ast.VariableDeclaration).name) && (declaration as Ast.VariableDeclaration).initializer) {
      formKeys(mod, (declaration as Ast.VariableDeclaration).initializer!, keys, runtime, depth + 1, from ?? inner);
      return;
    }
  }
  if (formPart(mod, inner)) return;
  runtime.push(inner);
}

/**
 * How a form is used in this module (see `formMade`): the data it is given, where it is made (`defaultValues`,
 * `values`) and to its methods (`reset(todo)`); the paths its methods and the hooks given a part of it take; and the
 * first place it, or its values, go where the compiler does not follow them: a package's element given it whole
 * (`<FormProvider {...form}>`), a function of the app given it, a hook's result or a ref it is kept in, a function of
 * the options that is given the values and is not written there (a `resolver`), a function that gives the data
 * (`defaultValues: async () => todo`).
 */
function formUses(mod: ModuleAnalysis, made: Ast.CallExpression): FormUses {
  const key = keyOf(made);
  const known = mod.forms.get(key);
  if (known) return known;
  const uses: FormUses = { data: [], keys: [], runtime: [], leaves: undefined, returned: [] };
  mod.forms.set(key, uses);
  const k = mod.kind;
  const leave = (at: Ast.Node, where: string) => {
    uses.leaves ??= { at, where };
  };
  // What the call that makes it is given: the data, and functions of its options.
  for (const argument of made.arguments) {
    const inner = skipOuter(mod, argument);
    if (inner.kind !== k.ObjectLiteralExpression) {
      if (heldTypenames(mod, typeAt(mod, argument)).length) leave(argument, `it is made with "${shortText(mod, argument)}", whose members the compiler does not follow there`);
      continue;
    }
    for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        if (heldTypenames(mod, typeAt(mod, (property as Ast.SpreadAssignment).expression)).length) {
          leave(property, `it is made with the members of "${shortText(mod, (property as Ast.SpreadAssignment).expression)}", which the compiler does not follow there`);
        }
        continue;
      }
      const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
        : property.kind === k.MethodDeclaration ? property : undefined;
      if (!value || name === undefined) continue;
      const written = skipOuter(mod, value);
      if (isFnNode(mod, written)) {
        // A function that gives the data (`defaultValues: async () => todo`): what it returns is not followed there.
        const returned = (written as FnNode).body ? returnsOf(mod, written as FnNode).filter((node) => heldTypenames(mod, typeAt(mod, node)).length > 0) : [];
        if (returned.length) {
          uses.returned.push(...returned);
          leave(written, `"${shortText(mod, returned[0]!)}" is given to the form by the function at "${name}", whose result the compiler does not follow there`);
        }
        continue;
      }
      const type = withoutNullish(mod, typeAt(mod, value));
      const signatures = mod.facts.callSignaturesOf(type);
      if (signatures.length) {
        // A function of the options given the values, not written there (`resolver`, `zodResolver(schema)`).
        if (signatures.some((each) => each.parameters.some((_, at) => heldTypenames(mod, withoutNullish(mod, mod.facts.parameterType(each, at))).length > 0))) {
          leave(value, `the form gives its values to its ${name} "${shortText(mod, value)}", which may read any field of them where the compiler does not follow it`);
        }
        continue;
      }
      if (heldTypenames(mod, type).length) uses.data.push({ node: value, prefix: [] });
    }
  }
  let use: Ast.Node = made;
  while (use.parent && isWrapper(mod, use.parent)) use = use.parent;
  formUse(mod, use, [], uses, leave, 0);
  return uses;
}

/** For `formUses`: a use of a form or of a part of it, at `path` below the form. */
function formUse(mod: ModuleAnalysis, node: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
  const k = mod.kind;
  if (depth > 6) return leave(node, `it is handed on further than the compiler follows`);
  let at = node;
  const steps = [...path];
  for (;;) {
    while (at.parent && isWrapper(mod, at.parent)) at = at.parent;
    // A value the form gives back (`formState.defaultValues`), or one that holds no data (`formState.isDirty`): read as
    // the ordinary rules say (see `formValue`).
    if (steps.length && !mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, at))).length &&
      (plainType(mod, typeAt(mod, at)) || dataTypenames(mod, withoutNullish(mod, typeAt(mod, at))).length)) return;
    const parent = at.parent;
    if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at) &&
      (parent as Ast.PropertyAccessExpression).name.kind === k.Identifier &&
      !(parent.parent && isAssignment(mod, parent.parent) && same((parent.parent as Ast.BinaryExpression).left, parent))) {
      steps.push((parent as Ast.PropertyAccessExpression).name.text);
      at = parent;
      continue;
    }
    break;
  }
  const parent = at.parent;
  if (!parent) return;
  // A method of the form called: the paths it is given, and the data (`reset(todo)`).
  if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, at) && steps.length) {
    const call = parent as Ast.CallExpression;
    const data = call.arguments.filter((argument) => !isFnNode(mod, skipOuter(mod, argument)) && heldTypenames(mod, typeAt(mod, argument)).length > 0);
    const keys: FormKey[] = [];
    for (const argument of call.arguments) if (!data.includes(argument)) formKeys(mod, argument, keys, uses.runtime, 0);
    uses.keys.push(...keys);
    const prefix = formPrefix(mod, keys);
    for (const node of data) uses.data.push({ node, prefix });
    formHandlers(mod, call, undefined, leave);
    return;
  }
  // A hook's list of dependencies, which React compares and never calls.
  if (isDependencyList(mod, parent)) return;
  if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
    return formBinding(mod, (parent as Ast.VariableDeclaration).name, steps, uses, leave, depth + 1);
  }
  // Given to a package's call or element beside the path it takes (`useWatch({ control, name: 'tags' })`).
  let site: Ast.Node | undefined;
  let part: Ast.Node | undefined;
  if (parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at))) {
    let holder: Ast.Node = parent.parent!;
    while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    if (holder.parent?.kind === k.CallExpression && (holder.parent as Ast.CallExpression).arguments.some((argument) => same(argument, holder))) {
      site = holder.parent;
      part = holder;
    }
  } else if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
    site = parent.parent.parent?.parent;
    part = at;
  }
  if (site && formHook(mod, site)) {
    const found = uses.keys.length + uses.runtime.length;
    for (const value of formSiteValues(mod, site, site.kind === k.CallExpression ? undefined : part)) formKeys(mod, value, uses.keys, uses.runtime, 0);
    if (uses.keys.length + uses.runtime.length > found) {
      formHandlers(mod, site, part, leave);
      return;
    }
  }
  leave(at, formWhere(mod, at, parent));
}

/** For `formUses`: the names a form, or a part of it, is kept in (`const form = ...`, `const { register } = ...`). */
function formBinding(mod: ModuleAnalysis, name: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
  const k = mod.kind;
  if (name.kind === k.Identifier) {
    if (!isConstName(mod, name)) return leave(name, `the form it makes is kept in "${textOf(mod, name)}", which the code may change`);
    for (const use of usesOf(mod, name as Ast.Identifier)) formUse(mod, use, path, uses, leave, depth);
    return;
  }
  if (name.kind !== k.ObjectBindingPattern) return leave(name, `the form it makes is taken apart as "${shortText(mod, name)}"`);
  for (const element of (name as Ast.ObjectBindingPattern).elements) {
    const member = nameOfProperty(mod, element.propertyName ?? element.name);
    if (element.dotDotDotToken || member === undefined) return leave(element, `the form it makes is taken apart as "${shortText(mod, element)}"`);
    formBinding(mod, element.name!, [...path, member], uses, leave, depth + 1);
  }
}

/** For `formUses`: where a form, or a part of it, goes at `parent`, as a message says it. */
function formWhere(mod: ModuleAnalysis, at: Ast.Node, parent: Ast.Node): string {
  const k = mod.kind;
  const what = 'the form it makes';
  if (parent.kind === k.ReturnStatement || (isFunctionLiteral(mod, parent) && same((parent as FnNode).body, at))) {
    let fn: Ast.Node | undefined = parent;
    while (fn && !isFnNode(mod, fn)) fn = fn.parent;
    const name = fn ? functionName(mod, fn as FnNode) : undefined;
    return `${what} is returned from ${name ? `"${name}"` : 'a function'}, where the compiler does not follow it`;
  }
  if (parent.kind === k.JsxSpreadAttribute) {
    return `${what} goes to "${textOf(mod, (parent.parent!.parent as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
  }
  for (let outer: Ast.Node | undefined = parent; outer; outer = outer.parent) {
    if (outer.kind === k.CallExpression || outer.kind === k.NewExpression) return `${what} goes to "${shortText(mod, (outer as Ast.CallExpression).expression)}", where the compiler does not follow it`;
    if (outer.kind === k.JsxOpeningElement || outer.kind === k.JsxSelfClosingElement) return `${what} goes to "${textOf(mod, (outer as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
    if (outer.kind === k.BinaryExpression) return `${what} is kept in "${shortText(mod, (outer as Ast.BinaryExpression).left)}", where the compiler does not follow it`;
    if (isFnNode(mod, outer) || outer.kind === k.Block || outer.kind === k.SourceFile) break;
  }
  return `${what} is used as "${shortText(mod, parent)}", where the compiler does not follow it`;
}

/** The path a method of a form names, where it names one (`setValue('author', ...)`): what it is given beside it is there. */
function formPrefix(mod: ModuleAnalysis, keys: readonly FormKey[]): string[] {
  const paths = [...new Set(keys.map((key) => key.path.filter((step) => !/^\d+$/.test(step)).join('.')))];
  return paths.length === 1 && paths[0] ? paths[0].split('.') : [];
}

/**
 * For `formUses`: functions handed to a form's method or hook that are not written there (`handleSubmit(save)`): one of
 * this module that only forms are handed is followed as one written there (see `formCallbackSite`); any other, given
 * what may be the values, is where they go out of sight.
 */
function formHandlers(mod: ModuleAnalysis, site: Ast.Node, except: Ast.Node | undefined, leave: (at: Ast.Node, where: string) => void): void {
  for (const value of formSiteValues(mod, site, except)) {
    const values: Ast.Node[] = [];
    const collect = (node: Ast.Node, depth: number) => {
      const inner = skipOuter(mod, node);
      if (depth > 3 || isFnNode(mod, inner)) return;
      if (inner.kind === mod.kind.ObjectLiteralExpression) {
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === mod.kind.PropertyAssignment) collect((property as Ast.PropertyAssignment).initializer, depth + 1);
          else if (property.kind === mod.kind.ShorthandPropertyAssignment) collect((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
        }
        return;
      }
      if (inner.kind === mod.kind.ArrayLiteralExpression) {
        for (const element of (inner as Ast.ArrayLiteralExpression).elements) collect(element, depth + 1);
        return;
      }
      values.push(inner);
    };
    collect(value, 0);
    for (const node of values) {
      if (primitiveOnly(mod, node) || formPart(mod, node)) continue;
      const signatures = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, node)));
      if (!signatures.some((each) => each.parameters.some((_, at) => formHolds(mod, mod.facts.parameterType(each, at), 0, new Set())))) continue;
      const found = node.kind === mod.kind.Identifier ? declarationOf(mod, node) : undefined;
      const declared = found && found.getSourceFile().fileName === mod.file ? found : undefined;
      const fn = declared?.kind === mod.kind.FunctionDeclaration ? declared
        : declared?.kind === mod.kind.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer && isFunctionLiteral(mod, skipOuter(mod, (declared as Ast.VariableDeclaration).initializer!))
          ? skipOuter(mod, (declared as Ast.VariableDeclaration).initializer!) : undefined;
      if (fn && formCallbackSite(mod, fn)) continue;
      leave(node, `the form gives its values to "${shortText(mod, node)}", where the compiler does not follow them`);
    }
  }
}

/**
 * The call or element a function is handed to where a form gives it values: a function literal written there (through
 * object and array literals and a JSX attribute), or a function of this module (declared, or a `const` of a function
 * literal) every use of which is so handed to the same form. Undefined otherwise.
 */
export function formCallbackSite(mod: ModuleAnalysis, fn: Ast.Node): Ast.Node | undefined {
  if (!formsPossible(mod)) return undefined;
  const k = mod.kind;
  let name: Ast.Node | undefined;
  if (fn.kind === k.FunctionDeclaration) name = (fn as Ast.FunctionDeclaration).name;
  else {
    let outer = fn;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    if (outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) &&
      isConstName(mod, (outer.parent as Ast.VariableDeclaration).name)) name = (outer.parent as Ast.VariableDeclaration).name;
  }
  if (name) {
    if (name.kind !== k.Identifier || fn.getSourceFile().fileName !== mod.file) return undefined;
    // Only a name handed somewhere as written can be given only to forms: the rest are not asked for their uses.
    if (!mod.formHandedNames) {
      const names = new Set<string>();
      const walk = (node: Ast.Node): void => {
        if (node.kind === k.Identifier && formHandedSite(mod, node)) names.add((node as Ast.Identifier).text);
        node.forEachChild(walk);
      };
      walk(fn.getSourceFile());
      mod.formHandedNames = names;
    }
    if (!mod.formHandedNames.has((name as Ast.Identifier).text)) return undefined;
    const uses = usesOf(mod, name as Ast.Identifier);
    let first: Ast.Node | undefined;
    let made: Ast.CallExpression | undefined;
    for (const use of uses) {
      const site = formHandedSite(mod, use);
      const form = site && formSiteOf(mod, site);
      if (!form || (made && !same(made, form.made))) return undefined;
      first ??= site;
      made = form.made;
    }
    return first;
  }
  return formHandedSite(mod, fn);
}

/** The call or element a value is handed to as written (through object and array literals and a JSX attribute). */
function formHandedSite(mod: ModuleAnalysis, fn: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  let at = fn;
  for (let depth = 0; depth < 6; depth++) {
    while (at.parent && isWrapper(mod, at.parent)) at = at.parent;
    const parent = at.parent;
    if (!parent) return undefined;
    if ((parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) || parent.kind === k.ArrayLiteralExpression) {
      at = parent.kind === k.PropertyAssignment ? parent.parent! : parent;
      continue;
    }
    if (parent.kind === k.CallExpression) return (parent as Ast.CallExpression).arguments.some((argument) => same(argument, at)) ? parent : undefined;
    if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent.parent.parent?.parent;
    return undefined;
  }
  return undefined;
}

/** The form a call or element is a method or hook of, and the paths it is given; undefined when it is none. */
export function formSiteOf(mod: ModuleAnalysis, site: Ast.Node): { made: Ast.CallExpression; keys: FormKey[]; runtime: Ast.Node[] } | undefined {
  if (!formsPossible(mod)) return undefined;
  const k = mod.kind;
  let made: Ast.CallExpression | undefined;
  let except: Ast.Node | undefined;
  if (site.kind === k.CallExpression) {
    if (formMade(mod, site)) return { made: site as Ast.CallExpression, keys: [], runtime: [] };
    const part = formPart(mod, (site as Ast.CallExpression).expression);
    if (part?.path.length) made = part.made;
  }
  if (!made) {
    const hook = formHook(mod, site);
    made = hook?.made;
    except = hook?.part;
  }
  if (!made) return undefined;
  const keys: FormKey[] = [];
  const runtime: Ast.Node[] = [];
  for (const value of formSiteValues(mod, site, site.kind === k.CallExpression ? undefined : except)) formKeys(mod, value, keys, runtime, 0);
  return { made, keys, runtime };
}

/**
 * What a form gives back, typed `type` (a method's result, a parameter of a function it is given, a member of either):
 * the data at the one path the call names (`getValues('author')`, `useFieldArray({ control, name: 'author.todos' })`),
 * where it is typed as what is there; the data it was given, where typed as that; the members of an object around them
 * (`{ field: { value } }`), each the same way. Where it holds schema data that is none of these (a list of values of
 * several paths, a loose type), reading it is said (TACTIQL1001).
 */
export function formValue(mod: ModuleAnalysis, type: Sync.Type, made: Ast.CallExpression, keys: readonly FormKey[], at: Ast.Node, depth: number): Value {
  const { TypeFlags } = mod.host.backend.sync;
  const uses = formUses(mod, made);
  // (Gone out of sight, the data it was given is said where it is given: see `formInput`.)
  if (uses.leaves) return { targets: EMPTY.targets, why: REPORTED };
  const whole = uses.data.filter((each) => !each.prefix.length).map((each) => each.node);
  const roots = [...new Set(whole.flatMap((node) => formDataTypenames(mod, node)))];
  const named = keys.filter((key) => roots.some((typename) => mod.schema.field(typename, key.path[0]!)));
  const key = named.length === 1 || (named.length && named.every((each) => each.path.join('.') === named[0]!.path.join('.'))) ? named[0] : undefined;
  const why = `"${shortText(mod, at)}" is a value the form made by "${shortText(mod, made.expression)}" gives back, and the compiler cannot tell which of the data it was given it holds`;
  const value = (type: Sync.Type, depth: number): Value => {
    const own = withoutNullish(mod, type);
    if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return { targets: EMPTY.targets, why };
    const items = mod.facts.isList(own) ? listItemTypes(mod, own).map((item) => withoutNullish(mod, item)) : [own];
    const kinds = items.flatMap((item) => dataTypenames(mod, item));
    if (kinds.length) {
      const out: Value[] = [];
      // (A list at the path, `useFieldArray`'s fields of `author.todos`, is that list, also where the data is of its type.)
      const there = key ? uses.data.flatMap((each) => each.prefix.every((step, index) => key.path[index] === step)
        ? typenamesAtPath(mod, formDataTypenames(mod, each.node), key.path.slice(each.prefix.length)) : []) : [];
      const atPath = !!key && kinds.some((kind) => there.includes(kind));
      if (atPath) out.push(formPathValue(mod, uses.data, key!));
      if (kinds.some((kind) => roots.includes(kind)) && !(atPath && mod.facts.isList(own) && listAtPath(mod, roots, key!.path))) out.push(union(mod, whole));
      return out.length ? mergeValues(mod, out) : { targets: EMPTY.targets, why };
    }
    if (!formHolds(mod, own, 0, new Set())) return EMPTY;
    if (depth > 3 || mod.facts.isList(own) || mod.checker.isTupleType(own) || mod.facts.callSignaturesOf(own).length ||
      !(own.flags & (TypeFlags.Object | TypeFlags.Intersection))) return { targets: EMPTY.targets, why };
    const lazy = new Map<string, Lazy<Value>>();
    for (const property of mod.checker.getPropertiesOfType(own)) {
      const member = mod.checker.getTypeOfSymbol(property);
      lazy.set(property.name, lazyValue(() => value(member, depth + 1)));
    }
    return { targets: EMPTY.targets, lazy };
  };
  return value(type, depth);
}

/** The schema types of data given to a form: its own, or for an object made of data (`{ ...todo, ...viewer }`, `{ owner: viewer }`), theirs. */
function formDataTypenames(mod: ModuleAnalysis, node: Ast.Node): readonly string[] {
  const own = dataTypenames(mod, withoutNullish(mod, typeAt(mod, node)));
  if (own.length) return own;
  const inner = skipOuter(mod, node);
  if (inner.kind !== mod.kind.ObjectLiteralExpression) return [];
  return (inner as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
    property.kind === mod.kind.SpreadAssignment ? dataTypenames(mod, withoutNullish(mod, typeAt(mod, (property as Ast.SpreadAssignment).expression)))
      : property.kind === mod.kind.PropertyAssignment ? heldTypenames(mod, withoutNullish(mod, typeAt(mod, (property as Ast.PropertyAssignment).initializer)))
      : property.kind === mod.kind.ShorthandPropertyAssignment ? carriedAt(mod, (property as Ast.ShorthandPropertyAssignment).name) : []);
}

/** The schema types at a path below some (`author.todos` of Todo: Todo), lists stepped through. */
function typenamesAtPath(mod: ModuleAnalysis, typenames: readonly string[], path: readonly string[]): string[] {
  let types = [...typenames];
  for (const step of path) {
    if (/^\d+$/.test(step)) continue;
    const next = new Set<string>();
    for (const typename of types) {
      const field = mod.schema.field(typename, step);
      const named = field && mod.schema.compositeFieldType(field);
      if (named) for (const possible of mod.schema.possibleTypes(named)) next.add(possible);
    }
    types = [...next];
  }
  return types;
}

/** Whether the field at the end of a path below some schema types is a list (`author.todos`). */
function listAtPath(mod: ModuleAnalysis, typenames: readonly string[], path: readonly string[]): boolean {
  const steps = path.filter((step) => !/^\d+$/.test(step));
  if (!steps.length) return false;
  const owners = typenamesAtPath(mod, typenames, steps.slice(0, -1));
  return owners.some((typename) => {
    const field = mod.schema.field(typename, steps[steps.length - 1]!);
    return !!field && isListType(getNullableType(field.type));
  });
}

/**
 * The data given to a form at a path written out: each one's member at each step below where it is given (an item of a
 * list where a step is a number).
 */
function formPathValue(mod: ModuleAnalysis, data: readonly { node: Ast.Node; prefix: readonly string[] }[], key: FormKey): Value {
  const values = data.filter((each) => each.prefix.every((step, index) => key.path[index] === step)).map((each) => {
    let value = resolve(mod, each.node);
    for (const step of key.path.slice(each.prefix.length)) {
      if (/^\d+$/.test(step)) continue;
      value = memberOf(mod, value, step, key.at, undefined);
    }
    return value;
  });
  return mergeValues(mod, values);
}

/**
 * For the call that hands schema data to a form, where it is made or to a method of it (see `formMade`): each path the
 * code writes where the form takes one selects that field of the data (`register('text')`), a path known only when the
 * program runs is TACTIQL1013, and where the form goes out of sight (see `formUses`) the data is said there
 * (TACTIQL1352). True when the data is accounted for here.
 */
export function formInput(mod: ModuleAnalysis, input: Input, context: SinkContext): boolean {
  if (!formsPossible(mod)) return false;
  const k = mod.kind;
  const node = context.node;
  if (node.kind !== k.CallExpression || input.held) return false;
  const call = node as Ast.CallExpression;
  const part = formMade(mod, call) ? undefined : formPart(mod, call.expression);
  const made = formMade(mod, call) ? call : part?.path.length ? part.made : undefined;
  if (!made) return false;
  // The data, and below which path of the form it is: an object made of it (`{ ...todo, ...viewer }`, `{ author: todo.author }`,
  // `{ ...todo, owner: viewer }`) gives each its own, and the names written after a spread are not read of what it spreads.
  const sources: { expression: Ast.Node; prefix: string[]; over?: Set<string> }[] = [];
  const inner = skipOuter(mod, input.expression);
  if (inner.kind === k.ObjectLiteralExpression) {
    if (!formDataTypenames(mod, inner).length) return false;
    for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) sources.push({ expression: (property as Ast.SpreadAssignment).expression, prefix: [], over: new Set() });
      else if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
        const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
        if (name === undefined) continue;
        for (const source of sources) source.over?.add(name);
        if (mayCarry(mod, value)) sources.push({ expression: value, prefix: [name] });
      }
    }
  } else sources.push({ expression: input.expression, prefix: [] });
  // Given to a method beside a path (`setValue('author', todo.author)`): the data is there.
  if (part?.path.length) {
    const keys: FormKey[] = [];
    call.arguments.forEach((argument, index) => {
      if (index !== input.index && !heldTypenames(mod, typeAt(mod, argument)).length) formKeys(mod, argument, keys, [], 0);
    });
    const prefix = formPrefix(mod, keys);
    for (const source of sources) source.prefix = [...prefix, ...source.prefix];
  }
  const uses = formUses(mod, made);
  const callee = shortText(mod, made.expression);
  let handled = false;
  for (const source of sources) {
    const value = resolve(mod, source.expression);
    const { targets } = value;
    // (An object or a list the code writes there, `{ ...todo, meta: { by: viewer } }`: the data in it, below its members.)
    const made = !targets.length && source.prefix.length > 0;
    const typenames = made ? heldTypenames(mod, withoutNullish(mod, typeAt(mod, source.expression)))
      : [...new Set(targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))];
    if (!typenames.length) continue;
    handled = true;
    // (What the place's type reads of it, `DeepPartial<T>` of every field, is what the form reads: see `sinkFlows`.)
    mod.indexedInputs.add(keyOf(source.expression));
    if (uses.leaves) {
      if (mod.reportedKeys.has(keyOf(source.expression))) continue;
      mod.reportedKeys.add(keyOf(source.expression));
      formLeaves(mod, source.expression, typenames, callee, uses.leaves.where);
      continue;
    }
    const text = shortText(mod, source.expression);
    for (const key of uses.keys) {
      if (key.path.length <= source.prefix.length || source.prefix.some((step, at) => key.path[at] !== step)) continue;
      if (made) {
        selectWritten(mod, value, key.path, source.prefix.length, source.expression, callee, key.at, key.at);
        continue;
      }
      let path = key.path.slice(source.prefix.length);
      while (path.length > 1 && source.prefix.length && /^\d+$/.test(path[0]!)) path = path.slice(1);
      if (source.over?.has(path[0]!)) continue;
      if (!typenames.some((typename) => mod.schema.field(typename, path[0]!)) && !writtenAnew(mod, targets, path[0]!)) continue;
      selectPath(mod, targets, typenames, path, source.expression, callee, key.at);
    }
    for (const at of uses.runtime) formRuntimeKey(mod, at, typenames, text);
  }
  if (handled) mod.indexedInputs.add(keyOf(input.expression));
  return handled;
}

/**
 * Data a function of a form's options gives it (`defaultValues: async () => todo`), said where it is returned: what the
 * form reads of it there is not followed (TACTIQL1352).
 */
export function formReturned(mod: ModuleAnalysis, call: Ast.CallExpression, inputs: readonly Input[]): void {
  if (!inputs.some((input) => isFnNode(mod, skipOuter(mod, input.expression))) || !formMade(mod, call)) return;
  const uses = formUses(mod, call);
  if (!uses.leaves) return;
  const callee = shortText(mod, call.expression);
  for (const node of uses.returned) {
    const typenames = [...new Set(resolve(mod, node).targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))];
    if (!typenames.length || mod.reportedKeys.has(keyOf(node))) continue;
    mod.reportedKeys.add(keyOf(node));
    mod.indexedInputs.add(keyOf(node));
    formLeaves(mod, node, typenames, callee, uses.leaves.where);
  }
}

/** TACTIQL1352 at data given to a form that goes out of sight, at `where`. */
function formLeaves(mod: ModuleAnalysis, at: Ast.Node, typenames: readonly string[], callee: string, where: string): void {
  const text = shortText(mod, at);
  const fields = unseenFields();
  const object = isPlainOperand(mod, skipOuter(mod, at)) ? text : `(${text})`;
  const fix = `{ ${fields.map((field) => `${field}: ${object}.${field}`).join(', ')} }`;
  reportAt(mod, 'error', codes.libraryAny, at,
    `Cannot tell which fields "${callee}" reads on "${text}": ${where}, so a field read there would be missing at run time. ` +
      'Read the form only where it is made, by the paths written out to its methods and what they give back, or hand it the fields it needs ' +
      `as a plain object: ${fix}.${unseenNote(mod, fix)}`,
    { recipe: 'hand-the-fields' });
}

/** TACTIQL1013 where a form takes a path of the data and is given one known only when the program runs. */
function formRuntimeKey(mod: ModuleAnalysis, at: Ast.Node, typenames: readonly string[], text: string): void {
  const { TypeFlags } = mod.host.backend.sync;
  const given = outermost(mod, at);
  const expected = mod.checker.getContextualType(given as Ast.Expression) ?? typeAt(mod, at);
  const members = unionMembers(mod, [expected]);
  // (A string cast to any, `watch(name as any)`, makes the place any too: a path where the method declares a type
  // parameter there, `<Name extends FieldPath<Values>>(name: Name)`.)
  const cast = (): boolean => {
    const call = given.parent;
    if (!(expected.flags & TypeFlags.Any) || !(typeAt(mod, at).flags & TypeFlags.StringLike) || call?.kind !== mod.kind.CallExpression) return false;
    const declaration = signatureOf(mod, call as Ast.CallExpression).declaration?.resolve();
    const index = (call as Ast.CallExpression).arguments.findIndex((argument) => same(argument, given));
    return !!declaration && index >= 0 && mod.facts.parameterType(mod.facts.declaredSignature(declaration), index).isTypeParameter();
  };
  const paths = cast() || members.some((member) => {
    if (member.flags & TypeFlags.StringLiteral) {
      const first = String((member as Sync.LiteralType).value).split('.')[0]!;
      return typenames.some((typename) => !!mod.schema.field(typename, first));
    }
    return !!(member.flags & TypeFlags.TemplateLiteral);
  });
  if (!paths || mod.reportedKeys.has(`form:${keyOf(at)}`)) return;
  mod.reportedKeys.add(`form:${keyOf(at)}`);
  reportAt(mod, 'error', codes.computedKey, at,
    `"${shortText(mod, at)}" is a path of the form's data known only when the program runs, so the compiler cannot tell which field of "${text}" it ` +
      `reads. Write the path out where the form takes it (for example ${keyExample(mod, typenames)}), or pick it from paths written out ('a' or 'b' by a condition).`,
    { recipe: 'type-key' });
}

