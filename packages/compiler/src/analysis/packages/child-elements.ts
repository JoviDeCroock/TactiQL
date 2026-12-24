/**
 * Elements written as children of a package's element (`<DataTable><Column field="text" /></DataTable>`): their props
 * are keys and functions the package reads the rows with.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { ChildInstance, ChildProp } from '../children-columns.ts';
import { RowFunctions } from './row-functions.ts';

export abstract class ChildElements extends RowFunctions {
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
}
