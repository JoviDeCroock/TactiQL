/**
 * Forms a package makes of schema data (react-hook-form, TanStack Form): which hook makes one, the paths its fields
 * are registered under, and the data a submit handler is given back.
 */
import { getNullableType, isListType } from 'graphql';
import type { FnNode, FormKey, FormUses, Input, SinkContext, Value, Write } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { EMPTY, HOOKS_THAT_DO_NOT_THROW, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import { CurriedCalls } from './curried-calls.ts';

export abstract class FormValues extends CurriedCalls {
  /** Whether a call makes a form of schema data (see `formMade`), by call. */
  private formsMade = new Map<string, boolean>();
  /** How each form of this module is used (see `formUses`), by the call that makes it. */
  private forms = new Map<string, FormUses>();
  /** For `formCallbackSite`: the names this module hands to a call or element as written, by one walk of its text. */
  private formHandedNames: Set<string> | undefined;
  /** For `formsPossible`. */
  private formsGate: boolean | undefined;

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
  private formsPossible(): boolean {
    if (this.formsGate !== undefined) return this.formsGate;
    const k = this.kind;
    const specifiers: string[] = [];
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      // (One that imports only types opens it too: a form's method typed by it may be handed here.)
      if (!declaration.importClause || declaration.moduleSpecifier.kind !== k.StringLiteral) continue;
      specifiers.push((declaration.moduleSpecifier as Ast.StringLiteral).text);
    }
    this.formsGate = specifiers.length > 0 && this.host.formImports(this.sourceFile.fileName, specifiers);
    return this.formsGate;
  }

  private formMade(node: Ast.Node): boolean {
    if (node.kind !== this.kind.CallExpression || !this.formsPossible()) return false;
    const key = keyOf(node);
    const known = this.formsMade.get(key);
    if (known !== undefined) return known;
    const made = this.formMadeUncached(node as Ast.CallExpression);
    this.formsMade.set(key, made);
    return made;
  }

  private formMadeUncached(call: Ast.CallExpression): boolean {
    const k = this.kind;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const path = signature.declaration.path;
    if (!isExternalPath(path) || path === this.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration || !(this.facts.declaredSignature(declaration).typeParameters ?? []).length) return false;
    const callee = this.skipOuter(call.expression);
    if (this.libraryHook(call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(call));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.isList(type) ||
      this.facts.callSignaturesOf(type).length || this.facts.direct(type).length) return false;
    // What it gives back with no argument (`getValues(): T`), whose members the paths name.
    const properties = this.checker.getPropertiesOfType(type);
    let names: Set<string> | undefined;
    for (const property of properties) {
      const member = this.withoutNullish(this.checker.getTypeOfSymbol(property));
      const signatures = this.facts.callSignaturesOf(member);
      if (!signatures.length) {
        if (this.dataTypenames(member).length || (this.facts.isList(member) && this.listItemTypes(member).some((item) => this.dataTypenames(this.withoutNullish(item)).length))) return false;
        continue;
      }
      for (const each of signatures) {
        if (each.parameters.length) continue;
        const given = this.withoutNullish(this.checker.getReturnTypeOfSignature(each));
        if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(given).length || this.facts.isList(given)) continue;
        const members = this.checker.getPropertiesOfType(given).map((each) => each.name);
        if (members.length && this.formHolds(given, 0, new Set())) names = new Set(members);
      }
    }
    if (!names) return false;
    // A method that takes a path of them (`register<TFieldName extends FieldPath<T>>(name: TFieldName)`): the form reads its
    // data by the paths the code gives it.
    const known = names;
    return properties.some((property) => this.facts.callSignaturesOf(this.withoutNullish(this.checker.getTypeOfSymbol(property))).some((each) =>
      each.parameters.some((_, at) => this.formPathType(this.facts.parameterType(each, at), known))));
  }

  /** A type of paths (`FieldPath<Todo>`, or a type parameter constrained to it): string literals and templates, one of whose first steps is a member of `names`. */
  private formPathType(type: Sync.Type, names: ReadonlySet<string>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([this.constraintOf(this.withoutNullish(type))]);
    return members.length > 1 && members.every((member) => !!(member.flags & (TypeFlags.StringLiteral | TypeFlags.TemplateLiteral))) &&
      members.some((member) => !!(member.flags & TypeFlags.StringLiteral) && String((member as Sync.LiteralType).value).includes('.') &&
        names.has(String((member as Sync.LiteralType).value).split('.')[0]!));
  }

  /**
   * Whether a value of a type a form gives may hold schema data: it is the data (or a copy of it), a list of it, `any` or
   * `unknown` (which may be anything), or an object with a member that may, 5 levels deep. Not a function.
   */
  private formHolds(type: Sync.Type, depth: number, seen: Set<number>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(type);
    if (seen.has(own.id) || depth > 5) return false;
    seen.add(own.id);
    if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (own.flags & TypeFlags.Union) return (own as Sync.UnionOrIntersectionType).getTypes().some((member) => this.formHolds(member, depth, seen));
    if (this.dataTypenames(own).length) return true;
    if (!(own.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(own).length) return false;
    if (this.facts.isList(own) || this.checker.isTupleType(own)) return this.listItemTypes(own).some((item) => this.formHolds(item, depth + 1, seen));
    if (this.checker.getIndexInfosOfType(own).some((info) => this.formHolds(info.valueType, depth + 1, seen))) return true;
    return this.checker.getPropertiesOfType(own).some((property) => this.formHolds(this.checker.getTypeOfSymbol(property), depth + 1, seen));
  }

  /** Whether a type holds no object: strings, numbers, booleans, null and undefined, and unions of them. */
  private plainType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const loose = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive |
      TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return this.unionMembers([type]).every((member) => !(member.flags & loose));
  }

  /**
   * The schema types a type is, as data: itself (`Todo`), or a copy of it that keeps its fields (`DeepPartial<Todo>`), or a
   * copy of such a copy (`Readonly<DeepPartial<Todo>>`): an object type whose alias is given one, every member of which is
   * a field of it.
   */
  private dataTypenames(type: Sync.Type, depth = 0): readonly string[] {
    const direct = this.facts.direct(type);
    if (direct.length) return direct;
    const part = this.partOfSchemaType(type);
    const { TypeFlags } = this.host.backend.sync;
    if (part.length || depth > 3 || !(type.flags & TypeFlags.Object)) return part;
    const source = type.getAliasTypeArguments()[0];
    let typenames = source ? this.dataTypenames(this.withoutNullish(source), depth + 1) : [];
    // (A copy with no alias left, as a conditional type resolves it: by the `__typename` it keeps, `"Todo" | undefined`.)
    if (!typenames.length) {
      const typename = this.checker.getPropertyOfType(type, '__typename');
      const named = typename ? this.unionMembers([this.withoutNullish(this.checker.getTypeOfSymbol(typename))]) : [];
      typenames = named.length && named.every((member) => member.flags & TypeFlags.StringLiteral && this.schema.isComposite(String((member as Sync.LiteralType).value)))
        ? named.map((member) => String((member as Sync.LiteralType).value)) : [];
    }
    if (!typenames.length) return [];
    const fields = this.checker.getPropertiesOfType(type).filter((property) => property.name !== '__typename');
    return fields.length && fields.every((property) => typenames.every((typename) => this.schema.field(typename, property.name))) ? typenames : [];
  }

  /**
   * The form an expression is, or a part of (`form`, `form.control`, `register` of `const { register } = useForm(...)`,
   * a `const` of one): the call that made it, and the names from it to the part.
   */
  private formPart(expression: Ast.Node, depth = 0): { made: Ast.CallExpression; path: string[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 6) return undefined;
    if (this.formMade(node)) return { made: node as Ast.CallExpression, path: [] };
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      if (access.name.kind !== k.Identifier) return undefined;
      const base = this.formPart(access.expression, depth + 1);
      return base && { made: base.made, path: [...base.path, access.name.text] };
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
      return this.formPart(variable.initializer, depth + 1);
    }
    if (declaration.kind !== k.BindingElement || !this.isConstName((declaration as Ast.BindingElement).name!)) return undefined;
    const path: string[] = [];
    let element: Ast.Node = declaration;
    while (element.kind === k.BindingElement) {
      const binding = element as Ast.BindingElement;
      if (binding.dotDotDotToken || element.parent?.kind !== k.ObjectBindingPattern) return undefined;
      const name = this.nameOfProperty(binding.propertyName ?? binding.name);
      if (name === undefined) return undefined;
      path.unshift(name);
      element = element.parent.parent!;
    }
    if (element.kind !== k.VariableDeclaration || !(element as Ast.VariableDeclaration).initializer) return undefined;
    const base = this.formPart((element as Ast.VariableDeclaration).initializer!, depth + 1);
    return base && { made: base.made, path: [...base.path, ...path] };
  }

  /**
   * A call or element of a package given a part of a form beside the path it takes (`useWatch({ control, name: 'tags' })`,
   * `<Controller control={control} name="done" render={...} />`): the form, and the part it is given.
   */
  private formHook(node: Ast.Node): { made: Ast.CallExpression; part: Ast.Node } | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (this.formMade(call) || this.formPart(call.expression) || this.mayBeProjectFunction(call.expression) || !this.isExternalCall(call)) return undefined;
      for (const argument of call.arguments) {
        const inner = this.skipOuter(argument);
        if (inner.kind !== k.ObjectLiteralExpression) continue;
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          const part = value && this.formPart(value);
          if (part) return { made: part.made, part: value! };
        }
      }
      return undefined;
    }
    if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
    const element = node as Ast.JsxOpeningLikeElement;
    if (this.mayBeProjectFunction(element.tagName)) return undefined;
    for (const attribute of element.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute) continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      const part = value && this.formPart(value);
      if (part) return { made: part.made, part: value };
    }
    return undefined;
  }

  /** The values handed to a call or element, but `except`: its arguments, or its attributes' values. */
  private formSiteValues(site: Ast.Node, except: Ast.Node | undefined): Ast.Node[] {
    const k = this.kind;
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
   * goes to `runtime`, said where its type takes a path (see `formInput`). Functions are not looked into: what they are
   * given is followed where they read it (see `formValue`).
   */
  private formKeys(node: Ast.Node, keys: FormKey[], runtime: Ast.Node[], depth: number): void {
    const k = this.kind;
    if (depth > 4) return;
    const inner = this.skipOuter(node);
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
      this.formKeys((inner as Ast.ConditionalExpression).whenTrue, keys, runtime, depth + 1);
      this.formKeys((inner as Ast.ConditionalExpression).whenFalse, keys, runtime, depth + 1);
      return;
    }
    if (inner.kind === k.ArrayLiteralExpression) {
      for (const element of (inner as Ast.ArrayLiteralExpression).elements) this.formKeys(element, keys, runtime, depth + 1);
      return;
    }
    if (inner.kind === k.ObjectLiteralExpression) {
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.PropertyAssignment) this.formKeys((property as Ast.PropertyAssignment).initializer, keys, runtime, depth + 1);
        else if (property.kind === k.ShorthandPropertyAssignment) this.formKeys((property as Ast.ShorthandPropertyAssignment).name, keys, runtime, depth + 1);
        else if (property.kind === k.SpreadAssignment) runtime.push((property as Ast.SpreadAssignment).expression);
      }
      return;
    }
    if (this.isFnNode(inner) || this.primitiveOnly(inner) && inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression &&
      inner.kind !== k.ElementAccessExpression && inner.kind !== k.CallExpression) return;
    // A `const` of this module written as a path: what it is written as.
    if (inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
        this.isConstName((declaration as Ast.VariableDeclaration).name) && (declaration as Ast.VariableDeclaration).initializer) {
        this.formKeys((declaration as Ast.VariableDeclaration).initializer!, keys, runtime, depth + 1);
        return;
      }
    }
    if (this.formPart(inner)) return;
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
  private formUses(made: Ast.CallExpression): FormUses {
    const key = keyOf(made);
    const known = this.forms.get(key);
    if (known) return known;
    const uses: FormUses = { data: [], keys: [], runtime: [], leaves: undefined, returned: [] };
    this.forms.set(key, uses);
    const k = this.kind;
    const leave = (at: Ast.Node, where: string) => {
      uses.leaves ??= { at, where };
    };
    // What the call that makes it is given: the data, and functions of its options.
    for (const argument of made.arguments) {
      const inner = this.skipOuter(argument);
      if (inner.kind !== k.ObjectLiteralExpression) {
        if (this.heldTypenames(this.typeAt(argument)).length) leave(argument, `it is made with "${this.shortText(argument)}", whose members the compiler does not follow there`);
        continue;
      }
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          if (this.heldTypenames(this.typeAt((property as Ast.SpreadAssignment).expression)).length) {
            leave(property, `it is made with the members of "${this.shortText((property as Ast.SpreadAssignment).expression)}", which the compiler does not follow there`);
          }
          continue;
        }
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.MethodDeclaration ? property : undefined;
        if (!value || name === undefined) continue;
        const written = this.skipOuter(value);
        if (this.isFnNode(written)) {
          // A function that gives the data (`defaultValues: async () => todo`): what it returns is not followed there.
          const returned = (written as FnNode).body ? this.returnsOf(written as FnNode).filter((node) => this.heldTypenames(this.typeAt(node)).length > 0) : [];
          if (returned.length) {
            uses.returned.push(...returned);
            leave(written, `"${this.shortText(returned[0]!)}" is given to the form by the function at "${name}", whose result the compiler does not follow there`);
          }
          continue;
        }
        const type = this.withoutNullish(this.typeAt(value));
        const signatures = this.facts.callSignaturesOf(type);
        if (signatures.length) {
          // A function of the options given the values, not written there (`resolver`, `zodResolver(schema)`).
          if (signatures.some((each) => each.parameters.some((_, at) => this.heldTypenames(this.withoutNullish(this.facts.parameterType(each, at))).length > 0))) {
            leave(value, `the form gives its values to its ${name} "${this.shortText(value)}", which may read any field of them where the compiler does not follow it`);
          }
          continue;
        }
        if (this.heldTypenames(type).length) uses.data.push({ node: value, prefix: [] });
      }
    }
    let use: Ast.Node = made;
    while (use.parent && this.isWrapper(use.parent)) use = use.parent;
    this.formUse(use, [], uses, leave, 0);
    return uses;
  }

  /** For `formUses`: a use of a form or of a part of it, at `path` below the form. */
  private formUse(node: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
    const k = this.kind;
    if (depth > 6) return leave(node, `it is handed on further than the compiler follows`);
    let at = node;
    const steps = [...path];
    for (;;) {
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      // A value the form gives back (`formState.defaultValues`), or one that holds no data (`formState.isDirty`): read as
      // the ordinary rules say (see `formValue`).
      if (steps.length && !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(at))).length &&
        (this.plainType(this.typeAt(at)) || this.dataTypenames(this.withoutNullish(this.typeAt(at))).length)) return;
      const parent = at.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at) &&
        (parent as Ast.PropertyAccessExpression).name.kind === k.Identifier &&
        !(parent.parent && this.isAssignment(parent.parent) && same((parent.parent as Ast.BinaryExpression).left, parent))) {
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
      const data = call.arguments.filter((argument) => !this.isFnNode(this.skipOuter(argument)) && this.heldTypenames(this.typeAt(argument)).length > 0);
      const keys: FormKey[] = [];
      for (const argument of call.arguments) if (!data.includes(argument)) this.formKeys(argument, keys, uses.runtime, 0);
      uses.keys.push(...keys);
      const prefix = this.formPrefix(keys);
      for (const node of data) uses.data.push({ node, prefix });
      this.formHandlers(call, undefined, leave);
      return;
    }
    // A hook's list of dependencies, which React compares and never calls.
    if (this.isDependencyList(parent)) return;
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
      return this.formBinding((parent as Ast.VariableDeclaration).name, steps, uses, leave, depth + 1);
    }
    // Given to a package's call or element beside the path it takes (`useWatch({ control, name: 'tags' })`).
    let site: Ast.Node | undefined;
    let part: Ast.Node | undefined;
    if (parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at))) {
      let holder: Ast.Node = parent.parent!;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      if (holder.parent?.kind === k.CallExpression && (holder.parent as Ast.CallExpression).arguments.some((argument) => same(argument, holder))) {
        site = holder.parent;
        part = holder;
      }
    } else if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
      site = parent.parent.parent?.parent;
      part = at;
    }
    if (site && this.formHook(site)) {
      const found = uses.keys.length + uses.runtime.length;
      for (const value of this.formSiteValues(site, site.kind === k.CallExpression ? undefined : part)) this.formKeys(value, uses.keys, uses.runtime, 0);
      if (uses.keys.length + uses.runtime.length > found) {
        this.formHandlers(site, part, leave);
        return;
      }
    }
    leave(at, this.formWhere(at, parent));
  }

  /** For `formUses`: the names a form, or a part of it, is kept in (`const form = ...`, `const { register } = ...`). */
  private formBinding(name: Ast.Node, path: readonly string[], uses: FormUses, leave: (at: Ast.Node, where: string) => void, depth: number): void {
    const k = this.kind;
    if (name.kind === k.Identifier) {
      if (!this.isConstName(name)) return leave(name, `the form it makes is kept in "${this.text(name)}", which the code may change`);
      for (const use of this.usesOf(name as Ast.Identifier)) this.formUse(use, path, uses, leave, depth);
      return;
    }
    if (name.kind !== k.ObjectBindingPattern) return leave(name, `the form it makes is taken apart as "${this.shortText(name)}"`);
    for (const element of (name as Ast.ObjectBindingPattern).elements) {
      const member = this.nameOfProperty(element.propertyName ?? element.name);
      if (element.dotDotDotToken || member === undefined) return leave(element, `the form it makes is taken apart as "${this.shortText(element)}"`);
      this.formBinding(element.name!, [...path, member], uses, leave, depth + 1);
    }
  }

  /** For `formUses`: where a form, or a part of it, goes at `parent`, as a message says it. */
  private formWhere(at: Ast.Node, parent: Ast.Node): string {
    const k = this.kind;
    const what = 'the form it makes';
    if (parent.kind === k.ReturnStatement || (this.isFunctionLiteral(parent) && same((parent as FnNode).body, at))) {
      let fn: Ast.Node | undefined = parent;
      while (fn && !this.isFnNode(fn)) fn = fn.parent;
      const name = fn ? this.functionName(fn as FnNode) : undefined;
      return `${what} is returned from ${name ? `"${name}"` : 'a function'}, where the compiler does not follow it`;
    }
    if (parent.kind === k.JsxSpreadAttribute) {
      return `${what} goes to "${this.text((parent.parent!.parent as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
    }
    for (let outer: Ast.Node | undefined = parent; outer; outer = outer.parent) {
      if (outer.kind === k.CallExpression || outer.kind === k.NewExpression) return `${what} goes to "${this.shortText((outer as Ast.CallExpression).expression)}", where the compiler does not follow it`;
      if (outer.kind === k.JsxOpeningElement || outer.kind === k.JsxSelfClosingElement) return `${what} goes to "${this.text((outer as Ast.JsxOpeningLikeElement).tagName)}", where the compiler does not follow it`;
      if (outer.kind === k.BinaryExpression) return `${what} is kept in "${this.shortText((outer as Ast.BinaryExpression).left)}", where the compiler does not follow it`;
      if (this.isFnNode(outer) || outer.kind === k.Block || outer.kind === k.SourceFile) break;
    }
    return `${what} is used as "${this.shortText(parent)}", where the compiler does not follow it`;
  }

  /** The path a method of a form names, where it names one (`setValue('author', ...)`): what it is given beside it is there. */
  private formPrefix(keys: readonly FormKey[]): string[] {
    const paths = [...new Set(keys.map((key) => key.path.filter((step) => !/^\d+$/.test(step)).join('.')))];
    return paths.length === 1 && paths[0] ? paths[0].split('.') : [];
  }

  /**
   * For `formUses`: functions handed to a form's method or hook that are not written there (`handleSubmit(save)`): one of
   * this module that only forms are handed is followed as one written there (see `formCallbackSite`); any other, given
   * what may be the values, is where they go out of sight.
   */
  private formHandlers(site: Ast.Node, except: Ast.Node | undefined, leave: (at: Ast.Node, where: string) => void): void {
    for (const value of this.formSiteValues(site, except)) {
      const values: Ast.Node[] = [];
      const collect = (node: Ast.Node, depth: number) => {
        const inner = this.skipOuter(node);
        if (depth > 3 || this.isFnNode(inner)) return;
        if (inner.kind === this.kind.ObjectLiteralExpression) {
          for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
            if (property.kind === this.kind.PropertyAssignment) collect((property as Ast.PropertyAssignment).initializer, depth + 1);
            else if (property.kind === this.kind.ShorthandPropertyAssignment) collect((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
          }
          return;
        }
        if (inner.kind === this.kind.ArrayLiteralExpression) {
          for (const element of (inner as Ast.ArrayLiteralExpression).elements) collect(element, depth + 1);
          return;
        }
        values.push(inner);
      };
      collect(value, 0);
      for (const node of values) {
        if (this.primitiveOnly(node) || this.formPart(node)) continue;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node)));
        if (!signatures.some((each) => each.parameters.some((_, at) => this.formHolds(this.facts.parameterType(each, at), 0, new Set())))) continue;
        const found = node.kind === this.kind.Identifier ? this.declarationOf(node) : undefined;
        const declared = found && found.getSourceFile().fileName === this.file ? found : undefined;
        const fn = declared?.kind === this.kind.FunctionDeclaration ? declared
          : declared?.kind === this.kind.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer && this.isFunctionLiteral(this.skipOuter((declared as Ast.VariableDeclaration).initializer!))
            ? this.skipOuter((declared as Ast.VariableDeclaration).initializer!) : undefined;
        if (fn && this.formCallbackSite(fn)) continue;
        leave(node, `the form gives its values to "${this.shortText(node)}", where the compiler does not follow them`);
      }
    }
  }

  /**
   * The call or element a function is handed to where a form gives it values: a function literal written there (through
   * object and array literals and a JSX attribute), or a function of this module (declared, or a `const` of a function
   * literal) every use of which is so handed to the same form. Undefined otherwise.
   */
  protected formCallbackSite(fn: Ast.Node): Ast.Node | undefined {
    if (!this.formsPossible()) return undefined;
    const k = this.kind;
    let name: Ast.Node | undefined;
    if (fn.kind === k.FunctionDeclaration) name = (fn as Ast.FunctionDeclaration).name;
    else {
      let outer = fn;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      if (outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) &&
        this.isConstName((outer.parent as Ast.VariableDeclaration).name)) name = (outer.parent as Ast.VariableDeclaration).name;
    }
    if (name) {
      if (name.kind !== k.Identifier || fn.getSourceFile().fileName !== this.file) return undefined;
      // Only a name handed somewhere as written can be given only to forms: the rest are not asked for their uses.
      if (!this.formHandedNames) {
        const names = new Set<string>();
        const walk = (node: Ast.Node): void => {
          if (node.kind === k.Identifier && this.formHandedSite(node)) names.add((node as Ast.Identifier).text);
          node.forEachChild(walk);
        };
        walk(fn.getSourceFile());
        this.formHandedNames = names;
      }
      if (!this.formHandedNames.has((name as Ast.Identifier).text)) return undefined;
      const uses = this.usesOf(name as Ast.Identifier);
      let first: Ast.Node | undefined;
      let made: Ast.CallExpression | undefined;
      for (const use of uses) {
        const site = this.formHandedSite(use);
        const form = site && this.formSite(site);
        if (!form || (made && !same(made, form.made))) return undefined;
        first ??= site;
        made = form.made;
      }
      return first;
    }
    return this.formHandedSite(fn);
  }

  /** The call or element a value is handed to as written (through object and array literals and a JSX attribute). */
  private formHandedSite(fn: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let at = fn;
    for (let depth = 0; depth < 6; depth++) {
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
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
  protected formSite(site: Ast.Node): { made: Ast.CallExpression; keys: FormKey[]; runtime: Ast.Node[] } | undefined {
    if (!this.formsPossible()) return undefined;
    const k = this.kind;
    let made: Ast.CallExpression | undefined;
    let except: Ast.Node | undefined;
    if (site.kind === k.CallExpression) {
      if (this.formMade(site)) return { made: site as Ast.CallExpression, keys: [], runtime: [] };
      const part = this.formPart((site as Ast.CallExpression).expression);
      if (part?.path.length) made = part.made;
    }
    if (!made) {
      const hook = this.formHook(site);
      made = hook?.made;
      except = hook?.part;
    }
    if (!made) return undefined;
    const keys: FormKey[] = [];
    const runtime: Ast.Node[] = [];
    for (const value of this.formSiteValues(site, site.kind === k.CallExpression ? undefined : except)) this.formKeys(value, keys, runtime, 0);
    return { made, keys, runtime };
  }

  /**
   * What a form gives back, typed `type` (a method's result, a parameter of a function it is given, a member of either):
   * the data at the one path the call names (`getValues('author')`, `useFieldArray({ control, name: 'author.todos' })`),
   * where it is typed as what is there; the data it was given, where typed as that; the members of an object around them
   * (`{ field: { value } }`), each the same way. Where it holds schema data that is none of these (a list of values of
   * several paths, a loose type), reading it is said (TACTIQL1001).
   */
  protected formValue(type: Sync.Type, made: Ast.CallExpression, keys: readonly FormKey[], at: Ast.Node, depth: number): Value {
    const { TypeFlags } = this.host.backend.sync;
    const uses = this.formUses(made);
    // (Gone out of sight, the data it was given is said where it is given: see `formInput`.)
    if (uses.leaves) return { targets: EMPTY.targets, why: REPORTED };
    const whole = uses.data.filter((each) => !each.prefix.length).map((each) => each.node);
    const roots = [...new Set(whole.flatMap((node) => this.formDataTypenames(node)))];
    const named = keys.filter((key) => roots.some((typename) => this.schema.field(typename, key.path[0]!)));
    const key = named.length === 1 || (named.length && named.every((each) => each.path.join('.') === named[0]!.path.join('.'))) ? named[0] : undefined;
    const why = `"${this.shortText(at)}" is a value the form made by "${this.shortText(made.expression)}" gives back, and the compiler cannot tell which of the data it was given it holds`;
    const value = (type: Sync.Type, depth: number): Value => {
      const own = this.withoutNullish(type);
      if (own.flags & (TypeFlags.Any | TypeFlags.Unknown)) return { targets: EMPTY.targets, why };
      const items = this.facts.isList(own) ? this.listItemTypes(own).map((item) => this.withoutNullish(item)) : [own];
      const kinds = items.flatMap((item) => this.dataTypenames(item));
      if (kinds.length) {
        const out: Value[] = [];
        // (A list at the path, `useFieldArray`'s fields of `author.todos`, is that list, also where the data is of its type.)
        const there = key ? uses.data.flatMap((each) => each.prefix.every((step, index) => key.path[index] === step)
          ? this.typenamesAtPath(this.formDataTypenames(each.node), key.path.slice(each.prefix.length)) : []) : [];
        const atPath = !!key && kinds.some((kind) => there.includes(kind));
        if (atPath) out.push(this.formPathValue(uses.data, key!));
        if (kinds.some((kind) => roots.includes(kind)) && !(atPath && this.facts.isList(own) && this.listAtPath(roots, key!.path))) out.push(this.union(whole));
        return out.length ? this.mergeValues(out) : { targets: EMPTY.targets, why };
      }
      if (!this.formHolds(own, 0, new Set())) return EMPTY;
      if (depth > 3 || this.facts.isList(own) || this.checker.isTupleType(own) || this.facts.callSignaturesOf(own).length ||
        !(own.flags & (TypeFlags.Object | TypeFlags.Intersection))) return { targets: EMPTY.targets, why };
      const lazy = new Map<string, Lazy<Value>>();
      for (const property of this.checker.getPropertiesOfType(own)) {
        const member = this.checker.getTypeOfSymbol(property);
        lazy.set(property.name, lazyValue(() => value(member, depth + 1)));
      }
      return { targets: EMPTY.targets, lazy };
    };
    return value(type, depth);
  }

  /** The schema types of data given to a form: its own, or for an object made of data (`{ ...todo, ...viewer }`, `{ owner: viewer }`), theirs. */
  private formDataTypenames(node: Ast.Node): readonly string[] {
    const own = this.dataTypenames(this.withoutNullish(this.typeAt(node)));
    if (own.length) return own;
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.ObjectLiteralExpression) return [];
    return (inner as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
      property.kind === this.kind.SpreadAssignment ? this.dataTypenames(this.withoutNullish(this.typeAt((property as Ast.SpreadAssignment).expression)))
        : property.kind === this.kind.PropertyAssignment ? this.heldTypenames(this.withoutNullish(this.typeAt((property as Ast.PropertyAssignment).initializer)))
        : property.kind === this.kind.ShorthandPropertyAssignment ? this.carriedAt((property as Ast.ShorthandPropertyAssignment).name) : []);
  }

  /** The schema types at a path below some (`author.todos` of Todo: Todo), lists stepped through. */
  private typenamesAtPath(typenames: readonly string[], path: readonly string[]): string[] {
    let types = [...typenames];
    for (const step of path) {
      if (/^\d+$/.test(step)) continue;
      const next = new Set<string>();
      for (const typename of types) {
        const field = this.schema.field(typename, step);
        const named = field && this.schema.compositeFieldType(field);
        if (named) for (const possible of this.schema.possibleTypes(named)) next.add(possible);
      }
      types = [...next];
    }
    return types;
  }

  /** Whether the field at the end of a path below some schema types is a list (`author.todos`). */
  private listAtPath(typenames: readonly string[], path: readonly string[]): boolean {
    const steps = path.filter((step) => !/^\d+$/.test(step));
    if (!steps.length) return false;
    const owners = this.typenamesAtPath(typenames, steps.slice(0, -1));
    return owners.some((typename) => {
      const field = this.schema.field(typename, steps[steps.length - 1]!);
      return !!field && isListType(getNullableType(field.type));
    });
  }

  /**
   * The data given to a form at a path written out: each one's member at each step below where it is given (an item of a
   * list where a step is a number).
   */
  private formPathValue(data: readonly { node: Ast.Node; prefix: readonly string[] }[], key: FormKey): Value {
    const values = data.filter((each) => each.prefix.every((step, index) => key.path[index] === step)).map((each) => {
      let value = this.resolve(each.node);
      for (const step of key.path.slice(each.prefix.length)) {
        if (/^\d+$/.test(step)) continue;
        value = this.memberOf(value, step, key.at, undefined);
      }
      return value;
    });
    return this.mergeValues(values);
  }

  /**
   * For the call that hands schema data to a form, where it is made or to a method of it (see `formMade`): each path the
   * code writes where the form takes one selects that field of the data (`register('text')`), a path known only when the
   * program runs is TACTIQL1013, and where the form goes out of sight (see `formUses`) the data is said there
   * (TACTIQL1352). True when the data is accounted for here.
   */
  protected formInput(input: Input, context: SinkContext): boolean {
    if (!this.formsPossible()) return false;
    const k = this.kind;
    const node = context.node;
    if (node.kind !== k.CallExpression || input.held) return false;
    const call = node as Ast.CallExpression;
    const part = this.formMade(call) ? undefined : this.formPart(call.expression);
    const made = this.formMade(call) ? call : part?.path.length ? part.made : undefined;
    if (!made) return false;
    // The data, and below which path of the form it is: an object made of it (`{ ...todo, ...viewer }`, `{ author: todo.author }`,
    // `{ ...todo, owner: viewer }`) gives each its own, and the names written after a spread are not read of what it spreads.
    const sources: { expression: Ast.Node; prefix: string[]; over?: Set<string> }[] = [];
    const inner = this.skipOuter(input.expression);
    if (inner.kind === k.ObjectLiteralExpression) {
      if (!this.formDataTypenames(inner).length) return false;
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) sources.push({ expression: (property as Ast.SpreadAssignment).expression, prefix: [], over: new Set() });
        else if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name === undefined) continue;
          for (const source of sources) source.over?.add(name);
          if (this.mayCarry(value)) sources.push({ expression: value, prefix: [name] });
        }
      }
    } else sources.push({ expression: input.expression, prefix: [] });
    // Given to a method beside a path (`setValue('author', todo.author)`): the data is there.
    if (part?.path.length) {
      const keys: FormKey[] = [];
      call.arguments.forEach((argument, index) => {
        if (index !== input.index && !this.heldTypenames(this.typeAt(argument)).length) this.formKeys(argument, keys, [], 0);
      });
      const prefix = this.formPrefix(keys);
      for (const source of sources) source.prefix = [...prefix, ...source.prefix];
    }
    const uses = this.formUses(made);
    const callee = this.shortText(made.expression);
    let handled = false;
    for (const source of sources) {
      const value = this.resolve(source.expression);
      const { targets } = value;
      // (An object or a list the code writes there, `{ ...todo, meta: { by: viewer } }`: the data in it, below its members.)
      const made = !targets.length && source.prefix.length > 0;
      const typenames = made ? this.heldTypenames(this.withoutNullish(this.typeAt(source.expression)))
        : [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (!typenames.length) continue;
      handled = true;
      // (What the place's type reads of it, `DeepPartial<T>` of every field, is what the form reads: see `sinkFlows`.)
      this.indexedInputs.add(keyOf(source.expression));
      if (uses.leaves) {
        if (this.reportedKeys.has(keyOf(source.expression))) continue;
        this.reportedKeys.add(keyOf(source.expression));
        this.formLeaves(source.expression, typenames, callee, uses.leaves.where);
        continue;
      }
      const text = this.shortText(source.expression);
      for (const key of uses.keys) {
        if (key.path.length <= source.prefix.length || source.prefix.some((step, at) => key.path[at] !== step)) continue;
        if (made) {
          this.selectWritten(value, key.path, source.prefix.length, source.expression, callee, key.at, key.at);
          continue;
        }
        let path = key.path.slice(source.prefix.length);
        while (path.length > 1 && source.prefix.length && /^\d+$/.test(path[0]!)) path = path.slice(1);
        if (source.over?.has(path[0]!)) continue;
        if (!typenames.some((typename) => this.schema.field(typename, path[0]!)) && !this.writtenAnew(targets, path[0]!)) continue;
        this.selectPath(targets, typenames, path, source.expression, callee, key.at);
      }
      for (const at of uses.runtime) this.formRuntimeKey(at, typenames, text);
    }
    if (handled) this.indexedInputs.add(keyOf(input.expression));
    return handled;
  }

  /**
   * Data a function of a form's options gives it (`defaultValues: async () => todo`), said where it is returned: what the
   * form reads of it there is not followed (TACTIQL1352).
   */
  protected formReturned(call: Ast.CallExpression, inputs: readonly Input[]): void {
    if (!inputs.some((input) => this.isFnNode(this.skipOuter(input.expression))) || !this.formMade(call)) return;
    const uses = this.formUses(call);
    if (!uses.leaves) return;
    const callee = this.shortText(call.expression);
    for (const node of uses.returned) {
      const typenames = [...new Set(this.resolve(node).targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
      if (!typenames.length || this.reportedKeys.has(keyOf(node))) continue;
      this.reportedKeys.add(keyOf(node));
      this.indexedInputs.add(keyOf(node));
      this.formLeaves(node, typenames, callee, uses.leaves.where);
    }
  }

  /** TACTIQL1352 at data given to a form that goes out of sight, at `where`. */
  private formLeaves(at: Ast.Node, typenames: readonly string[], callee: string, where: string): void {
    const text = this.shortText(at);
    const fields = this.unseenFields();
    const object = this.isPlainOperand(this.skipOuter(at)) ? text : `(${text})`;
    const fix = `{ ${fields.map((field) => `${field}: ${object}.${field}`).join(', ')} }`;
    this.report('error', codes.libraryAny, at,
      `Cannot tell which fields "${callee}" reads on "${text}": ${where}, so a field read there would be missing at run time. ` +
        'Read the form only where it is made, by the paths written out to its methods and what they give back, or hand it the fields it needs ' +
        `as a plain object: ${fix}.${this.unseenNote(fix)}`,
      { recipe: 'hand-the-fields' });
  }

  /** TACTIQL1013 where a form takes a path of the data and is given one known only when the program runs. */
  private formRuntimeKey(at: Ast.Node, typenames: readonly string[], text: string): void {
    const { TypeFlags } = this.host.backend.sync;
    const given = this.outermost(at);
    const expected = this.checker.getContextualType(given as Ast.Expression) ?? this.typeAt(at);
    const members = this.unionMembers([expected]);
    // (A string cast to any, `watch(name as any)`, makes the place any too: a path where the method declares a type
    // parameter there, `<Name extends FieldPath<Values>>(name: Name)`.)
    const cast = (): boolean => {
      const call = given.parent;
      if (!(expected.flags & TypeFlags.Any) || !(this.typeAt(at).flags & TypeFlags.StringLike) || call?.kind !== this.kind.CallExpression) return false;
      const declaration = this.signatureOf(call as Ast.CallExpression).declaration?.resolve();
      const index = (call as Ast.CallExpression).arguments.findIndex((argument) => same(argument, given));
      return !!declaration && index >= 0 && this.facts.parameterType(this.facts.declaredSignature(declaration), index).isTypeParameter();
    };
    const paths = cast() || members.some((member) => {
      if (member.flags & TypeFlags.StringLiteral) {
        const first = String((member as Sync.LiteralType).value).split('.')[0]!;
        return typenames.some((typename) => !!this.schema.field(typename, first));
      }
      return !!(member.flags & TypeFlags.TemplateLiteral);
    });
    if (!paths || this.reportedKeys.has(`form:${keyOf(at)}`)) return;
    this.reportedKeys.add(`form:${keyOf(at)}`);
    this.report('error', codes.computedKey, at,
      `"${this.shortText(at)}" is a path of the form's data known only when the program runs, so the compiler cannot tell which field of "${text}" it ` +
        `reads. Write the path out where the form takes it (for example ${this.keyExample(typenames)}), or pick it from paths written out ('a' or 'b' by a condition).`,
      { recipe: 'type-key' });
  }
}
