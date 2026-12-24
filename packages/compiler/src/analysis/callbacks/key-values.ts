/**
 * What `libraryKeys` cannot read as written in a call: a function the call hands the data's items to (`untied`), followed
 * through the library's types, and a value the walk cannot open, read by its type against the declared one (`typed`).
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { KeyCall } from './key-call.ts';
import { LibraryRoutes } from './library-routes.ts';

export abstract class KeyValues extends LibraryRoutes {
  protected mentionsTied(c: KeyCall, type: Sync.Type): boolean {
    const key = `${type.id}:${c.tied.size}`;
    let found = c.mentions.get(key);
    if (found === undefined) {
      const mentioned = (each: Sync.Type) => [...c.tied].some((parameter) => this.typeMentions(each, parameter, 0));
      // (Also a function typed in place, `on?: (record: T) => void`, which `typeMentions` does not open.)
      found = mentioned(type) || this.unionMembers([type]).some((member) => !!(member.flags & this.host.backend.sync.TypeFlags.Object) && this.facts.callSignaturesOf(member).some((signature) =>
        signature.parameters.some((_, index) => mentioned(this.facts.parameterType(signature, index))) || mentioned(this.checker.getReturnTypeOfSignature(signature))));
      c.mentions.set(key, found);
    }
    return found;
  }

  // A library's type made of the interfaces of its features (`Row_Core<TFeatures, TData> & Row_RowSorting<...>`, TanStack
  // Table 9): what each holds.
  protected heldInFeatures(type: Sync.Type): readonly string[] {
    return type.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...new Set((type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.heldTypenames(member)))]
      : this.heldTypenames(type);
  }

  /** Whether the library may call `fn`, given where it declares `declaredTypes`, with the items: by `fn`'s parameters, or the library's. */
  protected takesItems(c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean {
    return fn.parameters.some((parameter) => this.heldInFeatures(this.withoutNullish(this.typeAt(parameter.name))).some((typename) => c.typenames.includes(typename))) ||
      declaredTypes.some((declaredType) => this.facts.callSignaturesOf(this.withoutNullish(declaredType)).some((signature) =>
        signature.parameters.some((_, index) => [...c.tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, index), parameter, 0)))));
  }

  /** As `takesItems`, or given where the library types it any. */
  protected callsRows(c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return fn.parameters.length > 0 && (this.takesItems(c, fn, declaredTypes) ||
      (declaredTypes.length > 0 && declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))));
  }

  /**
   * A function the same call hands the data's items to, directly or inside the library's own types (`accessorFn: (row:
   * TData) => ...`, a column's `cell: (info) => info.row.original.text`, a comparator's `(a, b) => a.original.done`): what
   * it reads of an item is the data's, a path of fields each. A parameter is followed by its type, through the library's
   * members, methods and lists (`info.row.original`, `info.cell.getContext().row`, `info.rows[0].original`), into the
   * consts the function keeps it in and the functions written inside it. Where an item, or a value that holds one, goes
   * anywhere else (handed on, kept whole, read by a computed key, a method of a list of objects), it is not followed
   * from here: TACTIQL1001, with plain rows. Every read of an item either selects a field or is said.
   */
  protected keysUntied(c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[], written: Ast.Node = fn): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // A function beside the data, by name too (`cellRenderer: TextCell`): followed or said here, so not the fallback's.
    // (Not a handler: see `handlerType`.)
    if (!this.handlerType(declaredTypes)) c.followedFunction = true;
    const typeOf = (at: Ast.Node) => this.withoutNullish(this.typeAt(at));
    const isItem = (at: Ast.Node) => this.facts.direct(typeOf(at)).some((typename) => c.typenames.includes(typename));
    const holdsData = (at: Ast.Node) => this.heldInFeatures(typeOf(at)).length > 0;
    const takesData = this.takesItems(c, fn, declaredTypes);
    // A callback the analysis follows already (given what is passed beside the list that holds it), or says it cannot.
    // Once for each call it is handed to: a const of columns two tables share is read for the rows of each.
    const once = `untied:${keyOf(c.node)}:${keyOf(fn)}`;
    // Given where the library types it `any` (AG Grid's `cellRenderer`), with parameters whose own types do not carry the
    // items (`(p: any) => p.data.done`): the library may call it with the rows, and nothing says what it reads of them.
    // A function of another module's list (`importedRegistry`) is followed for what it selects; what it reads that is not
    // followed is said once, TACTIQL1055 at the name that hands the list here (a report at the function's own nodes would
    // be placed in this module's text), unless an error stands there already (`registryHandedOut`'s).
    const foreign = written.getSourceFile().fileName !== this.file;
    const sayForeign = (why: string) => {
      const at = c.entered;
      const key = `foreign:${keyOf(c.node)}:${at ? keyOf(at) : ''}`;
      if (!at || this.reportedKeys.has(key)) return;
      this.reportedKeys.add(key);
      const start = at.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
      const property = fn.parent?.kind === k.PropertyAssignment ? this.nameOfProperty((fn.parent as Ast.PropertyAssignment).name) : undefined;
      const holder = this.shortText(c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
      this.report('error', codes.callbackUnbound, at,
        `"${this.shortText(at)}" is a list of another module handed to "${holder}" with the rows of "${c.rowsText}", and ` +
          `its function "${this.shortText(fn)}"${property === undefined ? '' : ` (${property})`} ${why}, so what it reads of them would ` +
          'not be fetched. Write the list in this module, where what its functions read is followed, or hand the library plain rows of the fields it needs.',
        { recipe: 'const-written-list' });
    };
    if (!takesData && foreign && fn.parameters.length && declaredTypes.length &&
      declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
      sayForeign('is typed any by the library, and its parameters do not say it gets the rows');
      return;
    }
    if (!takesData && !foreign && fn.parameters.length && declaredTypes.length && !this.reportedKeys.has(once) &&
      declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
      this.reportedKeys.add(once);
      const holder = this.shortText(c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
      // Said where it is given (`cellRenderer: PlainCell`), naming the member it is given as.
      const property = written.parent?.kind === k.PropertyAssignment || written.parent?.kind === k.ShorthandPropertyAssignment
        ? this.nameOfProperty((written.parent as Ast.PropertyAssignment).name) : undefined;
      const where = property === undefined ? `where "${holder}" types it any` : `as "${property}", which "${holder}" types any`;
      this.report('error', codes.libraryAny, written,
        `"${this.shortText(written)}" is given ${where}, beside the rows "${c.rowsText}": the ` +
          'library may call it with them, and its parameters do not say so, so what it reads of them would not be fetched. Type ' +
          `its parameter with the library's type that names ${c.typenames.join(' or ')}, or hand the library plain rows of the fields it needs.`,
        { recipe: 'map-to-fields' });
      return;
    }
    if (!takesData || this.reportedKeys.has(once)) return;
    this.reportedKeys.add(once);
    const callee = this.shortText(c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
    const names = (name: Ast.Node, into: Ast.Identifier[]): Ast.Identifier[] => {
      if (name.kind === k.Identifier) into.push(name as Ast.Identifier);
      else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
          if (bound) names(bound, into);
        }
      }
      return into;
    };
    const unfollowed = (at: Ast.Node, item: boolean) => {
      if (foreign) return sayForeign('hands a row on where the compiler does not follow it');
      if (this.reportedKeys.has(keyOf(at))) return;
      this.reportedKeys.add(keyOf(at));
      // Said already where it goes (TACTIQL1007 for a function declared without a body): one diagnostic for the one cause.
      const start = at.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
      const what = item ? `is an item of "${c.rowsText}"` : `holds data of the items of "${c.rowsText}"`;
      this.report('error', codes.untraceable, at,
        `"${this.text(at)}" ${what} that "${callee}" calls "${this.shortText(fn)}" with, handed on ` +
          'here where the compiler does not follow it, so what is read of it would not be fetched. Read its fields in the function ' +
          `(for example ${item ? this.text(at) : 'row'}.${this.keyExample(c.typenames).slice(1, -1)}), or give the library plain rows made from the query's data ` +
          '(the guide\'s "Tables" section).',
        { recipe: 'plain-rows' });
    };
    const outerOf = (at: Ast.Node) => {
      let outer = at.parent;
      while (outer && (outer.kind === k.NonNullExpression || outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
      return outer;
    };
    const follow = (name: Ast.Identifier, depth: number): void => {
      if (!holdsData(name)) return;
      for (const use of this.usesOf(name)) {
        let at: Ast.Node = use;
        // The fields read from an item on, once the chain reaches one (`info.row.original` is one, `.text` its field).
        let read: string[] | undefined = isItem(use) ? [] : undefined;
        let escaped = !read && this.facts.direct(typeOf(use)).length > 0;
        while (!escaped) {
          const outer = outerOf(at);
          if (!outer) break;
          const receiver = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression || outer.kind === k.CallExpression) &&
            same(this.skipOuter((outer as Ast.PropertyAccessExpression).expression), this.skipOuter(at));
          if (!receiver) break;
          if (read) {
            if (outer.kind !== k.PropertyAccessExpression) break;
            const field = (outer as Ast.PropertyAccessExpression).name.text;
            // A member of a value of the data that is no field of it (`.map` of a list of objects): what it reads of them is not followed.
            const owners = this.facts.direct(typeOf(at));
            if (holdsData(at) && !owners.some((typename) => this.schema.field(typename, field)) && !(field === 'length' && this.facts.isList(typeOf(at)))) break;
            read.push(field);
          }
          at = outer;
          if (!read && isItem(at)) read = [];
          else if (!read && this.facts.direct(typeOf(at)).length) escaped = true;
        }
        if (read?.length) this.selectPath(c.targets, c.typenames, read, use, callee);
        if (!holdsData(at)) continue;
        // Kept in a const of the function (`const { row } = info`, `const todo = info.row.original`): its names, the same way.
        const outer = outerOf(at);
        if (!escaped && depth < 4 && outer?.kind === k.VariableDeclaration && same(this.skipOuter((outer as Ast.VariableDeclaration).initializer!), this.skipOuter(at)) &&
          this.isConstName((outer as Ast.VariableDeclaration).name)) {
          for (const each of names((outer as Ast.VariableDeclaration).name, [])) follow(each, depth + 1);
          continue;
        }
        // Spread back into an element of the package that typed it (`<components.Option {...props}>`): see `handedBackToPackage`.
        if (outer?.kind === k.JsxSpreadAttribute && this.handedBackToPackage(at, outer.parent.parent as Ast.JsxOpeningLikeElement)) continue;
        unfollowed(at, !!read && !read.length);
      }
    };
    // The function's parameters, and those of the functions written in it (`info.rows.map((row) => row.original.done)`).
    const visit = (each: Ast.Node): void => {
      if (this.isFunctionLiteral(each) || each.kind === k.FunctionDeclaration) {
        for (const parameter of (each as FnNode).parameters) for (const name of names(parameter.name, [])) follow(name, 0);
      }
      each.forEachChild(visit);
    };
    // A callback the analysis follows already (given what is passed beside the list that holds it): what it reads is
    // selected there, but items it gives back to the library are rows again (`getSubRows: (row) => row.children`), which
    // the columns read as they read the data's.
    if (this.callbackOf(fn)) {
      for (const returned of this.returnsOf(fn)) {
        if (this.heldInFeatures(typeOf(returned)).some((typename) => c.typenames.includes(typename))) unfollowed(returned, isItem(returned));
      }
      return;
    }
    visit(fn);
  }

  /**
   * A value the walk cannot open, by its type against the declared one: at a key position, a type of field names
   * (`'text' | 'done'`) names each, and a string (`(string & {}) | keyof Todo`, `string`) is not known here; inside an
   * object or a list, the same at each member the declared type has.
   */
  protected keysTyped(c: KeyCall, valueType: Sync.Type, declaredTypes: readonly Sync.Type[], keyed: boolean, path: readonly string[], value: Ast.Node,
    where: readonly string[], depth: number): void {
    if (depth > 6) return;
    const seen = `${valueType.id}:${declaredTypes.map((each) => each.id).join(',')}:${keyed ? 1 : 0}:${path.join('.')}:${keyOf(value)}`;
    if (c.typedSeen.has(seen)) return;
    c.typedSeen.add(seen);
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([valueType]);
    // A string at a key position; an object or a list there (`ColumnDef<TData>`, an alias applied to `T`) is looked into.
    // Inside an object, only a member typed as a key of `T` (TanStack's `accessorKey: (string & {}) | keyof TData`), not
    // one typed by an alias of it (`aggregationFn: AggregationFnOption<TData>`, whose strings name built-in functions).
    if (members.some((member) => member.flags & TypeFlags.StringLike) && (keyed || declaredTypes.some((each) => this.keyPosition(each, c.tied, 0, where.length > 0)))) {
      if (members.every((member) => member.isStringLiteralType())) {
        for (const member of members) c.addName([...path, (member as Sync.StringLiteralType).value].join('.'));
      } else {
        c.unknown.push({ value, where });
      }
      return;
    }
    // A string inside an object whose type lists paths of the rows' fields among other strings (AG Grid's `field:
    // ColDefField<TData>`, `'text' | 'author.name' | `tags.${number}``): one of them, not known here.
    if (where.length && members.some((member) => member.flags & TypeFlags.StringLike) && !members.every((member) => member.isStringLiteralType()) &&
      members.some((member) => member.isStringLiteralType() && c.typenames.some((typename) => this.schema.field(typename, (member as Sync.StringLiteralType).value.split('.')[0]!)))) {
      c.unknown.push({ value, where });
      return;
    }
    for (const member of members) {
      if (this.facts.isList(member)) {
        for (const item of this.listItemTypes(member)) this.keysTyped(c, item, this.genericElement(declaredTypes), false, path, value, where, depth + 1);
      } else if (member.flags & (TypeFlags.Object | TypeFlags.Intersection) && !this.facts.callSignaturesOf(member).length && !this.facts.direct(member).length) {
        // An object at a position whose type maps over `T` (`filter(todos, shape)`, `shape: { done: boolean }` where lodash
        // takes `PartialShallow<T>`): its keys are fields, as those of an object written there are.
        const keys = !where.length && !declaredTypes.some((each) => this.facts.callSignaturesOf(this.withoutNullish(each)).length && !(each.flags & TypeFlags.Union)) &&
          declaredTypes.some((each) => this.keyPosition(each, c.tied, 0));
        const properties = this.checker.getPropertiesOfType(member);
        // What each member is, here and where declared, asked for all of them at once: a library's column type has dozens.
        for (const each of [member, ...this.unionMembers(declaredTypes)]) {
          if (each.flags & (TypeFlags.Object | TypeFlags.Intersection)) this.facts.prefetchCallbacks(each, properties);
        }
        for (const property of properties) {
          if (keys && c.typenames.some((typename) => this.schema.field(typename, property.name))) {
            c.addName([...path, property.name].join('.'));
            continue;
          }
          // (A member whose declared type does not mention the data's type parameter, `style: CSSProperties`, can name no key
          // of it and is called with none of it: not walked.)
          const declaredAll = this.genericMember(declaredTypes, property.name);
          // A list of plain strings (`fields: string[]`, see `plainList`): the strings its type holds, where each is one
          // (`as const`), else not known here.
          if (declaredAll.length && declaredAll.every((each) => this.plainKeyList(each)) && !declaredAll.some((each) => this.keyPosition(each, c.tied, 0))) {
            const held = this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property));
            const items = this.facts.isList(held) ? this.unionMembers(this.listItemTypes(held)) : [];
            if (items.length && items.every((item) => item.isStringLiteralType())) {
              const texts = items.map((item) => (item as Sync.StringLiteralType).value);
              const fields = texts.filter((text) => c.typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!)));
              if (fields.length) c.plainNamed.add(property.name);
              for (const text of fields) c.addName([...path, text].join('.'));
              if (fields.length < texts.length) c.listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'no-field', whole: false });
            } else c.listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true });
            continue;
          }
          // A plain string (`field: string`, see `plainNamed`): the fields a type of them names (`'text' | 'done'`), each
          // selected; any other string is not known here (`options` a parameter, a prop, what a call returns).
          if (declaredAll.length && declaredAll.every((each) => this.plainKeyType(each)) && !declaredAll.some((each) => this.keyPosition(each, c.tied, 0))) {
            const held = this.unionMembers([this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property))])
              .filter((each) => each.flags & TypeFlags.StringLike);
            if (held.every((each) => each.isStringLiteralType())) {
              for (const each of held) {
                const text = (each as Sync.StringLiteralType).value;
                if (!c.typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) continue;
                c.plainNamed.add(property.name);
                c.addName([...path, text].join('.'));
              }
            } else {
              const other = { name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true, single: true, containers: declaredTypes } as const;
              (property.name === 'id' && !declaredTypes.some((each) => this.mentionsTied(c, each)) ? c.columnIds : c.listOther).push(other);
            }
            continue;
          }
          const declaredMember = declaredAll.filter((each) => this.mentionsTied(c, each));
          if (!declaredMember.length) {
            // A member the library types `any` or `unknown` (AG Grid's `cellRenderer?: any`) holding what may be a function: the
            // library may call it with the data, and the walk cannot see the one the value holds (said at the value, below).
            if (declaredAll.some((each) => each.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
              const held = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
              if (this.unionMembers([held]).some((each) => each.flags & TypeFlags.Any || this.facts.callSignaturesOf(each).length > 0)) {
                c.opaque.push({ value, where: [...where, property.name] });
              }
            }
            continue;
          }
          const memberType = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
          // A function there that the library calls with the data (antd's `render: (value, record: RecordType) => ReactNode`):
          // the walk cannot see the one the value holds, so what it reads is not followed (said at the value, below).
          if (this.facts.callSignaturesOf(this.withoutNullish(memberType)).length) {
            c.opaque.push({ value, where: [...where, property.name] });
            continue;
          }
          this.keysTyped(c, memberType, declaredMember, false, path, value, [...where, property.name], depth + 1);
        }
      }
    }
  }
}
