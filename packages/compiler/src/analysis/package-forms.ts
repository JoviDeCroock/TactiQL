/**
 * Layer 21 of the chain listed at the top of analyze.ts, the section "Forms a package
 * makes of schema data (react-hook-form's `useForm`)" of a module's analysis: the forms a
 * package makes of schema data (react-hook-form's `useForm`): what a form holds, its paths and
 * keys, and the inputs and handlers that read it. What it calls further up the chain is
 * declared as abstract members in the layers below, or here when no other layer calls it.
 */
import { basename } from 'node:path';
import { getNamedType, getNullableType, isCompositeType, isListType, isNonNullType, type GraphQLField } from 'graphql';
import type { Entry, Slot } from './analysis-results.ts';
import type { CalleeTarget, CallLike, FnNode, FormKey, FormUses, GetterReader, Input, ParamPath, SinkContext, Target, Value, Write } from './analysis-types.ts';
import { lazyValue, readableWithout } from './analyze-functions.ts';
import { ELEMENT, EMPTY, HOOKS_THAT_DO_NOT_THROW, MAP_KEYED, QUIET_ANY_CALLEES, REPORTED, WHOLE_READERS, WIDE_KEY } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { FILLER_CALLS, FILLERS, isExternalPath, isLanguageLibPath, ITEM_CALLBACKS, ROW_MEMBERS, SAME_ITEMS, takesAsValue } from './builtins.ts';
import type { ChildInstance, ChildProp } from './children-columns.ts';
import { ERRORS_OF, IS_REFRESHING, IS_STALE, REFETCH } from '../schema/codegen.ts';
import { codes, type Diagnostic, type RecipeId } from '../diagnostics/diagnostics.ts';
import { dataProps, elementPropReads, type ElementPropRead } from './element-props.ts';
import { CALL_DEPTH, checkBody, type Builtin, type Called, type EffectKey, type Effects, type GenericFn, type LooseRelations, type Relations, type Unresolved } from './generic-effects.ts';
import type { FragmentIR, SelectionSet } from '../ir.ts';
import { holderStarts } from './loose-flows.ts';
import { nearestNames } from '../shared/nearest-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { tactiqlPackageOf } from '../shared/own-packages.ts';
import { ReturnSummaries } from './return-summaries.ts';
import type { Lazy } from '../checker/text-reads.ts';

/** For a field read from a particular instance, site is the call that made it. */
type GetterParameter = ParamPath & { site?: number };
/** What a fix writes in place of a field the compiler cannot see is read (see `unseenFields`). */
const UNSEEN_FIELD = '<field>';

export abstract class PackageForms extends ReturnSummaries {
  /** Schema data handed whole to a place typed `any` or `unknown` (see `checkSerialized`). */
  /** Data handed whole to code that reads what it likes of it; `keyed` when that code reads it by any key (`Record<string, unknown>`). */
  protected serialized: { expression: Ast.Node; targets: readonly Target[]; keyed?: boolean }[] = [];
  /** Values put into a Map, Set or list typed loosely (see `putIntoContainer`), whose key may be read for the put alone. */
  private putLoosely = new Set<string>();
  /** What `fillingFunctions` found, once. */
  private fillers: ReadonlySet<string> | undefined;
  /** What `libraryKeys` said of a key or a field read by key, once. */
  protected readonly reportedKeys = new Set<string>();
  /** The app's own optional members of schema data read here, by name (see `collectOwnFields`). */
  readonly ownFields = new Set<string>();
  private setIds = new Map<SelectionSet, number>();
  private selectedExpected = new Set<string>();
  /** `genericEffects` by function, parameter and whether the data is its items; null while it is being walked. */
  private genericSummaries = new Map<string, Effects | null>();
  /** `looseEffects` by function, parameter, path and whether the data is a list; null while it is being walked. */
  private looseSummaries = new Map<string, Effects | null>();
  /** Whether a call makes a form of schema data (see `formMade`), by call. */
  private formsMade = new Map<string, boolean>();
  /** How each form of this module is used (see `formUses`), by the call that makes it. */
  private forms = new Map<string, FormUses>();
  /** For `formCallbackSite`: the names this module hands to a call or element as written, by one walk of its text. */
  private formHandedNames: Set<string> | undefined;
  /** For `formsPossible`. */
  private formsGate: boolean | undefined;
  /** Schema data put where `any` stands in the type of the place: reported after the other checks (see `reportAnyInside`). */
  private anyPending: Ast.Node[] = [];
  /** The setter and dispatch calls `checkAnyState` reported: what they are given is not TACTIQL1352's. */
  private anyStateCalls = new Set<string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** TACTIQL1016 where the type the data is passed as is some of a schema type's fields (`Omit<Todo, 'id'>`) and includes one that takes arguments: names the field and the type, and both ways out, a Pick of what is read or the field left out (in `Callbacks`). */
  protected abstract argumentsInTypeMessage(site: Ast.Node, type: Sync.Type, name: string, typename: string, place: { as?: string; reader?: string }): string;
  /** Whether a declaration is of a test's assertion package (`ASSERTION_PACKAGES`), by its package or `declare module` (in `Callbacks`). */
  protected abstract assertionPackage(declared: Ast.Node): boolean;
  /** For `checkWholeReads`: whether a library call's declaration derives its result from every key of the argument at `index`, by its shape (`keys`, `values`, `toPairs`, `entries`, `mapValues`): the argument fills a type parameter `T` that no other parameter names, and only functions are handed beside it (a key, a path or a list of keys binds which are read: `pick(todo, ['text'])`, `get(todo, 'a.b')`); a function handed beside it is called with each key or value (`forOwn`, `findKey`), or the declared result is built from `T` (`Array<keyof T>`, `ValueOfUnion<T>[]`, a type mapped over `keyof T`) but is not `T` or a list of it; and the result the call gets holds none of the argument's own types (`clone(todo)`, `merge(todo, extra)`, `groupBy`'s record of rows are copies, followed where they are read; a function returned is called later) (in `Callbacks`). */
  protected abstract enumeratesArgument(call: Ast.CallExpression, index: number): boolean;
  /** A function of the project handed where a library call calls it with schema data (`todos.map(byText)`, `todos.toSorted(compare)`, `Array.from(todos, label)`) is followed as if called there with that data, `todos.map((todo) => byText(todo))`: a parameter of a schema type gets a fragment (its slot, spread by the caller), one typed by what it reads (`{ text: string }`, `Pick<Todo, 'text'>`, `<T extends { text: string }>`) selects that, one typed unknown what it is cast to inside (else it is data handed whole: TACTIQL1096 when nothing reads it), and one typed any, or with any below it (`readonly any[]` handed a list), is TACTIQL1160. `only` keeps the parameters a callee of the project calls with the data alongside (in `FragmentSpreads`). */
  protected abstract followHanded(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node, only?: (index: number) => boolean): void;
  /** The arguments at a position, including those from spreads (in `Callbacks`). */
  protected abstract argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[];
  /** The parameters stored in a callee, also through a property assignment (in `Callbacks`). */
  protected abstract getterAliases(value: Ast.Node, target: CalleeTarget | undefined): ParamPath[];
  /** The functions the caller supplied at the path of a getter (in `Callbacks`). */
  abstract getterSources(reader: GetterReader, use: Pick<ParamPath, 'index' | 'path'>): FnNode[];
  /** The module an identifier of this module is imported from, as the import names it (in `Callbacks`). */
  protected abstract importedFrom(name: string): string | undefined;
  /** The literal a `const` of another module of the project holds, when it is a list or an object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`) that neither that module nor this one adds to: a registry of functions, followed like one written in this module (in `FragmentSpreads`). */
  protected abstract importedRegistry(declaration: Ast.Node): Ast.Node | undefined;
  /** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined (in `FragmentSpreads`). */
  protected abstract listItem(type: Sync.Type): Sync.Type | undefined;
  /** For `followHanded`: the objects handed as rows, the data's own or, for rows that hold it in members (`todos.map((todo) => ({ todo }))`), the objects those members hold (in `FragmentSpreads`). */
  protected abstract rowTargets(value: Value): readonly Target[];
  /** The component a tag names, and whether it is a package's: a function without a body, or (with no function the checker names) a class or bodiless function declared in a package, as AG Grid's `AgGridReact` is (in `FragmentSpreads`). */
  protected abstract tagComponent(element: Ast.JsxOpeningLikeElement): { fn: FnNode | undefined; packaged: boolean };
  /** `libraryKeys` (in `Callbacks`): what a call out of sight names of the data at an input, the data as `input.held` gives it. */
  protected abstract libraryKeysOf(input: Input, context: SinkContext): boolean;
  /** The recipe of TACTIQL1007 for a reason `unseen` gives (in `Callbacks`). */
  protected abstract unseenRecipe(reason: string): RecipeId<'TACTIQL1007'>;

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

  /** The schema types of data given to a form: its own, or for an object made of spreads (`{ ...todo, ...viewer }`), theirs. */
  private formDataTypenames(node: Ast.Node): readonly string[] {
    const own = this.dataTypenames(this.withoutNullish(this.typeAt(node)));
    if (own.length) return own;
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.ObjectLiteralExpression) return [];
    return (inner as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
      property.kind === this.kind.SpreadAssignment ? this.dataTypenames(this.withoutNullish(this.typeAt((property as Ast.SpreadAssignment).expression))) : []);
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
    // The data, and below which path of the form it is: an object made of it (`{ ...todo, ...viewer }`, `{ author: todo.author }`)
    // gives each its own.
    const sources: { expression: Ast.Node; prefix: string[] }[] = [];
    const inner = this.skipOuter(input.expression);
    if (inner.kind === k.ObjectLiteralExpression && !this.formDataTypenames(inner).length) return false;
    if (inner.kind === k.ObjectLiteralExpression && !this.dataTypenames(this.withoutNullish(this.typeAt(inner))).length) {
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) sources.push({ expression: (property as Ast.SpreadAssignment).expression, prefix: [] });
        else if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          if (name !== undefined && this.carriedAt(value).length) sources.push({ expression: value, prefix: [name] });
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
      const targets = this.resolve(source.expression).targets;
      const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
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
        const path = key.path.slice(source.prefix.length);
        if (!typenames.some((typename) => this.schema.field(typename, path[0]!))) continue;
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
    const expected = this.checker.getContextualType(at as Ast.Expression) ?? this.typeAt(at);
    const members = this.unionMembers([expected]);
    const paths = members.some((member) => {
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

  /**
   * For `libraryKeys`: whether a call of code out of sight that is given schema data at a place of its own type parameter
   * consumes it there, so whatever it reads of it is not seen: its result does not give the data back (`string`,
   * `WorkSheet`, an object written out whose members hold only functions and objects of their own, as react-hook-form's
   * `UseFormReturn`), where a container that holds it (`[S, Dispatch]` of `useState`, `Promise<T>`, `Map<K, V>`, `Fuse<T>`,
   * `Readonly<T>`, `{ data: T }`) is read where its contents are. Not the language's own functions, React's hooks, a
   * function that lists every key (TACTIQL1351's), a type parameter constrained to fields of the data, nor a
   * call that is given an item beside the rows at a place of the same parameter (`includes(todos, todo)`, `indexOf`),
   * which compares them.
   */
  protected consumedWhole(call: Ast.CallExpression, declared: Sync.Signature, own: readonly number[], tied: ReadonlySet<number>, input: Input,
    typenames: readonly string[]): boolean {
    const k = this.kind;
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const path = declaration?.path;
    if (!path || path === this.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
    // A test's assertion (`expect(todo)`, `assert.deepStrictEqual(value, todo)`): it compares what it is given, and a
    // field missing there fails the test (see `ASSERTION_PACKAGES`).
    const declaredAt = declaration?.resolve();
    if (declaredAt && this.assertionPackage(declaredAt)) return false;
    const callee = this.skipOuter(call.expression);
    if (this.libraryHook(call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
    // (A function that lists every key of it, `keys(todo)`, is TACTIQL1351's: see `checkWholeReads`.)
    if (input.name === undefined && this.enumeratesArgument(call, input.index)) return false;
    const { TypeFlags } = this.host.backend.sync;
    const mentions = (type: Sync.Type) => [...tied].some((parameter) => this.typeMentions(type, parameter, 0));
    // A function, or an object of functions (rxjs's `Partial<Observer<T>>`), that is called with the data.
    const calledWith = (type: Sync.Type, depth: number): boolean => depth <= 2 && this.unionMembers([this.withoutNullish(type)]).some((member) => {
      const signatures = this.facts.callSignaturesOf(member);
      if (signatures.length) return signatures.some((each) => each.parameters.some((_, at) => mentions(this.facts.parameterType(each, at))));
      return !!(member.flags & TypeFlags.Object) && !this.facts.isList(member) &&
        this.checker.getPropertiesOfType(member).some((property) => calledWith(this.checker.getTypeOfSymbol(property), depth + 1));
    });
    const opening = new Set<number>();
    const carries = (type: Sync.Type | undefined, opened: boolean, depth: number): boolean => {
      if (!type || depth > 5) return false;
      if (tied.has(type.id)) return true;
      const next = (each: Sync.Type | undefined) => carries(each, opened, depth + 1);
      if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
      if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
      if (type.isIndexedAccessType()) return next(type.getObjectType());
      if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
      if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
      if (type.isTypeReference()) {
        if (!this.checker.getTypeArguments(type).some(next)) return false;
        // The language's own containers (`Promise<T>`, `Map<K, V>`, a list, a tuple) hold what they are made of. A class
        // or interface of a package (`Fuse<T>`, `Exporter<T>`) gives the data back only through its members: one that
        // holds it, a method that returns it or calls back with it, an index signature of it. One that only takes it and
        // gives back strings (`new Exporter(todos).toCsv()`) consumed it where it may read any field.
        const declarations = type.getSymbol()?.declarations ?? [];
        if (this.facts.isList(type) || this.checker.isTupleType(type) || !declarations.length ||
          declarations.every((declaration) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path))) return true;
        if (opening.has(type.id)) return false;
        opening.add(type.id);
        // What it holds is what a generic of the project is taken to hold (`TypeFacts.heldTypes`): its members' types, its
        // methods' results, its index signatures. Beside that, a method that calls back with the data gives it back there.
        if (this.facts.heldTypes(type).some((held) => carries(held, false, depth + 1))) return true;
        return this.facts.typesOfSymbols(this.facts.recordMembers(type)[0]).some((member) => !!member &&
          this.facts.callSignaturesOf(this.withoutNullish(member)).some((each) => each.parameters.some((_, at) => calledWith(this.facts.parameterType(each, at), 0))));
      }
      // An object written out (`{ data: T; refetch(): void }`): a member that holds the data, not a function, nor what the
      // objects in it hold (react-hook-form's `control._options.values`).
      if (opened || !(type.flags & TypeFlags.Object)) return false;
      return this.checker.getPropertiesOfType(type).some((property) => {
        const member = this.checker.getTypeOfSymbol(property);
        return !this.facts.callSignaturesOf(this.withoutNullish(member)).length && carries(member, true, depth + 1);
      });
    };
    if (carries(this.checker.getReturnTypeOfSignature(declared), false, 0)) return false;
    // A type parameter constrained to fields of the data (`<T extends { done: boolean }>(todos: T[])`): those are what it
    // reads, selected where the constraint is taken; with an index signature beside them (`{ done: boolean; [key: string]:
    // unknown }`) it may read any other field too.
    const at = input.name === undefined ? [this.facts.parameterType(declared, input.index)] : this.genericMember([this.facts.parameterType(declared, input.index)], input.name);
    const parameters: Sync.TypeParameter[] = [];
    const find = (type: Sync.Type, depth: number): void => {
      if (depth > 4) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) parameters.push(type);
        return;
      }
      for (const member of this.unionMembers([type])) {
        if (member !== type) find(member, depth + 1);
        else for (const item of this.listItemTypes(member)) find(item, depth + 1);
      }
    };
    for (const type of at) find(type, 0);
    // (A union of them, `{ done: boolean } | { text: string }`, names what each member names, beside a member no row can be:
    // `undefined`, a function. See `libraryConstrained`'s fixture.)
    const namesFields = (constraint: Sync.Type | undefined): boolean => {
      if (!constraint) return false;
      const members = this.unionMembers([this.withoutNullish(constraint)]).filter((member) => !this.facts.callSignaturesOf(member).length);
      return members.some((member) => this.checker.getPropertiesOfType(member).some((property) => typenames.some((typename) => !!this.schema.field(typename, property.name)))) &&
        members.every((member) => !this.checker.getIndexInfosOfType(member).length);
    };
    if (parameters.some((parameter) => namesFields(parameter.getConstraint()))) return false;
    // A function handed beside the data at a place that takes it (`R.pipe(todos, R.map(...))`): the data goes to it, which
    // is followed, or said where it is not (TACTIQL1055).
    const hands = (call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      this.unionMembers([this.facts.parameterType(declared, index)]).some((member) => this.facts.callSignaturesOf(member).some((each) =>
        each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))))));
    if (hands) return false;
    // The same in the object the data is given in, at a member the call gives (`useReactTable({ data, columns })`, whose
    // columns take a row in `accessorFn`), in a list or an object there. Not a member it leaves out (react-hook-form's
    // `resolver`), nor a handler (`onRow`), which do not read the data for what the call makes of it.
    const argument = call.arguments?.[input.index];
    if (input.name !== undefined && argument && argument.kind !== k.SpreadElement) {
      const takesData = (type: Sync.Type, depth: number): boolean => depth <= 3 && this.unionMembers([type]).some((member) => {
        const signatures = this.facts.callSignaturesOf(member);
        if (signatures.length) return !this.handlerType([member]) && signatures.some((each) =>
          each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))));
        const items = this.listItemTypes(member);
        if (items.length) return items.some((item) => takesData(item, depth + 1));
        return !!(member.flags & TypeFlags.Object) &&
          this.checker.getPropertiesOfType(member).some((property) => takesData(this.withoutNullish(this.checker.getTypeOfSymbol(property)), depth + 1));
      });
      const given = this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(argument))).map((property) => property.name).filter((name) => name !== input.name);
      const parameter = this.facts.parameterType(declared, input.index);
      if (given.some((name) => this.genericMember([parameter], name).some((member) => takesData(this.withoutNullish(member), 0)))) return false;
    }
    // A method of what holds the same data (`expect(todo).toBe(todo)`, `_(todos).includes(todo)`): it compares them.
    if (callee.kind === k.PropertyAccessExpression &&
      this.heldTypenames(this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression))).some((typename) => typenames.includes(typename))) return false;
    if (input.name !== undefined) return true;
    // An item of the rows beside them at a place of the same type parameter: the call compares them.
    return !(call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      own.some((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0)) &&
      this.carriedAt(argument).some((typename) => typenames.includes(typename)));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field by, typed as any string (MUI's `field: string`, react-data-grid's
   * `key: string`, React's `Key`, `PropertyKey`): some string, and nothing but strings, numbers and null or undefined.
   */
  protected plainKeyType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => member.flags & TypeFlags.String) && members.every((member) =>
      member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void));
  }

  /**
   * For `libraryKeys`' `recordKeys`: a map of names to strings, under any name (`{ [key: string]: string }`, chart.js's
   * `parsing`), beside `false` or nothing: no named member, and each index signature's value a plain string.
   */
  protected keyRecord(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers(types.map((type) => this.withoutNullish(type))).filter((member) =>
      !(member.flags & (TypeFlags.BooleanLiteral | TypeFlags.Boolean | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return members.length > 0 && members.every((member) => {
      if (!(member.flags & TypeFlags.Object) || this.facts.callSignaturesOf(member).length) return false;
      const [properties, indexes] = this.facts.recordMembers(member);
      return !properties.length && indexes.length > 0 && indexes.every((info) => this.plainKeyType(info.valueType));
    });
  }

  /** For `libraryKeys`: a list of such strings (minisearch's `fields: string[]`, `readonly string[]`). */
  protected plainKeyList(type: Sync.Type): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const list = this.withoutNullish(type);
    // (Told by the type's flags first: the checker's array test is a round trip, and a library's column type has dozens of
    // members typed as functions and objects of their own, which no array is.)
    if (!(list.flags & TypeFlags.Object) || !((list as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
    const element = this.facts.isArray(list) ? this.facts.typeArguments(list)[0] : undefined;
    return !!element && this.plainKeyType(element);
  }

  /**
   * For `libraryKeys`: whether a function's declared type is a handler's, called for what it does and not for a value
   * (Formik's `onSubmit: (values, helpers) => void | Promise<any>`, `onChange`): every call signature returns `void`,
   * `undefined`, or a promise of nothing in particular. What such a function reads of the data is not how the library
   * reads it to show it. False where no type says (a function the library types `any`).
   */
  protected handlerType(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const signatures = this.unionMembers(types).flatMap((member) => this.facts.callSignaturesOf(member));
    if (!signatures.length) return false;
    const nothing = (type: Sync.Type) => !!(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never));
    return signatures.every((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).every((member) => {
      if (nothing(member)) return true;
      const name = member.getSymbol()?.name;
      if (!member.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return false;
      return this.checker.getTypeArguments(member).every((argument) => nothing(argument) || !!(argument.flags & (TypeFlags.Any | TypeFlags.Unknown)));
    }));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field or a path of fields by, written as a list or as one name (a Fuse
   * key's `name: string | string[]`), or a list alone (papaparse's `fields: string[]`, see `plainKeyList`).
   */
  protected keyOrKeyList(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([type]);
    return members.some((member) => this.plainKeyList(member)) && members.every((member) => this.plainKeyList(member) ||
      !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  }

  /** Whether names make a path of fields from the data's types (`['author', 'name']`): each a field, each before the last of an object type. */
  protected fieldPath(typenames: readonly string[], parts: readonly string[]): boolean {
    let types = typenames;
    for (const [index, part] of parts.entries()) {
      const field = types.map((type) => this.schema.field(type, part)).find((each) => !!each);
      if (!field) return false;
      if (index === parts.length - 1) return true;
      const named = this.schema.compositeFieldType(field);
      if (!named) return false;
      types = this.schema.possibleTypes(named);
    }
    return false;
  }

  /**
   * For `libraryKeys`: the members of a library's object type (`types`, but `except`) that take what React renders
   * (`header?: ReactNode`), or a function given no row that returns it (`renderHeader: () => ReactNode`): where a label
   * goes that names no field. Told by the type: the element type of `element`'s JSX, or React's element type (`props`,
   * `type` and `key`).
   */
  protected renderedMembers(types: readonly Sync.Type[], except: string, element: Ast.Node | undefined): string[] {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const elementType = element && (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement)
      ? this.typeAt(element.parent?.kind === k.JsxElement ? element.parent : element) : undefined;
    const renders = (type: Sync.Type): boolean => this.unionMembers([this.withoutNullish(type)]).some((member) => {
      if (member.flags & (TypeFlags.Any | TypeFlags.Unknown) || !(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.callSignaturesOf(member).length) return false;
      if (elementType && member.id === elementType.id) return true;
      const names = new Set(this.checker.getPropertiesOfType(member).map((property) => property.name));
      return names.has('props') && names.has('type') && names.has('key');
    });
    const out: string[] = [];
    for (const container of this.unionMembers(types.map((each) => this.withoutNullish(each)))) {
      if (!(container.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
      for (const property of this.checker.getPropertiesOfType(container)) {
        if (property.name === except || out.includes(property.name)) continue;
        const type = this.withoutNullish(this.facts.propertyType(container, property.name) ?? this.checker.getTypeOfSymbol(property));
        const signatures = this.facts.callSignaturesOf(type);
        const label = signatures.length
          ? signatures.some((signature) => !signature.parameters.some((_, index) => this.reachesRow(this.facts.parameterType(signature, index), 0)) &&
            renders(this.checker.getReturnTypeOfSignature(signature)))
          : renders(type);
        if (label) out.push(property.name);
      }
    }
    return out.slice(0, 2);
  }

  /**
   * What a package's element given rows hands the library, as `childColumns` (children-columns.ts) sorts it: the
   * element's own props (`parent`; not the rows, nor those typed by its type parameters, which `libraryKeys` walks), and
   * each element inside it: a package's component, one child per item for one made by `.map` over a list the compiler
   * sees (written in place, or a const of this module nothing writes), its props those the item holds (`{...column}`,
   * `dataKey={bar.dataKey}`); a component of this project, whose reads the library may reach, is opaque. A child generic
   * in its props (recharts' `<Bar>`, `dataKey?: DataKey<T>` with `Bar`'s own `T`) has its keys typed; one given data of
   * its own at a position of its type parameter (`<Bar data={rows} dataKey="x" />`) reads that data, and is left to its
   * own walk.
   */
  protected childInstances(element: Ast.JsxOpeningLikeElement, props: Sync.Type, skip: (name: string) => boolean): ChildInstance<Ast.Node>[] {
    const k = this.kind;
    if (element.kind !== k.JsxOpeningElement) return [];
    const out: ChildInstance<Ast.Node>[] = [];
    const component = this.shortText(element.tagName);
    const own = this.writtenProps(element).filter(({ name, spread }) => spread || !skip(name));
    out.push({ component, parent: true, props: own.map(({ name, value, spread }) => spread
      ? { name: '', value, typedKey: false, plainString: false, inert: false, opaque: 'spread' as const, text: `<${component} {...${this.shortText(value)}}>` }
      : this.childProp(element, component, props, new Set(), name, value)) });
    const visit = (node: Ast.Node, depth: number): void => {
      if (depth > 12) return;
      if (node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement) {
        const child = (node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node) as Ast.JsxOpeningLikeElement;
        const tag = child.tagName;
        const intrinsic = tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text);
        if (!intrinsic) {
          if (this.tagComponent(child).packaged) {
            const instances = this.childInstancesOf(child);
            if (instances) out.push(...instances);
          } else {
            out.push({ component: this.shortText(tag), props: [{ name: '', value: child, typedKey: false, plainString: false, inert: false, opaque: 'component',
              text: `<${this.shortText(tag)}>` }] });
          }
        }
        // Its children (not its props: a function or an element handed there is the prop's, told by `childProp`).
        if (node.kind === k.JsxElement) for (const each of (node as Ast.JsxElement).children) visit(each, depth + 1);
        return;
      }
      node.forEachChild((each) => visit(each, depth + 1));
    };
    for (const child of (element.parent as Ast.JsxElement).children) visit(child, 0);
    return out;
  }

  /** The props an element is written with: by name, those of a spread of an object read where it is written; another spread as itself. */
  private writtenProps(element: Ast.JsxOpeningLikeElement): { name: string; value: Ast.Node; spread?: boolean }[] {
    const k = this.kind;
    const written: { name: string; value: Ast.Node; spread?: boolean }[] = [];
    for (const attribute of element.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        const expression = (attribute as Ast.JsxSpreadAttribute).expression;
        const held = this.spreadObject(expression);
        if (held) for (const [name, value] of held) written.push({ name, value });
        else written.push({ name: '', value: expression, spread: true });
        continue;
      }
      const name = this.nameOfProperty((attribute as Ast.JsxAttribute).name);
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const value = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      if (name !== undefined && value && name !== 'key' && name !== 'ref') written.push({ name, value });
    }
    return written;
  }

  /** For `childInstances`: one package element inside the rows' element, as one child or one per item of its list. */
  private childInstancesOf(child: Ast.JsxOpeningLikeElement): ChildInstance<Ast.Node>[] | undefined {
    const k = this.kind;
    const signature = this.signatureOf(child);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
    const declared = declaration && this.facts.declaredSignature(declaration);
    // Generic in its props by its own signatures (recharts' `<Bar>`), not by those of a class it extends: PrimeReact's
    // `class Column extends Component<ColumnProps>` resolves to `Component`'s constructor, whose `P` the class fixes.
    const tag = this.withoutNullish(this.typeAt(child.tagName));
    const { SignatureKind } = this.host.backend.sync;
    const generic = [...this.checker.getSignaturesOfType(tag, SignatureKind.Construct), ...this.checker.getSignaturesOfType(tag, SignatureKind.Call)]
      .some((each) => (each.typeParameters ?? []).length > 0);
    const own = new Set<number>(generic ? declared?.typeParameters ?? [] : []);
    // A child not generic in its props: the props the element is checked against.
    const props = own.size && declared ? this.facts.parameterType(declared, 0) : this.checker.getContextualType(child.attributes as unknown as Ast.Expression);
    if (!props) return undefined;
    const component = this.shortText(child.tagName);
    const written = this.writtenProps(child);
    // (Given data of its own at a position of its type parameter, `<Bar data={rows} dataKey="x" />`: its keys are that data's.)
    if (own.size && written.some(({ name, value, spread }) => !spread && this.quoted(value) === undefined && !this.isFunctionLiteral(this.skipOuter(value)) &&
      this.genericMember([props], name).some((type) => [...own].some((parameter) => this.typeMentions(type, parameter, 0)) && !this.keyPosition(type, own, 0)))) {
      return undefined;
    }
    // Made by `.map` over a list: the item each prop reads (`column` of `columns.map((column) => ...)`).
    const items = this.mappedItems(written.map((each) => each.value));
    const instance = (item: ReadonlyMap<string, Ast.Node> | undefined): ChildInstance<Ast.Node> => {
      const out: ChildProp<Ast.Node>[] = [];
      for (const { name, value, spread } of written) {
        if (spread) {
          const at = items?.parameter && this.skipOuter(value);
          if (item && at && at.kind === k.Identifier && this.declarationOf(at) === items!.parameter) {
            for (const [member, held] of item) {
              if (member !== 'key' && member !== 'ref') out.push(this.childProp(child, component, props, own, member, held, `${member}={${this.shortText(held)}}`));
            }
          } else {
            out.push({ name: '', value, typedKey: false, plainString: false, inert: false, opaque: 'spread', text: `<${component} {...${this.shortText(value)}}>` });
          }
          continue;
        }
        const member = item && items ? this.itemMember(value, items.parameter) : undefined;
        if (member !== undefined) {
          const held = item!.get(member);
          if (held) out.push(this.childProp(child, component, props, own, name, held, `${name}={${this.shortText(value)}}`));
          continue;
        }
        out.push(this.childProp(child, component, props, own, name, value));
      }
      return { component, props: out };
    };
    return items?.list ? items.list.map((item) => instance(item)) : [instance(undefined)];
  }

  /** A string written as one (`"x"`, `'x'`, `` `x` ``), through parentheses and casts. */
  private quoted(value: Ast.Node): string | undefined {
    const literal = this.skipOuter(value);
    return literal.kind === this.kind.StringLiteral || literal.kind === this.kind.NoSubstitutionTemplateLiteral ? (literal as Ast.StringLiteral).text : undefined;
  }

  /**
   * For `childInstances`: what one prop of the element or a child hands the library, by its type and its value (see
   * `childColumns`). Also for `libraryKeys`: a member of an object written in a call or a prop typed by the rows' type
   * parameter (`props` the types declared there; `element` the element whose prop it is, none in a call).
   */
  protected childProp(element: Ast.JsxOpeningLikeElement | undefined, component: string, props: Sync.Type | readonly Sync.Type[], own: ReadonlySet<number>,
    name: string, value: Ast.Node, shown?: string): ChildProp<Ast.Node> {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const node = this.skipOuter(value);
    const containers = 'flags' in props ? [props as Sync.Type] : props as readonly Sync.Type[];
    const types = this.genericMember(containers, name);
    const literal = this.quoted(value);
    const text = `<${component} ${shown ?? (literal !== undefined && value.kind === k.StringLiteral ? `${name}=${this.shortText(value)}` : `${name}={${this.shortText(value)}}`)}>`;
    const typedKey = own.size > 0 && types.some((type) => this.keyPosition(type, own, 0));
    const plainString = types.some((type) => this.plainKeyType(type));
    const base = { name, value, literal, typedKey, plainString, inert: false, text };
    // What React renders (`header?: ReactNode`), told by an element of this module's JSX fitting it.
    const renderable = () => {
      if (!element) return false;
      const elementType = this.typeAt(element.parent.kind === k.JsxElement ? element.parent : element);
      // (The element's type itself, or React's element type it fits, which has `props`: not any object type an empty
      // `JSX.Element` would fit.)
      return this.unionMembers(types).some((member) => member.id === elementType.id || (!(member.flags & (TypeFlags.Any | TypeFlags.Unknown)) &&
        !!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) && this.checker.getPropertiesOfType(member).some((property) => property.name === 'props') &&
        this.checker.isTypeAssignableTo(elementType, member)));
    };
    // One the analysis follows as called with a row (see `annotatedRowsOf`): what it reads is selected where it reads it.
    const held = node.kind === k.Identifier ? this.declarationOf(node) : undefined;
    const written = this.isFunctionLiteral(node) ? node : held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name) &&
      (held as Ast.VariableDeclaration).initializer && this.isFunctionLiteral(this.skipOuter((held as Ast.VariableDeclaration).initializer!))
      ? this.skipOuter((held as Ast.VariableDeclaration).initializer!) : undefined;
    if (written) {
      const site = this.callbackSite(written as FnNode);
      if (site && this.annotatedRowsOf(written as Ast.ArrowFunction, site)) return { ...base, typedKey: false, inert: true, followed: true };
    }
    if (this.isFunctionLiteral(node)) return this.functionReadsRow(node) ? { ...base, opaque: 'function' } : { ...base, inert: true };
    if (node.kind === k.JsxElement || node.kind === k.JsxSelfClosingElement || node.kind === k.JsxFragment) {
      // An element handed as a prop (`content={<CustomTooltip />}`): a component of this project there may be given rows.
      const opening = (node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node) as Ast.JsxOpeningLikeElement;
      const project = node.kind !== k.JsxFragment && !(opening.tagName.kind === k.Identifier && /^[a-z]/.test((opening.tagName as Ast.Identifier).text)) &&
        !this.tagComponent(opening).packaged;
      const reaches = project && this.componentReachesRow(opening);
      return reaches ? { ...base, opaque: 'component' } : { ...base, inert: true };
    }
    if (literal !== undefined) return { ...base, inert: !typedKey && (renderable() || this.domAttribute(containers, name, 0)) };
    const type = this.withoutNullish(this.typeAt(node));
    // A function by name (`tickFormatter={format}`): what its parameters may hold.
    const signatures = this.facts.callSignaturesOf(type);
    if (signatures.length && !(type.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
      const reaches = signatures.some((signature) => signature.parameters.some((_, index) => this.reachesRow(this.facts.parameterType(signature, index), 0)));
      return reaches ? { ...base, opaque: 'function' } : { ...base, inert: true };
    }
    // Strings the compiler sees all of: a list of them, the keys of an object for a prop typed with a string index
    // signature (`filters={{ title: ... }}`), a union of string literals (`sortKey: 'title' | 'number'`).
    let literals: string[] | undefined;
    if (node.kind === k.ArrayLiteralExpression) {
      const strings = (node as Ast.ArrayLiteralExpression).elements.map((each) => this.quoted(each));
      if (strings.every((each) => each !== undefined)) literals = strings as string[];
    } else if (node.kind === k.ObjectLiteralExpression) {
      // Its keys where the prop is typed with a string index signature (`filters={{ title: ... }}`), and the strings
      // written as its values (`tableStyle={{ minWidth: '50rem' }}`); a value known only when the program runs that may
      // be a string leaves it unseen.
      const keyed = this.unionMembers(types).some((member) => this.checker.getIndexInfosOfType(member).some((info) => !!(info.keyType.flags & TypeFlags.String)));
      literals = this.writtenStrings(node as Ast.ObjectLiteralExpression, keyed, 0);
    } else {
      const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      if (members.every((member) => !!(member.flags & TypeFlags.StringLiteral))) literals = members.map((member) => (member as Sync.StringLiteralType).value);
    }
    if (literals && !typedKey && (renderable() || this.domAttribute(containers, name, 0))) return { ...base, inert: true };
    if (literals) return { ...base, literals };
    if (typedKey) return base;
    // Nothing of a field name it can carry, or what React renders, or the DOM's (`className={styles.table}`, `stroke={color}`).
    const inert = !this.carriesString(type, 0) || renderable() || this.domAttribute(containers, name, 0);
    return { ...base, inert };
  }

  /**
   * For `childProp`: the strings an object written in place holds: its keys where `keyed` (a prop typed with a string
   * index signature), else its values, nested objects and lists of them; undefined when one of those values may be a
   * string the compiler does not see.
   */
  private writtenStrings(node: Ast.ObjectLiteralExpression, keyed: boolean, depth: number): string[] | undefined {
    const k = this.kind;
    if (depth > 3) return undefined;
    const out: string[] = [];
    const value = (expression: Ast.Node): boolean => {
      const inner = this.skipOuter(expression);
      const quoted = this.quoted(inner);
      if (quoted !== undefined) return out.push(quoted), true;
      if (inner.kind === k.ObjectLiteralExpression) {
        const nested = this.writtenStrings(inner as Ast.ObjectLiteralExpression, false, depth + 1);
        return nested ? (out.push(...nested), true) : false;
      }
      if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.every((each) => value(each));
      return !this.carriesString(this.withoutNullish(this.typeAt(inner)), 0) || this.isFunctionLiteral(inner) && !this.functionReadsRow(inner);
    };
    for (const property of node.properties) {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return undefined;
      const name = this.nameOfProperty(property.name!);
      if (name === undefined) return undefined;
      // (Keyed, `filters={{ title: { value, matchMode } }}`: its keys name what it reads; what it holds at each is no key.)
      if (keyed) {
        out.push(name);
        continue;
      }
      if (!value(property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name)) return undefined;
    }
    return out;
  }

  /**
   * For `childProp`: whether a function handed to a library reads into a row: a parameter typed so it may hold one (any,
   * unknown, a type parameter, schema data, or an object with such a member) whose row it reads anything of (`row.x`,
   * `row[key]`, spread, handed to a function other than `String`, `Number` or `Boolean`, destructured). Formatted,
   * compared, returned or put in a template, a row is not read; a member of an object that holds one (`event.index` of
   * `{ data: any; index: number }`) is read only where that member may itself be a row (`event.data.text`).
   *
   * Never read into, either: a value that may be a row used only by a member no field of the schema is named by
   * (`v.toFixed(1)`, `v.toLocaleDateString()`), called with nothing but plain values, whose result is not read into in
   * turn; and one handed to a built-in that converts it to a primitive (`new Date(v)`, `Math.round(v)`, `takesAsValue`).
   * On a row such a member is undefined, so no field it has is missed. A field named on it (`new Date(row.createdAt)`), a
   * member that hands the row or its keys back (`ROW_MEMBERS`), a function handed to the member (`v.map((row) =>
   * row.text)`) or a key in brackets read it.
   */
  private functionReadsRow(fn: Ast.ArrowFunction | Ast.FunctionExpression): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const isRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) || this.heldTypenames(type).length > 0;
    const outerOf = (node: Ast.Node): Ast.Node => {
      let outer = node;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      return outer;
    };
    // A value that can hold no row and hand none on: a primitive, or an object written in place of them (`{ month: 'short' }`).
    const plain = (argument: Ast.Node): boolean => {
      const node = this.skipOuter(argument);
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment &&
          plain((property as Ast.PropertyAssignment).initializer));
      }
      const members = this.unionMembers([this.typeAt(node)]);
      return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike |
        TypeFlags.BooleanLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    };
    // A built-in of the language that takes what it is handed as a value (`new Date(v)`, `takesAsValue`): its value declared
    // in the language's library (an interface of the app's that adds to `Date` changes nothing of what the call does).
    const valueBuiltin = (callee: Ast.Node): boolean => {
      const target = this.calleeTarget(callee);
      const declared = target?.symbol?.valueDeclaration;
      if (!target || !declared || !isLanguageLibPath(declared.path)) return false;
      const receiver = target.receiver && this.skipOuter(target.receiver);
      if (target.receiver && receiver?.kind !== k.Identifier) return false;
      return takesAsValue(receiver ? (receiver as Ast.Identifier).text : undefined, target.text);
    };
    // Whether a use of a value that may reach a row reads into one.
    const reads = (value: Ast.Node, type: Sync.Type): boolean => {
      const use = outerOf(value);
      const parent = use.parent;
      if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
        (parent as Ast.PropertyAccessExpression).expression === use) {
        if (isRow(this.withoutNullish(type))) {
          if (parent.kind !== k.PropertyAccessExpression) return true;
          const name = (parent as Ast.PropertyAccessExpression).name.text;
          if (this.schema.isFieldName(name) || ROW_MEMBERS.has(name)) return true;
          // A member no field is named by (`v.toFixed(1)`): undefined on a row, so what it gives is followed instead,
          // itself a value that may be a row, as long as nothing but plain values is handed to it.
          const member = outerOf(parent);
          const call = member.parent;
          const result = call?.kind === k.CallExpression && (call as Ast.CallExpression).expression === member ? call as Ast.CallExpression : undefined;
          if (result && !result.arguments.every(plain)) return true;
          const given = this.typeAt(result ?? parent);
          return this.reachesRow(given, 0) && reads(result ?? parent, given);
        }
        const member = this.typeAt(parent);
        return this.reachesRow(member, 0) && reads(parent, member);
      }
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && (parent as Ast.CallExpression).expression !== use &&
        valueBuiltin((parent as Ast.CallExpression).expression)) return false;
      return !(parent.kind === k.TemplateSpan || parent.kind === k.BinaryExpression || parent.kind === k.PrefixUnaryExpression ||
        parent.kind === k.PostfixUnaryExpression || parent.kind === k.TypeOfExpression || parent.kind === k.ReturnStatement ||
        parent.kind === k.ConditionalExpression || parent === fn ||
        (parent.kind === k.CallExpression && (parent as Ast.CallExpression).expression !== use &&
          (parent as Ast.CallExpression).expression.kind === k.Identifier &&
          ['String', 'Number', 'Boolean'].includes(((parent as Ast.CallExpression).expression as Ast.Identifier).text)));
    };
    for (const parameter of fn.parameters) {
      const type = this.typeAt(parameter.name);
      if (!this.reachesRow(type, 0)) continue;
      if (parameter.name.kind !== k.Identifier) return true;
      const symbol = this.checker.getSymbolAtLocation(parameter.name);
      let found = false;
      const visit = (node: Ast.Node): void => {
        if (found) return;
        if (node.kind === k.Identifier && node !== parameter.name && (node as Ast.Identifier).text === (parameter.name as Ast.Identifier).text &&
          this.checker.getSymbolAtLocation(node) === symbol) {
          if (reads(node, type)) found = true;
          return;
        }
        node.forEachChild(visit);
      };
      if (fn.body) visit(fn.body);
      if (found) return true;
    }
    return false;
  }

  /**
   * For `childProp`: whether a component of this project handed to a package's element as a prop (`content={<CustomTooltip
   * />}`) may be given a row where it reads. A function whose parameter is destructured where it is declared, with no
   * rest element and no use of `arguments`, can read nothing but the props it names (`{ active, payload }`, defaults or
   * not): those are looked into, also through `memo(...)`, whose function the checker names as the tag's. Anything else,
   * its props whole: a parameter by name (`props`, destructured in the body or not), a function that also takes a `ref`
   * (`forwardRef(...)`), a class, one made by a wrapper of this project (the function it returns takes its props by name).
   */
  private componentReachesRow(opening: Ast.JsxOpeningLikeElement): boolean {
    const k = this.kind;
    const props = this.checker.getContextualType(opening.attributes as unknown as Ast.Expression) ?? this.typeAt(opening.attributes);
    const fn = this.tagComponent(opening).fn;
    const pattern = fn?.body && fn.parameters.length === 1 ? fn.parameters[0]!.name : undefined;
    if (pattern?.kind !== k.ObjectBindingPattern) return this.reachesRow(props, 0);
    const elements = (pattern as Ast.ObjectBindingPattern).elements;
    const names = elements.map((element) => element.dotDotDotToken ? undefined : this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName));
    let reads = false;
    const visit = (node: Ast.Node): void => {
      if (reads) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments') reads = true;
      else node.forEachChild(visit);
    };
    visit(fn!.body!);
    if (reads || names.some((name) => name === undefined)) return this.reachesRow(props, 0);
    const own = this.withoutNullish(props);
    return names.some((name) => {
      const type = this.facts.propertyType(own, name!);
      return !type || this.reachesRow(type, 1);
    });
  }

  /** For `childProp`: whether a value of this type may hold a row (any, unknown, a type parameter, schema data, or such a member). */
  private reachesRow(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
    if (this.heldTypenames(type).length) return true;
    if (depth > 4) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.reachesRow(member, depth));
    if (!(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.reachesRow(item, depth + 1));
    if (this.checker.getIndexInfosOfType(type).some((info) => this.reachesRow(info.valueType, depth + 1))) return true;
    return this.checker.getPropertiesOfType(type).slice(0, 40).some((property) => this.reachesRow(this.checker.getTypeOfSymbol(property), depth + 1));
  }

  /** For `childProp`: whether a value of this type may hold a string (one that could name a field). */
  private carriesString(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.StringLike | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
    if (depth > 2) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.carriesString(member, depth + 1));
    if (!(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.carriesString(item, depth + 1));
    if (this.checker.getIndexInfosOfType(type).some((info) => this.carriesString(info.valueType, depth + 1))) return true;
    return this.checker.getPropertiesOfType(type).slice(0, 40).some((property) => this.carriesString(this.checker.getTypeOfSymbol(property), depth + 1));
  }

  /**
   * For `childProp`: whether the props an element takes have `name` from React's DOM attribute types (`HTMLAttributes`,
   * `SVGAttributes`, ... as React declares them, in `@types/react` or a module `react`), also where the element's own
   * interface declares it again (PrimeReact's DataTable declares `className` and extends the input's attributes). Read
   * off the declarations in the program, not a list.
   */
  private domAttribute(types: readonly Sync.Type[], name: string, depth: number): boolean {
    const k = this.kind;
    const fromReact = (node: Ast.Node | undefined): boolean => {
      const owner = node?.parent;
      if (owner?.kind !== k.InterfaceDeclaration || !/Attributes$/.test((owner as Ast.InterfaceDeclaration).name.text)) return false;
      if (owner.getSourceFile().fileName.includes('/@types/react/')) return true;
      for (let at: Ast.Node | undefined = owner.parent; at; at = at.parent) {
        if (at.kind === k.ModuleDeclaration && /^["']?react["']?$/i.test(this.shortText((at as Ast.ModuleDeclaration).name))) return true;
      }
      return false;
    };
    const members = this.unionMembers(types).flatMap((member) => member.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...(member as Sync.UnionOrIntersectionType).getTypes()] : [member]);
    for (const member of members) {
      const property = this.checker.getPropertiesOfType(member).find((each) => each.name === name);
      if (!property) continue;
      if (property.declarations.some((declaration) => fromReact(declaration.resolve()))) return true;
      if (depth > 3) continue;
      for (const declaration of member.getSymbol()?.declarations ?? []) {
        const node = declaration.resolve();
        if (node?.kind !== k.InterfaceDeclaration) continue;
        for (const clause of (node as Ast.InterfaceDeclaration).heritageClauses ?? []) {
          for (const base of clause.types) if (this.domAttribute([this.typeAt(base)], name, depth + 1)) return true;
        }
      }
    }
    return false;
  }

  /**
   * For `childInstancesOf`: the parameter of the `.map` callback a child element's props read (`column` of
   * `columns.map((column) => <Column {...column} />)`), and the items of its list where the compiler reads them: objects
   * written in a list in place, or in a const of this module nothing writes. Undefined when no prop reads such a parameter;
   * `list` undefined when its list is out of sight (imported, a parameter).
   */
  private mappedItems(values: readonly Ast.Node[]): { parameter: Ast.Node; list?: ReadonlyMap<string, Ast.Node>[] } | undefined {
    const k = this.kind;
    for (const value of values) {
      let node = this.skipOuter(value);
      if (node.kind === k.PropertyAccessExpression) node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      if (node.kind !== k.Identifier) continue;
      const parameter = this.declarationOf(node);
      if (parameter?.kind !== k.Parameter) continue;
      const fn = parameter.parent;
      if (!fn || !this.isFunctionLiteral(fn) || (fn as Ast.ArrowFunction).parameters[0] !== parameter) continue;
      let outer: Ast.Node = fn;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const call = outer.parent;
      if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== outer) continue;
      const callee = (call as Ast.CallExpression).expression;
      if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'map') continue;
      let list = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const held = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
          this.isConstName((declaration as Ast.VariableDeclaration).name) && !this.host.listWriter(declaration as Ast.VariableDeclaration)
          ? (declaration as Ast.VariableDeclaration).initializer : undefined;
        if (!held) return { parameter };
        list = this.skipOuter(held);
      }
      if (list.kind !== k.ArrayLiteralExpression) return { parameter };
      const items = (list as Ast.ArrayLiteralExpression).elements.map((element) => this.spreadObject(element));
      return items.every((item) => !!item) ? { parameter, list: items as ReadonlyMap<string, Ast.Node>[] } : { parameter };
    }
    return undefined;
  }

  /** For `childInstancesOf`: the member of a `.map` item a prop reads (`bar.dataKey`: `dataKey`). */
  private itemMember(value: Ast.Node, parameter: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(value);
    if (node.kind !== k.PropertyAccessExpression) return undefined;
    const object = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    return object.kind === k.Identifier && this.declarationOf(object) === parameter ? (node as Ast.PropertyAccessExpression).name.text : undefined;
  }

  /**
   * What a function called with schema data was made by, when it was made by a call of code out of sight (lodash/fp's
   * `fp.sortBy<Todo>('text')`): that call, written in place or held in a const of this module; or the name it is
   * reached by when it was made where this module cannot see the call (imported, a parameter, a `let`). Undefined for
   * anything else (a project function, a library function itself, a parameter: what is handed in is followed as before).
   */
  protected curriedSource(callee: Ast.Node, depth: number): { call?: Ast.CallExpression; name?: Ast.Node; from?: string } | undefined {
    const k = this.kind;
    const value = this.skipOuter(callee);
    if (depth > 4) return undefined;
    if (value.kind === k.CallExpression) return this.isExternalCall(value as Ast.CallExpression) ? { call: value as Ast.CallExpression } : undefined;
    if (value.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(value);
    if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
    if (declaration.getSourceFile().fileName !== this.file) {
      const specifier = this.importedFrom((value as Ast.Identifier).text);
      return { name: value, from: specifier ? `"${specifier}"` : 'another module' };
    }
    const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
      ? declaration as Ast.VariableDeclaration : undefined;
    return variable?.initializer ? this.curriedSource(variable.initializer, depth + 1) : undefined;
  }

  /**
   * The keys the steps of a composition name (`fp.flow(fp.sortBy('text'), fp.map('id'))`): string literals, or lists of
   * them, handed to the out-of-sight calls given to a call of code out of sight. Each with the step that names it.
   */
  protected composedKeys(call: Ast.CallExpression): { step: Ast.CallExpression; key: string }[] {
    const k = this.kind;
    const out: { step: Ast.CallExpression; key: string }[] = [];
    for (const argument of call.arguments) {
      const step = this.skipOuter(argument);
      if (step.kind !== k.CallExpression || !this.isExternalCall(step as Ast.CallExpression)) continue;
      for (const given of (step as Ast.CallExpression).arguments) {
        const value = this.skipOuter(given);
        const text = (node: Ast.Node) => {
          const literal = this.skipOuter(node);
          return literal.kind === k.StringLiteral || literal.kind === k.NoSubstitutionTemplateLiteral ? (literal as Ast.StringLiteral).text : undefined;
        };
        const texts = value.kind === k.ArrayLiteralExpression ? (value as Ast.ArrayLiteralExpression).elements.map(text) : [text(value)];
        for (const key of texts) if (key !== undefined) out.push({ step: step as Ast.CallExpression, key });
      }
    }
    return out;
  }

  /**
   * Whether a call of code out of sight composes functions (`fp.flow(fp.filter(...), fp.map(...))`, `_.flowRight(f, g)`):
   * named as lodash, ramda and fp-ts name it, or given two functions or more and nothing else.
   */
  protected composes(call: Ast.CallExpression): boolean {
    const callee = this.skipOuter(call.expression);
    const name = callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text : undefined;
    if (name !== undefined && ['flow', 'flowRight', 'pipe', 'compose'].includes(name)) return true;
    return call.arguments.length >= 2 &&
      call.arguments.every((argument) => this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length > 0);
  }

  /**
   * A function a library made that a curried call of code out of sight is given, written in it or held in a const of this
   * module (`fp.filter(fp.matches({ done: true }))`, `fp.map(byText)` of `const byText = fp.property('text')`). Not a value
   * that is no function (jotai's `useSetAtom(todoAtom)` of `const todoAtom = atom(...)`).
   */
  protected madeStep(call: Ast.CallExpression): Ast.Node | undefined {
    return call.arguments.find((argument) => {
      const value = this.skipOuter(this.writtenValue(argument));
      return value.kind === this.kind.CallExpression && this.isExternalCall(value as Ast.CallExpression) &&
        this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length > 0;
    });
  }

  /**
   * Schema data handed to a function made by a call of code out of sight where this module cannot tie the keys that call
   * was given to the data (`curriedSource`): made in another module or handed in, or composed (`fp.flow(...)`). TACTIQL1013,
   * naming the function and the keys it can see, with the forms that hand the keys and the data to one call. True when
   * it reported; false when the input is not schema data, or a composition names no key (then the data is what the
   * declared types say: a callback, or TACTIQL1352).
   */
  protected curriedRefused(input: Input, node: Ast.CallExpression, source: { call?: Ast.CallExpression; name?: Ast.Node; from?: string }): boolean {
    const targets = this.resolve(input.expression).targets;
    let item = this.withoutNullish(this.typeAt(input.expression));
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    const typenames = this.facts.direct(item);
    if (!targets.length || !typenames.length || input.nested?.length || input.spread) return false;
    const data = this.shortText(input.expression);
    const callee = this.shortText(node.expression);
    if (source.call) {
      const keys = this.composedKeys(source.call);
      // A step a library made from a pattern or a path (`fp.filter(fp.matches({ done: true }))`, or a const of one): what it
      // reads is in what it was made with, so the function is written here, and handed the data in the same call.
      // (Not a step of a composition, `fp.flow(fp.filter(...), fp.map(...))`: the function is not handed the data in the
      // same call there. What the composed function is typed to take says what it is handed: plain rows for `any`.)
      // (A step that is an iteratee made of one key, `fp.map(fp.property('text'))`: the key goes to the call that takes the
      // step, beside the data, `fp.map('text', todos)`.)
      const composition = this.composes(source.call);
      const keyed = keys.length > 0 && (composition || (keys.length === 1 && keys[0]!.step.arguments.length === 1));
      const made = keyed || composition ? undefined : this.madeStep(source.call);
      if (made) {
        const head = this.shortText(source.call.expression).replace(/<[^<>]*>$/, '');
        const fix = `${head}((item: ${typenames[0]}) => item.${this.unseenFields()[0]}, ${data})`;
        this.report('error', codes.callbackUnbound, input.expression,
          `Cannot see which fields "${callee}" reads on "${data}": it calls "${this.shortText(made)}", a function a library made from the ` +
            'arguments it was given, with the data, and what it reads is in those, which the compiler does not follow. Write the ' +
            `function here, reading the fields it needs by name, and hand it the data in the same call: ${fix}.${this.unseenNote(fix)}`,
          { recipe: 'write-the-function' });
        return true;
      }
      if (!keyed) return false;
      const first = keys[0]!;
      const step = this.shortText((composition ? first.step : source.call).expression).replace(/<[^<>]*>$/, '');
      const member = step.split('.').at(-1)!;
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which fields "${callee}" reads on "${data}": the keys its steps name (${keys.map((each) => `'${each.key}'`).join(', ')}) meet ` +
          'the data only when the composed function runs, where the compiler cannot tie them to it, and only the fields the code names are fetched. ' +
          `Hand ${composition ? 'each step' : `"${step}"`} the key and the data in one call, ${step}('${first.key}', ${data}), or use lodash's own form, ${member}(${data}, '${first.key}').`,
        { recipe: 'key-beside-the-data' });
      return true;
    }
    const name = this.shortText(source.name!);
    this.report('error', codes.computedKey, input.expression,
      `Cannot tell which fields "${name}" reads on "${data}": it is a function made in ${source.from} by a call of code out of sight, with the ` +
        'keys that call was given there, and the compiler ties keys to the data only where the call that takes them and the data meet in one ' +
        `module. Make the function in this module, beside the data, or call it with the data in ${source.from}.`,
      { recipe: 'curry-beside-the-data' });
    return true;
  }

  /**
   * Schema data handed to code outside the project (a declaration without code: a package's, the language's, a
   * `declare`) at a position typed so that it can read any field: `any`, `unknown`, `object`, `{}`, an index signature,
   * a list of those (`<BarChart data={todos}>` with `data?: any[]`). No type says which fields it reads, so none is
   * selected for it: TACTIQL1352, with the fields handed as a plain object. Quiet where the library only compares or
   * keeps the reference, or prints it (`QUIET_ANY_CALLEES`, React's and Preact's hooks: their dependency lists), and
   * where another code says it (TACTIQL1351's serializers and key listers). True when it reported.
   */
  protected libraryReadsAnything(input: Input, context: SinkContext, expected: Sync.Type): boolean {
    const k = this.kind;
    const node = context.node;
    // (Given to a setter of this module's state typed with any: TACTIQL1160 says it, with the state's type to write.)
    if (this.anyStateCall(node)) return false;
    // (Spread into an object written in the call, `isEqual({ ...todo }, {})`, it hands every field it has, as itself would.)
    if (input.spread && (!this.isCallLike(node) || input.name !== undefined)) return false;
    // (Also data typed so that it says nothing of it where it is handed, `rows as readonly unknown[]`, a const annotated
    // so: still the data, and whatever the library's own type, what it is handed tells it nothing of the fields.)
    const typed = this.heldData(this.typeAt(input.expression), 0);
    // (A type the library computes from the rest of the call, react-i18next's `<Trans i18nKey="hello" values={todo} />`,
    // names no field where the checker, asked what it is in this call, gives an open type or the data's own back.)
    const computed = typed.length > 0 && this.computedType(expected);
    if (typed.length && !this.readsAnything(expected, 0) && !(computed && this.asksForNothing(input.expression))) return false;
    const carried = typed.length ? typed : this.looseData(input.expression);
    // A live query's signal handed on is TACTIQL1148's (`checkSignalSites`).
    if (!carried.length || this.isSignalType(this.typeAt(input.expression))) return false;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const path = signature.declaration.path;
    if (path === this.host.generatedPath || !!tactiqlPackageOf(path)) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    // A function type written in the project as a prop's or a parameter's (`onPick: (todo: any) => void`; not an interface's
    // method, or a list of them that another module fills): the code that reads what it is given is the
    // project's, and the parameter typed any is the place to type (TACTIQL1160), not a package's that reads what it is handed.
    if (declaration.kind === k.FunctionType && (declaration.parent?.kind === k.PropertySignature || declaration.parent?.kind === k.Parameter) &&
        !isExternalPath(path) && typed.length && expected.flags & this.host.backend.sync.TypeFlags.Any) {
      const own = this.checker.typeToString(this.typeAt(input.expression));
      const parameter = this.isCallLike(node) ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
      const name = parameter && parameter.name.kind === k.Identifier ? `"${this.text(parameter.name)}"` : undefined;
      const callee = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      this.report('error', codes.typedAny, input.expression,
        `"${this.shortText(input.expression)}" is schema data (${own}) handed to "${callee}"${name ? `, whose parameter ${name} is typed any` : ', typed any there'}, where any ` +
          `stands for it or for data inside it, so the fields read from it there cannot be followed back to the query and are not fetched. ` +
          `Type ${name ?? 'it'} as ${own} where "${callee}" is typed${this.importNote(own, this.file)}.`,
        { recipe: 'type-parameter' });
      return true;
    }
    // A test's assertion typed any or unknown (chai's `expect(val: any)`, node's `deepEqual(actual: unknown)`): it compares
    // the whole value, and a field the expected value has and the fetched one lacks fails it out loud (`ASSERTION_PACKAGES`).
    if (this.assertionPackage(declaration)) return false;
    // A type guard or assertion (`isComment(value: unknown): value is Comment`) tells what the value is, as TACTIQL1096
    // takes it (`checkSerialized`); a read it guards is selected on the type it narrows to.
    if ((declaration as { type?: Ast.Node }).type?.kind === k.TypePredicate) return false;
    const call = this.isCallLike(node);
    // (Data typed loosely handed alone to a call whose own type there is a type parameter, `expect<T>(actual: T)`: the
    // package takes it as it takes the data typed, which the test above decides. Not beside other arguments or in an
    // element, whose keys, `sortBy(rows as unknown[], 'text')`, `<Bar dataKey="text">`, nothing ties to its fields.)
    if (!typed.length && call && node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length === 1 && input.name === undefined) {
      const own = (declaration as Ast.SignatureDeclaration).parameters?.[0];
      if (own && this.mentionsTypeParameter(this.withoutNullish(this.typeAt(own)), 0)) return false;
    }
    const calleeNode = call ? this.skipOuter((node as Ast.CallExpression).expression) : (node as Ast.JsxOpeningLikeElement).tagName;
    const owner = calleeNode.kind === k.PropertyAccessExpression ? this.skipOuter((calleeNode as Ast.PropertyAccessExpression).expression) : undefined;
    const member = calleeNode.kind === k.PropertyAccessExpression ? (calleeNode as Ast.PropertyAccessExpression).name.text
      : calleeNode.kind === k.Identifier ? (calleeNode as Ast.Identifier).text : undefined;
    const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    const qualified = ownerName ? `${ownerName}.${member}` : member;
    const library = /[\\/]lib\.[\w.]+\.d\.ts$/.test(path);
    if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || (ownerName === 'console') || WHOLE_READERS.has(qualified))) return false;
    // `.call()`, `.apply()`, `.bind()` and `Reflect.apply()` hand the data to the function they run, which is followed
    // or refused as that function (TACTIQL1007, TACTIQL1160), not to themselves.
    if (library && (qualified === 'Reflect.apply' || qualified === 'Reflect.construct' || (owner && (member === 'call' || member === 'apply' || member === 'bind')))) return false;
    // React's and Preact's hooks keep their dependencies to compare them: imported, or declared without code by name.
    if (call && node.kind === k.CallExpression && (this.libraryHook(node as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return false;
    const callee = this.shortText(calleeNode);
    const parameter = call ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${callee} ${input.name}>`)
      : parameter?.name.kind === k.Identifier ? `its parameter "${this.foreignText(parameter.name)}"` : `its argument ${input.index + 1}`;
    const typeText = computed ? 'by what the rest of the call gives the library' : this.checker.typeToString(typed.length ? expected : this.typeAt(input.expression));
    const list = this.facts.isList(this.withoutNullish(this.typeAt(input.expression)));
    // The fields the call names beside the data (`dataKey="votes"`), else two of the type's.
    const written = new Set<string>();
    const look = (value: Ast.Node | undefined) => {
      const key = value && this.literalKey(value);
      if (key !== undefined && carried.some((type) => !!this.schema.field(type, key))) written.add(key);
    };
    if (call) {
      for (const argument of (node as Ast.CallExpression).arguments) {
        look(argument);
        const literal = this.skipOuter(argument);
        if (literal.kind === k.ObjectLiteralExpression) {
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            if (property.kind === k.PropertyAssignment) look((property as Ast.PropertyAssignment).initializer);
          }
        }
      }
    } else {
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
        look(value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value);
      }
    }
    // (And the paths the code names around the call, `get(todo, 'author.name')`, kept where they are: see `namedPaths`.)
    const named = [...new Set([...written, ...this.namedPaths(node, input.expression, carried)])];
    const fields = named.length ? named : this.fieldsToHand(carried);
    const text = this.shortText(input.expression);
    const item = carried[0]!.charAt(0).toLowerCase() + carried[0]!.slice(1);
    // Data itself, or an object holding it in a property (`{ todo }` kept in a const, a class component's props).
    const itself = this.facts.carried(this.typeAt(input.expression)).length > 0 || !typed.length;
    // (Data cast to a loose type where it is handed, `todos as unknown[]`: the fix starts from what is cast.)
    const baseNode = typed.length ? input.expression : this.skipOuter(input.expression);
    const base = this.shortText(baseNode);
    // (Before `.map(...)`: in parentheses unless a member can follow it as written, `(todos as Todo[]).map`.)
    const baseOperand = this.isPlainOperand(baseNode) ? base : `(${base})`;
    // What a library call made of other data (`fp.omitBy(f, todo)` handed to `fp.get`, its result typed by the fields'
    // types): the plain object goes in where that data does, with the paths named of it, since the paths read of the
    // result are the data's (`fp.omitBy(f, { author: ... })`).
    const made = this.skipOuter(input.expression);
    const source = made.kind === k.CallExpression ? (made as Ast.CallExpression).arguments.find((argument) =>
      this.isPlainOperand(this.skipOuter(argument)) && this.facts.direct(this.withoutNullish(this.typeAt(argument))).length) : undefined;
    const sourceNames = source ? this.facts.direct(this.withoutNullish(this.typeAt(source))) : [];
    const madeText = this.sourceFile.text.slice(made.getStart(this.sourceFile), made.end);
    const remade = source && !sourceNames.every((name) => carried.includes(name)) && madeText.length <= 160 && !madeText.includes('\n') ? (() => {
      const paths = this.namedPaths(node, input.expression, sourceNames);
      const at = source.getStart(this.sourceFile) - made.getStart(this.sourceFile);
      const operand = this.shortText(source);
      const object = `{ ${this.plainFields(sourceNames, operand, paths.length ? paths : this.fieldsToHand(sourceNames)).join(', ')} }`;
      return `${madeText.slice(0, at)}${object}${madeText.slice(at + (source.end - source.getStart(this.sourceFile)))}`;
    })() : undefined;
    const fix = remade ?? (!itself
      ? (list ? undefined : this.handedObject(input.expression, carried, fields)) ?? `an object of the fields it needs, read by name from "${text}"`
      : list
        ? `${baseOperand}.map((${item}) => ({ ${this.plainFields(carried, item, fields).join(', ')} }))`
        : `{ ${this.plainFields(carried, this.isPlainOperand(this.skipOuter(input.expression)) ? base : `(${base})`, fields).join(', ')} }`);
    this.report('error', codes.libraryAny, input.expression,
      `"${text}" ${itself ? 'is' : 'holds'} ${carried.join(' | ')} data ${input.spread ? 'spread into an object ' : ''}handed to "${callee}" as ${place}, typed ${typeText}, which lets it read any field, and the compiler ` +
        'cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
        (remade ? `Hand "${this.shortText(source!)}" in as a plain object of the fields read: ${remade}.${this.unseenNote(remade)}`
          : `Hand it the fields it needs as ${list && itself ? 'plain rows' : 'a plain object'}: ${fix}.${this.unseenNote(fix)}`),
      { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
    return true;
  }

  /**
   * Whether what a call or element runs is code the compiler does not see: a package's (`packageCode`), or a function or
   * const of the project declared without code (`declare function Table(...)`), not an overload with an implementation.
   * Not a method of an interface, which the project's own classes may implement.
   */
  private codeUnseen(node: CallLike): boolean {
    const k = this.kind;
    if (this.packageCode(node)) return true;
    const bodiless = (declared: Ast.Node | undefined): boolean => {
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return !(declared as FnNode).body && !this.implementationOf(declared);
      return declared.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
        !!(declared.parent.parent.flags & this.host.backend.ast.NodeFlags.Ambient);
    };
    if (!this.isCallLike(node)) {
      const { fn } = this.tagComponent(node);
      if (fn) return bodiless(fn);
      const tag = node.tagName;
      return bodiless(tag.kind === k.Identifier ? this.declarationOf(tag) : undefined);
    }
    const declaration = this.signatureOf(node).declaration;
    if (!declaration || declaration.path === this.host.generatedPath || !!tactiqlPackageOf(declaration.path)) return false;
    return bodiless(declaration.resolve());
  }

  /**
   * Schema data that a function handed to code out of sight returns where that code's type lets it read anything
   * (react-virtualized's `rowGetter: (info: Index) => any`, whose rows come back to a `<Column cellRenderer>` typed any, or
   * are read by its `dataKey`): no type says which fields it reads, so none would be fetched. TACTIQL1352 at what is
   * returned, with the fields returned as a plain object. Each return of a block, both sides of a conditional, a module
   * helper's result. Not where the return type is `void` (the value is dropped), a type parameter or a type that names
   * the data (followed as any callback), nor for a scalar read off the data, nor for what the function returns of its own
   * parameters: the code it is handed to gave it that (lodash's iteratees return `NotVoid`, which is unknown:
   * `sortBy(todos, (todo) => todo.author)`), and what it reads of its own data is the call's that handed it over.
   */
  protected returnedToAnything(node: CallLike, inputs: readonly Input[]): void {
    const k = this.kind;
    // (A name, only where its declaration may be a function the compiler follows: `rows = todos.filter(...)` is not one,
    // and asking the checker for every name handed to a package would cost each module a round trip.)
    const mayBeFunction = (name: Ast.Node): boolean => {
      const declared = this.declarationOf(name);
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return true;
      const initializer = declared.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return false;
      const value = this.skipOuter(initializer);
      return this.isFunctionLiteral(value) || [k.ConditionalExpression, k.BinaryExpression, k.Identifier, k.PropertyAccessExpression,
        k.ElementAccessExpression].includes(value.kind) ||
        (value.kind === k.CallExpression && /\buseCallback$/.test(this.shortText((value as Ast.CallExpression).expression)));
    };
    const candidates = inputs.filter((input) => {
      if (input.spread) return false;
      const value = this.skipOuter(input.expression);
      return this.isFunctionLiteral(value) || (value.kind === k.Identifier && mayBeFunction(value));
    });
    // (A call's function literals are not among its inputs: each at its place, up to a spread, after which places are not known.)
    if (this.isCallLike(node)) {
      for (const [index, argument] of (node.arguments ?? []).entries()) {
        if (argument.kind === k.SpreadElement) break;
        if (this.isFunctionLiteral(this.skipOuter(argument))) candidates.push({ index, name: undefined, expression: argument, spread: false });
      }
    }
    if (!candidates.length || !this.codeUnseen(node)) return;
    const { TypeFlags } = this.host.backend.sync;
    const context: SinkContext = { node, fn: undefined, entry: undefined };
    const callee = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    for (const input of candidates) {
      const value = this.skipOuter(input.expression);
      const fns = this.isFunctionLiteral(value) ? [value as FnNode] : this.followedFunctions(value);
      if (!fns?.length) continue;
      // (As the checker types the function where it stands: a prop's type with the element's type arguments, `(info) => any`.)
      const expected = this.checker.getContextualType(input.expression as Ast.Expression) ?? this.expectedAt(context, input.index, input.name, input.expression);
      if (!expected) continue;
      const returns = this.facts.callSignaturesOf(this.withoutNullish(expected)).map((signature) => this.checker.getReturnTypeOfSignature(signature));
      const loose = returns.find((type) => !(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never)) && this.readsAnything(type, 0));
      if (!loose) continue;
      const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
        const inner = this.skipOuter(at);
        if (inner.kind === k.ConditionalExpression) {
          leaves((inner as Ast.ConditionalExpression).whenTrue, into);
          leaves((inner as Ast.ConditionalExpression).whenFalse, into);
        } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken, k.AmpersandAmpersandToken]
          .includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
          if ((inner as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken) leaves((inner as Ast.BinaryExpression).left, into);
          leaves((inner as Ast.BinaryExpression).right, into);
        } else into.push(inner);
        return into;
      };
      const what = input.name !== undefined ? `"${input.name}"` : 'the function';
      for (const fn of fns) {
        // The names the function's parameters bind (`({ index })`, `(todo)`): what it returns of them is what the code it is
        // handed to gave it (lodash's `sortBy(todos, (todo) => todo.author)`), whose reads are that code's call's to follow.
        const own = new Set<string>();
        const bind = (name: Ast.Node): void => {
          if (name.kind === k.Identifier) own.add((name as Ast.Identifier).text);
          else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
            for (const element of (name as Ast.ObjectBindingPattern).elements) if (element.kind === k.BindingElement && (element as Ast.BindingElement).name) bind((element as Ast.BindingElement).name!);
          }
        };
        for (const parameter of fn.parameters) bind(parameter.name);
        const fromOwn = (leaf: Ast.Node): boolean => {
          const root = this.rootOf(leaf);
          if (root.kind === k.Identifier) return own.has((root as Ast.Identifier).text);
          if (root.kind !== k.CallExpression) return false;
          const roots = ((root as Ast.CallExpression).arguments ?? []).map((argument) => this.rootOf(argument)).filter((each) => each.kind === k.Identifier);
          return roots.some((each) => own.has((each as Ast.Identifier).text)) && roots.every((each) => own.has((each as Ast.Identifier).text) || !this.carriedAt(each).length);
        };
        for (const returned of this.returnsOf(fn).flatMap((each) => leaves(each, []))) {
          if (fromOwn(returned)) continue;
          const typenames = this.heldData(this.typeAt(returned), 0);
          if (!typenames.length || this.reportedKeys.has(`returned:${keyOf(returned)}`)) continue;
          this.reportedKeys.add(`returned:${keyOf(returned)}`);
          const text = this.shortText(returned);
          const fields = this.unseenFields();
          const list = this.facts.isList(this.withoutNullish(this.typeAt(returned)));
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const plain = list ? `${this.isPlainOperand(returned) ? text : `(${text})`}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
            : `({ ${fields.map((field) => `${field}: ${text}${this.mayBeNullish(returned) ? '?.' : '.'}${field}`).join(', ')} })`;
          this.report('error', codes.libraryAny, returned,
            `"${text}" is ${typenames.join(' | ')} data that ${what} returns to "${callee}", whose type for it (${this.checker.typeToString(loose)}) ` +
              'lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it ' +
              `reads would be missing at run time. Return the fields it needs as a plain object: ${plain}.${this.unseenNote(plain, `"${callee}" reads`)}`,
            { recipe: 'return-the-fields' });
        }
      }
    }
  }

  /** Whether a declared type, possibly null, is a conditional type no type argument has settled. */
  private computedType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & TypeFlags.Conditional))
      : !!(type.flags & TypeFlags.Conditional);
  }

  /** Whether what the checker expects of an expression where it stands is an open type, or no more than the expression's own. */
  private asksForNothing(expression: Ast.Node): boolean {
    const expected = this.checker.getContextualType(expression as Ast.Expression);
    if (!expected) return true;
    const own = this.withoutNullish(this.typeAt(expression));
    const asked = this.withoutNullish(expected);
    return this.readsAnything(asked, 0) || asked.id === own.id || this.checker.typeToString(asked) === this.checker.typeToString(own);
  }

  /** Whether a library's declared type lets it read any field of what it is handed (see `libraryReadsAnything`). */
  private readsAnything(expected: Sync.Type, depth: number): boolean {
    if (depth > 3) return false;
    const { TypeFlags } = this.host.backend.sync;
    // A type parameter is the library's promise that it does not know the fields (see `libraryKeys`).
    if (expected.flags & TypeFlags.TypeParameter) return false;
    const type = this.withoutNullish(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.readsAnything(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.readsAnything(item, depth + 1));
    if (this.facts.callSignaturesOf(type).length) return false;
    // `{}`, `Record<string, any>`, `{ [key: string]: unknown }`: an object of any keys.
    if (this.checker.getIndexInfosOfType(type).some((info) => this.readsAnything(info.valueType, depth + 1))) return true;
    return !this.checker.getPropertiesOfType(type).length && !this.facts.direct(type).length;
  }

  /**
   * What a fix writes for the fields that code out of sight reads, where the compiler cannot see which: `<field>`, never
   * fields of the type. Picked from the type, they would pass for the answer, and applied as written the field really read
   * would be missing at run time with nothing said (`template('<%= author.email %>')` handed `{ id: todo.id, name: todo.name }`).
   * Said with `unseenNote`.
   */
  protected unseenFields(): string[] {
    return [UNSEEN_FIELD];
  }

  /**
   * The fields a fix writes in an object to hand to code out of sight in place of the whole, where it cannot see which it
   * reads: the id where the type has one, since such code (analytics, a store) tells the objects apart by it, and
   * `unseenFields`.
   */
  protected fieldsToHand(typenames: readonly string[]): string[] {
    return typenames.every((typename) => this.schema.field(typename, 'id')) ? ['id', UNSEEN_FIELD] : [UNSEEN_FIELD];
  }

  /** The sentence after a fix that holds `unseenFields`, saying what to write there; nothing for one that names the fields. */
  protected unseenNote(fix: string, reads = 'it reads'): string {
    return fix.includes(UNSEEN_FIELD) ? ` Write each field ${reads} in place of ${UNSEEN_FIELD}: the compiler cannot see which they are.` : '';
  }

  /**
   * The value a fix hands in place of `expression`, data of `typenames` itself or an object literal that holds it
   * (`useForm({ defaultValues: { entry: todo } })`): a plain object of `fields` where the data is, the rest as written, so
   * what it prints has the shape of what it replaces (`{ entry: { ... } }`). Undefined for anything else.
   */
  protected handedObject(expression: Ast.Node, typenames: readonly string[], fields: readonly string[], depth = 0): string | undefined {
    const k = this.kind;
    const value = this.skipOuter(expression);
    if (this.facts.carried(this.withoutNullish(this.typeAt(value))).length) {
      const text = this.shortText(value);
      const object = `{ ${this.plainFields(typenames, this.isPlainOperand(value) ? text : `(${text})`, fields).join(', ')} }`;
      // (Data that may be null stays null: `todo && { ... }`.)
      return depth && this.isPlainOperand(value) && this.mayBeNullish(value) ? `${text} && ${object}` : object;
    }
    if (value.kind !== k.ObjectLiteralExpression || depth > 3) return undefined;
    let found = false;
    const properties = (value as Ast.ObjectLiteralExpression).properties.map((property) => {
      const held = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
      const inner = held && this.carriedAt(held).length ? this.handedObject(held, typenames, fields, depth + 1) : undefined;
      if (inner === undefined) return this.shortText(property);
      found = true;
      return `${this.shortText((property as Ast.PropertyAssignment).name)}: ${inner}`;
    });
    return found ? `{ ${properties.join(', ')} }` : undefined;
  }

  /** `unseenNote` within a sentence. */
  protected unseenAside(fix: string, reads = 'it reads'): string {
    return fix.includes(UNSEEN_FIELD) ? ` (with each field ${reads} in place of ${UNSEEN_FIELD}, which the compiler cannot see)` : '';
  }

  /** For `libraryKeys`: a field of the data's type, to show in a message. */
  protected keyExample(typenames: readonly string[]): string {
    const type = this.schema.schema.getType(typenames[0]!);
    const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
    const field = fields.find((each) => !each.args.length && !isCompositeType(getNamedType(each.type)) && each.name !== 'id') ?? fields[0];
    return `'${field?.name ?? 'id'}'`;
  }

  /**
   * For `libraryKeys`: select a path of field names a library reads by key on data of `typenames`. An index after a list
   * (`'author.todos.0.text'`, AG Grid's paths) is its item, whose fields follow. A first name that is no field of the type
   * is none of the data's, or no key at all (the value of lodash's `[key, value]` pair, `find(todos, ['text', 'x'])`):
   * left out. A later one (`'author.bogus'`) reads undefined at run time, whatever is fetched: TACTIQL1013 at the string. A
   * field that takes arguments cannot be read by key: TACTIQL1007. Where `rows` is given (the type of the rows, the path
   * written as one string at a position known to take a key), a name that is no field and is near one is TACTIQL1019.
   */
  protected selectPath(targets: readonly Target[], typenames: readonly string[], path: readonly string[], site: Ast.Node, callee: string,
    read: Ast.Node = site, written: Ast.Node = read, rows?: Sync.Type): void {
    let current = targets;
    let types = typenames;
    let list = false;
    for (const [at, name] of path.entries()) {
      if (list && /^\d+$/.test(name)) {
        list = false;
        continue;
      }
      const fields = types.map((type) => this.schema.field(type, name)).filter((field) => !!field);
      if (name === '__typename') {
        this.selectField(current, types, name, read);
        return;
      }
      if (!fields.length) {
        if (rows) this.unfieldedKey(types, path, at, written, callee, site, rows);
        else if (at) this.noFieldKey(types, path, at, written, callee, site);
        return;
      }
      if (fields.some((field) => field!.args.some((arg) => isNonNullType(arg.type)) || field!.args.length > 0)) {
        if (this.reportedKeys.has(`${keyOf(site)}:${name}`)) return;
        this.reportedKeys.add(`${keyOf(site)}:${name}`);
        this.report('error', codes.slotNotTraceable, site,
          `"${callee}" reads "${path.slice(0, at + 1).join('.')}" of "${this.shortText(site)}" by key, and "${name}" takes arguments, which a read by ` +
            'key does not pass. Read the field before the call and hand the library what it needs.',
          { recipe: 'type-with-fields' });
        return;
      }
      current = this.selectField(current, types, name, read);
      list = isListType(getNullableType(fields[0]!.type));
      const named = this.schema.compositeFieldType(fields[0]!);
      if (!named) return;
      types = this.schema.possibleTypes(named);
    }
  }

  /**
   * A name, `path[at]`, written in `written` at a position known to take a key of the rows (see `libraryKeys`'
   * `certainKeys`), that is no field of `types`: TACTIQL1019 where a field is near it (`misspeltKey`); nothing where the
   * rows' own type has it or a name as near (`texts` of `Todo & { texts: number }`: the code's), or may have any (`any`);
   * else TACTIQL1013, as a later name of a path that is no field: the library reads undefined there.
   */
  protected unfieldedKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): void {
    if (this.misspeltKey(types, path, at, written, callee, site, rows)) return;
    const name = path[at]!;
    const own = /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return;
    // (Near none of the fields, as `misspeltKey` found: one near here is a name of the rows' own.)
    if (nearestNames(name, [...this.byKeyFields(types).keys(), ...own]).length) return;
    this.noFieldKey(types, path, at, written, callee, site);
  }

  /** TACTIQL1013: a library reads `path` by key, and `path[at]` is no field of `types`, so it reads undefined at run time. */
  private noFieldKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node): void {
    if (this.reportedKeys.has(`${keyOf(written)}:${path.join('.')}`)) return;
    this.reportedKeys.add(`${keyOf(written)}:${path.join('.')}`);
    this.report('error', codes.computedKey, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${path[at]}" is no field of ${types.join(' or ')}: ` +
        `it reads undefined at run time. Name a field of ${types.join(' or ')} there (for example ${this.keyExample(types)}).`,
      { recipe: 'type-key' });
  }

  /**
   * TACTIQL1019: `path[at]`, written in `written` where a key of the rows goes (see `libraryKeys`' `certainKeys`), names no
   * field of `types`, and a field of theirs is near it (`nearestNames`): the library reads undefined there, and the field it
   * is near is most likely the one meant. Not where the rows' own type has a property by that name (`texts` of `Todo & {
   * texts: number }`: a name the code gave them), or one as near (see `misspeltNear`). The fix, where one field is nearest and the string is written in this module as it reads,
   * writes that field in its place, the rest of the path kept; it is a suggestion. True when said.
   */
  private misspeltKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): boolean {
    const name = path[at]!;
    const near = this.misspeltNear(types, path, at, rows);
    if (!near) return false;
    const { owners, nearest } = near;
    const once = `misspelt:${keyOf(written)}:${path.slice(0, at + 1).join('.')}`;
    if (this.reportedKeys.has(once)) return true;
    this.reportedKeys.add(once);
    const whose = (field: string) => `"${field}" of ${owners.get(field)!.join(' and ')}`;
    const replaced = (field: string) => [...path.slice(0, at), field, ...path.slice(at + 1)].join('.');
    const string = this.skipOuter(written);
    const raw = (string.kind === this.kind.StringLiteral || string.kind === this.kind.NoSubstitutionTemplateLiteral) && string.getSourceFile().fileName === this.file
      ? this.sourceFile.text.slice(string.getStart(this.sourceFile) + 1, string.end - 1) : undefined;
    const fix = nearest.length === 1 && raw === path.join('.') ? (() => {
      const start = string.getStart(this.sourceFile) + 1 + path.slice(0, at).reduce((sum, each) => sum + each.length + 1, 0);
      return { description: `Write '${replaced(nearest[0]!)}'`, suggested: true, edits: [{ file: this.file, start, end: start + name.length, text: nearest[0]! }] };
    })() : undefined;
    this.report('error', codes.misspeltField, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${name}" names no field of ${types.join(' or ')}, so nothing ` +
        'is fetched for it and it reads undefined at run time. ' +
        (nearest.length === 1
          ? `It is most likely a misspelling of ${whose(nearest[0]!)}: write '${replaced(nearest[0]!)}'.`
          : `It is as near to ${nearest.map(whose).join(' as to ')}: write the one meant (${nearest.map((field) => `'${replaced(field)}'`).join(' or ')}).`),
      { recipe: 'nearest-field', ...(fix ? { fix } : {}) });
    return true;
  }

  /**
   * For `misspeltKey`: the fields of `types` that `path[at]`, no field of theirs, is near, with the types that have each.
   * Undefined where none is, or where the name is the rows' own or as near to one of theirs that is no field (`texts` of
   * `Todo & { texts: number }`): the code's, not a misspelling.
   */
  protected misspeltNear(types: readonly string[], path: readonly string[], at: number, rows: Sync.Type): { owners: Map<string, string[]>; nearest: string[] } | undefined {
    const name = path[at]!;
    const own = /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return undefined;
    const owners = this.byKeyFields(types);
    const nearest = nearestNames(name, [...owners.keys(), ...own]);
    return nearest.length && nearest.every((each) => owners.has(each)) ? { owners, nearest } : undefined;
  }

  /** The fields of `types` a library can read by key (no arguments), each with the types that have it. */
  private byKeyFields(types: readonly string[]): Map<string, string[]> {
    const owners = new Map<string, string[]>();
    for (const type of types) {
      const named = this.schema.schema.getType(type);
      const fields = named && 'getFields' in named ? Object.values((named as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      for (const field of fields) if (!field.args.length) owners.set(field.name, [...owners.get(field.name) ?? [], type]);
    }
    return owners;
  }

  /**
   * The TypeScript types the rows hold at `path` (a list's items by an index, or by the next name), each member of a union
   * apart; undefined where one is any or unknown, which may hold any name.
   */
  private rowsAt(rows: Sync.Type, path: readonly string[]): Sync.Type[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    let current: Sync.Type[] = [rows];
    for (const step of path) {
      const next: Sync.Type[] = [];
      for (const member of this.unionMembers(current)) {
        if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return undefined;
        const items = this.facts.isList(member) ? this.listItemTypes(member) : [];
        if (items.length && /^\d+$/.test(step)) next.push(...items);
        for (const owner of items.length ? items : [member]) {
          const property = owner.flags & TypeFlags.Object || owner.flags & TypeFlags.Intersection ? this.facts.propertyType(owner, step) : undefined;
          if (property) next.push(property);
        }
      }
      current = next;
    }
    return this.unionMembers(current);
  }

  /** The names of the properties the TypeScript types of the rows have at `path`; undefined where they may have any. */
  private rowsNames(rows: Sync.Type, path: readonly string[]): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const types = this.rowsAt(rows, path);
    if (!types || types.some((type) => type.flags & (TypeFlags.Any | TypeFlags.Unknown))) return undefined;
    return types.flatMap((type) => type.flags & (TypeFlags.Object | TypeFlags.Intersection) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
  }

  /** Whether a value is an item of a list written in place (`['text', 'x']`), through parentheses and casts. */
  protected inList(value: Ast.Node): boolean {
    const k = this.kind;
    let parent = value.parent;
    while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression ||
      parent.kind === k.NonNullExpression || parent.kind === k.TypeAssertionExpression)) parent = parent.parent;
    return parent?.kind === k.ArrayLiteralExpression || parent?.kind === k.SpreadElement;
  }

  /** The declared type of a property of an object type (each member of a union that has it), generic or not. */
  protected genericMember(types: readonly Sync.Type[], name: string): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => {
      if (!(member.flags & (this.host.backend.sync.TypeFlags.Object | this.host.backend.sync.TypeFlags.Intersection))) return [];
      const property = this.facts.propertyType(member, name);
      return property ? [property] : [];
    });
  }

  /** The declared type of the items of a list type, or of each member of a union that is one (`Many<X>`: `X`). */
  protected genericElement(types: readonly Sync.Type[]): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => this.listItemTypes(member));
  }

  /** The item types of a list, also one intersected with a function (a list field with optional arguments) or with more (`ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9): those of each list in it. */
  protected listItemTypes(type: Sync.Type): Sync.Type[] {
    if (!this.facts.isList(type)) return [];
    if (type.flags & this.host.backend.sync.TypeFlags.Intersection) {
      return (type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.listItemTypes(member));
    }
    return [...this.facts.typeArguments(type)];
  }

  /** The members of each type, a union taken apart, without null and undefined. */
  protected unionMembers(types: readonly Sync.Type[]): Sync.Type[] {
    return types.flatMap((type) => {
      const object = this.withoutNullish(type);
      return object.flags & this.host.backend.sync.TypeFlags.Union ? [...(object as Sync.UnionOrIntersectionType).getTypes()] : [object];
    });
  }

  /**
   * The schema types a value holds, as `carried` says, and also through the properties of an object it is typed as
   * (`{ todo: Todo }`, a class component's `Readonly<{ todo: Todo }>` props): what a library given it may read.
   */
  private heldData(type: Sync.Type, depth: number): readonly string[] {
    const carried = this.facts.carried(type);
    if (carried.length || depth > 2) return carried;
    const { TypeFlags } = this.host.backend.sync;
    const held = new Set<string>();
    for (const member of this.unionMembers([type])) {
      if (!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(member) || this.facts.callSignaturesOf(member).length) continue;
      const properties = this.facts.mayHold(this.checker.getPropertiesOfType(member));
      for (const property of properties) for (const name of this.heldData(this.checker.getTypeOfSymbol(property), depth + 1)) held.add(name);
    }
    return [...held].sort();
  }

  /** Whether a type is built from a type parameter: it, a type or alias applied to it, `keyof` it, a list of it. */
  protected typeMentions(type: Sync.Type, parameter: number, depth: number): boolean {
    if (depth > 6) return false;
    if (type.id === parameter) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.typeMentions(each, parameter, depth + 1);
    if (type.getAliasTypeArguments().some(next)) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return next(type.getTarget());
    if (type.isIndexedAccessType()) return next(type.getObjectType());
    if (type.isTypeParameter()) return next(type.getConstraint());
    // `NoInfer<R>` (react-data-grid's `columns: readonly ColumnOrColumnGroup<NoInfer<R>>[]`): `R`.
    if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
    if (type.isTypeReference()) return this.checker.getTypeArguments(type).some(next);
    // `T extends unknown ? keyof T : never`, `{ [K in keyof T]: [K, T[K]] }`.
    if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
    if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
    return false;
  }

  /** `useMemo(() => value, deps)`: the value its factory returns, when it returns one expression. */
  protected memoValue(call: Ast.CallExpression): Ast.Node | undefined {
    if (this.hookName(call.expression) !== 'useMemo') return undefined;
    const factory = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!factory || !this.isFunctionLiteral(factory)) return undefined;
    const returned = this.returnedExpressions(factory as FnNode);
    return returned?.length === 1 ? returned[0] : undefined;
  }

  /**
   * For `libraryKeys`: whether a value is one the code makes that holds no schema data, only what names or reads it:
   * literals, lists and objects of them, functions, a `const` of one in this module that no code adds to, `useMemo` of
   * one, and what a call of code out of sight makes of them (a column helper's `accessor('title')`, `display({ id })`):
   * code out of sight cannot make up schema data (unless it is handed a function). Not another module's `const`: what its functions read is not followed
   * from here, and `registryHandedOut` says so (TACTIQL1055).
   */
  protected madeColumns(expression: Ast.Node, depth: number): boolean {
    const k = this.kind;
    if (depth > 8) return false;
    const value = this.skipOuter(expression);
    if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.NumericLiteral ||
      value.kind === k.TrueKeyword || value.kind === k.FalseKeyword || value.kind === k.NullKeyword || this.isFunctionLiteral(value)) return true;
    if (value.kind === k.ArrayLiteralExpression) {
      return (value as Ast.ArrayLiteralExpression).elements.every((element) =>
        this.madeColumns(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
    }
    if (value.kind === k.ObjectLiteralExpression) {
      return (value as Ast.ObjectLiteralExpression).properties.every((property) =>
        property.kind === k.PropertyAssignment ? this.madeColumns((property as Ast.PropertyAssignment).initializer, depth + 1)
          : property.kind === k.ShorthandPropertyAssignment ? this.madeColumns((property as Ast.ShorthandPropertyAssignment).name, depth + 1)
          : property.kind === k.MethodDeclaration);
    }
    if (value.kind === k.Identifier) {
      const declaration = this.declarationOf(value);
      if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
      const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? declaration as Ast.VariableDeclaration : undefined;
      const initializer = variable && !this.host.listWriter(variable) ? variable.initializer : undefined;
      return !!initializer && this.madeColumns(initializer, depth + 1);
    }
    if (value.kind !== k.CallExpression) return false;
    const memo = this.memoValue(value as Ast.CallExpression);
    if (memo) return this.madeColumns(memo, depth + 1);
    // Every function the callee may be is the library's (`mayBeProjectFunction`, not the checker's one).
    if (this.mayBeProjectFunction((value as Ast.CallExpression).expression)) return false;
    // A function handed to it (`helper.accessor((todo) => todo.author.name, ...)`) is called where the column meets the
    // table, which is not followed: the handoff stays what the callback's report points at.
    return (value as Ast.CallExpression).arguments.every((argument) => argument.kind !== k.SpreadElement &&
      !this.isFunctionLiteral(this.skipOuter(argument)) && this.madeColumns(argument, depth + 1));
  }

  /** For `libraryKeys`: whether a call is handed schema data besides `input`, as an argument or a property of an object written as one. */
  protected callHasData(node: CallLike, input: Input): boolean {
    const k = this.kind;
    const values: Ast.Node[] = [];
    const add = (value: Ast.Node | undefined) => {
      const inner = value && this.skipOuter(value);
      if (!inner) return;
      if (inner.kind === k.ObjectLiteralExpression) {
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) values.push((property as Ast.PropertyAssignment).initializer);
          else if (property.kind === k.ShorthandPropertyAssignment) values.push((property as Ast.ShorthandPropertyAssignment).name);
        }
      } else values.push(inner);
    };
    if (this.isCallLike(node)) for (const argument of (node as Ast.CallExpression).arguments ?? []) add(argument);
    else for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
      const initializer = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
      add(initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined);
    }
    return values.some((value) => !same(this.skipOuter(value), this.skipOuter(input.expression)) && this.resolve(value).targets.length > 0);
  }

  /**
   * For `libraryColumn`: the type parameters of the type a helper's method is declared in that the declared types name
   * (`TFeatures` and `TData` of `ColumnHelper<TFeatures, TData>`, in `ReadonlyArray<ColumnDef<TFeatures, TData>>`), each with
   * what the receiver's type gives it (`createColumnHelper<typeof features, Todo>()`: `TData` is `Todo`), matched by name
   * to the type alias or interface the receiver's type is, whatever they are called; each given the rows' type ties (see
   * `libraryKeys`). None where the receiver's type says no such thing.
   */
  private helperTies(call: Ast.CallExpression, declared: readonly Sync.Type[], own: ReadonlySet<number>): { id: number; type: Sync.Type }[] {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression) return [];
    const receiver = this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
    const alias = receiver.getAliasSymbol();
    const symbol = alias ?? receiver.getSymbol();
    const args = alias ? receiver.getAliasTypeArguments() : this.facts.typeArguments(receiver);
    const declaration = symbol?.declarations[0]?.resolve() as { typeParameters?: readonly Ast.TypeParameterDeclaration[] } | undefined;
    const names = (declaration?.typeParameters ?? []).map((parameter) => parameter.name.text);
    if (!names.length || names.length !== args.length) return [];
    const found = new Map<number, Sync.Type>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        // (The method's own, `<TColumns>`, is none of them, even under the same name.)
        const at = own.has(type.id) ? -1 : names.indexOf(type.getSymbol()?.name ?? '');
        if (at >= 0) found.set(type.id, args[at]!);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) gather(arg, depth + 1);
      if (this.facts.isList(type)) for (const item of this.listItemTypes(type)) gather(item, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
    };
    for (const type of declared) gather(type, 0);
    return [...found].map(([id, type]) => ({ id, type }));
  }

  /**
   * For `libraryKeys`: a value made by a call of code out of sight (`helper.accessor('text', { header })` of TanStack's
   * column helper, declared `accessor<K extends keyof T>(key: K, ...)`). Each argument at a position its declaration
   * types `keyof` something names fields: `key` is given it. A function it is given reads the data itself, as any
   * callback: followed, or reported where it is handed (`groupKept`). Any other argument is given to `other` (the
   * rest of a column's definition, whose functions the table calls with its rows). True when a key or a function says what
   * the value holds.
   */
  protected libraryColumn(call: Ast.CallExpression, key: (argument: Ast.Node) => void,
    other?: (argument: Ast.Node, declared: readonly Sync.Type[], ties: readonly { id: number; type: Sync.Type }[]) => void): boolean {
    const k = this.kind;
    const made = this.signatureOf(call);
    const handle = this.checker.isUnknownSignature(made) ? undefined : made.declaration;
    if (!handle || !isExternalPath(handle.path)) return false;
    const declaration = handle.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    const generic = this.facts.declaredSignature(declaration);
    // The type parameters of what declares it (`TData` of `ColumnHelper<TData>`), not its own: a key of one of those is a
    // key of the data the column is for (`TAccessor extends AccessorFn<TData> | DeepKeys<TData>`, TanStack Table 8).
    const own = new Set<number>(generic.typeParameters ?? []);
    const outer = new Set<number>();
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (!own.has(type.id)) outer.add(type.id);
        else collect(type.getConstraint(), depth + 1);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      if (type.isIndexType()) collect(type.getTarget(), depth + 1);
    };
    for (let index = 0; index < call.arguments.length; index++) collect(this.facts.parameterType(generic, index), 0);
    const keyOf = (type: Sync.Type): boolean => !outer.has(type.id) && (type.isIndexType() ||
      (type.isTypeParameter() && !!type.getConstraint() && keyOf(type.getConstraint()!)) || this.keyPosition(type, outer, 0) ||
      (!!(type.flags & this.host.backend.sync.TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some(keyOf)));
    let said = false;
    call.arguments.forEach((argument, index) => {
      if (argument.kind === k.SpreadElement) return;
      if (this.isFunctionLiteral(this.skipOuter(argument)) || this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length) {
        said = true;
      } else if (this.skipOuter(argument).kind !== k.ObjectLiteralExpression && keyOf(this.facts.parameterType(generic, index))) {
        // (An object written there is a column's definition, not a key, also where its type is an alias applied to the
        // data's type, `group(column: GroupColumnDef<TFeatures, TData>)`.)
        key(argument);
        said = true;
      } else if (other) {
        // The rest of a column's definition (`{ cell: (info) => info.row.original.text }`): its functions are given the rows
        // too. Written out there (an object or a list, `column.columns([...])`, `column.group({ columns: [...] })`), it says
        // what the column holds, by its declared type, whose members name the keys of the data (`accessorKey`): the
        // method's own type parameter by its constraint, also as the items of a list (`[...TColumns]`,
        // `ReadonlyArray<ColumnDef<TFeatures, TData>>`).
        const bare = (type: Sync.Type): Sync.Type | undefined => type.isTypeParameter() ? own.has(type.id) ? type.getConstraint() : undefined : type;
        const declared = this.facts.parameterType(generic, index);
        const items = this.facts.isList(declared) ? this.listItemTypes(declared) : [];
        const types = (items.length > 0 && items.every((each) => each.isTypeParameter()) ? items.map(bare) : [bare(declared)])
          .filter((each): each is Sync.Type => !!each);
        other(argument, types, this.helperTies(call, types, own));
        const inner = this.skipOuter(argument);
        if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) said = true;
      }
    });
    return said;
  }

  /**
   * Whether a string at a position of this declared type names a field of data typed by one of the `tied` type
   * parameters: the parameter itself (or one constrained by it, `K extends keyof T`), `keyof` it, an alias applied to it
   * (`ListIteratee<T>`, `DeepKeys<TData>`, `PartialShallow<T>`), a template of those, a list of those. Not an
   * interface or a function built from it (`header: ColumnDefTemplate<HeaderContext<TData>>` takes any text).
   */
  protected keyPosition(type: Sync.Type, tied: ReadonlySet<number>, depth: number, strict = false): boolean {
    if (depth > 6) return false;
    if (tied.has(type.id)) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.keyPosition(each, tied, depth + 1, strict);
    // An alias applied to `T` (lodash's `ListIteratee<T>`, whose strings are `PropertyName`): a key position only where
    // not `strict`; strict, only what names a key of `T` in the type itself (`keyof T`, a tied parameter).
    if (!strict && type.getAliasTypeArguments().some((arg) => tied.has(arg.id) || (arg.getAliasSymbol() !== undefined && next(arg)))) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return tied.has(type.getTarget().id) || next(type.getTarget());
    if (type.isTypeParameter()) return next(type.getConstraint());
    if (type.isTemplateLiteralType()) return type.getTypes().some(next);
    if (this.facts.isList(type)) return this.listItemTypes(type).some(next);
    return false;
  }

  /**
   * A built-in item method of a list of schema data handed a function whose item parameter is typed by a type parameter
   * (`todos.map(<T extends { text: string }>(x: T) => x.text)`, `todos.map(prop('text'))` of a curried `prop`): the
   * reads there are of no schema type, so nothing else sees them. Followed where the type is the function's own (see
   * `followGeneric`), with the list as the data; else, or where that leaves a use unfollowed, said.
   */
  protected genericItemCallbacks(call: Ast.CallExpression, receiver: Ast.Node): void {
    const builtin = this.builtinCalled(call);
    const given = call.arguments[0];
    if (!builtin || !ITEM_CALLBACKS.has(builtin.name) || !given || !this.carriedAt(receiver).length || !this.facts.isList(this.withoutNullish(this.typeAt(receiver)))) return;
    const found = this.functionsCalled(given);
    for (const fn of found.fns) {
      const parameter = fn.parameters[0];
      if (!fn.body || !parameter || isExternalPath(fn.getSourceFile().fileName)) continue;
      const declared = this.withoutNullish(this.typeAt(parameter));
      // (Or a type written with one, `(x: Record<K, unknown>) => x[key]` of `by<K>(key)`: no schema type either.)
      const written = !declared.isTypeParameter() && !!parameter.type && this.namesTypeParameter(parameter.type, fn);
      if (!declared.isTypeParameter() && !written) continue;
      const input: Input = { index: 0, name: undefined, expression: receiver, spread: false };
      // (The reads recorded at the function given, not at the call, which begins where the list's own field does.)
      // (A type parameter of a function around it, `(arg: T)` of `memo<T>(fn)`, or a type written with one: followed, and
      // what it leaves left to the analysis that follows calls of the functions bound around it, which may see it.)
      const own = this.genericFlow(fn, 0);
      const flow = own ?? (parameter.name.kind === this.kind.Identifier ? { index: 0, items: false } : undefined);
      // (Not its own, `(arg: T)` of `memo<T>`: followed only where the body accounts for every use, so that it says nothing of
      // its own there, the outer factory's state, `cache`, being no store of the caller's; else said here, as for its own.)
      const clean = !own && flow && fn.getSourceFile().fileName === this.file && !this.genericEffects(fn, 0, false, 0)?.unresolved.length;
      if (flow && (own || clean) && this.followGeneric(input, call, fn, given, flow)) continue;
      // (A type written with one that the walk does not account for, `readonly [U, number]` of `U extends { text: string }`:
      // left to the analysis before this one, which reads it by what the type says.)
      if (written) continue;
      // (Not its own, and only a key of the wrapper's own map and an argument of the function the wrapper is given, `memo(fn)`'s
      // `cache.get(arg)` and `fn(arg)`: what that function's written parameter type says it reads, as for a call of it.)
      if (!own && this.keyedForwardSelects(receiver, given, fn, parameter)) continue;
      this.report('error', codes.slotNotTraceable, receiver,
        `"${this.text(call.expression)}" hands each item of "${this.text(receiver)}" to "${this.shortText(given)}", whose parameter "${this.shortText(parameter.name)}" ` +
          `is typed by a type parameter, and the compiler does not follow what it reads there, so it is not fetched. Type the parameter with the fields it ` +
          `reads, or read them in a function written in the call.`,
        { recipe: 'type-with-fields' });
    }
  }

  /**
   * Items of a list handed to a callback whose parameter is typed by a type parameter of a function around it, where every
   * use of it is a key of a map that function keeps to itself or an argument of a function it is given (see
   * `keyedAndForwarded`): selected by the written parameter type of each function bound there, the one this call of the
   * wrapper is given where it is written in the call (`todos.map(memo(textOf))`), else every one its calls are given. False,
   * selecting nothing, where any of them is not one with a written type of its own.
   */
  private keyedForwardSelects(receiver: Ast.Node, given: Ast.Node, fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const place = this.keyedAndForwarded(fn, parameter);
    if (!place) return false;
    const made = this.skipOuter(given);
    const passed = made.kind === this.kind.CallExpression && (made as Ast.CallExpression).arguments.length > place.index &&
      !(made as Ast.CallExpression).arguments.some((arg) => arg.kind === this.kind.SpreadElement) && same(this.onlyFunctionCalled(made as Ast.CallExpression), place.owner)
      ? this.functionsCalled((made as Ast.CallExpression).arguments[place.index]!) : undefined;
    const binders = passed ? { ...passed, overflow: false } : this.host.bindersOf(place.owner, place.index, []);
    if (!binders.fns.length || binders.overflow || binders.unknown || binders.untyped || (passed && passed.params.length)) return false;
    const types: Sync.Type[] = [];
    for (const binder of binders.fns) {
      const taken = binder.parameters[place.at];
      if (!taken?.type || taken.dotDotDotToken || this.namesTypeParameter(taken.type, binder)) return false;
      const type = this.withoutNullish(this.typeAt(taken));
      if (this.isLoose(type) || type.isTypeParameter()) return false;
      types.push(type);
    }
    const targets = this.resolve(receiver).targets;
    if (!targets.length) return false;
    for (const type of types) this.selectExpected(targets, type, receiver, undefined, 0);
    return true;
  }

  /**
   * Where every use of a callback's parameter is a key of a `Map` or `WeakMap` declared in a function around it and used
   * only by `get`, `set`, `has` and `delete` (`cache.has(arg)`, `cache.set(arg, ...)`), or an argument at one place of
   * a parameter of a function around it that is never assigned (`fn(arg)` in `memo(fn)`): that parameter and place.
   */
  private keyedAndForwarded(fn: FnNode, parameter: Ast.ParameterDeclaration): { owner: FnNode; index: number; at: number } | undefined {
    const k = this.kind;
    if (parameter.name.kind !== k.Identifier) return undefined;
    let target: { owner: FnNode; index: number; at: number } | undefined;
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      const call = use.parent;
      if (call?.kind !== k.CallExpression) return undefined;
      const at = (call as Ast.CallExpression).arguments.indexOf(use as Ast.Expression);
      if (at < 0) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind === k.PropertyAccessExpression) {
        if (at !== 0 || !MAP_KEYED.has((callee as Ast.PropertyAccessExpression).name.text) || !this.privateMap((callee as Ast.PropertyAccessExpression).expression, fn)) return undefined;
        continue;
      }
      let found: { owner: FnNode; index: number; at: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index, at };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index || target.at !== found.at))) return undefined;
      target = found;
    }
    return target;
  }

  /** Whether a name is a `Map` or `WeakMap` declared by a `const` in a function around `fn`, used only by `get`, `set`, `has` and `delete`. */
  private privateMap(node: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    const name = this.skipOuter(node);
    if (name.kind !== k.Identifier) return false;
    const symbol = this.checker.getNonNullableType(this.typeAt(name)).getSymbol();
    if (!symbol || !['Map', 'WeakMap'].includes(symbol.name)) return false;
    let declared: Ast.Identifier | undefined;
    for (let up: Ast.Node | undefined = fn.parent; up && !declared; up = up.parent) {
      if (!this.isFnNode(up) || (up as FnNode).body?.kind !== k.Block) continue;
      for (const statement of ((up as FnNode).body as Ast.Block).statements) {
        if (statement.kind !== k.VariableStatement || !((statement as Ast.VariableStatement).declarationList.flags & this.host.backend.ast.NodeFlags.Const)) continue;
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && (declaration.name as Ast.Identifier).text === (name as Ast.Identifier).text &&
              this.symbolAt(declaration.name) === this.symbolAt(name)) declared = declaration.name as Ast.Identifier;
        }
      }
    }
    if (!declared) return false;
    return this.usesOf(declared).every((use) => {
      const access = use.parent;
      return access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) &&
        MAP_KEYED.has((access as Ast.PropertyAccessExpression).name.text) && access.parent?.kind === k.CallExpression &&
        same((access.parent as Ast.CallExpression).expression, access);
    });
  }

  /**
   * The functions bound to a parameter of a function around `fn` that `fn` hands its rest parameter to whole, as its
   * only use (`(...args) => func(...args)` in `debounce(func)`): what the factory's calls pass there. Undefined where the
   * rest parameter has another use, or nothing is bound.
   */
  protected forwardedTo(rest: Ast.ParameterDeclaration, fn: FnNode): FnNode[] | undefined {
    if (rest.name.kind !== this.kind.Identifier) return undefined;
    const uses = this.usesOf(rest.name as Ast.Identifier);
    let target: { owner: FnNode; index: number } | undefined;
    for (const use of uses) {
      const spread = use.parent;
      const call = spread?.parent;
      if (spread?.kind !== this.kind.SpreadElement || call?.kind !== this.kind.CallExpression || (call as Ast.CallExpression).arguments[0] !== spread) return undefined;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind !== this.kind.Identifier) return undefined;
      let found: { owner: FnNode; index: number } | undefined;
      for (let up: Ast.Node | undefined = fn.parent; up && !found; up = up.parent) {
        if (!this.isFnNode(up)) continue;
        const index = this.unwrittenParameter(up as FnNode, callee);
        if (index !== undefined) found = { owner: up as FnNode, index };
      }
      if (!found || (target && (target.owner !== found.owner || target.index !== found.index))) return undefined;
      target = found;
    }
    if (!target) return undefined;
    const fns = this.host.bindersOf(target.owner, target.index, []).fns;
    return fns.length ? [...fns] : undefined;
  }

  /** Whether a written type names a type parameter of `fn` or of a function around it (`Record<K, unknown>`). */
  protected namesTypeParameter(type: Ast.Node, fn: FnNode): boolean {
    const names = new Set<string>();
    for (let up: Ast.Node | undefined = fn; up; up = up.parent) {
      if (this.isFnNode(up)) for (const declared of (up as FnNode).typeParameters ?? []) names.add(declared.name.text);
    }
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === this.kind.TypeReference && (node as Ast.TypeReferenceNode).typeName.kind === this.kind.Identifier &&
          names.has(((node as Ast.TypeReferenceNode).typeName as Ast.Identifier).text)) found = true;
      else node.forEachChild(visit);
    };
    visit(type);
    return found;
  }

  /** A key a function around `fn` is given (`key` of `prop(key)` in the function it returns): the keys its calls pass. */
  private keyFromAround(key: Ast.Node, fn: FnNode): string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (A parameter of a function around `fn`, by the uses of its name.)
    for (let up: Ast.Node | undefined = fn.parent; up; up = up.parent) {
      if (!this.isFnNode(up)) continue;
      const parameter = (up as FnNode).parameters.find((each) => each.name.kind === this.kind.Identifier && (each.name as Ast.Identifier).text === (name as Ast.Identifier).text);
      if (parameter) return this.usesOf(parameter.name as Ast.Identifier).some((use) => same(use, name)) ? this.keysPassed(name) : undefined;
    }
    return undefined;
  }

  /** The one function of the project with a body a call whose callee the checker names no declaration of runs (`memoPick(...)`). */
  protected onlyFunctionCalled(call: Ast.CallExpression): FnNode | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length !== 1) return undefined;
    const fn = this.implementationOf(found.fns[0]!) ?? found.fns[0]!;
    return fn.body && !isExternalPath(fn.getSourceFile().fileName) ? fn : undefined;
  }

  /** Whether a rest parameter's type is made of a type parameter: one (`...args: A`) or a list of one (`...items: T[]`). */
  protected genericRest(parameter: Ast.ParameterDeclaration): boolean {
    const type = this.withoutNullish(this.typeAt(parameter));
    if (type.isTypeParameter()) return true;
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && this.withoutNullish(items[0]!).isTypeParameter();
  }

  /** Whether a call names the function it runs by that function's own name (`pick(...)` of `function pick`), or a method of it. */
  protected namesItsFunction(call: Ast.CallExpression, fn: FnNode): boolean {
    const callee = this.skipOuter(call.expression);
    const name = callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text
      : callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    const own = (fn as Ast.FunctionDeclaration).name;
    return !!name && own?.kind === this.kind.Identifier && (own as Ast.Identifier).text === name;
  }

  /** Whether a call spreads lists only into the rest parameter of a generic function of the project (`...items: T[]`). */
  protected spreadsIntoGenericRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const fn = this.onlyFunctionCalled(call);
    const rest = fn ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    return rest >= 0 && this.genericRest(fn!.parameters[rest]!) && call.arguments.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
  }

  /** Whether a call runs a generic function of the project that has no rest parameter (`pick(...args)`). */
  protected genericWithoutRest(call: Ast.CallExpression): boolean {
    if (call.kind !== this.kind.CallExpression) return false;
    const found = this.functionsCalled(call.expression);
    const fn = found.fns.length === 1 && !found.unknown ? this.implementationOf(found.fns[0]!) ?? found.fns[0] : undefined;
    return !!fn?.body && !!fn.typeParameters?.length && !fn.parameters.some((parameter) => !!parameter.dotDotDotToken) && !isExternalPath(fn.getSourceFile().fileName);
  }

  /**
   * The functions of the project a call whose callee the checker does not name may run (`flag ? pick : other`), when
   * every one has a body and takes the data at `index` at a position of its type parameters (see `genericFlow`).
   */
  protected genericCallees(call: Ast.CallExpression, index: number): FnNode[] | undefined {
    const found = this.functionsCalled(call.expression);
    if (found.unknown || found.untyped || found.params.length || found.fns.length < 2) return undefined;
    const fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
    return fns.every((fn) => !!fn.body && !isExternalPath(fn.getSourceFile().fileName) && !!this.genericFlow(fn, index)) ? fns : undefined;
  }

  /**
   * Where a function of the project takes data at a position of one of its own type parameters: as the value (`row: T`)
   * or as the items of a list (`items: readonly T[]`). Undefined anywhere else, where its parameter's type
   * says what it reads.
   */
  protected genericFlow(fn: FnNode, index: number, rest = false): { index: number; items: boolean } | undefined {
    // (Given to a rest parameter, `...items: T[]`, where `rest`: the list of the arguments from there on.)
    const at = rest ? fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) : -1;
    if (at >= 0 && index >= at) {
      const list = fn.parameters[at]!;
      if (list.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
      const items = this.listItemTypes(this.withoutNullish(this.typeAt(list)));
      const item = items.length === 1 ? this.withoutNullish(items[0]!) : undefined;
      return item?.isTypeParameter() && fn.typeParameters.some((declared) => this.typeAt(declared.name).id === item.id) ? { index: at, items: true } : undefined;
    }
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const type = this.withoutNullish(this.typeAt(parameter));
    if (own(type)) return { index, items: false };
    const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true } : undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a function that returns data at a position of one of its own type
   * parameters (`make: () => T`, `() => readonly T[]`, `() => Promise<T>`), or an object with a method that does
   * (`source: { make: () => T }`): the data is what its body gets where it calls that function (`make()`, `await make()`,
   * `source.make()`), walked from there as data given at `x: T` is (see `genericEffects`).
   */
  protected calledFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    // It goes by the function's declaration alone, and every call of the function asks (each member of a tuple's or a
    // list's type is fetched to find one that makes the data), so it is asked once per function and position.
    let byIndex = this.calledFlows.get(fn);
    if (!byIndex) this.calledFlows.set(fn, (byIndex = new Map()));
    if (byIndex.has(index)) return byIndex.get(index) ?? undefined;
    const found = this.calledFlowUncached(fn, index);
    byIndex.set(index, found ?? null);
    return found;
  }

  private readonly calledFlows = new Map<FnNode, Map<number, { index: number; items: boolean; called: Called } | null>>();

  private calledFlowUncached(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const type = this.withoutNullish(this.typeAt(parameter));
    const members = this.facts.callSignaturesOf(type).length ? [undefined] : this.checker.getPropertiesOfType(type).map((property) => property.name);
    for (const member of members) {
      for (const how of ['call', 'await'] as const) {
        const called: Called = member === undefined ? how : `${how}.${member}`;
        const returned = this.calledReturn(parameter, called);
        // What is awaited is what the call returns: a member that is not called with no arguments is awaited by none.
        if (!returned && how === 'call') break;
        if (!returned) continue;
        if (own(returned)) return { index, items: false, called };
        const items = this.facts.isList(returned) ? this.listItemTypes(returned) : [];
        if (items.length === 1 && own(this.withoutNullish(items[0]!))) return { index, items: true, called };
      }
    }
    return undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a promise of data at a position of one of its own type parameters
   * (`x: Promise<T>`, `Promise<readonly T[]>`): the data is what its body gets where it awaits it (`await x`), walked from
   * there as data given at `x: T` is (see `calledStarts`).
   */
  private awaitedFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const held = this.calledReturn(parameter, 'awaited');
    if (!held) return undefined;
    if (own(held)) return { index, items: false, called: 'awaited' };
    const items = this.facts.isList(held) ? this.listItemTypes(held) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true, called: 'awaited' } : undefined;
  }

  /**
   * The name of a type parameter of a function of the project, one whose constraint names no field, that the type `at`
   * is built of where the function takes data at `index` (by prop or member `name`) and no walk takes it there: a tuple
   * (`pair: readonly [T, number]`), a Map or Set of T, an object holding one (`{ pair: [T, number] }`). What its body
   * reads of the data there goes by T, which names nothing, so the caller cannot tell what to fetch. Undefined where a
   * walk takes the position (`row: T`, `items: readonly T[]`, `make: () => T`, `x: Promise<T>`, `byId: Record<string,
   * T>`, `{ row: T }`), which decides there, where the constraint names fields (`<T extends { text: string }>`), where the
   * function returns that type parameter (the call's result is followed where it is read), and at `T` itself.
   */
  protected fieldlessParameterIn(fn: FnNode, at: Sync.Type, index: number, name: string | undefined): string | undefined {
    if (!fn.body || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    if (name !== undefined ? this.heldFlow(fn, name, index) :
      this.genericFlow(fn, index, true) || this.calledFlow(fn, index) || this.awaitedFlow(fn, index) || this.valuesFlow(fn, index)) return undefined;
    const type = this.withoutNullish(at);
    // (`T` itself, by name or below a member the walks above do not start from: an explicit type argument decides it,
    // `identity<Shelf>({ items })`. A function that hands the data back, `swap(pair)` returning `[B, A]`: what the call
    // returns is followed where it is read, see return-summaries.ts.)
    if (type.isTypeParameter() || this.facts.callSignaturesOf(type).length) return undefined;
    const returned = this.checker.getReturnTypeOfSignature(this.facts.declaredSignature(fn));
    const mentions = (each: Sync.Type, parameter: number, depth: number): boolean =>
      this.typeMentions(each, parameter, 0) || (depth < 3 && !!(each.flags & this.host.backend.sync.TypeFlags.Object) && !each.isTypeReference() &&
        !this.facts.callSignaturesOf(each).length &&
        this.checker.getPropertiesOfType(each).some((property) => {
          const member = this.facts.propertyType(each, property.name);
          return !!member && mentions(this.withoutNullish(member), parameter, depth + 1);
        }));
    for (const declared of fn.typeParameters) {
      const parameter = this.typeAt(declared.name);
      if (!mentions(type, parameter.id, 0) || mentions(this.withoutNullish(returned), parameter.id, 0)) continue;
      const base = this.checker.getBaseConstraintOfType(parameter);
      if (base && this.checker.getPropertiesOfType(base).length) continue;
      return declared.name.text;
    }
    return undefined;
  }

  /**
   * A parameter of a function of this module whose schema data the function gets as fragments of its members, by its name
   * (`row` of `row: Pick<Todo, 'text' | 'author'>` or `props: { todo: Todo }`, see `recordSlots`), or a prop taken out
   * of the props object that has them one member down (`{ todo }: { todo: Pick<Todo, 'author'> }`, see `projectedSlots`):
   * those members (`author`, `todo`). Also a member taken out in the body (`const { todo } = props`, `props.todo`). Empty
   * for anything else.
   */
  protected abstract memberSlotsOf(expression: Ast.Node): readonly string[];

  /**
   * The members of `input` (see `memberSlotsOf`) that a package's code it is handed whole may read below, out of sight:
   * all of them, unless every other argument of the call is a key written out (`get(row, 'text')`, `pick(row, ['text'])`)
   * and none names one of them. Undefined where nothing of it is lost: not such data, not a package's code, a hook or a
   * type guard (which read nothing of it), or keys that name no such member.
   */
  protected memberHandOut(input: Input, node: CallLike): { at: Ast.Node; members: readonly string[] } | undefined {
    const k = this.kind;
    if (input.spread || !this.packageCode(node)) return undefined;
    const found = this.memberSlotsIn(input.expression, 0);
    if (!found) return undefined;
    const members = found.members;
    if (node.kind !== k.CallExpression) return found;
    const call = node as Ast.CallExpression;
    if (this.looseRelations(0).handed(call) === 'quiet') return undefined;
    const keys: string[] = [];
    for (const [at, argument] of call.arguments.entries()) {
      if (at === input.index) continue;
      const value = this.skipOuter(argument);
      const each = value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value];
      const written = each.map((element) => this.literalKey(element));
      if (!each.length || written.some((key) => key === undefined)) return found;
      keys.push(...(written as string[]));
    }
    return keys.length && keys.every((key) => !members.includes(key.split('.')[0]!)) ? undefined : found;
  }

  /** `memberSlotsOf` of the expression, or of the first such data an object or a list written there holds (`{ data: [row] }`). */
  private memberSlotsIn(expression: Ast.Node, depth: number): { at: Ast.Node; members: readonly string[] } | undefined {
    const k = this.kind;
    const plain = this.skipOuter(expression);
    if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        const found = value && this.memberSlotsIn(value, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
      for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
        const found = this.memberSlotsIn(element, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    const members = this.memberSlotsOf(plain);
    return members.length ? { at: plain, members } : undefined;
  }

  /** TACTIQL1007 at data whose members have fragments of their own, handed whole to `reader`, out of sight (see `memberHandedOut`). */
  protected reportMemberHandedOut(expression: Ast.Node, members: readonly string[], reader: string): void {
    if (this.reportedKeys.has(keyOf(expression))) return;
    this.reportedKeys.add(keyOf(expression));
    const text = this.shortText(expression);
    const named = members.map((member) => `"${member}"`).join(', ');
    this.report('error', codes.slotNotTraceable, expression,
      `"${text}" is handed whole to ${reader}, which the compiler does not follow, and the function reads the schema data of ${named} in it ` +
        `through ${members.length > 1 ? 'fragments of their own' : 'a fragment of its own'}, so a field ${reader} reads there (a path, a key) is not fetched. ` +
        `Read the fields by member (${text}.${members[0]}...) where the compiler follows each read, hand ${reader} the member itself (${text}.${members[0]}), ` +
          'or hand it only the plain values it uses, not the data.',
      { recipe: 'read-by-member' });
  }

  /**
   * The first use a generic function's walk finds that may reach one of `members` of the data it is given (object fields
   * the caller cannot select into from there): a read whose first step names one or is a key the call gives; a use handed
   * to a call beside keys that name one by a path, or keys the compiler cannot read; any other use the walk leaves.
   * Undefined where every use reads other fields by names written out, which the data's type selects.
   */
  private reachesMembers(walked: Effects, members: readonly string[], call: CallLike, fn: FnNode): Ast.Node | undefined {
    const k = this.kind;
    for (const read of walked.reads) {
      const first = read.path[0];
      // (A key the call gives, `viewOf(todo, 'text')`: the names it can be there.)
      const names = !first ? undefined : 'names' in first ? first.names : call.kind === k.CallExpression ? this.boundKey(first, call as Ast.CallExpression, fn) : undefined;
      if (!names || names.some((name) => members.includes(name))) return read.at;
    }
    for (const each of walked.unresolved) {
      if (each.kind !== 'shape') return each.at;
      let use = each.at;
      while (use.parent && this.isWrapper(use.parent)) use = use.parent;
      const call = use.parent;
      if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((argument) => same(argument, use))) return each.at;
      const keys: string[] = [];
      for (const argument of (call as Ast.CallExpression).arguments) {
        if (same(argument, use)) continue;
        const value = this.skipOuter(argument);
        const written = (value.kind === k.ArrayLiteralExpression ? [...(value as Ast.ArrayLiteralExpression).elements] : [value]).map((element) => this.literalKey(element));
        if (!written.length || written.some((key) => key === undefined)) return each.at;
        keys.push(...(written as string[]));
      }
      if (!keys.length || keys.some((key) => members.includes(key.split('.')[0]!))) return each.at;
    }
    return undefined;
  }

  /** The members of an object type that hold a whole schema object, or a list of them (`author` of `Omit<Todo, 'note'>`). */
  private objectMembersOf(type: Sync.Type): readonly string[] {
    const object = this.withoutNullish(type);
    return this.checker.getPropertiesOfType(object).filter((property) => {
      const member = this.facts.propertyType(object, property.name);
      const held = member && this.withoutNullish(member);
      return !!held && (this.facts.isList(held) ? this.listItemTypes(held) : [held]).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0);
    }).map((property) => property.name);
  }

  /** How a message names what a call or an element runs: `pick`, `<List>`. */
  private genericCalleeName(call: CallLike): string {
    return this.isCallLike(call) ? this.text(call.expression) : `<${this.shortText((call as Ast.JsxOpeningLikeElement).tagName)}>`;
  }

  /**
   * Where a component of the project takes, as its prop `name`, data at a position of one of its own type parameters
   * (`{ item: T }`, `{ items: readonly T[] }`), or a function as member `name` of its parameter `index` (`show({ row:
   * todo })` of `({ row }: { row: T })`): what its body reads of that member, walked as data given at `x: T` is.
   */
  protected heldFlow(fn: FnNode, name: string, index = 0): { index: number; items: boolean; called: Called } | undefined {
    const props = fn.parameters[index];
    if (!fn.body || !props || props.dotDotDotToken || !fn.typeParameters?.length || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const own = (type: Sync.Type) => type.isTypeParameter() && fn.typeParameters!.some((declared) => this.typeAt(declared.name).id === type.id);
    const called: Called = `held.${name}`;
    const held = this.calledReturn(props, called);
    if (!held) return undefined;
    if (own(held)) return { index, items: false, called };
    const items = this.facts.isList(held) ? this.listItemTypes(held) : [];
    return items.length === 1 && own(this.withoutNullish(items[0]!)) ? { index, items: true, called } : undefined;
  }

  /**
   * Where a function of the project takes, at `index`, a record of data at a position of one of its own type parameters
   * (`byId: Record<string, T>`): the data is each value it reads (`byId[id]`, `Object.values(byId)`), walked from there.
   */
  protected valuesFlow(fn: FnNode, index: number): { index: number; items: boolean; called: Called } | undefined {
    const parameter = fn.parameters[index];
    if (!fn.body || !parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier || !fn.typeParameters?.length ||
        isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const value = this.calledReturn(parameter, 'values');
    return value?.isTypeParameter() && fn.typeParameters.some((declared) => this.typeAt(declared.name).id === value.id) ? { index, items: false, called: 'values' } : undefined;
  }

  /** How a function is called (see `Called`), and the member of the parameter it is, if one. */
  private calledParts(called: Called): { how: 'call' | 'await' | 'awaited' | 'values' | 'held'; member: string | undefined } {
    if (called === 'awaited' || called === 'values') return { how: called, member: undefined };
    const dot = called.indexOf('.');
    return dot < 0 ? { how: called as 'call' | 'await', member: undefined } : { how: called.slice(0, dot) as 'call' | 'await' | 'held', member: called.slice(dot + 1) };
  }

  /**
   * What calling a parameter typed as a function of no parameters returns (`make: () => T`: T), or its member's (`source:
   * { make: () => T }`), awaited for `await` (of `() => Promise<T>`, T; undefined where it returns no promise). Undefined
   * for any other parameter.
   */
  protected calledReturn(parameter: Ast.ParameterDeclaration, called: Called): Sync.Type | undefined {
    const { how, member } = this.calledParts(called);
    let type = this.withoutNullish(this.typeAt(parameter));
    // (A promise of the type parameter, by its type argument: the checker awaits `Promise<T>` to `Awaited<T>`, not T.)
    const promised = (promise: Sync.Type) => {
      const name = promise.getSymbol()?.name;
      if (!promise.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return undefined;
      const [argument] = this.checker.getTypeArguments(promise);
      return argument && this.withoutNullish(argument);
    };
    if (how === 'awaited') return promised(type);
    if (how === 'held') {
      const held = member === undefined ? undefined : this.facts.propertyType(type, member);
      return held && this.withoutNullish(held);
    }
    if (how === 'values') {
      const { IndexKind } = this.host.backend.sync;
      if (this.facts.callSignaturesOf(type).length || this.checker.getPropertiesOfType(type).length) return undefined;
      const value = this.checker.getIndexTypeOfType(type, IndexKind.String);
      return value && this.withoutNullish(value);
    }
    if (member !== undefined) {
      const property = this.checker.getPropertiesOfType(type).find((each) => each.name === member);
      if (!property) return undefined;
      type = this.withoutNullish(this.checker.getTypeOfSymbol(property));
    }
    const signatures = this.facts.callSignaturesOf(type);
    if (signatures.length !== 1 || signatures[0]!.parameters.length) return undefined;
    const returned = this.withoutNullish(this.checker.getReturnTypeOfSignature(signatures[0]!));
    if (how === 'call') return returned;
    return promised(returned);
  }

  /**
   * Where the walk of a function's body from what a function it is given returns starts (see `calledFlow`): each call of the
   * parameter, or of its member, with no arguments (`make()`, `source.make()`), or each await of one (`await make()`). Any
   * other use (handed on, kept, called with arguments or not awaited) lets the data go where the walk does not follow, and is
   * said; a read of another member of the object (`source.id`) is not one.
   */
  protected calledStarts(parameter: Ast.ParameterDeclaration, items: boolean, called: Called): { starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[]; unfollowed: Unresolved[] } {
    const k = this.kind;
    const { how, member } = this.calledParts(called);
    const starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[] = [];
    const unfollowed: Unresolved[] = [];
    const role = items ? 'list' : 'item';
    if (how === 'held') {
      // Below a member of the parameter: its reads of that member, the names a pattern binds it to, and the object holding
      // it handed on whole (see loose-flows.ts).
      const fn = parameter.parent as FnNode;
      const found = holderStarts(fn as GenericFn, fn.parameters.indexOf(parameter), [member!], role,
        { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) });
      starts.push(...found.starts);
      if (found.unfollowed) unfollowed.push({ at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' });
      return { starts, unfollowed };
    }
    const outer = (node: Ast.Node): Ast.Node => {
      let at = node;
      while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression)) at = at.parent;
      return at;
    };
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      if (use === parameter.name) continue;
      let at = outer(use);
      if (how === 'awaited') {
        if (at.parent?.kind === k.AwaitExpression) starts.push({ node: at.parent, role });
        else unfollowed.push({ at: use, why: 'it uses the promise of the data other than by awaiting it where it reads what it holds', kind: 'shape' });
        continue;
      }
      if (how === 'values') {
        const parent = at.parent;
        // `byId[id]`, `byId.first`: one value; `Object.values(byId)`: a list of them; `for (const id in byId)`: its keys only.
        if ((parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, at)) ||
            (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at))) {
          starts.push({ node: parent, role });
        } else if (parent?.kind === k.CallExpression && (parent as Ast.CallExpression).arguments.length === 1 &&
            this.builtinCalled(parent as Ast.CallExpression)?.name === 'Object.values' && !items) {
          starts.push({ node: parent, role: 'list' });
        } else if (!(parent?.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, at))) {
          unfollowed.push({ at: use, why: 'it uses the record of the data other than by reading its values', kind: 'shape' });
        }
        continue;
      }
      if (member !== undefined) {
        const access = at.parent?.kind === k.PropertyAccessExpression && (at.parent as Ast.PropertyAccessExpression).expression === at
          ? at.parent as Ast.PropertyAccessExpression : undefined;
        const name = access?.name.kind === k.Identifier ? (access.name as Ast.Identifier).text : undefined;
        if (access && name !== undefined && name !== member && !(this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(access))).length)) continue;
        if (!access || name !== member) {
          unfollowed.push({ at: use, why: 'it uses the object that makes the data other than by calling its method where it reads what it returns', kind: 'shape' });
          continue;
        }
        at = outer(access);
      }
      const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression === at && !(at.parent as Ast.CallExpression).arguments.length
        ? at.parent : undefined;
      let made: Ast.Node | undefined = call;
      if (made && how === 'await') {
        let awaited: Ast.Node = made;
        while (awaited.parent?.kind === k.ParenthesizedExpression) awaited = awaited.parent;
        made = awaited.parent?.kind === k.AwaitExpression ? awaited.parent : undefined;
      }
      if (made) starts.push({ node: made, role });
      else unfollowed.push({ at: use, why: 'it uses the function that makes the data other than by calling it where it reads what it returns', kind: 'shape' });
    }
    return { starts, unfollowed };
  }

  /**
   * A function handed to a function of the project where it takes one that makes its data (see `calledFlow`), or an object
   * written out with such a method (`{ make: () => todo }`, also a const of the module that holds one): what each return
   * of the function holds (`jsonOf(() => todo)`) is followed through the body from where it is called, as if handed itself
   * at `x: T` (see `followGeneric`): what the body reads of it is selected, and what it hands whole to code that reads
   * every field, or to a place typed to take anything, is said, at what the function returns.
   */
  protected followCalledGeneric(call: Ast.CallExpression): void {
    const k = this.kind;
    // (Asked of the checker only where an argument may be a function or an object written out with one: a function
    // literal, an object literal, or a name declared as either in the project.)
    const written = (node: Ast.Node): boolean => {
      const value = this.skipOuter(node);
      if (this.isFunctionLiteral(value) || value.kind === k.ObjectLiteralExpression) return true;
      if (value.kind !== k.Identifier) return false;
      const declared = this.declarationOf(value);
      if (declared?.kind === k.FunctionDeclaration) return true;
      const initializer = declared?.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
      return !!initializer && (this.isFunctionLiteral(this.skipOuter(initializer)) || this.skipOuter(initializer).kind === k.ObjectLiteralExpression);
    };
    if (!call.arguments.some(written)) return;
    // (The function the checker resolves the call to, as for what a call returns: a generic one of the project, with its code.)
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return;
    const resolved = declaration.resolve();
    const named = resolved && this.isFnNode(resolved) ? this.implementationOf(resolved) ?? resolved : undefined;
    if (!named?.body || !named.typeParameters?.length) return;
    // (A callee that does not name its function, `const run = flag ? jsonOf : keysOf`: every function it may be, each walked.)
    const callees = this.namesItsFunction(call, named) ? [named] : this.followedFunctions(call.expression);
    for (const fn of callees ?? []) if (fn.typeParameters?.length) this.followCalledInto(call, fn);
  }

  /** `followCalledGeneric` for one function the call may run. */
  private followCalledInto(call: Ast.CallExpression, fn: FnNode): void {
    const k = this.kind;
    const functionsOf = (node: Ast.Node): FnNode[] => {
      const value = this.skipOuter(node);
      return this.isFunctionLiteral(value) ? [value as FnNode] : value.kind === k.Identifier ? this.followedFunctions(value) ?? [] : [];
    };
    const objectOf = (node: Ast.Node): Ast.ObjectLiteralExpression | undefined => {
      const value = this.skipOuter(node);
      if (value.kind === k.ObjectLiteralExpression) return value as Ast.ObjectLiteralExpression;
      const declared = value.kind === k.Identifier ? this.declarationOf(value) : undefined;
      const initializer = declared?.kind === k.VariableDeclaration && this.isConstName((declared as Ast.VariableDeclaration).name)
        ? (declared as Ast.VariableDeclaration).initializer : undefined;
      return initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression ? this.skipOuter(initializer) as Ast.ObjectLiteralExpression : undefined;
    };
    const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
      const inner = this.skipOuter(at);
      if (inner.kind === k.ConditionalExpression) {
        leaves((inner as Ast.ConditionalExpression).whenTrue, into);
        leaves((inner as Ast.ConditionalExpression).whenFalse, into);
      } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken].includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
        leaves((inner as Ast.BinaryExpression).left, into);
        leaves((inner as Ast.BinaryExpression).right, into);
      } else into.push(inner);
      return into;
    };
    for (const [index, argument] of call.arguments.entries()) {
      if (argument.kind === k.SpreadElement) break;
      const flow = this.calledFlow(fn, index);
      if (!flow) continue;
      const { member } = this.calledParts(flow.called);
      let fns: FnNode[] = [];
      if (member === undefined) fns = functionsOf(argument);
      else {
        for (const property of objectOf(argument)?.properties ?? []) {
          const key = property.kind === k.SpreadAssignment ? undefined : (property as Ast.PropertyAssignment).name;
          const name = key?.kind === k.Identifier || key?.kind === k.StringLiteral ? (key as Ast.Identifier).text : undefined;
          if (name !== member) continue;
          if (property.kind === k.MethodDeclaration) fns.push(property as unknown as FnNode);
          else if (property.kind === k.PropertyAssignment) fns.push(...functionsOf((property as Ast.PropertyAssignment).initializer));
          else if (property.kind === k.ShorthandPropertyAssignment) fns.push(...functionsOf(key!));
        }
      }
      for (const made of fns) {
        for (const returned of this.returnsOf(made).flatMap((each) => leaves(each, []))) {
          // (Also data whose schema objects have fragments of their own, or a class component's props typed with some of a
          // schema type's fields: what the body hands on of it is said, see `followGeneric`.)
          if (!this.carriedAt(returned).length && !this.memberSlotsOf(returned).length && !this.untracedProjection(returned)) continue;
          this.followGeneric({ index, name: undefined, expression: returned, spread: false }, call, fn, call, flow);
        }
      }
    }
  }

  /**
   * Schema data handed to a function of the project at a position of its type parameters (see `genericFlow`): the fields
   * its body reads of the data, by literal keys and by the keys this call passes for its other parameters (`pluck(todos,
   * 'done')` reads done of each todo; `pluck(todos, 'text')` elsewhere, text there), selected here, also when the result
   * is never used. The body confirms each read (`checkBody`); these are merged with whatever else selects, never in place
   * of it. True when the body's every use of the data is accounted for and nothing of it leaves the function: then nothing
   * else needs to see the data here. A key this call gives that the compiler cannot tell is TACTIQL1013.
   */
  protected followGeneric(input: Input, call: CallLike, fn: FnNode, readAt: Ast.Node = call, given?: { index: number; items: boolean; called?: Called }): boolean {
    const flow: { index: number; items: boolean; called?: Called } | undefined = given ?? this.genericFlow(fn, input.index, true) ?? this.awaitedFlow(fn, input.index);
    if (!flow) return false;
    // Handed by a spread (`pick(...args)`): which key lands at which parameter is not followed, and that is said. (Not a
    // list spread into the rest parameter, `pluck('title', ...rows)` of `...items: T[]`: its items are the rest's.)
    const rest = fn.parameters.findIndex((parameter) => !!parameter.dotDotDotToken);
    const args = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
    const intoRest = rest >= 0 && input.index >= rest && args.every((arg, at) => arg.kind !== this.kind.SpreadElement || at >= rest);
    if (!intoRest && args.some((arg) => arg.kind === this.kind.SpreadElement)) {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${this.genericCalleeName(call)}" is given "${this.text(input.expression)}" in a spread, and the compiler does not follow which key each of its ` +
          'parameters gets from one, so what it reads of the data is not fetched. Pass the arguments one by one.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const called = flow.called;
    const walked = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, flow.index, flow.items, 0, called) : this.host.genericEffectsFor(fn, flow.index, flow.items, 0, called);
    if (!walked) return false;
    const value = this.resolve(input.expression);
    const targets = value.targets;
    const typenames = this.carriedAt(input.expression);
    // Data the compiler cannot trace to a query (`this.props.todo` of a class component): what the body does with it is
    // read where the compiler cannot add it, said as the read itself is (TACTIQL1001 with the reason), where the body uses it.
    // (Also such data typed with some of a schema type's fields, `Omit<Todo, 'note'>`, see `untracedProjection`, where a use
    // may reach one of its object fields: the others the type names are selected where the data is passed.)
    if (!targets.length && (typenames.length ? (value.why || this.keptHolderOf(input.expression)?.kind === 'class') && (walked.reads.length || walked.unresolved.length)
      : this.untracedProjection(input.expression) && !!this.reachesMembers(walked, this.objectMembersOf(this.typeAt(input.expression)), call, fn))) {
      this.untraceable(input.expression, value.why);
      return true;
    }
    // Data whose schema objects the caller gets as fragments of its members (`todo` of `{ todo }: { todo: Pick<Todo, 'text' |
    // 'author'> }`, see `memberSlotsOf`), where the body hands it on out of sight (`get(row, 'author.name')`): what is read
    // there below a member is in no fragment, so that is said, as where the caller hands it to the package itself.
    if (!targets.length) {
      const members = this.memberSlotsOf(input.expression);
      const first = members.length ? this.reachesMembers(walked, members, call, fn) : undefined;
      if (first) {
        this.reportMemberHandedOut(input.expression, members, `"${this.genericCalleeName(call)}" ("${this.shortText(first)}", ` +
          `${first.getSourceFile().fileName === this.file ? `line ${this.lineOf(first)}` : this.host.position(first)})`);
        return true;
      }
    }
    if (!targets.length || !typenames.length) return false;
    const { effects, said } = this.unfollowedByType(walked, input, call, fn, flow, targets, typenames);
    const callee = this.genericCalleeName(call);
    const paths: string[][] = [];
    // Reads whose every step is a name written in the body (`x.author`): the analysis before this one follows them.
    const named = new Set<string[]>();
    // (Per path, the names a step's key could be where the call gives it a union of several, `key: keyof Todo`.)
    const unions = new Map<string[], (readonly string[] | undefined)[]>();
    for (const read of effects.reads) {
      let each: string[][] = [[]];
      const wide: (readonly string[] | undefined)[] = [];
      for (const step of read.path) {
        const names = call.kind === this.kind.CallExpression ? this.boundKey(step, call as Ast.CallExpression, fn) : 'names' in step ? step.names : undefined;
        if (!names) {
          this.report('error', codes.computedKey, input.expression,
            `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
            { recipe: 'type-key' });
          return true;
        }
        each = each.flatMap((path) => names.map((name) => [...path, name]));
        wide.push(!('names' in step) && names.length > 1 ? names : undefined);
        if (each.length > 64) return false;
      }
      paths.push(...each);
      if (wide.some(Boolean)) for (const path of each) unions.set(path, wide);
      if (read.path.every((step) => 'names' in step)) for (const path of each) named.add(path);
    }
    // Each read by a key the call gives ends at a field that takes no arguments and holds no object: what the body does
    // with an object it reads by key is not followed further, so that is said (as for `selectIndexedParameter`). A read by
    // names written in the body that ends at an object (`const author = x.author; author?.name`) is left with the rest
    // of the data's uses to the analysis that follows them, as before generic helpers were followed.
    let leave = false;
    const selected: string[][] = [];
    for (const path of paths) {
      let types: readonly string[] = typenames;
      let ok = true;
      for (const [at, name] of path.entries()) {
        if (name === '__typename') break;
        const fields = types.map((type) => this.schema.field(type, name));
        const last = at === path.length - 1;
        if (fields.some((field) => !field || field.args.length > 0) || (last && fields.some((field) => this.schema.compositeFieldType(field!)))) {
          if (named.has(path)) {
            leave = true;
            ok = false;
            break;
          }
          // (A key the call gives as a union, of which this name is one: the key the compiler cannot tell, said with the union.)
          const union = unions.get(path)?.[at];
          if (union) {
            this.report('error', codes.computedKey, input.expression,
              `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": the key it is given can be any of ${union.map((each) => `"${each}"`).join(', ')}, ` +
                `and "${name}" is not a field it can read by key (it holds an object or takes arguments). Pass a literal field name or a union of the scalar fields it reads.`,
              { recipe: 'type-key' });
            return true;
          }
          this.report('error', codes.slotNotTraceable, input.expression,
            `"${callee}" reads "${path.slice(0, at + 1).join('.')}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
            { recipe: 'type-with-fields' });
          return true;
        }
        const composite = this.schema.compositeFieldType(fields[0]!);
        if (!composite) break;
        types = this.schema.possibleTypes(composite);
      }
      if (ok) selected.push(path);
    }
    // (Recorded as reads at the call: the argument is often a read of its own, `startQuery().todos(...)`, whose field is another.)
    for (const path of selected) this.selectPath(targets, typenames, path, input.expression, callee, readAt);
    // Where the body lets the data go out of the call's sight, or reads it by a key it makes: said here, once each.
    const escapes = effects.unresolved.filter((each) => each.kind === 'escape');
    for (const escape of escapes) this.reportEscape(escape, input, call, fn);
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      const where = key.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(key.at)}` : this.host.position(key.at);
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which field "${callee}" reads on "${this.text(input.expression)}": ${key.why} ("${this.shortText(key.at)}", ${where}). ` +
        'Read each item with the key parameter itself, or with a literal field name.',
        { recipe: 'index-with-parameter' });
    }
    // Handed whole to code that reads or lists every field (TACTIQL1351, as `JSON.stringify(todo)` is), or to a use the
    // walk cannot follow and the rest of the analysis does not see either (a function that calls this one back).
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      const where = whole.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(whole.at)}` : this.host.position(whole.at);
      this.report('error', codes.wholeRead, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in "${callee}", or pass it an object of the fields it needs.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
    }
    // Handed to a place typed to take anything: TACTIQL1352, as plain code says it (see `libraryReadsAnything`).
    const loose = effects.unresolved.find((each) => each.kind === 'loose');
    if (loose) {
      this.report('error', codes.libraryAny, input.expression,
        `"${this.text(input.expression)}" is ${typenames.join(' | ')} data that "${callee}" hands to "${loose.reader}" as ${loose.place}, typed ${loose.typed}, ` +
          'which lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads ' +
          `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or have it hand them to "${loose.reader}".`,
        { recipe: 'hand-the-fields' });
    }
    // (Of an item typed by a constraint that names fields, in a function with no key parameter, every field code can read
    // without a cast is one the constraint names, which the analysis that follows the rest of the uses selects.)
    const unfollowed = effects.unresolved.find((each) => each.kind === 'unfollowed');
    if (unfollowed && this.constraintSelects(fn, flow.index, flow.items)) leave = true;
    else if (unfollowed) {
      const where = unfollowed.at.getSourceFile().fileName === this.file ? `line ${this.lineOf(unfollowed.at)}` : this.host.position(unfollowed.at);
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" ${unfollowed.why.replace(/^it /, '')} ("${this.shortText(unfollowed.at)}", ${where}), and the compiler does not follow the data there, so what is read of ` +
          `"${this.text(input.expression)}" there is not fetched. Read the fields before the call, or have one function read them.`,
        { recipe: 'type-with-fields' });
    }
    if (said || escapes.length || key || whole || loose || (unfollowed && !leave)) return true;
    return !leave && !effects.unresolved.length && !effects.transfers.length;
  }

  /**
   * The uses a walk of a generic function leaves to the rest of the analysis (`Unresolved` of kind `shape`), which sees
   * there only the declared type, `T`: what a place typed by a type parameter reads cannot be selected from its type, so
   * each is decided here by where the data came from, the caller's. Handed to code out of sight (a package's function,
   * a function declared without a body): one that only keeps or compares it says nothing (`useState`, a type guard);
   * one that names keys of its type parameter in the same call (`get(x, 'author.name')`, `pick(x, ['text'])`) selects
   * them on the caller's data as `libraryKeys` does for the data itself (only in this module, whose nodes it reports at);
   * any other may read any field, TACTIQL1352. Any other use stays with the rest of the analysis, which follows it
   * where the data goes on (a function of the language, what the function returns, a callback's result). The effects
   * without the uses decided here, and whether anything was said.
   */
  private unfollowedByType(effects: Effects, input: Input, call: CallLike, fn: FnNode, flow: { index: number; items: boolean; called?: Called },
    targets: readonly Target[], typenames: readonly string[]): { effects: Effects; said: boolean } {
    const k = this.kind;
    const shapes = effects.unresolved.filter((each) => each.kind === 'shape');
    if (!shapes.length) return { effects, said: false };
    const callee = this.genericCalleeName(call);
    const data = this.text(input.expression);
    const where = (at: Ast.Node) => at.getSourceFile().fileName === this.file ? `line ${this.lineOf(at)}` : this.host.position(at);
    const decided = new Set<Unresolved>();
    let said = false;
    const handed = this.looseRelations(0).handed;
    for (const shape of shapes) {
      let use = shape.at;
      while (use.parent && this.isWrapper(use.parent)) use = use.parent;
      const inner = use.parent;
      if (!inner || (inner.kind !== k.CallExpression && inner.kind !== k.NewExpression)) continue;
      const index = ((inner as Ast.CallExpression).arguments ?? []).findIndex((argument) => same(argument, use));
      if (index < 0) continue;
      // (A package's function, or one the project declares without a body, `declare function send(value: unknown): void`.)
      const name = this.skipOuter((inner as Ast.CallExpression).expression);
      const declared = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
      const outOfSight = this.packageCode(inner as CallLike) || (declared?.kind === k.FunctionDeclaration && !(declared as Ast.FunctionDeclaration).body);
      if (!outOfSight) continue;
      const how = handed(inner as Ast.CallExpression);
      decided.add(shape);
      if (how === 'quiet') continue;
      // The item itself, in this module: what the call names of it, on the caller's data.
      if (inner.kind === k.CallExpression && same(this.skipOuter(use), shape.at) && use.getSourceFile().fileName === this.file) {
        const given = this.typeAt(input.expression);
        const list = this.facts.isList(this.withoutNullish(this.typeAt(use)));
        const type = flow.items && !list ? this.listItem(this.withoutNullish(given)) ?? given : given;
        const held = { index, name: undefined, expression: use, spread: false, held: { targets, type, text: this.shortText(use) } } as Input;
        const context = { node: inner as CallLike, fn: undefined, entry: undefined };
        if (this.libraryKeysOf(held, context)) {
          said = true;
          continue;
        }
      }
      const reader = how ?? `"${this.shortText((inner as Ast.CallExpression).expression)}"`;
      this.report('error', codes.libraryAny, input.expression,
        `"${data}" is ${typenames.join(' | ')} data that "${callee}" hands to ${reader} ("${this.shortText(shape.at)}", ${where(shape.at)}), code out of ` +
          'sight that may read any field of it, and the compiler cannot see which: only the fields the code names are fetched, so a field it reads ' +
          `would be missing at run time. Hand "${callee}" the fields it needs as a plain object, or read them before the call.`,
        { recipe: 'hand-the-fields' });
      said = true;
    }
    return { effects: decided.size ? { ...effects, unresolved: effects.unresolved.filter((each) => !decided.has(each)) } : effects, said };
  }

  /**
   * Whether the function a call passes at `index` reads nothing it is given: none is passed (an optional callback, `empty?:
   * (items: readonly T[]) => void`), or one written there that takes no parameter (`() => 'none'`).
   */
  private readsNone(call: CallLike, index: number, given: Ast.Node | undefined, parameter: Ast.ParameterDeclaration | undefined): boolean {
    const k = this.kind;
    if (call.kind !== k.CallExpression || (call as Ast.CallExpression).arguments.slice(0, index + 1).some((argument) => argument.kind === k.SpreadElement)) return false;
    if (!given) return !!parameter && !parameter.initializer && !parameter.dotDotDotToken;
    const inner = this.skipOuter(given);
    if (inner.kind === k.NullKeyword || (inner.kind === k.Identifier && (inner as Ast.Identifier).text === 'undefined')) return true;
    return inner.kind === k.ArrowFunction && !(inner as Ast.ArrowFunction).parameters.length;
  }

  /**
   * Data a generic function of the project lets out of the call's sight (`Unresolved` of kind `escape`), as TACTIQL1007:
   * stored outside the function, said at the store when it is in this module; put into a container or handed to a
   * function the caller passes, said at the call, naming what it passes there.
   */
  private reportEscape(escape: Unresolved, input: Input, call: CallLike, fn: FnNode): void {
    const callee = this.genericCalleeName(call);
    const data = this.text(input.expression);
    if (escape.parameter !== undefined) {
      const given = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments[escape.parameter] : undefined;
      const parameter = fn.parameters[escape.parameter];
      if (escape.handed && this.readsNone(call, escape.parameter, given, parameter)) return;
      const passed = given ? this.text(given) : parameter?.initializer ? this.shortText(parameter.initializer) : 'nothing';
      const name = parameter ? this.shortText(parameter.name) : `#${escape.parameter + 1}`;
      if (escape.handed) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${callee}" hands "${data}" to "${passed}", the function this call passes for "${name}", whose parameter is not typed with the ` +
          'type parameter, so the compiler does not follow the data into it and what it reads is not fetched. Type that parameter with the ' +
          'type parameter (`(item: T) => void`), or read the fields before the call.',
          { recipe: 'callback-of-type-parameter' });
        return;
      }
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${callee}" puts "${data}" into "${passed}", the container this call passes for "${name}", so what reads it there is not fetched. ` +
        `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    const store = escape.store ?? 'a value outside the function';
    const here = escape.at.getSourceFile().fileName === this.file;
    if (store === 'this') {
      this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
        `"${callee}" stores the data it is given ${here ? '' : `(${this.host.position(escape.at)}) `}in "this", the object it is called on or the "this" a ` +
          'callback is given, so what reads it there is not fetched for the data a call passes. ' +
          `Return it from "${callee}" and keep it where the call's result goes, or read the fields before the call.`,
        { recipe: 'keep-in-caller' });
      return;
    }
    this.report('error', codes.slotNotTraceable, here ? escape.at : input.expression,
      `"${callee}" ${here ? 'stores the data it is given' : `stores "${data}" (${this.host.position(escape.at)})`} in "${store}", which is declared ` +
      'outside the function, so what reads it there is not fetched for the data a call passes. ' +
      `Return it from "${callee}" and keep it where the call's result goes (a state or a const of the component), or read the fields before the call.`,
      { recipe: 'keep-in-caller' });
  }

  /**
   * Whether the items a generic function takes at `index` are typed by a type parameter whose constraint names fields
   * (`T extends { text: string }`), in a function that names no key of a type (`K extends keyof T`, `key: keyof T`): then
   * every field its body can read of an item without a cast is one the constraint names.
   */
  private constraintSelects(fn: FnNode, index: number, items: boolean): boolean {
    const k = this.kind;
    const keyed = (node: Ast.Node | undefined): boolean => {
      if (!node) return false;
      if (node.kind === k.TypeOperator && (node as Ast.TypeOperatorNode).operator === k.KeyOfKeyword) return true;
      let found = false;
      node.forEachChild((child) => {
        found ||= keyed(child);
      });
      return found;
    };
    if (fn.typeParameters?.some((declared) => keyed(declared.constraint)) || fn.parameters.some((parameter) => keyed(parameter.type))) return false;
    const given = fn.parameters[index] ? this.withoutNullish(this.typeAt(fn.parameters[index]!)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    if (!item || !this.withoutNullish(item).isTypeParameter()) return false;
    const base = this.checker.getBaseConstraintOfType(this.withoutNullish(item));
    return !!base && this.checker.getPropertiesOfType(base).length > 0;
  }

  /**
   * The keys a name stands for that an item callback of a list of keys takes first (`keys.map((key) => row[key])`), the
   * list a parameter of `fn` it never assigns: each key the call gives there (see `listedKeys`).
   */
  private eachKeyOf(key: Ast.Node, fn: FnNode, call: Ast.CallExpression): readonly string[] | undefined {
    const name = this.skipOuter(key);
    if (name.kind !== this.kind.Identifier) return undefined;
    // (The nearest function around it that takes that name first, by the uses of its name.)
    let callback: FnNode | undefined;
    for (let up: Ast.Node | undefined = name.parent; up && !same(up, fn); up = up.parent) {
      if (up.kind !== this.kind.ArrowFunction && up.kind !== this.kind.FunctionExpression) continue;
      const first = (up as FnNode).parameters[0];
      if (first?.name.kind !== this.kind.Identifier || (first.name as Ast.Identifier).text !== (name as Ast.Identifier).text) continue;
      callback = up as FnNode;
      break;
    }
    const declared = callback?.parameters[0];
    if (!declared || !this.usesOf(declared.name as Ast.Identifier).some((use) => same(use, name))) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(declared.name as Ast.Identifier)) this.classifyWrite(use, writes);
    if (writes.length) return undefined;
    const outer = callback!.parent;
    if (outer?.kind !== this.kind.CallExpression || (outer as Ast.CallExpression).arguments[0] !== callback) return undefined;
    const builtin = this.builtinCalled(outer as Ast.CallExpression);
    if (!builtin?.receiver || !ITEM_CALLBACKS.has(builtin.name)) return undefined;
    const index = this.unwrittenParameter(fn, builtin.receiver, true);
    return index === undefined ? undefined : this.listedKeys(call, fn, index);
  }

  /**
   * The keys a call gives a parameter that is a list of keys: each argument from there on, for a rest parameter
   * (`pick(xs, 'text', 'done')`), or the literal items of the list it passes (`pick(row, ['text', 'done'])`).
   */
  private listedKeys(call: Ast.CallExpression, fn: FnNode, index: number): readonly string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const literals = (type: Sync.Type): string[] | undefined => {
      const names: string[] = [];
      for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
        if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
        else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return names;
    };
    if (fn.parameters[index]?.dotDotDotToken) {
      const names: string[] = [];
      for (const given of call.arguments.slice(index)) {
        const each = given.kind === this.kind.SpreadElement ? undefined : this.computedNames(given);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const given = call.arguments[index];
    if (!given || given.kind === this.kind.SpreadElement) return undefined;
    const literal = this.skipOuter(given);
    if (literal.kind === this.kind.ArrayLiteralExpression) {
      const names: string[] = [];
      for (const element of (literal as Ast.ArrayLiteralExpression).elements) {
        const each = element.kind === this.kind.SpreadElement ? undefined : this.computedNames(element);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const items = this.listItemTypes(this.withoutNullish(this.typeAt(this.skipOuter(given))));
    return items.length === 1 ? literals(items[0]!) : undefined;
  }

  /** The names a step of a generic function's read can be at this call: its literals, or what the call passes for that parameter. */
  private boundKey(step: EffectKey, call: Ast.CallExpression, fn: FnNode, depth = 0): readonly string[] | undefined {
    if ('names' in step) return step.names;
    if ('returned' in step) return this.returnedKeyNames(call.arguments[step.returned]);
    if (step.each) return this.listedKeys(call, fn, step.parameter);
    // The parameter's default, written in the function, where the call gives it nothing: a literal, another parameter
    // (`key: K = first`, what the call passes there), or, optional with none, no field (no read reaches it).
    const parameter = fn.parameters[step.parameter];
    const fallback = (): readonly string[] | undefined => {
      const initializer = parameter?.initializer;
      if (!initializer) return parameter?.questionToken ? [] : undefined;
      const other = this.unwrittenParameter(fn, initializer);
      if (other !== undefined) return other !== step.parameter && depth < 4 ? this.boundKey({ parameter: other }, call, fn, depth + 1) : undefined;
      return this.computedNames(initializer);
    };
    const given = call.arguments[step.parameter];
    if (!given) return fallback();
    const names = this.computedNames(given);
    if (names) return names;
    // A value that may be `undefined` (`undefined`, `flag ? 'done' : undefined`): its names, and the default for undefined.
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(given));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const absent = TypeFlags.Undefined | TypeFlags.Void;
    if (!members.some((member) => member.flags & absent)) return undefined;
    const known: string[] = [];
    for (const member of members) {
      if (member.flags & absent) continue;
      if (member.flags & TypeFlags.StringLiteral) known.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) known.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    const otherwise = fallback();
    return otherwise ? [...known, ...otherwise] : undefined;
  }

  /**
   * What a function of this module does with data at parameter `index` of a type parameter (`items` true: a list of it), as
   * `checkBody` finds it, symbolic in the keys its other parameters are given. Kept per function: each call binds it.
   */
  genericEffects(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${items}${called ? `:${called}` : ''}`;
    const known = this.genericSummaries.get(id);
    // Too deep: said at the function past the depth, and marked so that no summary holding it is kept.
    if (depth > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    // Being walked (a function that calls itself with the data): not followed.
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    // A summary kept from a call nearer its own whose chain passes the depth from here (its height) is walked again, as a
    // walk that met none meets it: the function said past the depth is the same whichever call came first and whatever
    // summaries were kept. The summary stays.
    if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
    this.genericSummaries.set(id, null);
    // The type one item of the data has: the parameter's, or its list's items'. (A function it is given, `make: () => T`:
    // what the function returns, awaited where it returns a promise of it.)
    const parameter = fn.parameters[index];
    const given = parameter ? called ? this.calledReturn(parameter, called) : this.withoutNullish(this.typeAt(parameter)) : undefined;
    const item = given && (items ? this.listItemTypes(given)[0] : given);
    const itemId = item && this.withoutNullish(item).isTypeParameter() ? this.withoutNullish(item).id : undefined;
    const found = called && parameter ? this.calledStarts(parameter, items, called) : undefined;
    // (What awaiting the call gives is typed `Awaited<T>`: that type is an item too, or a list of them.)
    const awaitedIds = new Set(called && ['await', 'awaited'].includes(this.calledParts(called).how) && found ? found.starts.map((start) => {
      const type = this.withoutNullish(this.typeAt(start.node));
      return (items ? this.listItemTypes(type)[0] : type)?.id;
    }) : []);
    let height = 0;
    const walked = checkBody(fn, this.bodyRelations(fn, depth, (node) => {
      if (itemId === undefined) return false;
      const id = this.withoutNullish(this.typeAt(node)).id;
      return id === itemId || awaitedIds.has(id);
    },
      (each) => height = Math.max(height, each)), { index, items, ...(found ? { starts: found.starts } : {}) });
    const effects = found?.unfollowed.length ? this.handedMaker(walked, found.unfollowed, items, depth, (each) => height = Math.max(height, each)) : walked;
    if (effects.unresolved.some((each) => each.capped)) {
      if (known) this.genericSummaries.set(id, known);
      else this.genericSummaries.delete(id);
      return effects;
    }
    const kept = { ...effects, height };
    this.genericSummaries.set(id, kept);
    return kept;
  }

  /**
   * The effects of a walk from what a function a function is given returns (see `calledStarts`), with each other use of
   * that function: one handed on whole to a function of the project that takes it the same way (`outer(make)` calling
   * `inner(make)`, which calls `make()`), what that function does with the data, where it only reads it by names and keeps
   * none of it; any other, said (`unfollowed`).
   */
  private handedMaker(walked: Effects, others: readonly Unresolved[], items: boolean, depth: number, grew: (height: number) => void): Effects {
    const k = this.kind;
    const reads = [...walked.reads];
    const unresolved = [...walked.unresolved];
    for (const other of others) {
      let at: Ast.Node = other.at;
      while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
      const call = at.parent?.kind === k.CallExpression && (at.parent as Ast.CallExpression).expression !== at ? at.parent as Ast.CallExpression : undefined;
      const index = call ? call.arguments.indexOf(at as Ast.Expression) : -1;
      const fn = call && index >= 0 && !call.arguments.some((arg) => arg.kind === k.SpreadElement) ? this.onlyFunctionCalled(call) : undefined;
      const flow = fn ? this.calledFlow(fn, index) : undefined;
      const inner = fn && flow && flow.items === items && !this.calledParts(flow.called).member
        ? fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, items, depth + 1, flow.called) : this.host.genericEffectsFor(fn, index, items, depth + 1, flow.called)
        : undefined;
      if (!inner || inner.transfers.length || inner.reads.some((read) => read.path.some((step) => !('names' in step)))) {
        unresolved.push(other);
        continue;
      }
      grew((inner.height ?? 0) + 1);
      reads.push(...inner.reads);
      unresolved.push(...inner.unresolved);
    }
    return { ...walked, reads, unresolved };
  }

  /**
   * What `checkBody` asks of the analyzer, for a walk of `fn` `depth` calls deep: `isItem` says which values are one item of the
   * data, `grew` hears the height of each function the data is handed on to, `loose` is set for data typed loosely.
   */
  private bodyRelations(fn: FnNode, depth: number, isItem: (node: Ast.Node) => boolean, grew: (height: number) => void, loose?: LooseRelations): Relations {
    return {
      isItem,
      kind: this.kind,
      uses: (name) => this.usesOf(name),
      keyParameter: (owner, key) => this.unwrittenParameter(owner, key),
      keyList: (owner, list) => this.unwrittenParameter(owner, list, true),
      looseAt: (call, use) => {
        const index = call.arguments.indexOf(use as Ast.Expression);
        if (index < 0) return undefined;
        const { TypeFlags } = this.host.backend.sync;
        const loose = (node: Ast.Node) => {
          const type = this.checker.getContextualType(node as Ast.Expression);
          return type && type.flags & (TypeFlags.Any | TypeFlags.Unknown) ? this.checker.typeToString(type) : undefined;
        };
        // (`refetch(target)`, `errorsOf(target)`: the generated module's entries that take any value read no field of it.)
        const entry = this.generatedEntry(call);
        if (entry === REFETCH || entry === ERRORS_OF || entry === IS_STALE || entry === IS_REFRESHING) return 'quiet';
        const callee = this.shortText(call.expression);
        const found = this.functionsCalled(call.expression);
        // (A function of the app with a body, `readRow(value: { row: unknown })`, is looked into: see `plainCallee`.)
        if (found.fns.length && found.fns.every((each) => !!each.body)) return undefined;
        const declared = found.fns.length === 1 ? found.fns[0]!.parameters[index] : undefined;
        const literal = this.skipOuter(use);
        if (literal.kind === this.kind.ObjectLiteralExpression) {
          // The property that holds the item (`{ row: xs[0] }`), by its type.
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            const value = property.kind === this.kind.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
              : property.kind === this.kind.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
            const named = value && (property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment).name;
            const name = named?.kind === this.kind.Identifier ? (named as Ast.Identifier).text : undefined;
            if (!value || name === undefined || !isItem(value)) continue;
            // (The argument typed `unknown` gives its properties no type: the argument's is the place's.)
            const typed = loose(value) ?? loose(literal);
            if (typed) return { callee, place: `"${name}" of its argument`, typed };
          }
          return undefined;
        }
        const typed = isItem(use) ? loose(use) : undefined;
        if (!typed) return undefined;
        return { callee, place: declared?.name.kind === this.kind.Identifier ? `its parameter "${this.text(declared.name)}"` : `its argument ${index + 1}`, typed };
      },
      plainCallee: (call, at) => {
        if (at < 0 || this.skipOuter(call.expression).kind !== this.kind.Identifier) return false;
        const found = this.functionsCalled(call.expression);
        if (found.unknown || found.untyped || found.params.length || !found.fns.length) return false;
        return found.fns.every((each) => {
          const parameter = each.parameters[at];
          if (!parameter || parameter.dotDotDotToken) return false;
          const type = this.withoutNullish(this.typeAt(parameter));
          const items = this.facts.isList(type) ? this.listItemTypes(type) : [];
          return !type.isTypeParameter() && !items.some((item) => this.withoutNullish(item).isTypeParameter());
        });
      },
      typedCallback: (owner, callee, at, list) => {
        const found = this.functionsCalled(callee);
        if (found.unknown || found.fns.some((each) => !!each.body)) return false;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(callee)));
        return signatures.length > 0 && signatures.every((signature) =>
          at < signature.parameters.length && this.ownTypeParameterAt(owner, this.facts.parameterType(signature, at), list));
      },
      callbackParameter: (owner, call, at, list) => {
        const index = this.unwrittenParameter(owner, call.expression);
        if (index === undefined) return undefined;
        // (Given the list: by the type written there, `show: (items: readonly T[]) => R`, see `callbackTypedByOwn`.)
        if (list) return owner.parameters[index]!.type && this.callbackTypedByOwn(owner, owner.parameters[index]!.type!, at, true) ? index : undefined;
        const signatures = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(owner.parameters[index]!)));
        return signatures.length && signatures.every((signature) =>
          at < signature.parameters.length && this.ownTypeParameterAt(owner, this.facts.parameterType(signature, at))) ? index : undefined;
      },
      holdsNothing: (node) => {
        if (this.primitiveOnly(node)) return true;
        const { TypeFlags } = this.host.backend.sync;
        const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
        // (A generic lookup, `acc[id]` of `Record<TId, number>`: what its constraint allows.)
        const base = (type: Sync.Type) => type.flags & (TypeFlags.TypeParameter | TypeFlags.IndexedAccess) ? this.checker.getBaseConstraintOfType(type) ?? type : type;
        return this.unionMembers([base(this.typeAt(node))]).every((member) => !!(member.flags & primitive));
      },
      // (Also a key a function around this one is given, `prop(key)` returning `(x) => x[key]`: what its calls pass.)
      literalNames: (key) => this.computedNames(key) ?? this.keyFromAround(key, fn),
      builtin: (call) => this.builtinCalled(call),
      isConst: (name) => this.isConstName(name),
      builtinValue: (node, name) => {
        const symbol = node.kind === this.kind.Identifier && (node as Ast.Identifier).text === name ? this.symbolAt(node) : undefined;
        return !!symbol && this.libraryDeclarations(symbol.declarations);
      },
      callee: (call, at, list) => {
        // A name that declares the function, or a `const` of it; else every function the callee can be (a method of a
        // const object, either arm of a conditional), each followed, their effects together.
        const name = this.skipOuter(call.expression);
        const named = name.kind === this.kind.Identifier ? this.declarationOf(name) : undefined;
        const target = this.calleeFunction(call);
        const direct = !!target && (same(named, target) || (named?.kind === this.kind.VariableDeclaration && this.isConstName((named as Ast.VariableDeclaration).name) &&
            !!(named as Ast.VariableDeclaration).initializer && same(this.skipOuter((named as Ast.VariableDeclaration).initializer!), target)));
        let fns: FnNode[] = direct ? [target!] : [];
        if (!direct) {
          const found = this.functionsCalled(call.expression);
          if (found.unknown || found.untyped || found.params.length) return undefined;
          fns = found.fns.map((fn) => this.implementationOf(fn) ?? fn);
        }
        if (!fns.length) return undefined;
        const all: Effects[] = [];
        for (const fn of fns) {
          if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
          const flow = this.genericFlow(fn, at);
          // (Data typed loosely handed on to a parameter typed loosely too: that function's walk, from there.)
          const place = !flow && loose ? this.loosePlace(fn, at, list) : undefined;
          if (!place && (!flow || flow.items !== list)) return undefined;
          const effects = place ? this.looseEffectsOf(fn, at, [], list, depth + 1)
            : fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, at, list, depth + 1) : this.host.genericEffectsFor(fn, at, list, depth + 1);
          if (!effects) return undefined;
          grew((effects.height ?? 0) + 1);
          all.push(effects);
        }
        return all.length === 1 ? all[0] : {
          reads: all.flatMap((each) => each.reads), transfers: all.flatMap((each) => each.transfers),
          sources: [...new Set(all.flatMap((each) => each.sources))], unresolved: all.flatMap((each) => each.unresolved),
        };
      },
      ...(loose ? { loose } : {}),
    };
  }

  /**
   * The schema types of data a value typed loosely (see `looselyTyped`) holds where it is handed: through a cast
   * (`todo as unknown`), or what it resolves to (a const of the data annotated `unknown[]`). Empty for anything else.
   */
  protected looseData(expression: Ast.Node): readonly string[] {
    // (Asked of every value handed anywhere: what the syntax rules out first, then what the type's flags do.)
    const inner = this.skipOuter(expression);
    const named = inner.kind === this.kind.Identifier || inner.kind === this.kind.PropertyAccessExpression;
    if (inner === expression && !named) return [];
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(this.typeAt(expression));
    if (!(own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.Object))) return [];
    const item = !this.looselyTyped(own) && this.facts.isList(own) ? this.listItem(own) : undefined;
    if (!this.looselyTyped(own) && !(item && this.looselyTyped(item))) return [];
    if (inner !== expression) {
      const carried = this.carriedAt(inner);
      if (carried.length) return carried;
    }
    if (!named) return [];
    return [...new Set(this.resolve(expression).targets.map((target) => target.set.type))];
  }

  /**
   * Whether a place's type says nothing of the fields of what it holds, so a function or component of the project that
   * takes data there decides by what it does with it (see loose-flows.ts): `unknown`, `object`, `{}`, an object of any keys
   * whose values are such (`Record<string, unknown>`), also beside `null` or `undefined`. Not `any` (TACTIQL1160's), nor a
   * type parameter (a generic helper's, `followGeneric`).
   */
  protected looselyTyped(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const own = this.withoutNullish(type);
    if (own.flags & (TypeFlags.Any | TypeFlags.TypeParameter)) return false;
    if (own.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (!(own.flags & TypeFlags.Object) || depth > 3 || this.facts.isList(own) || this.facts.callSignaturesOf(own).length) return false;
    if (this.checker.getPropertiesOfType(own).length || this.facts.direct(own).length) return false;
    return this.checker.getIndexInfosOfType(own).every((info) => this.looselyTyped(info.valueType, depth + 1));
  }

  /**
   * Where schema data a value of type `given` holds sits at a place typed loosely in `own` (see `looselyTyped`): by the
   * members down to it, and whether the data there is a list. `deep` where the data sits below a list's items whose own
   * type is loose there, which the walk does not start from.
   */
  private loosePlaces(given: Sync.Type, own: Sync.Type, path: readonly string[], depth: number): { path: string[]; items: boolean }[] | 'deep' {
    const row = this.withoutNullish(given);
    const mine = this.withoutNullish(own);
    if (depth > 4) return [];
    const list = this.facts.isList(row) && !this.checker.isTupleType(row);
    const item = list ? this.listItem(row) : undefined;
    const direct = this.facts.direct(row).length > 0 || (!!item && this.facts.direct(this.withoutNullish(item)).length > 0);
    if (this.looselyTyped(mine)) return direct ? [{ path: [...path], items: list }] : this.heldTypenames(row).length ? 'deep' : [];
    if (direct && !list) return [];
    if (list) {
      const ownItem = this.listItem(mine);
      if (!item || !ownItem) return [];
      if (this.facts.direct(this.withoutNullish(item)).length) return this.looselyTyped(ownItem) ? [{ path: [...path], items: true }] : [];
      const below = this.loosePlaces(item, ownItem, [], depth + 1);
      return below === 'deep' || below.length ? 'deep' : [];
    }
    if (!this.holdsInMembers(row)) return [];
    const found: { path: string[]; items: boolean }[] = [];
    for (const property of this.checker.getPropertiesOfType(row)) {
      const at = this.facts.propertyType(row, property.name);
      const typed = this.facts.propertyType(mine, property.name);
      if (!at || !typed || !this.heldTypenames(at).length) continue;
      const below = this.loosePlaces(at, typed, [...path, property.name], depth + 1);
      if (below === 'deep') return below;
      found.push(...below);
    }
    return found;
  }

  /** For `bodyRelations`' callee: whether `fn` takes data handed at parameter `index` (a list of it: `list`) typed loosely. */
  private loosePlace(fn: FnNode, index: number, list: boolean): boolean {
    if (this.narrows(fn)) return false;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== this.kind.Identifier) return false;
    const own = this.withoutNullish(this.typeAt(parameter));
    if (this.looselyTyped(own)) return true;
    const item = list ? this.listItem(own) : undefined;
    return !!item && this.looselyTyped(item);
  }

  /**
   * Whether a function is a type guard or an assertion (`isUser(x: unknown): x is User`): what it says of the value
   * narrows it where it is called, which is followed there (an inline fragment, TACTIQL1160 for one that narrows to any).
   */
  protected narrows(fn: FnNode): boolean {
    return (fn as { type?: Ast.Node }).type?.kind === this.kind.TypePredicate;
  }

  /** `looseEffects`, asked of the module `fn` is in. */
  protected looseEffectsOf(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return fn.getSourceFile().fileName === this.file ? this.looseEffects(fn, index, path, items, depth) : this.host.looseEffectsFor(fn, index, path, items, depth);
  }

  /**
   * What a function of this module does with schema data at parameter `index`, down `path`, typed loosely there (`items`:
   * a list of the data), as `checkBody` finds it with `LooseRelations` (see loose-flows.ts). Kept per function and place.
   */
  looseEffects(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    const id = `${keyOf(fn)}:${index}:${path.join('.')}:${items}`;
    const known = this.looseSummaries.get(id);
    // As in `genericEffects`: past the depth said where a walk that met no kept summary says it.
    if (depth > CALL_DEPTH) {
      return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it hands the data on through more functions than the compiler follows', kind: 'unfollowed', capped: true }] };
    }
    if (known === null) return { reads: [], transfers: [], sources: [], unresolved: [{ at: fn, why: 'it calls itself with the data', kind: 'unfollowed' }], recursive: fn };
    if (known && depth + (known.height ?? 0) <= CALL_DEPTH) return known;
    if (!fn.body) return undefined;
    this.looseSummaries.set(id, null);
    const role = items ? 'list' : 'item';
    const parameter = fn.parameters[index];
    const found = path.length || parameter?.name.kind !== this.kind.Identifier
      ? holderStarts(fn as GenericFn, index, path, role, { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) })
      : undefined;
    let height = 0;
    const effects = checkBody(fn as GenericFn, this.bodyRelations(fn, depth,
      (node) => this.looselyTyped(this.typeAt(node)), (each) => height = Math.max(height, each), this.looseRelations(depth)),
      { index, items, ...(found ? { starts: found.starts } : {}) });
    const all = found?.unfollowed
      ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object that holds the data where the compiler does not follow it', kind: 'unfollowed' as const }] }
      : effects;
    if (all.unresolved.some((each) => each.capped)) {
      if (known) this.looseSummaries.set(id, known);
      else this.looseSummaries.delete(id);
      return all;
    }
    const kept = { ...all, height };
    this.looseSummaries.set(id, kept);
    return kept;
  }

  /** A caller passing a getter can hide its query result behind unknown.
   * A test of its identity needs no fields, but reading through a cast does. */
  protected checkLooseGetter(call: Ast.CallExpression, type: Sync.Type): void {
    const { TypeFlags } = this.host.backend.sync;
    if (call.arguments.length) this.checkBuiltinGetters(call, type);
    if (type.flags & TypeFlags.Object && this.isExternalCall(call)) return;
    // A field with arguments (todo.comments(...)) is a call of a member
    // of a parameter too. Its result has its own schema type and readers.
    if (this.facts.carried(type).length && this.facts.direct(this.withoutNullish(this.listItem(type) ?? type)).length) return;
    this.checkGetter(call, type, this.invokedBy(call)?.fn ?? call.expression, false);
  }

  /** A built-in can call the getter and return its result in a list or a promise, or as the accumulator. */
  private checkBuiltinGetters(call: Ast.CallExpression, type: Sync.Type): void {
    const name = this.calleeMember(call.expression)?.name;
    if (name !== 'map' && name !== 'flatMap' && name !== 'reduce' && name !== 'reduceRight' &&
        name !== 'from' && name !== 'fromAsync' && name !== 'then' && name !== 'catch') return;
    const array = name === 'from' || name === 'fromAsync';
    const callbacks = this.argumentsAt(call, array ? 1 : 0);
    if (name === 'then') callbacks.push(...this.argumentsAt(call, 1));
    for (const arg of callbacks) {
      // A function written here has its own calls, checked in their own right.
      if (this.isFunctionLiteral(this.skipOuter(arg))) continue;
      if (this.builtinCalled(call)?.name !== (array ? `Array.${name}` : name)) return;
      this.checkGetter(call, type, arg, true);
    }
  }

  private checkGetter(call: Ast.CallExpression, type: Sync.Type, callee: Ast.Node, implicit: boolean): void {
    const value = this.boundOf(callee)?.fn ?? callee;
    this.getterDefaults(call, type, value);
    const direct = this.paramPathOf(value) ?? this.restGetter(value);
    if (direct) return this.checkGetterResult(call, type, direct);
    // A direct call has consumer fragments. A built-in calling the same
    // function has no call site of its own to link to those fragments.
    if (implicit) for (const owner of this.functionsCalled(value).fns) this.checkGetterResult(call, type, { owner });
    const target = this.calleeTarget(value);
    for (const param of this.getterAliases(value, target)) this.checkGetterResult(call, type, param);
    for (const param of this.storedGetters(target)) this.checkGetterResult(call, type, param);
  }

  /** A default can supply the getter at the binding itself or on any object above it. */
  private getterDefaults(call: Ast.CallExpression, type: Sync.Type, value: Ast.Node): void {
    const k = this.kind;
    const path: string[] = [];
    let node = this.skipOuter(value);
    const seen = new Set<Ast.Node>();
    while (!seen.has(node)) {
      seen.add(node);
      const member = this.calleeMember(node);
      if (member?.name !== undefined) {
        path.unshift(member.name);
        node = member.receiver;
        continue;
      }
      if (node.kind !== k.Identifier) return;
      const written = this.writtenValue(node);
      if (written === node) break;
      node = this.skipOuter(written);
    }
    const add = (arg: Ast.Node | undefined) => {
      if (!arg) return;
      const found = this.functionsAlong(arg, path);
      for (const owner of found.fns) this.checkGetterResult(call, type, { owner });
      for (const param of found.params) this.checkGetterResult(call, type, param);
    };
    let at = this.declarationOf(node);
    if (!at || at.getSourceFile().fileName !== this.file) return;
    while (at?.kind === k.BindingElement) {
      const element = at as Ast.BindingElement;
      add(element.initializer);
      const key = element.parent.kind === k.ObjectBindingPattern
        ? this.nameOfProperty(element.propertyName ?? element.name)
        : String((element.parent as Ast.ArrayBindingPattern).elements.findIndex((e) => same(e, element)));
      if (key === undefined) return;
      path.unshift(key);
      at = element.parent.parent;
    }
    if (path.length && at?.kind === k.Parameter) add((at as Ast.ParameterDeclaration).initializer);
  }

  /** A callback stored on an instance or the object a factory returns. */
  private storedGetters(target: CalleeTarget | undefined): GetterParameter[] {
    const k = this.kind;
    const symbol = target?.symbol;
    const handle = symbol?.valueDeclaration ?? symbol?.declarations[0];
    if (!target || !handle || isExternalPath(handle.path)) return [];
    const property = handle.resolve();
    let receiver = target.receiver;
    const seen = new Set<number>();
    while (receiver?.kind === k.Identifier && !seen.has(receiver.pos)) {
      seen.add(receiver.pos);
      receiver = this.skipOuter(this.writtenValue(receiver));
    }
    const site = receiver && this.isCallLike(receiver) && receiver.getSourceFile().fileName === this.file ? receiver.pos : undefined;
    const held = property?.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name :
      property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
    const declared = site !== undefined && held ? this.declarationOf(this.skipOuter(held)) : property;
    if (!declared?.parent) return [];
    if (declared.kind === k.Parameter && (declared.parent.kind === k.Constructor || site !== undefined)) {
      const fn = this.implementationOf(declared.parent);
      const index = fn?.parameters.findIndex((p) => p.pos === declared.pos);
      return fn && index !== undefined && index >= 0 ? [{ fn, index, path: [], site }] : [];
    }
    if (!target.receiver || declared.kind !== k.PropertyDeclaration) return [];
    const fn = this.implementationOf(declared.parent);
    if (!fn?.body) return [];
    const params: GetterParameter[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const assignment = node as Ast.BinaryExpression;
        const key = this.calleeMember(assignment.left);
        if (assignment.operatorToken.kind === k.EqualsToken && key?.receiver.kind === k.ThisKeyword && key.name === target.text) {
          const param = this.ownParamPath(assignment.right, fn);
          if (param) params.push({ fn, ...param, site });
        }
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(fn.body);
    return params;
  }

  /** A promise handed to .then() need not be read. An empty handler
   * or a comparison with null asks for no field of the resolved value. */
  private getterIgnored(use: Unresolved): boolean {
    const next = use.at.parent;
    if (use.kind !== 'shape' || next?.kind !== this.kind.CallExpression) return false;
    const then = next as Ast.CallExpression;
    if (then.expression !== use.at || this.calleeMember(use.at)?.name !== 'then' || this.builtinCalled(then)?.name !== 'then') return false;
    const handler = then.arguments[0];
    if (!handler) return false;
    const { fns, params, unknown } = this.functionsCalled(handler);
    return !unknown && !params.length && !!fns.length && fns.every((fn) => {
      if (!fn.parameters.length) return fn.kind === this.kind.ArrowFunction;
      const read = this.looseEffectsOf(fn, 0, [], false, 0);
      return !!read && !read.reads.length && !read.transfers.length && !read.unresolved.length;
    });
  }

  private checkGetterResult(call: Ast.CallExpression, type: Sync.Type, source: GetterParameter | { owner: FnNode }): void {
    const param = 'fn' in source ? source : undefined;
    const fn = 'fn' in source ? source.fn : source.owner;
    const { body } = fn;
    if (!body) return;
    const { TypeFlags } = this.host.backend.sync;
    const around = this.functionOf(call);
    const reader = around && this.isFnNode(around) ? around : fn;
    // A built-in wraps the callback result (for example any[]). The
    // argument check already reports an explicit () => any at the handoff.
    const annotation = param && !param.path.length && fn.parameters[param.index]?.type;
    if (annotation && annotation.kind === this.kind.FunctionType && (annotation as Ast.FunctionTypeNode).type?.kind === this.kind.AnyKeyword) return;
    if (param && type.flags & TypeFlags.Any) {
      // An explicitly untyped parameter or return is checked at the argument.
      const parameter = param.fn.parameters[param.index];
      if (!parameter || parameter.dotDotDotToken) return;
      let declared = this.typeAt(parameter);
      for (const key of param.path) declared = this.facts.propertyType(this.withoutNullish(declared), key) ?? declared;
      if (declared.flags & TypeFlags.Any ||
          this.facts.callSignaturesOf(declared).some((s) => this.checker.getReturnTypeOfSignature(s).flags & TypeFlags.Any)) return;
    }
    const effects = this.looseUseOf(reader, call);
    const used = (e: Effects) => e.reads.length || e.transfers.length || e.unresolved.length;
    if (!used(effects)) return;
    if (!effects.reads.length && !effects.transfers.length && effects.unresolved.every((use) => this.getterIgnored(use))) return;
    // An await is a new starting point. The caller can test the result
    // without reading it, or take it apart long after it made the promise.
    const awaited = !effects.reads.length && !effects.transfers.length &&
      effects.unresolved.every((use) => use.kind === 'shape' && use.at.parent?.kind === this.kind.AwaitExpression)
      ? effects.unresolved.map((use) => use.at.parent!) : undefined;
    if (awaited) {
      const item = this.listItem(this.checker.getAwaitedType(type) ?? type);
      if (item && !this.looselyTyped(item) && !this.holdsUnknown(item) &&
          awaited.every((node) => !this.looseUseOf(reader, node, [], true).reads.length)) return;
    }
    const loses = (owner: FnNode) => {
      if (owner.getSourceFile().fileName === this.file && this.diagnostics.some((d) =>
        d.code === codes.typedAny && d.start <= owner.getStart(this.sourceFile) && d.end >= owner.end)) return false;
      let read = false;
      this.visitQueryReturns(this.host.summaryFor(owner), [], (path) => {
        if (read) return;
        // A generic helper ties its result to the concrete type each caller
        // supplies. Only a getter that hides the result itself loses that link.
        const result = type.flags & TypeFlags.TypeParameter
          ? this.checker.getReturnTypeOfSignature(this.facts.declaredSignature(owner)) : type;
        const place = this.hiddenGetterPath(result, path, !!(type.flags & TypeFlags.Any));
        if (!place) return;
        read = !awaited && !place.path.length && !place.list ||
          (awaited ?? [call]).some((node) => used(this.looseUseOf(reader, node, place.path, place.list)));
      });
      return read;
    };
    // A read on the instance itself belongs to that call, even when another caller hands
    // the same constructor a getter whose result still holds query data.
    const file = fn.getSourceFile().fileName;
    const made = param?.site === undefined ? undefined : this.getterReaders.find((r) =>
      r.site === param.site && r.file === file && r.start === body.pos);
    const getters = 'owner' in source ? [source.owner] :
      made ? this.getterSources(made, source) : this.host.bindersOf(fn, source.index, source.path, true).fns;
    const lost = getters.find(loses);
    const start = call.getStart(this.sourceFile);
    if (this.diagnostics.some((d) => d.severity === 'error' && (
      d.start <= start && d.end >= call.end ||
      d.code === codes.typedAny && d.start >= start && d.end <= call.expression.end
    ))) return;
    const message = (owner: FnNode) =>
      `"${this.text(call.expression)}" returns query data from the function at ${this.host.position(owner)}. Its type hides the fields read here. ` +
      'Read the fields in the callback and return those, or pass the data itself as a typed parameter.';
    if (lost) this.report('error', codes.callbackReturn, call, message(lost), { recipe: 'return-from-parameters' });
    else if (param && !made && file === this.file) this.getterUses.push({
      body: body.pos, index: param.index, path: param.path,
      check: (owner) => loses(owner)
        ? this.diagnostic('error', codes.callbackReturn, start, call.end, message(owner), { recipe: 'return-from-parameters' })
        : undefined,
    });
  }

  // A signature's references need not include calls through an alias, .bind or .apply.
  // Keep the unresolved reads to check against the arguments the caller actually passed.
  private readonly getterUses: { body: number; index: number; path: readonly string[]; check: (owner: FnNode) => Diagnostic | undefined }[] = [];

  getterProblems(reader: GetterReader, caller: PackageForms): Diagnostic[] {
    const problems: Diagnostic[] = [];
    for (const use of this.getterUses) {
      if (reader.start !== use.body) continue;
      for (const owner of caller.getterSources(reader, use)) {
        const problem = use.check(owner);
        if (problem) {
          problems.push(problem);
          break;
        }
      }
    }
    return problems;
  }

  /** A call of args[1] on a rest tuple receives the next positional argument. */
  private restGetter(value: Ast.Node): ParamPath | undefined {
    const node = this.skipOuter(value);
    if (node.kind !== this.kind.ElementAccessExpression) return;
    const access = node as Ast.ElementAccessExpression;
    const base = this.skipOuter(access.expression);
    if (base.kind !== this.kind.Identifier) return;
    const parameter = this.declarationOf(base);
    if (parameter?.kind !== this.kind.Parameter || !(parameter as Ast.ParameterDeclaration).dotDotDotToken) return;
    const fn = parameter.parent;
    if (!this.isFnNode(fn) || fn.getSourceFile().fileName !== this.file) return;
    const index = this.literalKey(access.argumentExpression);
    if (index && /^(0|[1-9]\d*)$/.test(index)) return { fn, index: fn.parameters.length - 1 + Number(index), path: [] };
    return undefined;
  }

  /** A query summary names members but does not include list indices. The
   * type at the call says where an index can appear and what it exposes. */
  private hiddenGetterPath(result: Sync.Type, path: readonly string[], cast: boolean): { path: string[]; list: boolean } | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    let type = this.withoutNullish(this.checker.getAwaitedType(result) ?? result);
    const keys: string[] = [];
    const throughList = () => {
      if (!this.facts.isList(type)) return false;
      type = this.withoutNullish(this.checker.getIndexTypeOfType(type, IndexKind.Number) ?? type);
      return true;
    };
    for (const name of path) {
      if (throughList()) keys.push(ELEMENT);
      keys.push(name);
      if (this.looselyTyped(type) || type.flags & TypeFlags.Any) continue;
      const member = this.facts.propertyType(type, name);
      if (!member) return undefined;
      type = this.withoutNullish(member);
    }
    const list = throughList();
    if (cast || this.looselyTyped(type) ||
        type.flags & TypeFlags.Object && !this.facts.direct(type).length && !this.typeHolds(type)) return { path: keys, list };
    return undefined;
  }

  private looseUseOf(fn: FnNode, node: Ast.Node, path: readonly string[] = [], items = false): Effects {
    const found = holderStarts(fn as GenericFn, node, path, items ? 'list' : 'item',
      { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) });
    const effects = checkBody(fn as GenericFn, this.bodyRelations(fn, 0,
      (item) => this.looselyTyped(this.typeAt(item)), () => {}, this.looseRelations(0)),
      { index: -1, items, starts: found.starts });
    return found.unfollowed
      ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object holding the data', kind: 'unfollowed' }] }
      : effects;
  }

  /** Follow a loosely typed value from the expression that supplies it,
   * just as a loosely typed parameter is followed from its uses. */
  protected checkLooseUse(node: Ast.Node, given: Ast.Node, type: Sync.Type, own = false): void {
    const targets = this.resolve(given).targets;
    if (!targets.length && !own) return;
    const typeText = this.checker.typeToString(type);
    const lead = `"${this.shortText(node)}" holds query data typed ${typeText}`;
    const lost = () => this.report('error', codes.slotNotTraceable, node,
      `${lead}. The compiler cannot follow its fields where the value goes. Use the generated type, or read the fields before returning the value.`,
      { recipe: 'type-with-fields' });
    let fn = node.parent;
    while (fn && !this.isFnNode(fn)) fn = fn.parent;
    if (!fn || !targets.length) {
      lost();
      return;
    }
    const effects = this.looseUseOf(fn, node);
    const typenames = [...new Set(targets.map((target) => target.set.type))];
    const followed = this.sayLoose(effects, { expression: node, typenames, targets, lead,
      name: this.functionName(fn) ?? 'this function', typeText, list: false, fn });
    // A named function that returns this data directly has its own consumers.
    const returns = effects.transfers.some((value) => !this.carriedAt(value).length);
    const linked = returns && this.functionName(fn) && this.summaryOf(fn).some((item) => item.kind === 'query' || item.kind === 'slot');
    if ((!followed && effects.reads.length) || (returns && !linked) ||
      effects.unresolved.some((use) => use.kind === 'escape')) lost();
  }

  /** What the walk of data typed loosely asks about the code it is handed to (see `LooseRelations`). */
  protected looseRelations(depth: number): LooseRelations {
    const k = this.kind;
    return {
      handed: (call) => {
        const signature = this.signatureOf(call);
        const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
        const node = declaration?.resolve();
        // A type guard or assertion (`isIssue(value: unknown): value is Issue`) tells what the value is.
        if ((node as { type?: Ast.Node } | undefined)?.type?.kind === k.TypePredicate) return 'quiet';
        const callee = this.skipOuter(call.expression);
        const owner = callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
        const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
          : callee.kind === k.Identifier ? (callee as Ast.Identifier).text : undefined;
        const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        const qualified = ownerName ? `${ownerName}.${member}` : member;
        const library = !!declaration && /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path);
        if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || ownerName === 'console')) return 'quiet';
        // React's and Preact's hooks keep their dependencies to compare them.
        if (call.kind === k.CallExpression && (this.libraryHook(call as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return 'quiet';
        return this.packageCode(call) ? `"${this.shortText(callee)}"` : undefined;
      },
      element: (opening, name, role) => {
        const tag = opening.tagName;
        // An element of the page (`<p title={x}>`): what it is given is turned into a string, no field read.
        if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return 'quiet';
        const component = this.tagComponent(opening);
        if (component.packaged) return { outside: `<${this.shortText(tag)}>` };
        const fn = component.fn;
        if (!fn?.body || name === undefined || role === 'box' || isExternalPath(fn.getSourceFile().fileName)) return undefined;
        const props = fn.parameters[0];
        if (!props) return 'quiet';
        const own = this.facts.propertyType(this.withoutNullish(this.typeAt(props)), name);
        if (!own) return 'quiet';
        const list = role === 'list';
        const item = list ? this.listItem(this.withoutNullish(own)) : undefined;
        if (this.looselyTyped(own) || (item && this.looselyTyped(item))) {
          const effects = this.looseEffectsOf(fn, 0, [name], list && !this.looselyTyped(own), depth + 1);
          return effects ? { effects } : undefined;
        }
        // Typed any there (read untyped), or by a type parameter: not followed. Typed otherwise, it takes the data only
        // through a cast, said where the cast is.
        const { TypeFlags } = this.host.backend.sync;
        return this.withoutNullish(own).flags & (TypeFlags.Any | TypeFlags.TypeParameter) ? undefined : 'quiet';
      },
    };
  }

  /**
   * Schema data handed to a function or component of the project at a place typed loosely (see loose-flows.ts): what its
   * body reads of the data there is selected, and where the body hands it on decides what is said at the hand-off, as for
   * the same data handed there in typed code: whole to the language's readers of every field, TACTIQL1351; to a package's
   * function or element, which may read any field, TACTIQL1352; a use the walk does not follow, TACTIQL1007. True when it
   * selected or said something; false leaves the data to what follows (TACTIQL1096 where nothing reads it).
   */
  protected followLoose(input: Input, context: SinkContext): boolean {
    const fn = context.fn;
    if (!fn?.body || isExternalPath(fn.getSourceFile().fileName) || input.spread || input.nested?.length || this.narrows(fn)) return false;
    const call = this.isCallLike(context.node);
    const index = call ? input.index : 0;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken) return false;
    let own: Sync.Type | undefined = this.typeAt(parameter);
    const prefix = input.name !== undefined ? [input.name] : [];
    if (input.name !== undefined) own = this.facts.propertyType(this.withoutNullish(own), input.name);
    if (!own) return false;
    // (Data typed loosely where it is handed, `todo as unknown`: the place takes it whole.)
    const typed = this.carriedAt(input.expression);
    const typenames = typed.length ? typed : this.looseData(input.expression);
    if (!typenames.length) return false;
    const whole = this.withoutNullish(own);
    let places = typed.length ? this.loosePlaces(this.typeAt(input.expression), own, prefix, 0)
      : this.looselyTyped(whole) || (this.facts.isList(whole) && !!this.listItem(whole) && this.looselyTyped(this.listItem(whole)!))
        ? [{ path: prefix, items: this.facts.isList(this.withoutNullish(this.typeAt(input.expression))) && !this.looselyTyped(whole) }] : [];
    // Typed by plain values, and let out of that type in the body (`(t as any).text`): walked as well, what it reads selected
    // and what it cannot follow said; the type's own fields are still selected after (see `plainLetOut`).
    const structural = places !== 'deep' && !places.length && typed.length > 0 && this.plainLetOut(fn, parameter, input.name, whole);
    if (structural) places = [{ path: prefix, items: false }];
    if (places !== 'deep' && !places.length) return false;
    const data = this.shortText(input.expression);
    const callee = call ? `"${this.shortText((context.node as Ast.CallExpression).expression)}"` : `<${this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName)}>`;
    const tag = call ? undefined : this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName);
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${tag} ${input.name}>`)
      : parameter.name.kind === this.kind.Identifier ? `its parameter "${this.shortText(parameter.name)}"` : `its argument ${index + 1}`;
    const typeText = this.checker.typeToString(own);
    const where = (at: Ast.Node) => at.getSourceFile().fileName === this.file ? `line ${this.lineOf(at)}` : this.host.position(at);
    const handed = this.withoutNullish(this.typeAt(input.expression));
    const list = this.facts.isList(handed) && !this.checker.isTupleType(handed);
    const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
    if (places === 'deep') {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${data}" holds ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}, below a list's items where the compiler does ` +
          `not follow what ${callee} does with it, so what is read of it there is not fetched. Type that place with the data's type (${typenames.join(' | ')}), ` +
          'or hand it the fields it needs as plain objects.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    let said = false;
    for (const { path, items } of places) {
      const effects = this.looseEffectsOf(fn, index, path, items, 0);
      if (!effects) continue;
      // (The data itself at the place, or held below it, `[todo, 1]` at `readonly [unknown, number]`: no fix written for that.)
      const itself = path.length === prefix.length;
      const shown = this.fieldsToHand(typenames);
      const inner = this.skipOuter(input.expression);
      const base = this.shortText(inner);
      const fix = !itself ? undefined : list ? `${this.isPlainOperand(inner) ? base : `(${base})`}.map((${item}) => ({ ${shown.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${shown.map((field) => `${field}: ${this.isPlainOperand(inner) ? base : `(${base})`}.${field}`).join(', ')} }`;
      said = this.sayLoose(effects, { expression: input.expression, typenames, targets,
        lead: `"${data}" ${itself ? 'is' : 'holds'} ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}`,
        name: callee, typeText, list: list && itself, fn, ...(fix ? { fix } : {}), ...(call && context.node.kind === this.kind.CallExpression ? { call: context.node as Ast.CallExpression, input } : {}) }) || said;
    }
    return said && !structural;
  }

  /**
   * A function written as an argument of a call of code out of sight (`todos.map((row: unknown) => track(row))`), or of a
   * generic helper of the project that calls it with the data handed alongside, whose parameter the code types loosely: what the call hands it is followed into its body (`followHanded`, `followLoose`).
   */
  protected looseLiterals(node: Ast.CallExpression | Ast.NewExpression, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const literals = (node.arguments ?? []).flatMap((argument, index) => {
      const literal = this.skipOuter(argument);
      return this.isFunctionLiteral(literal) && (literal as FnNode).parameters.some((parameter) => !!parameter.type) ? [{ literal: literal as FnNode, index, argument }] : [];
    });
    if (!literals.length) return;
    // (Or of a generic helper of the project that calls it with the data handed alongside, see `helperCalls`.)
    const external = this.isExternalCallLike(node);
    const others = inputs.filter((other) => !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression))).map((other) => other.expression);
    for (const { literal, index, argument } of literals) {
      if (!external && !this.helperCalls(node, { index, name: undefined })) continue;
      const loose = (at: number) => !!literal.parameters[at]?.type && this.looselyTyped(this.typeAt(literal.parameters[at]!));
      if (!literal.parameters.some((_, at) => loose(at))) continue;
      const input: Input = { index, name: undefined, expression: argument, spread: false };
      this.followHanded(node, input, literal, undefined, this.rowTargets(this.union([receiver, ...others])), argument, loose);
    }
  }

  /**
   * What `followLoose` and `followHanded` say of the effects of a walk of data typed loosely (see loose-flows.ts), at the
   * data handed: its reads selected, its uses out of sight said as the same data handed there in typed code would be.
   * `call` and `input`: the call of the project function that takes it, whose arguments bind its keys and escapes. True
   * when it selected or said something.
   */
  protected sayLoose(effects: Effects, at: { expression: Ast.Node; typenames: readonly string[]; targets: readonly Target[]; lead: string; name: string;
    typeText: string; list: boolean; fn: FnNode; fix?: string; call?: Ast.CallExpression; input?: Input }): boolean {
    const { expression, typenames, targets, lead, name, typeText, list, fn, call, input } = at;
    const where = (node: Ast.Node) => node.getSourceFile().fileName === this.file ? `line ${this.lineOf(node)}` : this.host.position(node);
    const typed = `${typenames.join(' | ')}${list ? '[]' : ''}`;
    const instead = at.fix ? `hand it the fields it needs as a plain object: ${at.fix}${this.unseenAside(at.fix)}` : 'hand it plain objects of the fields it needs';
    let said = false;
    let selected = false;
    // What the body reads of the data (narrowed by `in`, cast): selected, as a read of a parameter typed so would be.
    for (const read of effects.reads) {
      const names: string[] = [];
      for (const step of read.path) {
        if ('names' in step && step.names.length === 1) names.push(step.names[0]!);
        else if ('parameter' in step && call) {
          const bound = this.boundKey(step, call, fn);
          if (bound?.length !== 1) break;
          names.push(bound[0]!);
        } else break;
      }
      if (names.length !== read.path.length) {
        this.report('error', codes.computedKey, expression,
          `Cannot tell which field is read: ${lead}, and ${name} reads it by a key the compiler cannot tell ("${this.shortText(read.at)}", ${where(read.at)}). ` +
            `Read it by a literal field name, or ${instead}.`,
          { recipe: 'type-key' });
        said = true;
        continue;
      }
      // (Paths below the data, through a list's index: the item's fields.)
      const fields = names.filter((each, at) => !(list && at === 0 && /^\d+$/.test(each)));
      let types: readonly string[] = typenames;
      let ok = fields.length > 0;
      for (const [at, field] of fields.entries()) {
        const found = types.map((type) => this.schema.field(type, field));
        if (found.some((each) => !each || each.args.length > 0)) {
          ok = false;
          break;
        }
        const composite = this.schema.compositeFieldType(found[0]!);
        if (!composite) break;
        if (at === fields.length - 1) {
          this.report('error', codes.slotNotTraceable, expression,
            `${lead}, and ${name} reads "${fields.join('.')}" of it ("${this.shortText(read.at)}", ${where(read.at)}), an object whose own reads the compiler ` +
              `does not follow there, so they are not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
            { recipe: 'type-with-fields' });
          said = true;
          ok = false;
          break;
        }
        types = this.schema.possibleTypes(composite);
      }
      if (!ok) continue;
      // (Of a prop, at its attribute: `<Row todo={q.todo({ id })!} />` starts the read of the query where the value starts.)
      const holder = this.skipOuterUp(expression.parent);
      const attribute = holder.kind === this.kind.JsxExpression && holder.parent?.kind === this.kind.JsxAttribute ? holder.parent : undefined;
      this.selectPath(targets, typenames, fields, expression, name, call ?? attribute ?? expression);
      selected = true;
    }
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      this.report('error', codes.wholeRead, expression,
        `${lead}, and ${name} hands it whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where(whole.at)}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in ${name}, or ${instead}.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
      said = true;
    }
    // (Also a function of the project with no body to look into, given it at a place typed to take anything: `loose`.)
    const outside = effects.unresolved.find((each) => each.kind === 'outside' || each.kind === 'loose');
    if (outside) {
      const reader = outside.kind === 'loose' ? `"${outside.reader}" as ${outside.place}, typed ${outside.typed}` : outside.reader;
      this.report('error', codes.libraryAny, expression,
        `${lead}, and ${name} hands it to ${reader} ("${this.shortText(outside.at)}", ${where(outside.at)}), which lets it read any field, and the ` +
          'compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
          `Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      said = true;
    }
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      this.report('error', codes.computedKey, expression,
        `Cannot tell which field is read: ${lead}, and ${name} ${key.why.replace(/^it /, '')} ("${this.shortText(key.at)}", ${where(key.at)}). ` +
          `Read it by a literal field name, or ${instead}.`,
        { recipe: 'type-key' });
      said = true;
    }
    if (call && input) {
      for (const escape of effects.unresolved.filter((each) => each.kind === 'escape')) {
        this.reportEscape(escape, input, call, fn);
        said = true;
      }
    }
    // A use the walk does not follow (a function it does not see into, a store): what is read there is not known.
    const other = whole || outside || key ? undefined
      : effects.unresolved.find((each) => each.kind === 'unfollowed' || each.kind === 'shape' || each.kind === 'beside' || (each.kind === 'escape' && !call));
    if (other) {
      this.report('error', codes.slotNotTraceable, expression,
        `${lead}, and ${name} ${other.why.replace(/^it /, '')} ("${this.shortText(other.at)}", ${where(other.at)}), where the compiler does not follow it, ` +
          `so what is read of it there is not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: 'type-with-fields' });
      said = true;
    }
    return said || selected;
  }

  /** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`). */
  protected calledParameter(node: Ast.Node, fn: FnNode): boolean {
    const call = this.skipOuter(node);
    return call.kind === this.kind.CallExpression && !(call as Ast.CallExpression).arguments.length &&
      this.unwrittenParameter(fn, (call as Ast.CallExpression).expression) !== undefined;
  }

  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given. */
  protected unwrittenParameter(owner: FnNode, node: Ast.Node, rest = false): number | undefined {
    const name = this.skipOuter(node);
    if (name.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(name);
    const index = owner.parameters.findIndex((parameter) => same(parameter, declaration));
    const parameter = owner.parameters[index];
    if (!parameter || (!rest && parameter.dotDotDotToken) || parameter.name.kind !== this.kind.Identifier) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) this.classifyWrite(use, writes);
    return writes.length ? undefined : index;
  }

  /**
   * The names a key can be that a function the call passes returns (`readVia(todo, 'done', () => 'text')` for `item[other()]`):
   * what each of its returns can be by type. Undefined when the argument is no function written there or a return is no key.
   */
  private returnedKeyNames(arg: Ast.Node | undefined): string[] | undefined {
    const fn = arg && this.skipOuter(arg);
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    const returns = this.returnsOf(fn);
    const names: string[] = [];
    for (const returned of returns) {
      const each = this.computedNames(returned);
      if (!each) return undefined;
      names.push(...each);
    }
    return names.length ? [...new Set(names)] : undefined;
  }

  /**
   * What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)`
   * returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a
   * list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of
   * what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a
   * value it returns is not one of those.
   */
  protected heldResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    if (!fn.body || call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    const transfers: Ast.Node[] = [];
    const targets: Target[] = [];
    for (const [index, arg] of call.arguments.entries()) {
      const flow = this.genericFlow(fn, index);
      if (!flow || !this.carriedAt(arg).length) continue;
      const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, flow.items, 0) : this.host.genericEffectsFor(fn, index, flow.items, 0);
      if (!effects || effects.unresolved.length) return undefined;
      if (!effects.transfers.length) continue;
      transfers.push(...effects.transfers);
      for (const target of this.resolve(arg).targets) if (!targets.includes(target)) targets.push(target);
      // Other parameters it puts beside the data: what this call passes there is in the result too.
      for (const source of effects.sources) {
        const other = call.arguments[source];
        if (!other) continue;
        const value = this.resolve(other);
        if (!value.targets.length && (this.carriedAt(other).length || this.typeHolds(this.typeAt(other)))) return undefined;
        for (const target of value.targets) if (!targets.includes(target)) targets.push(target);
      }
    }
    if (!targets.length) return undefined;
    const returns = this.returnsOf(fn);
    if (!returns.length || !returns.every((returned) => transfers.some((transfer) => same(this.skipOuter(transfer), this.skipOuter(returned))) ||
        this.primitiveOnly(returned) || this.isEmptyLiteral(this.skipOuter(returned)))) return undefined;
    return { targets };
  }

  /**
   * The built-in a call runs, on evidence from the standard library's declarations: a method by its name with its
   * receiver (`items.map`), a function by its name (`String`, `Array.from`, `new Map`). Undefined for any other call.
   */
  private builtinCalled(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined {
    const target = this.calleeTarget(call.expression);
    if (!target?.symbol || !this.libraryDeclarations(target.symbol.declarations)) return undefined;
    if (!target.receiver) return { name: target.text };
    const owner = target.receiver.kind === this.kind.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    const global = owner && this.symbolAt(target.receiver);
    if (owner && global && this.libraryDeclarations(global.declarations) && /^[A-Z]/.test(owner)) return { name: `${owner}.${target.text}` };
    return { name: target.text, receiver: target.receiver };
  }

  /**
   * A helper reading a parameter by key (`cell<T, K extends keyof T>(row: T, key: K)`):
   * select its scalar fields at the call where the keys are known. Check every use before
   * replacing the normal structural sink, including when the row or key is handed on.
   */
  protected selectIndexedParameter(input: Input, call: Ast.CallExpression, fn: FnNode): boolean {
    const k = this.kind;
    const parameter = fn.parameters[input.index];
    if (parameter?.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    const uses = this.usesOf(parameter.name as Ast.Identifier);
    const accesses = uses.map((use) => {
      let receiver = use;
      while (receiver.parent && this.isWrapper(receiver.parent)) receiver = receiver.parent;
      const member = receiver.parent;
      if (member?.kind !== k.ElementAccessExpression && member?.kind !== k.PropertyAccessExpression) return undefined;
      const access = member as Ast.ElementAccessExpression | Ast.PropertyAccessExpression;
      return same(access.expression, receiver) ? access : undefined;
    });
    if (!accesses.some((access) => access?.kind === k.ElementAccessExpression)) {
      // A helper with a keyof parameter can also forward or alias the row before indexing it.
      // Its declared key identifies the data, but cannot prove what a second helper does with it.
      const { TypeFlags } = this.host.backend.sync;
      const row = this.typeAt(parameter);
      if (!accesses.includes(undefined) || !(row.flags & TypeFlags.TypeParameter) || !fn.parameters.some((other) => {
        const type = this.typeAt(other);
        const key = type.flags & TypeFlags.TypeParameter ? this.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter) : type;
        return key && key.flags & TypeFlags.Index && (key as Sync.IndexType).getTarget().id === row.id;
      })) return false;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    const typenames = this.facts.direct(this.typeAt(input.expression));
    const names = new Set<string>();
    // A key that can name many fields (TACTIQL1343): said at the call, beside what is selected, which does not change.
    let wide: { key: Ast.Node; fields: readonly string[] } | undefined;
    for (const access of accesses) {
      if (!access) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. Read the field directly in the helper, or pass an object with the fields it needs.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      if (access.kind === k.PropertyAccessExpression) {
        names.add((access as Ast.PropertyAccessExpression).name.text);
        continue;
      }
      const key = (access as Ast.ElementAccessExpression).argumentExpression;
      let fields = this.computedNames(key);
      if (!fields && this.skipOuter(key).kind === k.Identifier) {
        const binding = this.declarationOf(this.skipOuter(key));
        const index = fn.parameters.findIndex((other) => same(other, binding));
        const slot = fn.parameters[index];
        if (slot?.name.kind === k.Identifier && !slot.dotDotDotToken && !slot.initializer && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
          const writes: Write[] = [];
          for (const use of this.usesOf(slot.name as Ast.Identifier)) this.classifyWrite(use, writes);
          const arg = call.arguments[index];
          if (!writes.length && arg) fields = this.computedNames(arg);
          if (arg && fields && this.literalKey(arg) === undefined && fields.filter((field) => field !== '__typename').length > WIDE_KEY) wide ??= { key: arg, fields };
        }
      }
      // `keys.map((key) => [key, row[key]])` with `keys` a parameter: each key of the list this call passes.
      if (!fields) fields = this.eachKeyOf(key, fn, call)?.slice();
      // `prop(key)` returning `(x) => x[key]`: what the calls of the function around it pass for `key`.
      if (!fields) fields = this.keyFromAround(key, fn)?.slice();
      // `item[other()]` with `other` a parameter: what the function this call passes for it returns.
      const inner = this.skipOuter(key);
      if (!fields && inner.kind === k.CallExpression && !(inner as Ast.CallExpression).arguments.length && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
        const index = this.unwrittenParameter(fn, (inner as Ast.CallExpression).expression);
        if (index !== undefined) fields = this.returnedKeyNames(call.arguments[index]);
      }
      if (!fields) {
        this.report('error', codes.computedKey, input.expression,
          `Cannot tell which field "${this.text(call.expression)}" reads on "${this.text(input.expression)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
          { recipe: 'type-key' });
        return true;
      }
      for (const field of fields) names.add(field);
    }
    for (const name of names) {
      if (name !== '__typename' && typenames.some((type) => {
        const field = this.schema.field(type, name);
        return !field || field.args.length > 0 || this.schema.compositeFieldType(field);
      })) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" reads "${name}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      this.selectField(targets, typenames, name, input.expression);
    }
    if (wide) {
      const fields = wide.fields.filter((field) => field !== '__typename');
      const examples = this.schema.keyExamples(typenames, fields);
      this.report('warning', codes.wideKey, call,
        `"${this.text(call)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${this.text(wide.key)}" (${fields.join(', ')}), so each is selected wherever ` +
        `this is read. Type the key as the names of the fields it reads (for example ${(examples.length ? examples
          : fields.filter((field) => typenames.every((type) => !this.schema.field(type, field)?.args.length))).slice(0, 3).map((field) => `'${field}'`).join(' | ')}), or read each field by name.`,
        { recipe: 'narrow-key' });
    }
    return true;
  }

  /**
   * `expression` is handed to a place typed `expected` that the compiler cannot see
   * into. What that place can read must be selected: nothing when it is typed loosely
   * (`unknown`, a type parameter, `{}`), the properties of a structural type, and it
   * is an error when the type is schema data, since its reads are out of sight.
   * `unseen` undefined means the place is in sight: parts typed as schema data stay
   * traced where they are read, so they need nothing here.
   */
  protected sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void {
    // The list `insert.into` names is rewritten to where the runtime finds it: not handed on.
    if (this.notReads.has(keyOf(this.skipOuter(expression)))) return;
    // `mockLive(feed, pages)` of @tactiql/runtime/testing reads nothing of the live query or live feed it sets.
    const call = expression.parent;
    if (call?.kind === this.kind.CallExpression && same((call as Ast.CallExpression).arguments[0], expression) && this.isMock(call as Ast.CallExpression, 'mockLive')) return;
    // (`object | null` is as loose as `object`.)
    const bare = this.withoutNull(expected);
    const container = this.looseContainer(bare);
    const { TypeFlags: Flags } = this.host.backend.sync;
    const object = !!(this.constraintOf(bare).flags & Flags.NonPrimitive);
    if (this.isLoose(expected) || container || object) {
      // `JSON.stringify(todos)`, `Response.json(data)`: whatever the place reads, it reads
      // all of it. Remembered, to warn when nothing selects a field of it (see `checkSerialized`). `object` says as
      // little of what is read as `unknown` does, and so does a Map or Set of them (`Map<string, unknown>`).
      const { TypeFlags } = this.host.backend.sync;
      const made = this.skipOuter(expression);
      if (container && made.kind === this.kind.NewExpression && this.isContainer(made)) {
        // `holder.map = new Map([[todo.id, todo]])`: what it is made with is put in a place typed so.
        const slot = this.facts.typeArguments(bare)[/Map$/.test(bare.getSymbol()?.name ?? '') ? 1 : 0]!;
        for (const value of this.valuesMadeWith(made as Ast.NewExpression)) {
          this.putLoosely.add(keyOf(value));
          this.sink(value, slot, unseen);
        }
      } else if (unseen !== undefined && (container || object || this.constraintOf(expected).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        this.serializedIn(expression, 0);
      }
      return;
    }
    // A list of anything (`useEffect(..., [feed])`'s dependencies) reads only identities; a list of `any` in sight
    // (`const steps: readonly any[] = todo.steps`) is read untyped (TACTIQL1160).
    if (this.isLooseList(expected)) {
      if (unseen === undefined && this.anyStands(expected, this.typeAt(expression)) && this.carriedAt(expression).length && !this.anyQuietPlace(expression)) this.anyInside(expression);
      return;
    }
    if (this.carriedAt(expression).length) {
      const value = this.resolve(expression);
      if (!value.targets.length) {
        // A feed handed on in sight (`useMemo(() => ({ feed, filter }), [feed])`): what is read of its pages is
        // traced where it is read, through the value that holds it.
        if (unseen === undefined && (value.feed || this.isFeedType(this.typeAt(expression)))) return;
        // Made here, not fetched (column definitions typed `Column<Todo>[]`, a fixture): nothing to select.
        if (!value.why && this.madeHere(expression)) return;
        const inner = this.skipOuter(expression);
        const declaration = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (!value.why && declaration && this.importedRegistry(declaration)) {
          const callee = this.calleeTextOf(expression);
          this.report('error', codes.callbackUnbound, expression,
            `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
            `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
            `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
          return;
        }
        this.untraceable(expression, value.why);
        return;
      }
      this.selectExpected(value.targets, expected, expression, unseen, 0);
      return;
    }
    if (!this.mayHoldSchema(expression) && !this.libraryHolds(expression)) return;
    const value = this.resolve(expression);
    this.sinkValue(value, expected, expression, unseen);
  }

  /** Schema data in a value handed whole to a place typed `any` or `unknown`, with where it reads from. */
  protected serializedIn(expression: Ast.Node, depth: number): void {
    if (depth > 3 || (!this.carriedAt(expression).length && !this.mayHoldSchema(expression))) return;
    const value = this.resolve(expression);
    if (value.targets.length) this.serialized.push({ expression, targets: value.targets });
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) this.serializedIn(node, depth + 1);
  }

  /**
   * Data handed whole to `JSON.stringify`, `Response.json`, `postMessage` and the like
   * reads no field: what it holds is what other code happens to read. Warned about when
   * this module selects nothing on it (no field, no fragment spread), so a debugging
   * `console.log(todo)` of data that is read elsewhere stays quiet.
   */
  protected checkSerialized(): void {
    for (const { expression, targets, keyed } of this.serialized) {
      if (this.placeOptions.has(keyOf(this.skipOuter(expression)))) continue;
      // (Put into a loose Map or Set, its key fields read for the key: `cache.set(todo.id, todo)` reads no more than `cache.set(todo)`.)
      const keys = this.putLoosely.has(keyOf(expression));
      const empty = targets.every((target) => !target.set.spreads.size && !target.set.inline.size &&
        [...target.set.fields.keys()].every((field) => field === '__typename' || (keys && this.host.identityOf(target.set.type).includes(field))));
      if (!empty && !keyed) continue;
      const call = this.callAround(expression);
      // Put into a container typed loosely whose read of a field is an error already (`(byId.get(id) as { text: string }).text`,
      // TACTIQL1001): one cause, said there.
      const into = keys && call?.kind === this.kind.CallExpression ? this.skipOuter(call.expression) : undefined;
      if (into?.kind === this.kind.PropertyAccessExpression && this.looselyReported(this.shortText((into as Ast.PropertyAccessExpression).expression))) continue;
      // `Object.is(todo, last)` compares.
      if (call && this.text(this.skipOuter(call.expression)) === 'Object.is') {
        const is = this.checker.getSymbolAtLocation((this.skipOuter(call.expression) as Ast.PropertyAccessExpression).name);
        if (is && this.libraryType(is)) continue;
      }
      // A type guard or assertion (`asserts x is User`) looks at the value, it does not copy it.
      const declaration = call && !this.checker.isUnknownSignature(this.signatureOf(call)) ? this.signatureOf(call).declaration?.resolve() : undefined;
      if ((declaration as { type?: Ast.Node } | undefined)?.type?.kind === this.kind.TypePredicate) continue;
      // An error already says this data is lost there (a cast of what comes back).
      const start = (call ?? expression).getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= (call ?? expression).end)) continue;
      // Or one about the value itself (a page's query root handed on, TACTIQL1062), or about a value holding it, handed whole
      // to a function that reads every field (`Response.json({ todo })`, TACTIQL1351).
      const own = expression.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
        ((diagnostic.start >= own && diagnostic.end <= expression.end) || (diagnostic.code === codes.wholeRead && diagnostic.start <= own && diagnostic.end >= expression.end)))) continue;
      // A read by a key that can name several fields (`String(todo[column.key as keyof Todo])`) is TACTIQL1343's, there: its fix,
      // the key typed as the fields it reads, is this one's too (none of them then an object to serialize).
      if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.wideKey && diagnostic.start === own && diagnostic.end === expression.end)) continue;
      const name = this.text(expression);
      // Which fields are meant the compiler cannot see: the fix holds `unseenFields`, not a field of the type.
      const field = this.unseenFields()[0]!;
      const list = this.facts.isList(this.checker.getNonNullableType(this.typeAt(expression)));
      const operand = this.isPlainOperand(expression) ? name : `(${name})`;
      // A Map or Set of them (`holder.map = new Map([[todo.id, todo]])`): made again of what is meant.
      const made = this.checker.getNonNullableType(this.typeAt(expression)).getSymbol()?.name;
      // Data that may be null (`startQuery().todo(...)`): the fields of it when it is there, as it is when not.
      const valueType = this.typeAt(expression);
      const sync = this.host.backend.sync;
      const nullable = this.isPlainOperand(expression) && (valueType.flags & sync.TypeFlags.Union) !== 0 &&
        (valueType as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & (sync.TypeFlags.Null | sync.TypeFlags.Undefined)));
      const container = made === 'Map' ? `new Map([...${operand}].map(([key, item]) => [key, { ${field}: item.${field} }]))`
        : made === 'Set' ? `new Set([...${operand}].map((item) => ({ ${field}: item.${field} })))` : undefined;
      const fix = container ? (nullable ? `${operand} && ${container}` : container)
        : list ? `${operand}${nullable ? '?' : ''}.map((item) => ({ ${field}: item.${field} }))`
        : nullable ? `${operand} && { ${field}: ${operand}.${field} }` : `{ ${field}: ${operand}.${field} }`;
      // A definition's data has readers elsewhere, whose fields its one operation fetches too.
      const shared = targets.map((target) => this.definitionConsumers.has(target.root as FragmentIR) ? this.consumers.get(target.root as FragmentIR) : undefined).find(Boolean);
      const callee = this.calleeTextOf(expression);
      // A value taken by a key that can name object fields (`const { [k]: value } = comment`, TACTIQL1343 at the binding):
      // the fix is that key typed as the fields it reads, so that the value is never an object.
      const binding = expression.kind === this.kind.Identifier ? this.declarationOf(expression) : undefined;
      const narrowed = binding?.kind === this.kind.BindingElement ? this.narrowedKeys.get(keyOf(binding)) : undefined;
      if (narrowed && !keyed) {
        this.report('warning', codes.serializedData, expression,
          `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) reads no field the compiler ` +
            `can see. "${name}" is taken by "${narrowed.key}", which can name object fields (TACTIQL1343, line ${narrowed.line}): type "${narrowed.key}" as the ` +
            `names of the fields it reads (for example ${narrowed.narrow}), so that "${name}" is never an object.`,
          { recipe: 'send-fields' });
        continue;
      }
      if (keyed) {
        this.report('error', codes.computedKey, expression,
          `"${name}" is passed where any key can be read, so the compiler cannot tell which fields to fetch. Pass an object with the fields it needs, such as ${fix}.${this.unseenNote(fix)}`,
          { recipe: 'read-by-name' });
        continue;
      }
      const what = shared
        ? `Nothing here reads a field of "${name}", and code that serializes or copies it (${callee}) reads none the compiler can see: ` +
          `what is sent depends on what the other readers of the definition "${shared}" read (only its key fields when none reads one).`
        : `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) ` +
          'reads no field the compiler can see.';
      this.report('warning', codes.serializedData, expression, `${what} Send the fields you mean, ${fix}, or pass it where it is typed with the fields it needs.${this.unseenNote(fix, 'you mean')}`,
        { recipe: 'send-fields' });
    }
  }

  /** The call an argument is passed to. */
  protected callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) return node as Ast.CallExpression;
      if (this.isFunctionBoundary(node)) return undefined;
    }
    return undefined;
  }

  /** Whether `.x` can be written after an expression as it is: a name, a member, a call, a list written out, an expression in parentheses. */
  protected isPlainOperand(expression: Ast.Node): boolean {
    const k = this.kind;
    return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression, k.ParenthesizedExpression,
      k.NonNullExpression, k.ThisKeyword, k.ArrayLiteralExpression].includes(expression.kind);
  }

  /** The callee of the call an argument is passed to, for messages. */
  protected calleeTextOf(expression: Ast.Node): string {
    const call = this.callAround(expression);
    if (call) return this.text(call.expression);
    // A prop: the component it is passed to.
    for (let node = expression.parent; node && !this.isFunctionBoundary(node); node = node.parent) {
      if (node.kind === this.kind.JsxAttributes) return `<${this.text((node.parent as Ast.JsxOpeningElement).tagName)}>`;
    }
    return 'a library';
  }

  /** `sink` for an already resolved value: schema data, an object literal or a props object. */
  /**
   * Whether a type of some of a schema type's fields (`Omit<Todo, 'note'>`, or a list of them) has a member that is a whole
   * schema object or a list of them (`author: User`), whose reads that type does not say.
   */
  protected projectionHoldsWhole(expected: Sync.Type, depth = 0): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.constraintOf(expected));
    if (depth > 2) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.projectionHoldsWhole(member, depth + 1));
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.projectionHoldsWhole(item, depth + 1));
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.direct(type).length) return false;
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(type));
    if (!properties.length || !this.projectedFrom(properties)) return false;
    return this.facts.typesOfSymbols(properties).some((member) => {
      const held = this.withoutNullish(member!);
      const items = this.facts.isList(held) ? this.listItemTypes(held) : [held];
      return items.some((item) => this.facts.direct(this.withoutNullish(item)).length === 1);
    });
  }

  /** Such data where an object or a list written in the call holds it (`useReactTable({ data: [todo] })`): the first of it. */
  protected untracedProjectionIn(expression: Ast.Node, depth: number): Ast.Node | undefined {
    const k = this.kind;
    const plain = this.skipOuter(expression);
    if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
        const found = value && this.untracedProjectionIn(value, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
      for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
        const found = this.untracedProjectionIn(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    return this.untracedProjection(plain) ? plain : undefined;
  }

  /**
   * Whether an expression is data typed with some of a schema type's fields holding a whole schema object, from a class
   * component's this.props, which the compiler does not trace. (A function component's prop that has no fragment is said
   * where the data is passed to it, TACTIQL1007: see `projectionBlocked`.)
   */
  protected untracedProjection(expression: Ast.Node): boolean {
    if (!this.classComponentReading(expression) || !this.projectionHoldsWhole(this.typeAt(expression))) return false;
    const value = this.resolve(expression);
    return !value.targets.length && !value.why && !value.param && !value.members && !value.lazy && !value.computed && !value.page && !this.madeHere(expression);
  }

  protected sinkValue(value: Value, expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth = 0): void {
    const { TypeFlags } = this.host.backend.sync;
    if (this.isLoose(expected)) return;
    if (value.targets.length) this.selectExpected(value.targets, expected, site, unseen, depth);
    if (!value.members && !value.param && !value.lazy && !value.computed) {
      // An object that may hold schema data the compiler cannot trace (a helper's result it
      // cannot follow): what the place reads from it cannot be selected.
      if (value.why && !value.targets.length) this.untraceable(site, value.why);
      // Data typed with some of a schema type's fields that comes from where the compiler cannot trace it (`this.props.todo`
      // of a class component typed `Omit<Todo, 'note'>`), handed where its reads are out of sight: what is read of a whole
      // schema object it holds (`author`) cannot be selected, as for the schema type itself (see `sink`).
      else if (!value.targets.length && unseen !== undefined && depth === 0 && !this.madeHere(site) && this.projectionHoldsWhole(expected)) this.untraceable(site, undefined);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(expected));
    if (type.flags & TypeFlags.Union) {
      // `{ kind: 'a'; t: { text: string } } | { kind: 'b' }`: whichever member the object is.
      const objects = { ...value, targets: EMPTY.targets };
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.sinkValue(objects, member, site, unseen, depth);
      return;
    }
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return;
    const properties = this.checker.getPropertiesOfType(type);
    const passed = value.param && !value.members ? properties
      : properties.filter(({ name }) => value.members?.has(name) || value.lazy?.has(name));
    this.facts.prefetchPropertyTypes(passed, type);
    for (const property of passed) {
      const nodes = value.members?.get(property.name);
      const propertyType = this.facts.propertyType(type, property.name);
      if (!propertyType) continue;
      if (nodes) {
        for (const member of nodes) this.sink(member, propertyType, unseen);
        continue;
      }
      const lazy = value.lazy?.get(property.name);
      if (lazy) {
        const member = lazy();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, propertyType, site, unseen, depth + 1);
        continue;
      }
      if (value.param && !value.members) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, property.name] };
        const slot = this.slotTarget(path);
        if (slot.length) this.selectExpected(slot, propertyType, site, unseen, depth + 1);
      }
    }
    // Members only an index signature types (`Record<string, { text: string }>`,
    // `Record<number, ...>`, `{ [key: \`item-${number}\`]: ... }`).
    // Members of an object a call returned (`lazy`) count as much as those written inline.
    const named = new Set(properties.map((property) => property.name));
    const unnamed = [...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])].filter((name) => !named.has(name));
    const infos = unnamed.length ? this.checker.getIndexInfosOfType(type) : [];
    for (const name of infos.length ? unnamed : []) {
      for (const info of this.indexInfosFor(infos, name)) {
        const nodes = value.members?.get(name);
        if (nodes) {
          for (const member of nodes) this.sink(member, info.valueType, unseen);
          continue;
        }
        const member = value.lazy!.get(name)!();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, info.valueType, site, unseen, depth + 1);
      }
    }
    // `{ [key]: todo }`: each property and index signature the key may name.
    for (const { key, get } of value.computed ?? []) {
      const keyType = key && this.typeAt(key);
      const places = [
        ...properties.filter((property) => this.keyMayName(keyType, property.name)).map((property) => this.facts.propertyType(type, property.name)),
        ...this.checker.getIndexInfosOfType(type).filter((info) => this.keyMayIndex(keyType, info.keyType)).map((info) => info.valueType),
      ];
      if (!places.length) continue;
      const member = get();
      if (member.why && !member.targets.length) this.untraceable(site, member.why);
      else for (const place of places) if (place) this.sinkValue(member, place, site, unseen, depth + 1);
    }
  }

  /** Whether a computed key of this type (undefined: a key out of sight) may be the property `name`. */
  private keyMayName(keyType: Sync.Type | undefined, name: string): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    const numeric = name !== '' && String(Number(name)) === name;
    return this.checker.isTypeAssignableTo(this.checker.getStringLiteralType(name), keyType) ||
      (numeric && this.checker.isTypeAssignableTo(this.checker.getNumberLiteralType(Number(name)), keyType));
  }

  /** Whether a computed key of this type may be covered by an index signature keyed by `indexType`. */
  private keyMayIndex(keyType: Sync.Type | undefined, indexType: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown) || indexType.flags & TypeFlags.String) return true;
    return this.checker.isTypeAssignableTo(keyType, indexType) || this.checker.isTypeAssignableTo(indexType, keyType);
  }

  /** The index signatures a property name is typed by: string ones, number ones for numeric names, matching patterns. */
  private indexInfosFor(infos: readonly Sync.IndexInfo[], name: string): Sync.IndexInfo[] {
    const { TypeFlags } = this.host.backend.sync;
    const numeric = name !== '' && String(Number(name)) === name;
    return infos.filter((info) => {
      const key = info.keyType;
      if (key.flags & TypeFlags.String) return true;
      if (key.flags & TypeFlags.Number) return numeric;
      const literal = numeric
        ? [this.checker.getStringLiteralType(name), this.checker.getNumberLiteralType(Number(name))]
        : [this.checker.getStringLiteralType(name)];
      return literal.some((candidate) => this.checker.isTypeAssignableTo(candidate, key));
    });
  }

  /** An object type, or a union or intersection with one: what may hold schema data under a structural type. */
  protected isObjectish(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object) return !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    if (!(type.flags & (TypeFlags.Union | TypeFlags.Intersection))) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isObjectish(member));
  }

  /** Types that give no typed reads: nothing needs to be selected for them. */
  /** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */
  /**
   * Whether `any` stands in a type at the place of what is put there, or below it through lists, tuples, type arguments
   * and the members of an object type (`readonly any[]`, `[any]`, `Promise<any>`, `Map<string, any>`, `{ items: any[] }`;
   * an alias is the type it names). What is read of schema data through it is read untyped (TACTIQL1160). `unknown` is not:
   * it is read only after a narrowing or a cast, the place then.
   *
   * Members are the data's places only in an object type of the project: not those of a library type (Promise's `then`,
   * an array's methods: their type arguments and elements are followed instead) or of the generated module (a scalar
   * typed `any` is what the schema says), not a method or a member typed as a function (what it is given is another
   * place, followed where it is called), and not an index signature (`{ [k: string]: any }` reads by name: TACTIQL1013).
   * Given `source`, the type of what is put there, only the members it has and holds schema data in are followed (a
   * scalar under `any` loses no field; a member the data does not have holds none of it).
   */
  protected anyStands(type: Sync.Type, source?: Sync.Type, seen = new Set<Sync.Type>(), depth = 0): boolean {
    const { TypeFlags, ObjectFlags, SymbolFlags, SignatureKind, IndexKind } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 6 || seen.has(type)) return false;
    seen.add(type);
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.anyStands(member, source, seen, depth + 1));
    }
    if (!(type.flags & TypeFlags.Object)) return false;
    const flags = (type as Sync.ObjectType).objectFlags;
    if (flags & ObjectFlags.Reference) {
      const list = this.facts.isList(type);
      const item = list && source ? this.checker.getIndexTypeOfType(this.withoutNullish(source), IndexKind.Number) : undefined;
      if (this.dataArguments(type).some((argument) => this.anyStands(argument, item, seen, depth + 1))) return true;
      if (list) return false;
    }
    const declarations = type.getSymbol()?.declarations ?? [];
    if (!(flags & ObjectFlags.Mapped) && declarations.some((declaration) => isExternalPath(declaration.path) || declaration.path === this.host.generatedPath)) return false;
    const properties = this.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Method));
    const types = this.facts.typesOfSymbols(properties);
    return properties.some((property, index) => {
      const at = types[index]!;
      if (this.checker.getSignaturesOfType(this.withoutNullish(at), SignatureKind.Call).length) return false;
      if (!source) return this.anyStands(at, undefined, seen, depth + 1);
      const own = this.facts.propertySymbol(this.withoutNullish(source), property.name);
      const below = own && this.facts.typesOfSymbols([own])[0];
      return !!below && this.holdsDeep(below, 0) && this.anyStands(at, below, seen, depth + 1);
    });
  }

  /**
   * The type arguments of a reference that hold what is put in it: each of a list or tuple, the first of an iterable or
   * iterator (`Iterable<T, TReturn = any, TNext = any>`: what it returns at the end and is given are no data), every
   * one of another.
   */
  private dataArguments(type: Sync.Type): readonly Sync.Type[] {
    const all = this.facts.typeArguments(type);
    if (this.facts.isList(type)) return all;
    const name = type.getSymbol()?.name ?? '';
    return /^(?:Async)?(?:Iterable|Iterator|IterableIterator|Generator)$|^(?:Array|Map|Set|String|RegExpString)Iterator$/.test(name) ? all.slice(0, 1) : all;
  }

  /**
   * A place whose type says nothing the code wrote: `satisfies` checks a type and leaves the value's own; a destructuring
   * without annotation (`const [todo] = await Promise.all(...)`) gives its initializer a type of `any`s from its pattern.
   */
  private anyQuietPlace(node: Ast.Node): boolean {
    const k = this.kind;
    let at = node;
    while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.AwaitExpression)) at = at.parent;
    const parent = at.parent;
    if (parent?.kind === k.SatisfiesExpression) return true;
    if (parent && (parent.kind === k.VariableDeclaration || parent.kind === k.BindingElement || parent.kind === k.Parameter)) {
      const declaration = parent as Ast.VariableDeclaration;
      return same(declaration.initializer, at) && !declaration.type &&
        (declaration.name.kind === k.ObjectBindingPattern || declaration.name.kind === k.ArrayBindingPattern);
    }
    return false;
  }

  /**
   * For `sinkFlows`: a place typed `any` without the word `any` on a const or a cast (`checkAnyTyped` reports those): a
   * const or cast typed by an alias of it, or a return from a function with a return type.
   */
  protected anyByName(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.VariableDeclaration) {
      const type = (parent as Ast.VariableDeclaration).type;
      return !!type && type.kind !== k.AnyKeyword;
    }
    if (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression) {
      let outer = parent.parent;
      while (outer?.kind === k.ParenthesizedExpression) outer = outer.parent;
      // (`x as Loose as Todo` is a cast on the way to another type: TACTIQL1001.)
      if (outer && (outer.kind === k.AsExpression || outer.kind === k.TypeAssertionExpression || outer.kind === k.SatisfiesExpression)) return false;
      return (parent as Ast.AsExpression).type.kind !== k.AnyKeyword;
    }
    if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
      let fn: Ast.Node | undefined = parent;
      while (fn && fn.kind !== k.FunctionDeclaration && fn.kind !== k.FunctionExpression && fn.kind !== k.ArrowFunction &&
        fn.kind !== k.MethodDeclaration && fn.kind !== k.GetAccessor) fn = fn.parent;
      return !!(fn as Ast.SignatureDeclaration | undefined)?.type;
    }
    return false;
  }

  /**
   * Schema data put where its type has `any` in place of it or of data inside it (TACTIQL1160): a cast, an annotation, a
   * parameter, a return type. The fields read from it after that are not followed. Reported at the place, once.
   */
  protected anyInside(site: Ast.Node): void {
    this.anyPending.push(site);
  }

  /** `anyInside`'s reports, where no other error is already on the place (TACTIQL1352 for a library's `any[]`). */
  protected reportAnyInside(): void {
    const pending = this.anyPending;
    this.anyPending = [];
    for (const site of pending) {
      const start = site.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
        ((diagnostic.start >= start && diagnostic.end <= site.end) || (diagnostic.start <= start && diagnostic.end >= site.end && diagnostic.code !== codes.typedAny)))) continue;
      this.anyInsideNow(site);
    }
  }

  private anyInsideNow(site: Ast.Node): void {
    const k = this.kind;
    let at = site;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const parent = at.parent;
    const own = this.checker.typeToString(this.typeAt(site));
    const place = this.checker.getContextualType(at as Ast.Expression);
    const given = place ? this.checker.typeToString(place) : 'a type with any in it';
    const objects = !place || !this.primitiveType(place) && !(place.flags & this.host.backend.sync.TypeFlags.Never);
    const lost = `"${this.shortText(site)}" is schema data (${own}) typed ${given} here, ${objects ? 'where any stands for it or for data inside it' : 'a type no object has'}, ` +
      'so the fields read from it after that cannot be followed back to the query and are not fetched.';
    if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression)) {
      const cast = parent as Ast.AsExpression;
      const removed = parent.kind === k.TypeAssertionExpression ? { start: cast.getStart(this.sourceFile), end: at.getStart(this.sourceFile) } : { start: at.end, end: cast.end };
      this.report('error', codes.typedAny, cast, `${lost} Remove the cast; to name its type, use ${own}${this.importNote(own, this.file)}.`,
        { recipe: 'remove-any', fix: { description: 'Remove the cast', edits: [{ file: this.file, ...removed, text: '' }] } });
      return;
    }
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).type) {
      const declaration = parent as Ast.VariableDeclaration;
      this.report('error', codes.typedAny, declaration.type!, `${lost} Remove the annotation, or type it as ${own}${this.importNote(own, this.file)}.`,
        { recipe: 'remove-any', fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: declaration.name.end, end: declaration.type!.end, text: '' }] } });
      return;
    }
    const argument = !!parent && (parent.kind === k.CallExpression || parent.kind === k.NewExpression) &&
      !!(parent as Ast.CallExpression).arguments?.some((each) => same(each, at));
    // Typed so by type arguments written at the call (`useState<readonly any[]>(todo.steps)`): those are what to change.
    const written = argument && (parent as Ast.CallExpression).typeArguments?.some((each) => this.anyStands(this.typeAt(each)));
    this.report('error', codes.typedAny, at,
      `${lost} ${written ? `Leave the type arguments out, or write ${own} in them` : argument ? `Type the parameter as ${own}` : `Type it as ${own}`}${this.importNote(own, this.file)}.`,
      { recipe: argument && !written ? 'type-parameter' : 'remove-any' });
  }

  /**
   * Schema data given to the setter of a `useState` or the `dispatch` of a `useReducer` of this module where the state's
   * type, or the reducer's action, has `any` in place of it or of data inside it (`useState<any>(null)`, then
   * `setPicked(todo)`; `useState(null as any)`; an index typed any, `Record<string, any>`): the fields read from the
   * state are read untyped, so not followed (TACTIQL1160). Also what an updater returns (`setPicked(() => todo)`).
   */
  protected checkAnyState(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const argument = (call as Ast.CallExpression).arguments[0];
      // (By name first: the checker is asked only of calls that may be a setter's, given data.)
      if (!argument || argument.kind === k.SpreadElement || callee.kind !== k.Identifier || !this.setterNames().has((callee as Ast.Identifier).text)) continue;
      const given = this.skipOuter(argument);
      const values = this.isFunctionLiteral(given) ? this.returnsOf(given as FnNode) : [argument];
      const found = values.map((value) => ({ value, data: this.placedData(value) })).filter((each) => !!each.data);
      if (!found.length) continue;
      const state = this.stateOfSetter(callee);
      if (!state) continue;
      for (const { value, data } of found) {
        // (What an updater returns where the setter takes `any`: the function itself is put there.)
        const place = this.checker.getContextualType(value as Ast.Expression) ?? (same(value, argument) ? undefined : this.checker.getContextualType(argument as Ast.Expression));
        if (!place) continue;
        const indexed = !this.anyStands(place, this.typeAt(value)) && this.anyIndexed(place);
        if (!indexed && !this.anyStands(place, this.typeAt(value))) continue;
        this.anyStateCalls.add(keyOf(call));
        this.reportAnyState(callee as Ast.Identifier, state, value, data!, indexed);
        break;
      }
    }
  }

  /**
   * A setter or dispatch of a state of this module typed with `any`, handed on where it is given schema data
   * (`<Row onPick={setPicked} />` with `onPick: (todo: Todo) => void`): what it is given is read from the state untyped
   * (TACTIQL1160), as when it is called here with the data (see `checkAnyState`).
   */
  protected checkHandedSetters(): void {
    const k = this.kind;
    const names = this.setterNames();
    if (!names.size) return;
    const { SignatureKind } = this.host.backend.sync;
    const handed: Ast.Identifier[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        if (!names.has((node as Ast.Identifier).text)) return;
        let at: Ast.Node = node;
        while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
        const parent = at.parent;
        if (!parent) return;
        if ((parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) ||
            ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, at)) ||
            (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) ||
            parent.kind === k.ShorthandPropertyAssignment) handed.push(node as Ast.Identifier);
        return;
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    for (const reference of handed) {
      const state = this.stateOfSetter(reference);
      if (!state?.state?.name) continue;
      const held = this.typeAt(state.state.name);
      if (!this.anyStands(held) && !this.anyIndexed(held)) continue;
      const place = this.checker.getContextualType(reference as Ast.Expression);
      const signature = place && this.checker.getSignaturesOfType(this.withoutNullish(place), SignatureKind.Call)[0];
      const given = signature && signature.getParameters().length ? this.facts.parameterType(signature, 0) : undefined;
      const carried = given ? this.facts.carried(this.withoutNullish(given)) : [];
      if (!given || !carried.length) continue;
      // (Where another error stands, TACTIQL1055 for a component of the project that calls it: that one's fix comes first.)
      const start0 = reference.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start0 && diagnostic.end >= reference.end)) continue;
      const named = state.state.name.kind === k.Identifier ? `"${this.text(state.state.name)}"` : 'the state';
      const own = this.checker.typeToString(given);
      const made = state.made;
      const written = made.typeArguments?.length === 1 ? this.text(made.typeArguments[0]!) : undefined;
      let at: Ast.Node = reference;
      while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
      const where = at.parent?.kind === k.JsxExpression ? `<${this.shortText((at.parent.parent!.parent!.parent as Ast.JsxOpeningElement).tagName)} ${this.text((at.parent.parent as Ast.JsxAttribute).name)}>`
        : at.parent?.kind === k.CallExpression || at.parent?.kind === k.NewExpression ? `${this.shortText((at.parent as Ast.CallExpression).expression)}()` : 'an object';
      const start = made.arguments[0] ? this.text(made.arguments[0]).replace(/\s+as\s+any$/, '') : '';
      const type = state.hook === 'useState' && (written === undefined || written === 'any') ? `${own}${start === 'null' && !/\bnull\b/.test(own) ? ' | null' : !start && !/\bundefined\b/.test(own) ? ' | undefined' : ''}` : undefined;
      this.report('error', codes.typedAny, reference,
        `"${reference.text}" is handed to ${where}, which gives it schema data (${own}), and the state ${named} is typed ` +
          `${written ?? this.checker.typeToString(held)}, where any stands for it or for data inside it, so the fields read from ${named} cannot be followed back to ` +
          `the query and are not fetched. ${type ? `Type the state by the data: ${this.text(made.expression)}<${type}>(${start})` : `Write ${own} where any stands in the state's type`}` +
          `${this.importNote(own, this.file)}.`, { recipe: 'remove-any' });
    }
  }

  /** Whether `checkAnyState` reported a call: TACTIQL1352 does not say it again. */
  protected anyStateCall(node: Ast.Node): boolean {
    return this.anyStateCalls.has(keyOf(node));
  }

  /**
   * The schema data a value given to a state puts in it: the value itself, or a member or item of an object or list
   * written there (`{ todo }`, `[...todos]`), either branch of a condition or a default. Not what is cast (a cast to
   * `any` is `checkAnyTyped`'s) and not a key (`[todo.id]: true`).
   */
  private placedData(value: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = value;
    while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression || node.kind === k.SatisfiesExpression) return undefined;
    if (node.kind === k.ObjectLiteralExpression) {
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        const inside = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
        const found = inside && this.placedData(inside);
        if (found) return found;
      }
      return undefined;
    }
    if (node.kind === k.ArrayLiteralExpression) {
      for (const element of (node as Ast.ArrayLiteralExpression).elements) {
        const found = this.placedData(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element);
        if (found) return element.kind === k.SpreadElement ? node : found;
      }
      return undefined;
    }
    if (node.kind === k.ConditionalExpression) {
      return this.placedData((node as Ast.ConditionalExpression).whenTrue) ?? this.placedData((node as Ast.ConditionalExpression).whenFalse);
    }
    if (node.kind === k.BinaryExpression) {
      const operator = (node as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
        return this.placedData((node as Ast.BinaryExpression).left) ?? this.placedData((node as Ast.BinaryExpression).right);
      }
      return undefined;
    }
    return this.carriedAt(node).length ? node : undefined;
  }

  /** Whether a type, or a member of it as a union, reads by an index typed any (`Record<string, any>`, `{ [id: string]: any }`). */
  private anyIndexed(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & TypeFlags.Object) &&
      this.checker.getIndexInfosOfType(member).some((info) => !!(info.valueType.flags & TypeFlags.Any)));
  }

  private reportAnyState(callee: Ast.Identifier, state: { made: Ast.CallExpression; state: Ast.BindingElement | undefined; hook: 'useState' | 'useReducer' },
    value: Ast.Node, data: Ast.Node, indexed: boolean): void {
    const k = this.kind;
    const { made, hook } = state;
    const shown = (type: Sync.Type) => this.checker.typeToString(type);
    const own = shown(this.typeAt(data));
    const named = state.state?.name?.kind === k.Identifier ? `"${this.text(state.state.name)}"` : 'the state';
    const lost = (holder: string) => `"${this.shortText(data)}" is schema data (${own}) given to ${callee.text}, and ${holder}, where any stands for it or ` +
      `for data inside it, so the fields read from ${named} cannot be followed back to the query and are not fetched.`;
    // The value the state starts with, without a cast to any (`useState(null as any)`).
    const startsWith = (initial: Ast.Node | undefined): string => {
      if (!initial) return '';
      let inner = initial;
      while (inner.kind === k.ParenthesizedExpression) inner = (inner as Ast.ParenthesizedExpression).expression;
      if ((inner.kind === k.AsExpression || inner.kind === k.TypeAssertionExpression) && (inner as Ast.AsExpression).type.kind === k.AnyKeyword) inner = (inner as Ast.AsExpression).expression;
      return this.text(inner);
    };
    const orEmpty = (type: string, initial: Ast.Node | undefined): string => {
      const start = initial && startsWith(initial);
      const empty = !start ? 'undefined' : start === 'null' ? 'null' : start === 'undefined' ? 'undefined' : undefined;
      return empty && !new RegExp(`\\b${empty}\\b`).test(type) ? `${type} | ${empty}` : type;
    };
    // The type to write where `any` is written once (`any[]`, `Record<string, any>`): the data's, or its item's for a list.
    const inPlace = (written: string): string | undefined => {
      if ((written.match(/\bany\b/g) ?? []).length !== 1) return undefined;
      const type = this.withoutNullish(this.typeAt(data));
      const item = /\bany\[\]/.test(written) && this.facts.isList(type) ? this.checker.getIndexTypeOfType(type, this.host.backend.sync.IndexKind.Number) : undefined;
      return written.replace(/\bany\b/, item ? shown(item) : own);
    };
    let message: string;
    if (hook === 'useState') {
      const written = made.typeArguments?.length === 1 ? this.text(made.typeArguments[0]!) : undefined;
      const initial = made.arguments[0];
      const valueType = shown(this.typeAt(value));
      // (The data the whole value where an index stands for it, `Record<string, any>` given a Todo: the data's type.)
      const whole = same(this.placedData(value), value) || same(data, value);
      const type = written === undefined || written === 'any' || (indexed && whole) ? orEmpty(valueType, initial) : inPlace(written);
      const holder = written !== undefined ? `the state ${named} is typed ${written}` : `the state ${named} is typed ${shown(this.typeAt(state.state?.name ?? made))} by what it starts with`;
      message = `${lost(holder)} ${type
        ? `Type the state by the data: ${this.text(made.expression)}<${type}>(${startsWith(initial)})${this.importNote(type, this.file)}.`
        : `Type the state by the data: write ${own} where any stands in its type${this.importNote(own, this.file)}.`}`;
    } else {
      const reducer = made.arguments[0] && this.reducerFunction(made.arguments[0]);
      const typedAny = (parameter: Ast.ParameterDeclaration) => {
        let found = false;
        const visit = (node: Ast.Node): void => {
          if (node.kind === k.AnyKeyword) found = true;
          else if (!found) node.forEachChild(visit);
        };
        if (parameter.type) visit(parameter.type);
        return found;
      };
      const parameters = reducer?.parameters ?? [];
      const loose = parameters.filter((parameter) => !parameter.type || typedAny(parameter));
      const actionType = shown(this.typeAt(value));
      const written = parameters.map((parameter, index) => {
        if (!loose.includes(parameter)) return this.text(parameter);
        const type = index === 1 ? actionType : index === 0 ? orEmpty(actionType, made.arguments[1]) : undefined;
        return type ? `${this.text(parameter.name)}: ${type}` : this.text(parameter);
      });
      const holder = loose.length ? `the reducer's ${loose.map((parameter) => `"${this.text(parameter.name)}"`).join(' and ')} ${loose.length > 1 ? 'are' : 'is'} typed any`
        : `the reducer's action is typed ${shown(this.checker.getContextualType(value as Ast.Expression) ?? this.typeAt(value))}`;
      message = `${lost(holder)} ${loose.length && parameters.length <= 2
        ? `Type the reducer's parameters by the data: (${written.join(', ')})${this.importNote(actionType, this.file)}.`
        : loose.length ? `Type the reducer's parameters by the data, with ${own} where any stands${this.importNote(own, this.file)}.`
          : `Write ${own} where any stands in the action's type${this.importNote(own, this.file)}.`}`;
    }
    this.report('error', codes.typedAny, data, message, { recipe: 'remove-any' });
  }

  private isLooseList(expected: Sync.Type): boolean {
    const type = this.checker.getNonNullableType(this.constraintOf(expected));
    if (!this.facts.isArray(type)) return false;
    const [item] = this.facts.typeArguments(type);
    return !!item && this.isLoose(item);
  }

  /**
   * Whether a type is a Map, Set or WeakMap of the language whose values say nothing of what is read of them (`any`,
   * `unknown`, `object`): a place that reads what it holds as anything. (Keys, and what a WeakSet holds, are compared.)
   */
  protected looseContainer(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Object)) return false;
    const name = type.getSymbol()?.name ?? '';
    const held = /^(Readonly)?Map$|^WeakMap$/.test(name) ? this.facts.typeArguments(type)[1] : /^(Readonly)?Set$/.test(name) ? this.facts.typeArguments(type)[0] : undefined;
    return !!held && this.saysNothing(held);
  }

  /** Whether a type says nothing of what is read of a value of it: `any`, `unknown` or `object` (also with null). */
  protected saysNothing(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return !!(this.constraintOf(this.withoutNull(type)).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive));
  }

  /** A union without its `null` and `undefined` (`object | null`); any other type as it is (not `unknown` made `{}`). */
  protected withoutNull(type: Sync.Type): Sync.Type {
    return type.flags & this.host.backend.sync.TypeFlags.Union ? this.withoutNullishType(type) : type;
  }

  /**
   * `cache.set(todo.id, todo)`, `seen.add(todo)`, `rows.push(todo)` into a Map, Set or list of the language whose values
   * are typed so they say nothing of what is read of them (`Map<string, unknown>`, `object[]`, `Set<any>`): handed to
   * `sink` as a place typed so, as a member of that type is. A container this module makes and fills is followed instead
   * (see `withFills`). A key, and what a WeakSet holds, are compared, not read.
   */
  protected putIntoContainer(call: Ast.CallExpression | Ast.NewExpression): void {
    if (call.kind === this.kind.CallExpression && this.mergesOnto(call as Ast.CallExpression)) {
      this.assignOnto(call as Ast.CallExpression);
      return;
    }
    // lodash's `fill(rows, todo)` puts it into a list that is there already, as `rows.fill(todo)` does. (Into one made in
    // the call, `fill(Array(3), todo)`: read of what it gives back.)
    if (call.kind === this.kind.CallExpression && call.arguments && call.arguments.length > 1 && this.chainStart(call.arguments[0]!).kind === this.kind.Identifier &&
      this.lodashCall(call as Ast.CallExpression) === 'fill' && this.holdsData(call.arguments[1]!)) {
      this.reportPutElsewhere(call.arguments[1]!, call.arguments[0]!, this.shortText(call));
      return;
    }
    if (call.kind === this.kind.NewExpression) {
      // `new Map<string, unknown>([[todo.id, todo]])`, `new Set<object>(todos)`, `new Map<object, number>([[todo, 1]])`:
      // what it is made with is put in. (A WeakMap's keys cannot be listed: only its values are read back.)
      if (!call.arguments?.length || !/^(Weak)?Map$|^Set$/.test(this.text(this.skipOuter(call.expression)))) return;
      const made = this.withoutNull(this.typeAt(call));
      const name = made.getSymbol()?.name ?? '';
      const held = this.facts.typeArguments(made);
      const slots = name === 'Map' ? [0, 1] : name === 'WeakMap' ? [1] : name === 'Set' ? [0] : [];
      const given = call.arguments?.[0];
      const loose = slots.filter((at) => !!held[at] && this.saysNothing(held[at]!));
      if (!given || !loose.length || !(this.carriedAt(given).length || this.mayHoldSchema(given))) return;
      for (const at of loose) {
        const slot = held[at]!;
        const what = name === 'Map' && at === 0 ? `a Map of keys typed ${this.checker.typeToString(slot)}` : `a ${name} of values typed ${this.checker.typeToString(slot)}`;
        for (const value of this.valuesMadeWith(call, name === 'Set' ? undefined : at)) {
          this.putLoosely.add(keyOf(value));
          this.sink(value, slot, what);
        }
      }
      return;
    }
    const member = this.calleeMember(call.expression);
    const method = member?.name;
    if (member && (method === 'call' || method === 'apply')) {
      if (this.isReflect(member.receiver)) {
        // `Reflect.apply(Array.prototype.push, rows, [todo])`
        const [run, into, ...given] = call.arguments;
        const put = run && into && this.mayFill(run) && !this.heldFiller(run) && this.isContainerType(this.typeAt(into)) ? given.find((each) => this.holdsData(each)) : undefined;
        if (put) this.reportPutElsewhere(put, into!, this.shortText(call));
        return;
      }
      // `Array.prototype.push.call(rows, todo)`, `push.call(rows, todo)` of `const { push } = Array.prototype`.
      const [into, ...given] = call.arguments;
      const held = () => given.find((each) => this.holdsData(this.spreadOperand(each)));
      if (into && this.mayFill(member.receiver) && this.isContainerType(this.typeAt(into))) {
        const put = held();
        if (put) this.reportPutElsewhere(this.spreadOperand(put), into, this.shortText(call));
        return;
      }
      // `add.call(undefined, rows, todo)` of a function that puts what it is given into a list it is given.
      if (method === 'call' && given.length > 1) {
        const list = given.find((each, index) => this.isContainerType(this.typeAt(each)) && this.functionsRun(member.receiver).fns.some((fn) => this.putsOf(fn, index).length > 0));
        const put = list && given.find((each) => !same(each, list) && this.holdsData(this.spreadOperand(each)));
        if (put) this.reportPutElsewhere(this.spreadOperand(put), list!, this.shortText(call));
      }
      return;
    }
    if (member && (method === 'set' || method === 'defineProperty') && this.isReflect(member.receiver)) {
      // `Reflect.set(rows, 1, todo)`
      const [into, , put] = call.arguments;
      if (into && put && this.isContainerType(this.typeAt(into)) && this.holdsData(put)) this.reportPutElsewhere(put, into, this.shortText(call));
      return;
    }
    if (!member || !method || !FILLERS.has(method) || !call.arguments.length) return;
    // `rows.set(todo, true)` on a Map of keys typed loosely: the key is put in, and read back by `keys()`, `entries()`,
    // `forEach` or iteration (not a WeakMap's, which cannot be listed).
    if (method === 'set' && call.arguments.length > 1 && this.carriedAt(call.arguments[0]!).length) this.putKey(call as Ast.CallExpression, member.receiver);
    // (Only data that the query has: asked first, before the checker is asked anything.)
    const puts = method === 'set' ? call.arguments.slice(1, 2) : method === 'splice' ? call.arguments.slice(2) : method === 'fill' ? call.arguments.slice(0, 1) : call.arguments;
    const carried = puts.some((put) => this.carriedAt(this.spreadOperand(put)).length);
    if (!carried && !puts.some((put) => this.holdsData(this.spreadOperand(put)))) return;
    if (carried && this.putIntoParameter(call as Ast.CallExpression, member, method)) return;
    const receiver = this.withoutNull(this.typeAt(member.receiver));
    const name = receiver.getSymbol()?.name ?? '';
    const held = this.facts.typeArguments(receiver);
    const list = this.facts.isArray(receiver) && name === 'Array';
    const slot = list && method !== 'set' && method !== 'add' ? held[0]
      : /^(Weak)?Map$/.test(name) && method === 'set' ? held[1]
      : name === 'Set' && method === 'add' ? held[0] : undefined;
    if (!slot || !this.saysNothing(slot)) {
      // (A Map of records of unknown, `Map<string, Record<string, unknown>>`: said as data handed to a type that reads any key.)
      if (!slot || this.facts.carried(slot).length || this.heldTypenames(slot).length) this.putElsewhere(call as Ast.CallExpression, member.receiver, puts);
      return;
    }
    // Only filled and asked here (`seen.has(todo) || seen.add(todo)`): no value of it is read anywhere.
    if (this.onlyFilledHere(member.receiver)) return;
    const what = `"${this.text(member.receiver)}" holds values typed ${this.checker.typeToString(slot)}`;
    for (const each of puts) {
      // (`kept.push(...todos)`: each of the list.)
      const put = this.spreadOperand(each);
      this.putLoosely.add(keyOf(put));
      this.sink(put, slot, what);
    }
  }

  /** `putIntoContainer` for the key of `set` on a Map (not a WeakMap) whose keys are typed loosely (`Map<object, boolean>`). */
  private putKey(call: Ast.CallExpression, receiver: Ast.Node): void {
    const map = this.withoutNull(this.typeAt(receiver));
    const slot = map.getSymbol()?.name === 'Map' ? this.facts.typeArguments(map)[0] : undefined;
    // (Only asked by key here, `cache.get(todo) ?? cache.set(todo, ...)`: no key of it is listed anywhere.)
    if (!slot || !this.saysNothing(slot) || this.onlyFilledHere(receiver, true)) return;
    const key = call.arguments[0]!;
    this.putLoosely.add(keyOf(key));
    this.sink(key, slot, `"${this.text(receiver)}" holds keys typed ${this.checker.typeToString(slot)}`);
  }

  /**
   * What `new Map(...)` or `new Set(...)` is made with: each value of a list written out (`[[todo.id, todo]]`), or each
   * key (`at` 0), so the advice names it, else the whole list.
   */
  private valuesMadeWith(made: Ast.NewExpression, at = 1): Ast.Expression[] {
    const k = this.kind;
    const given = made.arguments?.[0];
    if (!given) return [];
    const entries = this.skipOuter(given);
    if (entries.kind !== k.ArrayLiteralExpression) return [given];
    const set = this.text(made.expression) === 'Set';
    return (entries as Ast.ArrayLiteralExpression).elements.flatMap((element) => {
      const entry = this.skipOuter(element);
      const value = !set && entry.kind === k.ArrayLiteralExpression ? (entry as Ast.ArrayLiteralExpression).elements[at] : element;
      return value ? [value] : [];
    });
  }

  /**
   * `items.push(todo)`, `props.items.unshift(todo)`, `byId.set(todo.id, todo)` into a list, Map or Set a component or a
   * hook is given (a prop, a parameter): what reads it is where the caller made it, which the compiler does not follow
   * back to what is put in here, so TACTIQL1007. So too a function of this module, not generic, handed such a list and
   * putting data into it (`addTodo(props.items, todo)`), said at the call. (A list a function is given by the code that
   * made it is followed by the fills, see `withFills`; a generic function's puts are said at its call, `reportEscape`;
   * a reducer's state by the walk of `changeFrom`.)
   */
  private putIntoParameter(call: Ast.CallExpression, member: { receiver: Ast.Node; name?: string }, method: string): boolean {
    const puts = method === 'set' ? call.arguments.slice(1, 2) : method === 'splice' ? call.arguments.slice(2) : method === 'fill' ? call.arguments.slice(0, 1) : call.arguments;
    const put = puts.find((candidate) => this.carriedAt(candidate).length);
    const owner = put && this.namesProp(member.receiver) && this.isContainerType(this.typeAt(member.receiver)) ? this.propRooted(member.receiver) : undefined;
    if (!put || !owner) return false;
    this.reportPutIntoProp(put, owner, this.text(member.receiver), this.shortText(call));
    return true;
  }

  /** `Reflect`, as written. */
  private isReflect(receiver: Ast.Node): boolean {
    const inner = this.skipOuter(receiver);
    return inner.kind === this.kind.Identifier && (inner as Ast.Identifier).text === 'Reflect';
  }

  /** Whether a function named here may be a method that fills a list, Map or Set (`Array.prototype.push`, `push` of `const { push } = Array.prototype`). */
  private mayFill(run: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const inner = this.skipOuter(run);
    const member = this.calleeMember(inner);
    if (member?.name) return FILLERS.has(member.name);
    if (inner.kind !== k.Identifier || depth > 4) return false;
    const declaration = this.declarationOf(inner);
    if (declaration?.kind === k.BindingElement) {
      const { propertyName, name } = declaration as Ast.BindingElement;
      const taken = this.nameOfProperty((propertyName ?? name) as Ast.PropertyName);
      return !!taken && FILLERS.has(taken);
    }
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    return !!initializer && this.mayFill(initializer, depth + 1);
  }

  /** The list, Map or Set of data a filling method is taken off without being called (`rows.push`, handed on or bound). */
  private heldFiller(node: Ast.Node): Ast.Node | undefined {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.PropertyAccessExpression || !FILLERS.has((inner as Ast.PropertyAccessExpression).name.text)) return undefined;
    const receiver = (inner as Ast.PropertyAccessExpression).expression;
    return this.isFillableType(this.typeAt(receiver)) && this.holdsData(receiver) ? receiver : undefined;
  }

  /**
   * Data put into a list, Map or Set some way that names no value at the put: a method taken off it (`rows.push.bind(rows)`,
   * `todos.forEach(seen.add, seen)`) or named by a key, and a loop that assigns each item to a place in it (`for (rows[1] of todos)`).
   */
  protected checkPutsUnseen(): void {
    const { text } = this.sourceFile;
    const methods = /\.\s*(push|unshift|splice|fill|set|add)\b(?!\s*(\(|<|\?\.\s*\())/.test(text);
    const loops = /\bfor\s*(await\s*)?\(\s*(?!const\b|let\b|var\b)[^;]*?\bof\b/.test(text);
    const keyed = /\[[^\]\n]+\]\s*\(/.test(text);
    if (!methods && !loops && !keyed) return;
    const k = this.kind;
    const visit = (node: Ast.Node): void => {
      const by = keyed && node.kind === k.CallExpression ? this.skipOuter((node as Ast.CallExpression).expression) : undefined;
      if (by?.kind === k.ElementAccessExpression) {
        // `rows['push'](todo)`, or by a key that says the method.
        const { expression, argumentExpression } = by as Ast.ElementAccessExpression;
        const key = (this.typeAt(argumentExpression) as Sync.StringLiteralType).value;
        const put = typeof key === 'string' && FILLERS.has(key) && this.isFillableType(this.typeAt(expression))
          ? (node as Ast.CallExpression).arguments.find((each) => this.holdsData(this.spreadOperand(each))) : undefined;
        if (put) this.reportPutElsewhere(this.spreadOperand(put), expression, this.shortText(node));
      }
      if (node.kind === k.PropertyAccessExpression && methods) {
        const up = this.skipOuterUp(node.parent);
        const called = up.kind === k.CallExpression && same(this.skipOuter((up as Ast.CallExpression).expression), node);
        const list = called ? undefined : this.heldFiller(node);
        if (list) {
          const { name } = node as Ast.PropertyAccessExpression;
          const named = this.shortText(this.skipOuter(list));
          const held = [...new Set([...this.carriedAt(list), ...this.heldTypenames(this.typeAt(list))])].join(' | ');
          const given = name.text === 'set' ? 'key, todo' : 'todo';
          this.report('error', codes.slotNotTraceable, node,
            `"${name.text}" is taken off "${named}" here and not called (\`${this.shortText(node)}\`), so what is put into it through that function is not followed: ` +
              `the fields read of the ${held} data in "${named}" would not be fetched for it. Call it where the data is put in, in a function of its own: (${given}) => ${named}.${name.text}(${given}).`,
            { recipe: 'make-new-list' });
        }
      } else if (node.kind === k.ForOfStatement && (node as Ast.ForOfStatement).initializer.kind !== k.VariableDeclarationList) {
        const { initializer, expression } = node as Ast.ForOfStatement;
        const place = this.placeIn(initializer);
        if (place && this.holdsData(expression)) this.reportPutElsewhere(expression, (place as Ast.PropertyAccessExpression).expression, `for (${this.shortText(initializer)} of ${this.shortText(expression)})`);
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
  }

  /** The reads of this module through the props of a JSX element, which React types `any` (see `element-props.ts`). */
  private readsOfElements(): readonly ElementPropRead[] {
    return this.elementReads ??= elementPropReads(this.sourceFile, this.kind, (node) => {
      const type = this.withoutNullish(this.typeAt(node));
      const props = this.facts.propertyType(type, 'props');
      return !!props && !!(props.flags & this.host.backend.sync.TypeFlags.Any) && !!this.facts.propertySymbol(type, 'type') && !!this.facts.propertySymbol(type, 'key');
    });
  }

  readsElementProps(): boolean {
    return this.readsOfElements().length > 0;
  }

  private elementReads?: readonly ElementPropRead[];

  private propsOfData?: ReadonlySet<string>;

  /** The names of the props an element written in this module is given schema data as. */
  dataProps(): ReadonlySet<string> {
    return this.propsOfData ??= dataProps(this.sourceFile, this.kind, (value) => this.holdsData(value));
  }

  /**
   * TACTIQL1001 for data read through an element's props (`tab.props.todo.text`), by the name of a prop some element is
   * given data as: one of this module here, one of another where the whole project is checked (`given`, see `orphanReads`).
   */
  elementPropErrors(given?: ReadonlySet<string>): Diagnostic[] {
    const reads = this.readsOfElements();
    if (!reads.length) return [];
    const own = this.dataProps();
    const said = (names: ReadonlySet<string>, name: string | undefined) => (name === undefined ? names.size > 0 : names.has(name));
    return reads.filter(({ name }) => (given ? !said(own, name) && said(given, name) : said(own, name))).map(({ node, name }) => {
      const text = this.shortText(node);
      return this.diagnostic('error', codes.untraceable, node.getStart(this.sourceFile), node.end,
        `Cannot tell where "${text}" comes from: it is read of the props of a JSX element, which are typed any, and the compiler does not follow them to what the element is given` +
          `${name === undefined ? '' : ` (<... ${name}={...} />)`}, so what is read of it here is not added to the query. ` +
          'Read the data itself: keep it beside the element ({ todo, element: <Tab todo={todo} /> }), or go through the list the elements are made from.',
        { recipe: 'read-beside-the-element' });
    });
  }

  /** The element or member an assignment target sets, itself or in a pattern (`rows[1]`, `[rows[1]]`). */
  private placeIn(target: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const inner = this.skipOuter(target);
    if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return inner;
    if (inner.kind !== k.ArrayLiteralExpression && inner.kind !== k.ObjectLiteralExpression) return undefined;
    let found: Ast.Node | undefined;
    inner.forEachChild((child) => {
      found ??= this.placeIn(child.kind === k.PropertyAssignment ? (child as Ast.PropertyAssignment).initializer : child);
    });
    return found;
  }

  /**
   * `sections[0].rows.push(todo)`, `(todos as Todo[]).push(todo)`, `produce(todos, (draft) => { draft.push(todo); })`: data put
   * into a list, Map or Set that something else may read, where the compiler does not follow that read to what is put in
   * (see `fillsFollowed`): TACTIQL1007 at the data.
   */
  private putElsewhere(call: Ast.CallExpression, receiver: Ast.Node, puts: readonly Ast.Node[]): void {
    const put = puts.map((each) => this.spreadOperand(each)).find((each) => this.holdsData(each));
    if (!put || !this.isContainerType(this.typeAt(receiver)) || this.fillsFollowed(receiver)) return;
    this.reportPutElsewhere(put, receiver, this.shortText(call));
  }

  /** Whether a value is schema data, or an object the code makes that holds some (`{ todo, open: false }`). */
  private holdsData(value: Ast.Node): boolean {
    return this.carriedAt(value).length > 0 || this.heldTypenames(this.typeAt(value)).length > 0;
  }

  private reportPutElsewhere(put: Ast.Node, receiver: Ast.Node, how: string): void {
    const list = this.shortText(this.skipOuter(receiver));
    const held = this.carriedAt(put).length ? this.carriedAt(put) : this.heldTypenames(this.typeAt(put));
    const root = this.chainStart(receiver);
    const declared = root.kind === this.kind.Identifier ? this.declarationOf(root)?.getSourceFile() : undefined;
    const [where, advice] = declared && declared !== this.sourceFile
      ? [`which ${basename(declared.fileName)} declares and any module may read`, 'Make it in the function that reads it, or keep ids in it']
      : ['which something else may read, under another name or through an object that holds it', this.isListValue(receiver)
        ? `Make a new list instead ([...${list}, ${this.shortText(put)}]) and read that` : 'Put it into one made in this function and held in a const, and read that'];
    this.report('error', codes.slotNotTraceable, put,
      `${held.join(' | ')} data is put into "${list}" here (\`${how}\`), ${where}: what is read of it there is not followed back to what is put in, ` +
        `so its fields would not be fetched. ${advice}.`,
      { recipe: 'make-new-list' });
  }

  /**
   * Whether what is put into a container is followed to everything that reads it: one this code makes and holds by a name
   * (`const rows = todos.filter(...)`, see `withFills`), a member of an object made there (`acc.open`), a list kept in one
   * (`byKind.get(key)!`), the accumulator of a `reduce`, or what a function of this module is given (its calls are checked,
   * see `handedPropList`). `within`: only what is made in that function, for what it returns.
   */
  private fillsFollowed(node: Ast.Node, within?: FnNode, depth = 0): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (depth > 8) return false;
    if (depth === 0 && this.ofReducer(inner)) return true;
    const on = (next: Ast.Node, fn = within) => this.fillsFollowed(next, fn, depth + 1);
    if (this.isContainer(inner)) return true;
    switch (inner.kind) {
      case k.ConditionalExpression:
        return on((inner as Ast.ConditionalExpression).whenTrue) && on((inner as Ast.ConditionalExpression).whenFalse);
      case k.BinaryExpression: {
        // `m.get(key) ?? []`, `(byKind[key] ??= [])`.
        const { left, right, operatorToken } = inner as Ast.BinaryExpression;
        if (operatorToken.kind === k.CommaToken) return on(right);
        return on(left) && (on(right) || this.isAssignment(inner));
      }
      case k.ElementAccessExpression: {
        const { expression } = inner as Ast.ElementAccessExpression;
        return this.heldInHook(inner) || this.madeMember(expression) || (this.ownLists(expression) && on(expression));
      }
      case k.PropertyAccessExpression: {
        const { expression, name } = inner as Ast.PropertyAccessExpression;
        const holder = this.skipOuter(expression);
        // (A ref's, a state's or a reducer's: said where it is read, TACTIQL1001. An object of a class: so too.)
        return holder.kind === k.ThisKeyword || this.heldInHook(holder) || this.madeMember(holder, name.text) ||
          // `(byKind.open ??= []).push(todo)` of a record.
          (this.isRecordType(this.typeAt(holder)) && on(holder));
      }
      case k.CallExpression: {
        const member = this.calleeMember((inner as Ast.CallExpression).expression);
        if (member?.name === 'get') return this.ownLists(member.receiver) && on(member.receiver);
        const memo = this.hookName((inner as Ast.CallExpression).expression) === 'useMemo' ? (inner as Ast.CallExpression).arguments[0] : undefined;
        const callee = this.skipOuter(memo ?? (inner as Ast.CallExpression).expression);
        const fn = this.isFunctionLiteral(callee) ? callee as FnNode : this.ownFunction(callee);
        const returned = fn && this.returnsOf(fn);
        return !!returned?.length && returned.every((each) => on(each, fn));
      }
      case k.Identifier: {
        const declaration = this.declarationOf(inner);
        if (!declaration || declaration.getSourceFile() !== this.sourceFile) return false;
        if (declaration.kind === k.Parameter && this.keptFrom(inner, declaration.parent!)) return false;
        if (within && !(declaration.pos >= within.pos && declaration.end <= within.end)) return false;
        return this.fillsFollowedOf(declaration, on);
      }
      default:
        return false;
    }
  }

  /**
   * Whether a member of an object is a list made where the object is: `acc.open`, `acc[done ? 'done' : 'open']` of
   * `const acc = { open: [], done: [] }`, or of the object a `reduce` starts from. Without a name, each list of it.
   */
  private madeMember(holder: Ast.Node, name?: string): boolean {
    const k = this.kind;
    const inner = this.skipOuter(holder);
    const declaration = inner.kind === k.Identifier ? this.declarationOf(inner) : undefined;
    if (declaration?.getSourceFile() !== this.sourceFile) return false;
    const start = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer
      : declaration.kind === k.Parameter && this.isReduceAccumulator(declaration as Ast.ParameterDeclaration, true)
        ? (this.skipOuterUp(declaration.parent!.parent) as Ast.CallExpression).arguments[1] : undefined;
    const literal = start && this.skipOuter(start);
    if (literal?.kind !== k.ObjectLiteralExpression || !(literal as Ast.ObjectLiteralExpression).properties.length) return false;
    // (`{ open }` of `const open = []`: under the name it has there, see `fillsOf`.)
    const made = (property: Ast.Node) => property.kind === k.ShorthandPropertyAssignment ||
      (property.kind === k.PropertyAssignment && this.isContainer((property as Ast.PropertyAssignment).initializer));
    const members = (literal as Ast.ObjectLiteralExpression).properties.filter((each) => each.kind === k.SpreadAssignment || name === undefined || this.nameOfProperty(each.name) === name);
    return members.length > 0 && members.every(made);
  }

  /** Whether the lists in a container are made there (`[[...open], []]`), none another name holds too (`[open, done]`), whose reads are its own. */
  private ownLists(container: Ast.Node): boolean {
    const k = this.kind;
    let made = this.skipOuter(container);
    if (made.kind === k.Identifier) {
      const declaration = this.declarationOf(made);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || !(declaration as Ast.VariableDeclaration).initializer) return true;
      made = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
    }
    const own = (node: Ast.Node): boolean => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.every(own);
      // (`new Map(kept)`: the lists of `kept`, filled through either, see `fillsOf`.)
      if (inner.kind === k.NewExpression) return ((inner as Ast.NewExpression).arguments ?? []).every((each) => this.skipOuter(each).kind === k.Identifier || own(each));
      return inner.kind !== k.Identifier || !this.isContainerType(this.typeAt(inner));
    };
    return (made.kind !== k.ArrayLiteralExpression && made.kind !== k.NewExpression) || own(made);
  }

  /** `fillsFollowed` for what a name is declared as. */
  private fillsFollowedOf(declaration: Ast.Node, on: (next: Ast.Node, within?: FnNode) => boolean): boolean {
    const k = this.kind;
    if (declaration.kind === k.VariableDeclaration) {
      const { initializer, parent } = declaration as Ast.VariableDeclaration;
      // `for (const list of byKind.values()) list.push(todo)`
      if (parent?.parent?.kind === k.ForOfStatement) return this.takenOutOf((parent.parent as Ast.ForOfStatement).expression, on);
      const written = this.writesOf((declaration as Ast.VariableDeclaration).name);
      return (!initializer || this.isNullish(initializer) || this.heldInHook(initializer) || on(initializer)) &&
        written.every((write) => write.kind === 'other' || (write.kind === 'value' && on(write.node)));
    }
    if (declaration.kind === k.BindingElement) {
      let at: Ast.Node = declaration;
      while (at.kind === k.BindingElement) at = at.parent!.parent!;
      if (at.kind === k.Parameter) return this.parameterFollowed(at as Ast.ParameterDeclaration, on, true);
      if (at.parent?.parent?.kind === k.ForOfStatement) return this.takenOutOf((at.parent.parent as Ast.ForOfStatement).expression, on);
      const source = (at as Ast.VariableDeclaration).initializer;
      if (!source) return false;
      if (this.heldInHook(source)) return true;
      const made = this.skipOuter(source);
      // `const [open, done] = [todos.filter(...), []]`: each list is made there.
      if (made.kind === k.ArrayLiteralExpression) return (made as Ast.ArrayLiteralExpression).elements.every((each) => this.isContainer(each));
      const fn = made.kind === k.CallExpression ? this.ownFunction((made as Ast.CallExpression).expression) : undefined;
      const returned = fn && this.returnsOf(fn).map((each) => this.skipOuter(each));
      return !!returned?.length && returned.every((each) => each.kind === k.ArrayLiteralExpression
        ? (each as Ast.ArrayLiteralExpression).elements.every((item) => on(item, fn))
        : each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.every((property) =>
          property.kind === k.PropertyAssignment ? !this.isContainerType(this.typeAt((property as Ast.PropertyAssignment).initializer)) || on((property as Ast.PropertyAssignment).initializer, fn)
            : property.kind === k.ShorthandPropertyAssignment && (!this.isContainerType(this.typeAt(property.name!)) || on(property.name!, fn))));
    }
    return declaration.kind === k.Parameter && this.parameterFollowed(declaration as Ast.ParameterDeclaration, on, false);
  }

  /** Whether a list is a part of what a `useReducer` hands its reducer (its state, an action), under any name: `changeFrom` says what is put into it. */
  private ofReducer(value: Ast.Node): boolean {
    for (let at = value.parent; at; at = at.parent) if (this.isFnNode(at) && this.reducerSite(at as FnNode)) return true;
    return false;
  }

  /** What a chain of members starts at (`state` of `state.groups[0].rows`). */
  private chainStart(value: Ast.Node): Ast.Node {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    return root;
  }

  /**
   * Whether a value is what a hook keeps across renders (a ref, a state): what is put into it is said where it is read
   * (TACTIQL1001). Not what a context gives: its readers are followed to what its providers are given, and a list one of
   * them puts data into (`useContext(Rows).push(todo)`) is the others' too.
   */
  private heldInHook(value: Ast.Node): boolean {
    const k = this.kind;
    let root = this.chainStart(value);
    if (root.kind === k.Identifier) {
      let declaration: Ast.Node | undefined = this.declarationOf(root);
      while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
      const initializer = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile() === this.sourceFile ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return false;
      root = this.chainStart(initializer);
    }
    const hook = root.kind === k.CallExpression ? this.stateHook((root as Ast.CallExpression).expression) : undefined;
    return !!hook && hook !== 'useContext';
  }

  /** Whether a use of a parameter is in a function its own function keeps or hands out (`return { add(todo) { rows.push(todo); } }`), not a callback a call there runs. */
  private keptFrom(use: Ast.Node, owner: Ast.Node): boolean {
    for (let at = use.parent; at && !same(at, owner); at = at.parent) {
      if (this.isFnNode(at) && this.skipOuterUp(at.parent).kind !== this.kind.CallExpression) return true;
    }
    return false;
  }

  /** The lists a loop or a callback takes out of a container: the container's own (see `takenOut`). */
  private takenOutOf(node: Ast.Node, on: (next: Ast.Node) => boolean): boolean {
    const inner = this.skipOuter(node);
    const member = inner.kind === this.kind.CallExpression ? this.calleeMember((inner as Ast.CallExpression).expression) : undefined;
    if (!member?.name) return this.ownLists(inner) && on(inner);
    if (this.text(member.receiver) === 'Object' && (member.name === 'values' || member.name === 'entries')) return on((inner as Ast.CallExpression).arguments[0]!);
    return SAME_ITEMS.has(member.name) && on(member.receiver);
  }

  private parameterFollowed(parameter: Ast.ParameterDeclaration, on: (next: Ast.Node) => boolean, taken: boolean): boolean {
    const k = this.kind;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn)) return false;
    if (this.isReduceAccumulator(parameter)) return true;
    const around = this.skipOuterUp(fn.parent);
    if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && around.kind === k.CallExpression) {
      // `byKind.forEach((list) => list.push(todo))`
      const member = this.calleeMember((around as Ast.CallExpression).expression);
      return !!member?.name && ITEM_CALLBACKS.has(member.name) && same(fn.parameters[0], parameter) && this.isContainerType(this.typeAt(member.receiver)) &&
        this.takenOutOf(member.receiver, on);
    }
    // A function of this module given the list itself: what its calls give it is checked there. One given an object that
    // holds the list (`function add({ rows }, todo)`) is not followed.
    return !taken && parameter.name.kind === k.Identifier && !!this.functionName(fn as FnNode);
  }

  /**
   * `addTodo(props.items, todo)`, `addTodo(todos as Todo[], todo)`: a function of the project, not generic, that puts data
   * into the list it is given there, where that is a prop or a list something else may read (see `fillsFollowed`).
   */
  protected handedPropList(call: Ast.CallExpression): void {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier || !call.arguments.length) return;
    const name = (callee as Ast.Identifier).text;
    const own = this.fillingFunctions().has(name);
    // (Another module's function: only where it is handed a list of data that can be filled and is not made here.)
    if (!own && !this.importedFrom(name)) return;
    const loose = own ? call.arguments : call.arguments.filter((argument) => this.listLike(argument) && this.isFillableType(this.typeAt(argument)) &&
      this.carriedAt(argument).length > 0 && (!this.fillsFollowed(argument) || (this.isContainer(argument) && this.holdsData(call))));
    if (!loose.length) return;
    const fn = own ? this.ownFunction(call.expression) : this.calleeBodies(call)[0];
    if (!fn?.body || fn.typeParameters?.length) return;
    for (const [index, argument] of call.arguments.entries()) {
      const parameter = fn.parameters[index];
      if (!loose.includes(argument) || !parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken || !this.isContainerType(this.typeAt(argument))) continue;
      const prop = own && this.namesProp(argument) && !!this.propRooted(argument);
      // (A list made in the call itself and given back, `const all = add([...todos], extra)`: no name holds it to follow.)
      const unnamed = this.isContainer(argument) && this.holdsData(call);
      if (!prop && own && !unnamed && this.fillsFollowed(argument)) continue;
      const found = this.putsInto(fn, parameter).find((put) => own ? put.arguments.some((value) => this.holdsData(this.spreadOperand(value))) : put.arguments.length);
      if (!found) continue;
      if (prop) this.reportPutIntoProp(argument, fn, this.text(argument), this.shortText(found));
      else this.reportPutElsewhere(argument, argument, `${this.shortText(found)}\` in \`${name}`);
    }
  }

  /** By the syntax alone: whether an argument may name a list (`rows`, `todos as Todo[]`, `props.rows`, `getRows()`). */
  private listLike(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(inner.kind);
  }

  /** The names of the functions of this module that put something into a parameter of theirs, by the syntax alone. */
  private fillingFunctions(): ReadonlySet<string> {
    if (this.fillers) return this.fillers;
    const k = this.kind;
    const found = new Set<string>();
    this.fillers = found;
    if (this.sourceFile.text.search(FILLER_CALLS) < 0) return found;
    const visit = (node: Ast.Node): void => {
      const into = node.kind === k.CallExpression ? this.calleeMember((node as Ast.CallExpression).expression) : undefined;
      const receiver = into?.name && FILLERS.has(into.name) ? this.skipOuter(into.receiver) : undefined;
      if (receiver?.kind === k.Identifier) {
        const { text } = receiver as Ast.Identifier;
        for (let at = node.parent; at; at = at.parent) {
          if (!this.isFnNode(at) || !(at as FnNode).parameters.some((parameter) => parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === text)) continue;
          const name = this.functionName(at as FnNode);
          if (name) found.add(name);
          break;
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return found;
  }

  /** The calls in a function that put something into the container a parameter of it is (`list.push(todo)`). */
  private putsInto(fn: FnNode, parameter: Ast.ParameterDeclaration): Ast.CallExpression[] {
    const k = this.kind;
    const { text } = parameter.name as Ast.Identifier;
    const found: Ast.CallExpression[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression) {
        const into = this.calleeMember((node as Ast.CallExpression).expression);
        const receiver = into?.name && FILLERS.has(into.name) ? this.skipOuter(into.receiver) : undefined;
        if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === text && same(this.declarationOf(receiver), parameter)) found.push(node as Ast.CallExpression);
      }
      node.forEachChild(visit);
    };
    visit(fn.body!);
    return found;
  }

  private reportPutIntoProp(at: Ast.Node, fn: FnNode | undefined, list: string, put: string): void {
    const owner = (fn && this.functionName(fn)) ?? 'this function';
    this.report('error', codes.slotNotTraceable, at,
      `"${owner}" puts data into "${list}" (\`${put}\`), a list its caller passes in: what reads it is where the caller made it, ` +
        'which the compiler does not follow back to what is put in here, so its fields are not fetched. Take a function that adds it where ' +
        'the list is made instead (`onAdd={(todo) => setItems([...items, todo])}` in the caller), or keep the id.',
      { recipe: 'add-where-made' });
  }

  /** The function of this module a callee names: a function declaration, or a `const` of a function written out. */
  private ownFunction(callee: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(callee);
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.getSourceFile() !== this.sourceFile) return undefined;
    if (declaration.kind === k.FunctionDeclaration) return declaration as FnNode;
    const initializer = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    return initializer && this.isFunctionLiteral(this.skipOuter(initializer)) ? this.skipOuter(initializer) as FnNode : undefined;
  }

  /**
   * By the syntax alone, before the checker is asked: whether a value names (`items`, `props.items`) a parameter of the
   * component or hook it is written in, not hidden by a parameter of a function between.
   */
  private namesProp(value: Ast.Node): boolean {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind !== k.Identifier) return false;
    const text = (root as Ast.Identifier).text;
    const binds = (name: Ast.Node | undefined): boolean => !name ? false : name.kind === k.Identifier ? (name as Ast.Identifier).text === text
      : (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) &&
        (name as Ast.ObjectBindingPattern).elements.some((element) => element.kind === k.BindingElement && binds((element as Ast.BindingElement).name));
    for (let at = root.parent; at; at = at.parent) {
      if (!this.isFnNode(at)) continue;
      if ((at as FnNode).parameters.some((parameter) => binds(parameter.name))) return /^(?:[A-Z]|use[A-Z])/.test(this.functionName(at as FnNode) ?? '');
    }
    return false;
  }

  /**
   * Whether a value is a parameter of a component or a hook of this module, or a part of one (`items` of `({ items })`,
   * `props.items`): what its caller passes in, by a prop or an argument.
   */
  private propRooted(value: Ast.Node): FnNode | undefined {
    const k = this.kind;
    let root = this.skipOuter(value);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind !== k.Identifier) return undefined;
    let parameter: Ast.Node | undefined = this.declarationOf(root);
    if (parameter?.getSourceFile() !== this.sourceFile) return undefined;
    while (parameter && parameter.kind === k.BindingElement) parameter = parameter.parent?.parent;
    const fn = parameter?.kind === k.Parameter ? parameter.parent : undefined;
    if (!fn || !this.isFnNode(fn)) return undefined;
    // (A callback written where it is passed gets what that call gives it.)
    const around = this.skipOuterUp(fn.parent);
    if ((fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) && (around.kind === k.CallExpression || around.kind === k.NewExpression ||
        around.kind === k.JsxExpression)) return undefined;
    return /^(?:[A-Z]|use[A-Z])/.test(this.functionName(fn) ?? '') ? fn : undefined;
  }

  private spreadOperand(node: Ast.Node): Ast.Node {
    return node.kind === this.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node;
  }

  /**
   * Whether a container typed loosely (a Map, Set or list of any, unknown or object) is one no value is read out of: a
   * `const` or `let` of this module, not exported, made there (`new Set()`, `[]`, `{ cache: new Map() }`), each use of
   * which, through the same members as `receiver`, puts into it or asks it without taking a value out (`has`, `delete`,
   * `clear`, `size`, `length`; with `keys`, `get` too). A value read out of it (`get`, iteration, an index, it handed on or exported) is typed
   * so that nothing says what is read of it, so the compiler cannot follow that read to what is put in.
   */
  private onlyFilledHere(receiver: Ast.Node, keys = false): boolean {
    const k = this.kind;
    const path: string[] = [];
    let root = this.skipOuter(receiver);
    while (root.kind === k.PropertyAccessExpression) {
      path.unshift((root as Ast.PropertyAccessExpression).name.text);
      root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    }
    if (root.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(root);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile) return false;
    const variable = declaration as Ast.VariableDeclaration;
    const statement = variable.parent?.parent;
    if (variable.name.kind !== k.Identifier || !variable.initializer ||
        (statement?.kind === k.VariableStatement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) ||
        !(this.isContainer(variable.initializer) || this.skipOuter(variable.initializer).kind === k.ObjectLiteralExpression)) return false;
    const symbol = this.checker.getSymbolAtLocation(variable.name);
    if (!symbol) return false;
    // (For its keys, `get` gives a value out, not a key.)
    const asks = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add', 'has', 'delete', 'clear', ...keys ? ['get'] : []]);
    for (const handle of this.referencesTo(symbol)) {
      const reference = handle.resolve();
      if (!reference || same(reference, variable.name)) continue;
      let at: Ast.Node = reference;
      for (const step of path) {
        const access = this.skipOuterUp(at.parent);
        if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== step) return false;
        at = access;
      }
      let outer = at;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const access = outer.parent;
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, outer)) return false;
      const name = (access as Ast.PropertyAccessExpression).name.text;
      if (name === 'size' || name === 'length') continue;
      const call = access.parent;
      if (!asks.has(name) || call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, access)) return false;
    }
    return true;
  }

  protected isLoose(expected: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.constraintOf(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Never | TypeFlags.NonPrimitive | TypeFlags.TypeParameter)) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return false;
    return !(type.flags & TypeFlags.Object);
  }

  /** Whether a value of the type may be `undefined`. */
  protected allowsUndefined(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).some((each) => each.flags & TypeFlags.Undefined);
  }

  /**
   * Selects on schema data what a structural type can read: each of its properties
   * that is a field of the data, recursing into object-typed properties with the
   * field's selections (through lists and nullability). A list's targets are those
   * of its items, so arrays in the expected type are looked through.
   */
  protected selectExpected(targets: readonly Target[], expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth: number, listDepth = 0,
    via: readonly string[] = []): void {
    const { TypeFlags } = this.host.backend.sync;
    if (depth > 8) {
      // (Under TACTIQL1352, a package's type that reads every field: its fix, the fields handed as a plain object, is the one.)
      const start = site.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
      this.report('error', codes.structuralDepth, site,
        `The type "${this.text(site)}" is passed as nests deeper than the compiler follows (it may be recursive). ` +
        'Pass it to a function or component that takes the schema type itself (it gets a fragment), or use a type that stops nesting.');
      return;
    }
    // Not `getNonNullableType`: that turns a type parameter into `T & {}`.
    const type = this.constraintOf(expected);
    // `any` below the type of the place (`Promise<any>`, `{ labels: any }`): the data there is read untyped (TACTIQL1160).
    if (depth > 0 && unseen === undefined && type.flags & TypeFlags.Any && targets.length && !this.anyQuietPlace(site)) {
      this.anyInside(site);
      return;
    }
    if (this.isLoose(type)) return;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.selectExpected(targets, member, site, unseen, depth, listDepth, via);
      return;
    }
    const memo = `${targets.map((target) => this.setId(target.set)).join(',')}:${type.id}`;
    if (this.selectedExpected.has(memo)) return;
    this.selectedExpected.add(memo);

    // Lists select on their items: TypeScript only lets lists go where arrays are expected.
    if (this.facts.isList(type)) {
      for (const element of this.listItemTypes(type)) {
        this.selectExpected(targets, element, site, unseen, depth + 1, listDepth + 1, via);
      }
      return;
    }
    const typenames = [...new Set(targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    const direct = this.facts.direct(type);
    if (direct.length && unseen === undefined) return; // stays schema data, traced where it is read
    if (direct.length === 1 && via.length && !unseen!.endsWith('.') && !targets.some((target) => this.schema.isAbstract(target.set.type))) {
      // A member of a type of some fields (`todo: Pick<Todo, 'text' | 'author'>`) that is the whole schema object: what is
      // read of it is what that type does not say. Not for a member of a union or interface (`result: SearchResult`): a
      // Pick of one of its types is no fix there.
      const member = [this.text(site), ...via].join('.');
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct[0]} data passed as "${this.text(site)}": ${unseen}. "${member}" is the whole ${direct[0]} ` +
        `there: type it with only the fields read of it, like ${via.at(-1)}: ${this.pickHint(direct[0])} with each field it reads in place of ` +
        '<field>, or pass the data to a component or function defined in this project.', { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // Data of a union or interface (`result: SearchResult`): named as such, and typed by what is read of each type it can be,
    // or narrowed where it is passed; a Pick of one of its types is not its type.
    const abstract = direct.length ? targets.map((target) => target.set.type).find((name) => this.schema.isAbstract(name)) : undefined;
    if (abstract) {
      const possible = this.schema.possibleTypes(abstract);
      const picks = possible.slice(0, 3).map((name) => this.pickHint(name)).join(' | ') + (possible.length > 3 ? ' | ...' : '');
      const recipe = this.unseenRecipe(unseen!);
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${abstract} data passed as "${this.text(site)}": ${unseen}` +
        (unseen!.endsWith('.') ? '' : `. ${abstract} can be any of ${possible.join(', ')}: pass it to a component or function defined in this ` +
          `project, or type the parameter with the fields it reads of each, like ${picks} with each field it reads in place of <field>, ` +
          'or narrow it by __typename where it is passed ' +
          'and type the parameter with the fields it reads of that type.'),
        { recipe: recipe === 'type-with-fields' ? 'type-each-type' : recipe });
      return;
    }
    if (direct.length) {
      this.report('error', codes.slotNotTraceable, site,
        `Cannot see what reads the ${direct.join(' | ')} data passed as "${this.text(site)}": ${unseen}` +
        // A reason that says what to do (a higher-order component) is the whole message.
        (unseen!.endsWith('.') ? '' : '. Pass it to a component or function defined in this project, or type the parameter with only the fields it reads, ' +
          `like ${this.pickHint(direct[0])} (a callback prop: (value: ${this.pickHint(direct[0])}) => void) with each field it reads in place ` +
          'of <field>, or pass the id.'),
        { recipe: this.unseenRecipe(unseen!) });
      return;
    }
    // A container made of the data (`new Map(todos.map(...))`, `Object.fromEntries(...)`; see `boxedTargets`) typed by
    // where it is written (`Map<string, { text: string }>`, `Record<string, { text: string }>`): what it holds is read.
    const { ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      const places = this.dataArguments(type);
      for (const argument of this.facts.typeArguments(type)) {
        // (`Iterable<T, any, any>`: an `any` that holds no data is no place of it.)
        if (argument.flags & TypeFlags.Any && !places.includes(argument)) continue;
        this.selectExpected(targets, argument, site, unseen, depth + 1, 0, via);
      }
    }
    const properties = this.checker.getPropertiesOfType(type);
    const indexes = this.checker.getIndexInfosOfType(type);
    // A type that can consume any field. Direct indexed reads of a project helper were handled at its call.
    if (!properties.length && indexes.some((info) => !this.holdsObjects(info.valueType, 0))) {
      // A record of rows (`Object.entries(byId)`) exposes its own keys. Only an
      // actual schema object can lose field reads here, including each item when
      // an array of schema objects is assigned to an array of unbounded records.
      let source: Sync.Type | undefined = this.typeAt(site);
      for (let level = 0; level < listDepth && source; level++) {
        source = this.checker.getIndexTypeOfType(this.withoutNullish(source), this.host.backend.sync.IndexKind.Number);
      }
      if (source && this.facts.direct(source).length) this.serialized.push({ expression: site, targets, keyed: true });
      // The items of a list read through index values typed `any` (`todo.steps as Partial<any>`): TACTIQL1160.
      else if (unseen === undefined && source && this.facts.isList(this.withoutNullish(source)) && indexes.some((info) => this.anyStands(info.valueType)) &&
        !this.anyQuietPlace(site)) this.anyInside(site);
      return;
    }
    for (const info of indexes) this.selectExpected(targets, info.valueType, site, unseen, depth + 1, 0, via);
    if (!properties.length) return;
    const types = this.facts.typesOfSymbols(properties);
    properties.forEach((property, index) => {
      const name = property.name;
      const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
      if (!definition) {
        if (name === '__typename') this.selectField(targets, typenames, name, site, undefined, property);
        else if (!this.schema.isFieldName(name) && this.allowsUndefined(types[index]!)) this.ownFields.add(name);
        return;
      }
      if (definition.args.length && !readableWithout(definition)) {
        // (Where TACTIQL1352 stands over it, a package's type that reads every field, `defaultValues: DeepPartial<T>`, the fix
        // is the fields handed as a plain object, said there; calling a field here is not one the user can make.)
        const start = site.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.libraryAny && diagnostic.start <= start && site.end <= diagnostic.end)) return;
        // A type of some of a schema type's fields (`Omit<User, 'id'>`) that includes it: said of the type the reader wrote.
        const projected = direct.length ? undefined : this.projectedFrom(properties);
        if (projected) {
          this.report('error', codes.structuralArguments, site, this.argumentsInTypeMessage(site, type, name, projected, {}), { recipe: 'pick-what-is-read' });
          return;
        }
        this.report('error', codes.structuralArguments, site,
          `"${this.text(site)}" is passed where "${name}" is read as a plain property, but ${name} takes arguments. ` +
          `Call ${name}({ ... }) here and pass the result instead.`, { recipe: 'call-and-pass' });
        return;
      }
      const child = this.selectField(targets, typenames, name, site, undefined, property);
      if (child.length) this.selectExpected(child, types[index]!, site, unseen, depth + 1, 0, [...via, name]);
    });
  }

  private setId(set: SelectionSet): number {
    let id = this.setIds.get(set);
    if (id === undefined) this.setIds.set(set, (id = this.setIds.size));
    return id;
  }

  /**
   * `holder.todo = todo`: reads of the property cannot be followed back to this
   * assignment (an object can be written anywhere), so it is a sink typed as the property.
   */
  protected storeInProperty(store: Ast.BinaryExpression): void {
    const pattern = this.skipOuter(store.left);
    if (pattern.kind === this.kind.ArrayLiteralExpression || pattern.kind === this.kind.ObjectLiteralExpression) {
      this.storeInPattern(pattern as Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, store.right);
      return;
    }
    const carried = this.carriedAt(store.right);
    if (!carried.length && !this.mayHoldSchema(store.right)) return;
    const target = this.skipOuter(store.left);
    // `list[i] = todo` into a list the code makes here: what reads the list is followed to it (see withFills),
    // or into the accumulator of a `reduce` that starts from one (`acc[todo.id] = todo`).
    if (target.kind === this.kind.ElementAccessExpression) {
      const declaration = this.declarationOf(this.skipOuter((target as Ast.ElementAccessExpression).expression));
      if (declaration?.kind === this.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
          declaration.getSourceFile().fileName === this.sourceFile.fileName && this.isContainer((declaration as Ast.VariableDeclaration).initializer!)) return;
      if (declaration?.kind === this.kind.Parameter && this.isReduceAccumulator(declaration as Ast.ParameterDeclaration)) return;
    }
    // `ref.current = todo` of a ref the compiler follows (see `heldRef`): what is read through the ref is selected where it is read.
    if (target.kind === this.kind.PropertyAccessExpression && (target as Ast.PropertyAccessExpression).name.text === 'current') {
      const ref = this.declarationOf(this.skipOuter((target as Ast.PropertyAccessExpression).expression));
      if (ref?.kind === this.kind.VariableDeclaration && this.heldRef(ref as Ast.VariableDeclaration)) return;
    }
    const expected = this.typeAt(target);
    const where = `"${this.text(target)}" is a property, and reads of a property cannot be followed back to what is assigned to it`;
    if (carried.length && this.facts.carried(expected).length) {
      this.report('error', codes.slotNotTraceable, store.right,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: ${where}. ${this.storageHint()}`, { recipe: 'keep-the-id' });
      return;
    }
    this.sink(store.right, expected, where);
  }

  /**
   * `[rows[0], holder.picked] = [first, second]`, `({ todo: holder.picked } = found)`: each member it sets, as one set by
   * itself is. Items of one list put in another order (`[rows[i], rows[j]] = [rows[j], rows[i]]`) stay its own.
   */
  private storeInPattern(pattern: Ast.ArrayLiteralExpression | Ast.ObjectLiteralExpression, source: Ast.Node): void {
    const k = this.kind;
    const given = this.skipOuter(source);
    const parts = pattern.kind === k.ArrayLiteralExpression
      ? (pattern as Ast.ArrayLiteralExpression).elements.map((target, index) => ({ target: target as Ast.Node, value: given.kind === k.ArrayLiteralExpression ? (given as Ast.ArrayLiteralExpression).elements[index] : undefined }))
      : (pattern as Ast.ObjectLiteralExpression).properties.flatMap((property) => (property.kind === k.PropertyAssignment ? [{ target: (property as Ast.PropertyAssignment).initializer as Ast.Node, value: undefined }] : []));
    for (const { target, value } of parts) {
      let into = this.skipOuter(target);
      if (into.kind === k.BinaryExpression) into = this.skipOuter((into as Ast.BinaryExpression).left);
      if (into.kind === k.ArrayLiteralExpression || into.kind === k.ObjectLiteralExpression) {
        this.storeInPattern(into as Ast.ArrayLiteralExpression, value ?? source);
        continue;
      }
      if (into.kind !== k.ElementAccessExpression && into.kind !== k.PropertyAccessExpression) continue;
      const list = (node: Ast.Node) => this.text((this.skipOuter(node) as Ast.ElementAccessExpression).expression);
      const from = value && this.skipOuter(value);
      if (from?.kind === into.kind && into.kind === k.ElementAccessExpression && list(from) === list(into)) continue;
      const carried = this.carriedAt(value ?? into);
      if (!carried.length) continue;
      this.report('error', codes.slotNotTraceable, value ?? source,
        `Cannot see what reads the ${carried.join(' | ')} data assigned here: "${this.text(into)}" is set by a pattern, and reads of it cannot be followed back to what is assigned to it. ${this.storageHint()}`,
        { recipe: 'keep-the-id' });
    }
  }

  /** The function of lodash a call is of (`fill` of `_.fill(rows, todo)`), not of lodash/fp, whose functions write into nothing. */
  private lodashCall(call: Ast.CallExpression): string | undefined {
    const from = this.isExternalCall(call) ? this.signatureOf(call).declaration : undefined;
    if (!from || !/[\\/]lodash[^\\/]*[\\/](?!fp)/.test(from.path)) return undefined;
    const name = (from.resolve() as { name?: Ast.Node } | undefined)?.name;
    // (A function held in a const, `fill: LoDashStatic['fill']` of @types/lodash-es: as the call names it.)
    return name ? this.foreignText(name) : this.calleeMember(call.expression)?.name ?? this.shortText(call.expression);
  }

  /**
   * `Object.assign(holder, ...)`, also under another name (`const { assign } = Object`), and a library's call declared to
   * give back its first argument with the others merged into it (lodash's `assign`, `merge`, `defaults`: `TObject &
   * TSource`). lodash's write into it; another library's does where the result is thrown away, and may be a copy where it
   * is used (ramda's `mergeRight`), followed where that is read.
   */
  private mergesOnto(call: Ast.CallExpression): boolean {
    const k = this.kind;
    if (call.arguments.length < 2) return false;
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'assign' || member?.name === 'defineProperties') && this.isGlobalObject(member.receiver, 'Object')) return true;
    if ([k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(this.skipOuter(call.arguments[0]!).kind)) return false;
    if (!this.lodashCall(call) && !(this.skipOuterUp(call.parent).kind === k.ExpressionStatement && this.isExternalCall(call))) return false;
    const from = this.signatureOf(call).declaration;
    if (!from) return false;
    const resolved = from.resolve();
    if (!resolved) return false;
    const declared = this.facts.declaredSignature(resolved);
    const merged = this.checker.getReturnTypeOfSignature(declared);
    if (!(merged.flags & this.host.backend.sync.TypeFlags.Intersection)) return false;
    const parts = (merged as Sync.UnionOrIntersectionType).getTypes().map((part) => part.id);
    return [0, 1].every((at) => parts.includes(this.facts.parameterType(declared, at).id));
  }

  /**
   * `Object.assign(holder, { picked: todo })` onto an object made before it, as `holder.picked = todo` is (see
   * `storeInProperty`); data handed whole (`Object.assign(holder, todo)`) is said where it is given. Onto an object made
   * there (`Object.assign({}, todo, { done: true })`), the result is the copy, and followed where it goes.
   */
  private assignOnto(call: Ast.CallExpression): void {
    const k = this.kind;
    const [target, ...sources] = call.arguments;
    if (!target || [k.ObjectLiteralExpression, k.ArrayLiteralExpression].includes(this.skipOuter(target).kind)) return;
    // Onto a parameter (a draft, an argument of a helper): as onto a const. But a `useReducer`'s state is the walk's
    // (`changeFrom`), the accumulator of a `reduce` what its result holds, and data handed whole to it TACTIQL1351's.
    const root = this.chainStart(target);
    let declared: Ast.Node | undefined = root.kind === k.Identifier ? this.declarationOf(root) : undefined;
    while (declared?.kind === k.BindingElement) declared = declared.parent?.parent;
    const parameter = declared?.kind === k.Parameter ? declared as Ast.ParameterDeclaration : undefined;
    if (parameter && (this.ofReducer(target) || this.isReduceAccumulator(parameter))) return;
    const where = `"${this.text(target)}" is an object made before this call, and reads of its properties cannot be followed back to what is assigned to them`;
    // `Object.defineProperties(holder, { picked: { value: todo } })`
    const described = this.calleeMember(call.expression)?.name === 'defineProperties';
    for (const source of sources) {
      const literal = this.skipOuter(source);
      const values = literal.kind === k.ObjectLiteralExpression
        ? (literal as Ast.ObjectLiteralExpression).properties.map((property) =>
          property.kind === k.PropertyAssignment ? described ? this.objectProperties((property as Ast.PropertyAssignment).initializer)?.get('value') : (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined)
        : [source];
      for (const value of values) {
        const carried = value ? this.carriedAt(value) : [];
        if (!value || (!carried.length && !this.mayHoldSchema(value))) continue;
        if (parameter && (value === source || value.parent.kind === k.SpreadAssignment) && this.facts.direct(this.typeAt(value)).length) continue;
        // Data handed whole (`Object.assign(draft, todo.details)`): its copy is followed, an object made in the call.
        const whole = value === source;
        this.report('error', codes.slotNotTraceable, value,
          `Cannot see what reads the ${carried.length ? carried.join(' | ') + ' ' : ''}data assigned here: ${where}. ` +
          (whole ? this.copyHint(source) : this.storageHint()), { recipe: whole ? 'copy-into-new' : 'keep-the-id' });
      }
    }
  }

  /**
   * The accumulator of a `reduce` callback written inline, starting from a list, record or
   * collection made there (`todos.reduce((acc, todo) => { acc[todo.id] = todo; return acc; }, {})`):
   * nothing else holds it, so what the callback puts in is what the result holds.
   */
  protected isReduceAccumulator(parameter: Ast.ParameterDeclaration, part = false): boolean {
    const k = this.kind;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || !same(fn.parameters[0], parameter) || (parameter.name.kind !== k.Identifier && !part) || parameter.dotDotDotToken) return false;
    const call = this.skipOuterUp(fn.parent);
    if (call?.kind !== k.CallExpression || !same(this.skipOuter((call as Ast.CallExpression).arguments[0]!), fn)) return false;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    const initial = (call as Ast.CallExpression).arguments[1];
    return !!member?.name?.startsWith('reduce') && !!initial && this.isListValue(member.receiver) &&
      // (`part`: a list of the object it starts as, `acc.open` of `{ open: [], done: [] }`.)
      (this.isContainer(initial) || (part && this.skipOuter(initial).kind === k.ObjectLiteralExpression));
  }

  /** How to keep schema data across renders without storing it. */
  protected storageHint(): string {
    return 'Keep the id instead (in state, a ref or a store) and look the object up in the current query data, ' +
      'e.g. todos.find((todo) => todo.id === selectedId), which the compiler can follow.';
  }

  /**
   * A default parameter value is what the function gets when a caller passes nothing,
   * so the parameter's fragment is spread on it like on any argument.
   */
  protected spreadDefaults(fn: FnNode): void {
    const k = this.kind;
    const entry = this.entryOf(fn);
    if (!entry) return;
    for (const slot of entry.slots) {
      const parameter = fn.parameters[slot.index];
      if (!parameter) continue;
      let fallback: Ast.Node | undefined;
      if (!slot.path.length) fallback = parameter.initializer;
      else if (slot.path.length === 1) {
        fallback = parameter.initializer && this.objectProperties(parameter.initializer)?.get(slot.path[0]!);
        if (parameter.name.kind === k.ObjectBindingPattern) {
          const element = (parameter.name as Ast.ObjectBindingPattern).elements.find(
            (candidate) => this.nameOfProperty(candidate.propertyName ?? candidate.name) === slot.path[0],
          );
          if (element?.initializer) this.spreadDefault(element.initializer, slot, entry);
        }
      }
      if (fallback) this.spreadDefault(fallback, slot, entry);
    }
  }

  private spreadDefault(fallback: Ast.Node, slot: Slot, entry: Entry): void {
    if (!this.carriedAt(fallback).length) return;
    const value = this.resolve(fallback);
    if (!value.targets.length) this.untraceable(fallback, value.why);
    else this.addSpread(value.targets, slot, entry, fallback, undefined);
  }
}
