/**
 * `insert:` of a mutation: the fields a new item must have for every list it goes into, and what is said when one is
 * missing.
 */
import { basename, join } from 'node:path';
import { getNamedType, getNullableType, isCompositeType, isListType, isObjectType, Kind, parse, print, visit, type DirectiveNode, type SelectionSetNode } from 'graphql';
import '../analysis/analysis-frames.ts';
import { printArguments, printValue } from '../shared/print.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { same } from '../shared/node-keys.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { createSelectionSet, type ArgValue, type DataSource, type InsertCheck, type ValueCheck, type OperationIR, type SelectionSet, type WrittenObject } from '../ir.ts';
import { within } from '../checker/text-reads.ts';
import { compareText, type ListRead, type DataView, type Source, type ConnectionReads } from './compiler-types.ts';
import { Edits } from './edits.ts';

/** What the checks of one operation's inserts and optimistic values share: what they say, and the modules they read. */
interface InsertReport {
  readonly operation: OperationIR;
  readonly analysis: ModuleAnalysis;
  readonly diagnostics: Diagnostic[];
  readonly readers: Set<string>;
  readonly counted: Map<InsertCheck, { what: string; reader: string; given?: true }>;
  readonly valueReported: Set<string>;
  readonly describe: (source: Source) => { file: string; start: number; end: number; text: string };
  readonly itemFields: (sources: readonly Source[], type: string) => Map<string, { name: string; args: number; nested: Source[]; readers: Source[] }>;
}
type Check = InsertCheck & { readonly value?: { readonly only: string; readonly check: ValueCheck; readonly first: boolean } };
type ValuedCheck = Check & { readonly value: NonNullable<Check['value']> };
type Lack = { what: string; call: string; reader: Source; when?: string; member?: string; at?: string };

export abstract class InsertPlans extends Edits {
  /**
   * The selections of the items of the list an insert names, in every query or fragment of the
   * project that reads it (under the same response key, or in the feed's pages operation): a
   * connection's nodes. The modules they are in go into `readers`.
   */
  private insertSources(check: InsertCheck, readers: Set<string>, connection?: ConnectionReads): Source[] {
    let sources: Source[] = [];
    let listType: string | undefined;
    if (check.feed) {
      const feeds = this.feedsOf(check.feed());
      for (const file of feeds.files) readers.add(file);
      for (const at of feeds.pages) {
        const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
        const found = pages && this.feedList(pages, check.type);
        if (!found) continue;
        sources.push(found.source);
        listType = found.type;
      }
    } else if (check.definition) {
      // A list a definition returns: the field its result lands at in the definition's operation, and every read of it.
      for (const list of check.definition) {
        readers.add(list.file);
        const found = this.definitionListField(list.file, list.spread);
        if (!found) continue;
        for (const read of this.readsOf(found.field)) {
          if (read.field.key !== found.key || !read.field.set || !this.applies(read.owner.type, found.parent)) continue;
          sources.push({ set: read.field.set, root: read.root, path: read.path });
          listType = read.field.set.type;
        }
      }
    } else if (check.key !== undefined) {
      for (const read of this.readsOf(check.field)) {
        if (read.field.key !== check.key || !read.field.set || !check.parents.some((parent) => this.applies(read.owner.type, parent))) continue;
        sources.push({ set: read.field.set, root: read.root, path: read.path });
        listType = read.field.set.type;
      }
    }
    if (!sources.length || listType === undefined) return [];
    // In the order of the files and the places they are in, not the order the project's
    // modules were analyzed in: the reader a message names is the first one's.
    sources.sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
    // A connection: its nodes are the items, `edges { node { ... } }` and `nodes { ... }`, whichever its readers read.
    if (listType !== check.type) {
      const fields = this.sourceItemFields(sources, listType);
      const edges = this.schema.field(listType, 'edges');
      const edgeSources = edges ? [...fields.values()].filter((field) => field.name === 'edges').flatMap((field) => field.nested) : [];
      const edgeFields = edges ? [...this.sourceItemFields(edgeSources, getNamedType(edges.type).name).values()] : [];
      sources = [
        ...[...fields.values()].filter((field) => field.name === 'nodes').flatMap((field) => field.nested),
        ...edgeFields.filter((field) => field.name === 'node').flatMap((field) => field.nested),
      ];
      if (connection) {
        // What the row changes that the client cannot write: the connection's count (any field of its own but its lists and
        // pageInfo, which is left as the server gave it), an edge's cursor; and the fields of an edge insert has no value for.
        for (const field of fields.values()) {
          if (!['edges', 'nodes', 'pageInfo'].includes(field.name) && !field.name.startsWith('__')) connection.counted.push({ what: `${listType}.${field.name}`, reader: field.readers[0]! });
        }
        const edge = edges && getNamedType(edges.type).name;
        connection.edgeType = edge;
        for (const field of edgeFields) {
          if (field.name === 'cursor') connection.counted.push({ what: `${edge}.cursor`, reader: field.readers[0]! });
          else if (field.name !== 'node' && !field.name.startsWith('__')) connection.edge.push({ what: `${edge}.${field.name}`, reader: field.readers[0]! });
        }
      }
    }
    for (const source of sources) readers.add(source.root.file);
    return sources;
  }

  /**
   * A subscription whose events go into a list (`insert`): what the list's items read, merged
   * into what it selects of each event's object, so the row shows as the list's others do. A
   * field the items read with a value of their own query (a variable, a prop) the subscription
   * cannot ask with: TACTIQL1361 at the insert, and left out. The operation with the merged
   * selection, or the operation itself where nothing is merged.
   */
  protected eventSelection(operation: OperationIR, analysis: ModuleAnalysis): { operation: OperationIR; diagnostics: Diagnostic[] } {
    const diagnostics: Diagnostic[] = [];
    const checks = (operation.inserts ?? []).filter((check) => check.event);
    const rootField = [...operation.set.fields.values()][0];
    if (!checks.length || !rootField?.set) return { operation, diagnostics };
    const copy = (set: SelectionSet): SelectionSet => ({
      type: set.type,
      fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && copy(field.set) }])),
      inline: new Map([...set.inline].map(([type, inline]) => [type, copy(inline)])),
      spreads: new Map(set.spreads),
    });
    const top = copy(rootField.set);
    const reported = new Set<string>();
    /** A variable anywhere in an argument's value: the reader's own, which the event cannot be asked with. */
    const variable = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(variable)) || (value.kind === 'object' && value.fields.some((field) => variable(field.value)));
    for (const check of checks) {
      // The object of each event: the field's own value, or the payload's field that is it.
      let object = top;
      const at = check.event!.field;
      if (at !== undefined) {
        const definition = this.schema.field(top.type, at);
        if (!definition) continue;
        let field = top.fields.get(at);
        if (!field) top.fields.set(at, (field = { key: at, name: at, args: [], set: createSelectionSet(getNamedType(definition.type).name), cond: null, note: `selected for ${check.into}` }));
        if (!field.set) continue;
        object = field.set;
      }
      const sources = this.insertSources(check, new Set());
      const merge = (set: SelectionSet, sources: readonly Source[], type: string, prefix: string) => {
        // Key fields and __typename the cache has selected anyway.
        const keys = this.identityOf(type);
        for (const [key, read] of this.sourceItemFields(sources, type)) {
          if (read.name.startsWith('__') || keys.includes(read.name)) continue;
          if (set.fields.has(key) && !set.fields.get(key)!.set) continue;
          const reader = read.readers[0]!;
          const node = reader.set.fields.get(key);
          if (!node) continue;
          if (node.args.some((arg) => variable(arg.value))) {
            const id = `${check.into}:${prefix}${key}`;
            if (reported.has(id) || !check.at) continue;
            reported.add(id);
            const owner = this.analysisOf(reader.root.file);
            const where = owner?.readsLandingAt(reader.root.name, reader.path)[0];
            const range = where ? { start: where.start, end: where.end } : { start: reader.root.start, end: reader.root.end };
            const line = this.locate(reader.root.file, range.start, range.end, '').line;
            const args = node.args.map((arg) => arg.name).join(', ');
            const diagnostic = analysis.diagnostic('error', codes.eventRead, check.at.start, check.at.end,
              `Each ${check.where} event goes into ${check.into}, whose items ${reader.root.name} (${basename(reader.root.file)}:${line}) reads ` +
              `with a value of its own query: ${prefix}${read.name}({ ${args} }). The subscription cannot ask for the event's ${prefix}${read.name} ` +
              `with that value, so the row would show without it. Read ${read.name} with literals or constants (the same in every query), ` +
              `or leave insert out and refetch the list on each event: refetch: ['${check.type}'].`, { recipe: 'constant' });
            diagnostic.related = [this.locate(reader.root.file, range.start, range.end, `${read.name} is read here`)];
            diagnostics.push(diagnostic);
            continue;
          }
          const definition = this.schema.field(type, read.name);
          if (!definition) continue;
          const named = getNamedType(definition.type);
          let field = set.fields.get(key);
          if (!field) {
            set.fields.set(key, (field = {
              key, name: read.name, args: node.args, cond: null, note: `selected for ${check.into}`,
              set: isCompositeType(named) ? createSelectionSet(named.name) : undefined,
            }));
          }
          if (!field.set || !read.nested.length || !isCompositeType(named)) continue;
          // Of an interface or union: what is read of it, then what is read of each member in an inline fragment.
          if (!isObjectType(named)) {
            merge(field.set, read.nested, named.name, `${prefix}${read.name}.`);
            for (const member of this.schema.possibleTypes(named.name)) {
              const own = new Map([...this.sourceItemFields(read.nested, member)].filter(([each]) => !field!.set!.fields.has(each)));
              if (!own.size) continue;
              let inline = field.set.inline.get(member);
              if (!inline) field.set.inline.set(member, (inline = createSelectionSet(member)));
              merge(inline, read.nested, member, `${prefix}${read.name}.`);
            }
          } else merge(field.set, read.nested, named.name, `${prefix}${read.name}.`);
        }
      };
      // An event of an interface or union: what is read of it, then what is read of each member in an inline fragment.
      if (this.schema.isAbstract(object.type)) {
        merge(object, sources, object.type, '');
        for (const member of this.schema.possibleTypes(object.type)) {
          if (![...this.sourceItemFields(sources, member).keys()].some((key) => !object.fields.has(key))) continue;
          let inline = object.inline.get(member);
          if (!inline) object.inline.set(member, (inline = createSelectionSet(member)));
          merge(inline, sources, member, '');
        }
      } else merge(object, sources, object.type, '');
    }
    const set = createSelectionSet(operation.set.type);
    for (const [key, field] of operation.set.fields) set.fields.set(key, field === rootField ? { ...field, set: top } : field);
    return { operation: { ...operation, set }, diagnostics };
  }

  /**
   * A mutation whose `insert` puts a value in a list: what the list's items read, merged into what it
   * selects of the object that takes the value's place once it succeeds (what its field returns, or the
   * one field of a payload that is of the list's type, not a list), so the row shows the server's value
   * of each field the list reads, however the value gives it (a literal, a binding, a helper's return,
   * null). An object with key fields given as query data gets its key alone (see `merge`). The operation
   * with the merged selection (the operation itself where nothing is merged), and per insert the fields
   * with arguments the list reads of its items, at any depth (`author.avatar`), which no result carries,
   * and the fields the object then selects without arguments (`comments`, read as `comments()`).
   */
  protected insertedSelection(operation: OperationIR): { operation: OperationIR; unselected: Map<InsertCheck, string[]>; carried: Map<InsertCheck, Set<string>> } {
    const unselected = new Map<InsertCheck, string[]>();
    const carried = new Map<InsertCheck, Set<string>>();
    const checks = (operation.inserts ?? []).filter((check) => !check.event && !check.removes && !check.existing);
    const rootField = [...operation.set.fields.values()][0];
    const returned = rootField && this.schema.mutationType ? this.schema.field(this.schema.mutationType, rootField.name) : undefined;
    if (!checks.length || !rootField?.set || !returned || isListType(getNullableType(returned.type))) return { operation, unselected, carried };
    const copy = (set: SelectionSet): SelectionSet => ({
      type: set.type,
      fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && copy(field.set) }])),
      inline: new Map([...set.inline].map(([type, inline]) => [type, copy(inline)])),
      spreads: new Map(set.spreads),
    });
    const top = copy(rootField.set);
    const note = 'selected for the inserted value';
    let skipped: string[] = [];
    /** `written`: the value's objects at this place, each form of it (a literal, a branch of a condition); `at`: its path from the item. */
    const merge = (set: SelectionSet, sources: readonly Source[], type: string, written: readonly WrittenObject[], at: string) => {
      for (const [key, read] of this.sourceItemFields(sources, type)) {
        if (read.name.startsWith('__')) continue;
        // A field with arguments has no one value to select: TACTIQL1360 says the list is asked.
        if (read.args) {
          skipped.push(at + read.name);
          continue;
        }
        const definition = this.schema.field(type, read.name);
        if (!definition) continue;
        const named = getNamedType(definition.type);
        let field = set.fields.get(key);
        if (!field) set.fields.set(key, (field = { key, name: read.name, args: [], cond: null, note, set: isCompositeType(named) ? createSelectionSet(named.name) : undefined }));
        if (!field.set || !read.nested.length || !isCompositeType(named)) continue;
        // An object with key fields that every form of the value gives as query data (`author: viewer`):
        // its query selects what the list reads of it (TACTIQL1129), so its fields are the server's for
        // its key. Its key is enough: where the result names another object, the run time looks for that
        // one's fields on screen, or keeps the row's and asks the list. Selecting them would make the
        // result carry fields of an object other queries hold at a link, which asks those queries again.
        const keys = this.identityOf(named.name);
        const data = keys.length > 0 && !isListType(getNullableType(definition.type)) && written.length > 0 && written.every((object) => {
          const given = object.data?.get(read.name);
          return !!given?.length && given.every((data) => data.sources().length > 0) && !object.fields.get(read.name)?.length;
        });
        if (data) {
          for (const name of keys) if (!field.set.fields.has(name)) field.set.fields.set(name, { key: name, name, args: [], cond: null, note, set: undefined });
          continue;
        }
        within(field.set, read.nested, named.name, written.flatMap((object) => object.fields.get(read.name) ?? []), `${at}${read.name}.`);
      }
    };
    // Of an interface or union: what is read of it, then what is read of each member in an inline fragment.
    const within = (set: SelectionSet, sources: readonly Source[], type: string, written: readonly WrittenObject[], at = '') => {
      merge(set, sources, type, written, at);
      if (!this.schema.isAbstract(type)) return;
      for (const member of this.schema.possibleTypes(type)) {
        if (![...this.sourceItemFields(sources, member).keys()].some((key) => !set.fields.has(key))) continue;
        let inline = set.inline.get(member);
        if (!inline) set.inline.set(member, (inline = createSelectionSet(member)));
        merge(inline, sources, member, written.filter((object) => object.type === member), at);
      }
    };
    const fits = (type: string, item: string) => this.applies(type, item) || this.applies(item, type);
    for (const check of checks) {
      let object: SelectionSet | undefined;
      if (fits(top.type, check.type)) object = top;
      else {
        // A payload: its one field of the list's type that is not a list.
        const payload = this.schema.schema.getType(top.type);
        const children = isObjectType(payload)
          ? Object.values(payload.getFields()).filter((child) => !child.args.length && !isListType(getNullableType(child.type)) && fits(getNamedType(child.type).name, check.type))
          : [];
        if (children.length !== 1) continue;
        const child = children[0]!;
        let field = top.fields.get(child.name);
        if (!field) top.fields.set(child.name, (field = { key: child.name, name: child.name, args: [], set: createSelectionSet(getNamedType(child.type).name), cond: null, note }));
        object = field.set;
      }
      if (!object) continue;
      const sources = this.insertSources(check, new Set());
      skipped = [];
      if (sources.length) within(object, sources, object.type === check.type || !this.schema.isAbstract(object.type) ? object.type : check.type, check.values);
      if (skipped.length) unselected.set(check, [...new Set(skipped)]);
      carried.set(check, new Set([...object.fields.values()].filter((field) => !field.args.length).map((field) => field.key)));
    }
    const set = createSelectionSet(operation.set.type);
    for (const [key, field] of operation.set.fields) set.fields.set(key, field === rootField ? { ...field, set: top } : field);
    return { operation: { ...operation, set }, unselected, carried };
  }

  protected insertDiagnostics(operation: OperationIR): { diagnostics: Diagnostic[]; readers: string[]; counted: Map<InsertCheck, { what: string; reader: string; given?: true }> } {
    const diagnostics: Diagnostic[] = [];
    const readers = new Set<string>();
    const counted = new Map<InsertCheck, { what: string; reader: string; given?: true }>();
    const analysis = this.analysisOf(operation.file);
    if (!analysis || !(operation.inserts || operation.removeLists || operation.values)) return { diagnostics, readers: [], counted };
    const itemFields = (sources: readonly Source[], type: string) => this.sourceItemFields(sources, type);
    const describe = (source: Source) => {
      const owner = this.analysisOf(source.root.file);
      const read = owner?.readsLandingAt(source.root.name, source.path)[0];
      const range = read ? { start: read.start, end: read.end } : { start: source.root.start, end: source.root.end };
      const located = this.locate(source.root.file, range.start, range.end, '');
      return { file: source.root.file, ...range, text: `${source.root.name} (${basename(source.root.file)}:${located.line})` };
    };

    // A value an optimistic value writes whole is checked like an insert's, once per type its
    // object can be, against the reads of the field on that type: the object of that type with
    // the field, as written (a type no query reads the field on needs nothing).
    const checks: Check[] = [...operation.inserts ?? [], ...operation.removeLists ?? []];
    for (const value of operation.values ?? []) {
      value.parents.forEach((member, index) => {
        const holder: WrittenObject = {
          type: member,
          start: value.start,
          end: value.end,
          fields: new Map([[value.field, value.values.filter((each) => this.schema.field(member, value.field) && this.applies(getNamedType(this.schema.field(member, value.field)!.type).name, each.type))]]),
          ...(value.data.length ? { data: new Map([[value.field, value.data]]) } : {}),
        };
        checks.push({ where: value.where, into: value.path, field: value.field, type: member, parents: [member], values: [holder], value: { only: value.field, check: value, first: index === 0 } });
      });
    }
    /** A value's missing field, once for every type its object can be that reads it the same way. */
    const valueReported = new Set<string>();
    const r: InsertReport = { operation, analysis, diagnostics, readers, counted, valueReported, describe, itemFields };
    for (const check of checks) {
      const sources = check.value ? this.valueSources(r, check as ValuedCheck) : this.insertChecked(r, check);
      if (!sources?.length) continue;
      const reported = new Set<string>();
      for (const value of check.values) this.insertFill(r, check, reported, value, sources, '', undefined, check.value?.only);
    }
    return { diagnostics, readers: [...readers], counted };
  }

  /** An optimistic value's check: the sets that read its field, or undefined where it is said or needs nothing more. */
  private valueSources(r: InsertReport, check: ValuedCheck): Source[] | undefined {
    const { operation, analysis, diagnostics, readers, describe, itemFields, valueReported } = r;
    const sources: Source[] = [];
    // The sets that read the field on objects of this type.
    const seen = new Set<SelectionSet>();
    for (const read of this.readsOf(check.value.only)) {
      if (!this.applies(read.owner.type, check.type) || seen.has(read.owner)) continue;
      seen.add(read.owner);
      sources.push({ set: read.owner, root: read.root, path: read.path.slice(0, -1) });
    }
    // An object patched per set of arguments keeps what it does not write: only its arguments are checked.
    if (check.value.check.part) {
      if (check.value.first) diagnostics.push(...this.valueArguments(operation, check.value.check, analysis, readers, describe));
      return undefined;
    }
    // An object with key fields a query reads under the field (a connection's nodes): a value
    // written whole cannot hold it, the objects are found by their key fields.
    const keyed = this.keyedBelow(itemFields, sources, check.type, check.value.only);
    if (keyed) {
      const once = `${check.value.check.start}:keyed`;
      if (valueReported.has(once)) return undefined;
      valueReported.add(once);
      // Only a list is written whole here: an object, with arguments or without, is patched.
      const reader = describe(keyed.reader);
      const message = `"${check.value.only}" in the optimistic value of ${check.where} would be written whole, and ${reader.text} reads ${keyed.type} under it ` +
        `(${[check.value.only, keyed.path].filter(Boolean).join('.')}), which has key fields: a list written whole replaces what each query shows there, and ` +
        `cannot hold objects found by their key fields. Leave "${check.value.only}" out: it shows what the mutation returns ` +
        '(lists of objects with key fields change with insert and remove).';
      const { start, end } = check.value.check;
      const diagnostic = analysis.diagnostic('error', codes.optimisticList, start, end, message, { recipe: 'field' });
      diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${keyed.type} is read here`)];
      diagnostics.push(diagnostic);
      return undefined;
    }
    if (check.value.first) diagnostics.push(...this.valueArguments(operation, check.value.check, analysis, readers, describe));
    // In the order of the files and the places they are in: the reader a message names is the first one's.
    sources.sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
    for (const source of sources) readers.add(source.root.file);
    return sources;
  }

  /** An insert's check: the reads of the list's items, or undefined where it is said or needs nothing more. */
  private insertChecked(r: InsertReport, check: Check): Source[] | undefined {
    const { operation, analysis, diagnostics, readers, counted, describe } = r;
    const connection: ConnectionReads = { counted: [], edge: [] };
    const sources = this.insertSources(check, readers, connection);
    const first = connection.counted[0];
    if (first) counted.set(check, { what: first.what, reader: describe(first.reader).text });
    if (check.removes) return undefined;
    // `insert.edge` into a list with no edges: nothing to give the fields to.
    if (check.edge && !connection.edgeType && check.at) {
      diagnostics.push(analysis.diagnostic('error', codes.insertValue, check.at.start, check.at.end,
        `${check.where} gives insert.edge (${check.edge.text}), but ${check.into} is no connection with edges: its items are the objects themselves. ` +
        'Leave edge out.', { recipe: 'edge' }));
      return undefined;
    }
    // An edge's own fields: insert.edge gives them (`edge: { starredAt }`), or the row cannot show until the server answers.
    const ungiven = connection.edge.filter((each) => !check.edge?.fields.includes(each.what.split('.')[1]!));
    const edge = ungiven[0];
    if (edge && check.at) {
      const reader = describe(edge.reader);
      const field = edge.what.split('.')[1]!;
      const names = [...new Set(ungiven.map((each) => each.what.split('.')[1]!))];
      const example = names.map((name) => `${name}: …`).join(', ');
      const diagnostic = analysis.diagnostic('error', codes.insertValue, check.at.start, check.at.end,
        `${reader.text} reads "${field}" on each edge of ${check.into}, ` +
        (check.edge
          ? `which insert.edge of ${check.where} (${check.edge.text}) does not give: the row cannot show until the server answers. ` +
            `Add ${names.map((name) => `"${name}"`).join(', ')} to edge (edge: { ${[...check.edge.fields.map((name) => `${name}: …`), example].join(', ')} }).`
          : `which the insert of ${check.where} has no value for: it writes the edge's node, and the rest of an edge (${edge.what}) is not in the value. ` +
            `The row cannot show until the server answers. Give the edge's fields with the insert (insert: { into, value, edge: { ${example} } }), ` +
            'or leave insert out: the list is asked again once the mutation succeeds, and shows the row with its edge as the server has it.'),
        { recipe: 'edge' });
      diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field} is read here`)];
      diagnostics.push(diagnostic);
      return undefined;
    }
    // What insert.edge gives is the client's: no result carries an edge's own field, so the list is asked for the server's,
    // as for the cursor (an event's row asks nothing: its edge stays as given until the list is next asked).
    const given = connection.edge[0];
    if (given && !counted.has(check) && operation.operation === 'mutation') counted.set(check, { what: given.what, reader: describe(given.reader).text, given: true });
    if (check.feed) {
      const feeds = this.feedsOf(check.feed());
      if (feeds.lost !== undefined && check.at) {
        const advice = feeds.unprovided !== undefined
          ? `Provide ${feeds.unprovided} with the feed in the component that starts it (<${feeds.unprovided} value={feed}>), or start the feed in a hook this component calls.`
          : 'Hand the feed down as a prop from the component that starts it, or start it in a hook this component calls.';
        const diagnostic = analysis.diagnostic('warning', codes.insertFeedUnchecked, check.at.start, check.at.end,
          `The value ${check.where} inserts into ${check.into} is ${feeds.pages.length ? 'checked only against the feeds the compiler can follow it to' : 'not checked against what the feed\'s items read'}: ` +
          `the compiler cannot follow the feed to its startPages() past ${feeds.lost}. A field the items read that the value lacks is not reported, ` +
          `and the list would not show the new object until the server answers. ${advice}`, { recipe: feeds.unprovided !== undefined ? 'provide' : 'hand-down' });
        diagnostics.push(diagnostic);
      }
    }
    return sources;
  }

  /** `member`: the value is the object of a field of an interface or union (or an item of a list of one), of this member. */
  private insertFill(r: InsertReport, check: Check, reported: Set<string>, value: WrittenObject, sources: readonly Source[], prefix: string, member?: string, only?: string): void {
    const { analysis, diagnostics, readers, describe, itemFields, valueReported } = r;
    if (value.whole) {
      // The value is query data (`value: label`): what its query selects of it has to cover what the list's items read.
      for (const source of value.whole.sources()) {
        const view = this.dataView(source, itemFields);
        const missing = view && this.lacking(r, view, sources, value.type, '');
        if (!missing) continue;
        const reader = describe(missing.reader);
        const counted = source.root.kind === 'fragment'
          ? ` (Checked against what ${source.root.name} (${basename(source.root.file)}:${this.locate(source.root.file, source.root.start, source.root.end, '').line}) ` +
            `selects of ${value.whole.text}, the component's own reads: what other components read of the same object, in the queries that render it, ` +
            'is not counted, as it may not be there in each of them.)'
          : '';
        const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end,
          `${value.whole.text}, the value ${check.where} inserts into ${check.into}, is query data ` +
          (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) +
          `, which ${reader.text} reads on each item of that list: without it the list cannot show the new object until the server answers. ` +
          `Read ${value.whole.text}.${missing.call} where ${value.whole.text} comes from${missing.when !== undefined ? ', where no condition is around the read' : ''} (so its query fetches it), ` +
          `or write the value as an object literal with every field the list's items read.${missing.when === undefined ? counted : ''}`, { recipe: 'data' });
        diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
        diagnostics.push(diagnostic);
        readers.add(source.root.file);
        break;
      }
      return;
    }
    const keys = this.identityOf(value.type);
    for (const field of itemFields(sources, value.type).values()) {
      if (field.name.startsWith('__') || (only === undefined ? keys.includes(field.name) : field.name !== only)) continue;
      const written = value.fields.get(field.name);
      const definition = this.schema.field(value.type, field.name);
      const named = definition && getNamedType(definition.type);
      const abstract = !!named && isCompositeType(named) && !isObjectType(named);
      // Query data written for it, in each arm of a condition (`me ? viewer : null`).
      for (const data of named && isCompositeType(named) ? value.data?.get(field.name) ?? [] : []) {
        for (const source of data.sources()) {
          const view = this.dataView(source, itemFields);
          if (!view) continue;
          // Of an interface or union: the member the data is, or each it may be.
          const own = this.dataType(source);
          const members = !abstract
            ? [named!.name]
            : own !== undefined && !this.schema.isAbstract(own)
              ? [own]
              : this.schema.possibleTypes(named!.name).filter((possible) => own === undefined || this.schema.possibleTypes(own).includes(possible));
          let missing: Lack | undefined;
          for (const each of members) {
            missing = this.lacking(r, view, field.nested, each, '');
            if (missing && abstract && missing.member === undefined) missing = { ...missing, member: each, at: '' };
            if (missing) break;
          }
          if (!missing) continue;
          const id = `${value.start}:${field.name}:data:${data.text}`;
          if (reported.has(id)) break;
          reported.add(id);
          const reader = describe(missing.reader);
          const first = missing.what.split('.')[0]!;
          // Data a component receives: what its query selects of the object is more than the component reads (other
          // readers add theirs) in some of the queries that render it, maybe not in each: its own reads are what is sure.
          const counted = source.root.kind === 'fragment'
            ? ` (Checked against what ${source.root.name} (${basename(source.root.file)}:${this.locate(source.root.file, source.root.start, source.root.end, '').line}) ` +
              `selects of ${data.text}, the component's own reads: what other components read of the same object, in the queries that render it, ` +
              'is not counted, as it may not be there in each of them.)'
            : '';
          // The read that selects it: through a check of the member where the data may be another one.
          const known = missing.member === undefined || (missing.at === '' && own === missing.member);
          const base = missing.at ? `${data.text}.${missing.at}` : data.text;
          const read = known
            ? `${data.text}.${missing.call}`
            : `${base}${missing.at ? '?' : ''}.__typename === '${missing.member}' ? ${base}.${missing.call.slice(missing.at ? missing.at.length + 1 : 0)} : null`;
          const literal = missing.at === '' && known && missing.member !== undefined
            ? `{ __typename: '${missing.member}', id: ${data.text}.id, ${first}: ${data.text}.${missing.call.startsWith(`${first}(`) ? missing.call : first} }`
            : `{ id: ${data.text}.id, ${first}: ${data.text}.${missing.call.startsWith(`${first}(`) ? missing.call : first} }`;
          const where = missing.member === undefined ? '' : missing.at ? ` when its ${missing.at} is a ${missing.member}` : ` when it is a ${missing.member}`;
          if (check.value) {
            const diagnostic = analysis.diagnostic('error', codes.optimisticValue, value.start, value.end,
              `${data.text} in the optimistic value of ${check.where} is query data written for ${check.into}, ` +
              (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) + ', which ' +
              `${reader.text} reads on each ${field.name === check.value.only ? '' : `${prefix}${field.name} of each `}${named!.name} of ${check.type}.${check.value.only}${where}: ` +
              `the value replaces what that query shows there, so it cannot show it until the server answers. Read ${known ? read : `it, ${read},`} ` +
              `where ${data.text} comes from (so its query fetches it), or write the items as object literals with what the queries read.`, { recipe: 'data' });
            diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
            diagnostics.push(diagnostic);
            readers.add(source.root.file);
            break;
          }
          const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end,
            `${field.name}: ${data.text} in the value ${check.where} inserts into ${check.into} is query data ` +
            (missing.when !== undefined ? `that has "${missing.what}" only when ${missing.when}` : `without "${missing.what}"`) + ', which ' +
            `${reader.text} reads on the ${prefix}${field.name} of each item of that list${where}: without it the list cannot show the new object until ` +
            `the server answers. ${known ? `Read ${read}` : `Read it where ${data.text} comes from, ${read}`}${known ? ` where ${data.text} comes from` : ''}` +
            `${missing.when !== undefined ? ', where no condition is around the read' : ''} (so its query fetches it)` +
            (known ? `, or write ${field.name} as an object literal: ${literal}.` : '.') +
            (missing.when === undefined ? counted : ''), { recipe: 'data' });
          diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${missing.what.split('.').pop()} is read here`)];
          diagnostics.push(diagnostic);
          readers.add(source.root.file);
          break;
        }
      }
      if (written) {
        for (const nested of written) this.insertFill(r, check, reported, nested, field.nested, `${prefix}${field.name}.`, abstract ? nested.type : undefined);
        continue;
      }
      const id = `${value.start}:${field.name}`;
      if (reported.has(id)) continue;
      reported.add(id);
      const reader = describe(field.readers[0]!);
      const type = definition ? String(definition.type) : '';
      const list = type.startsWith('[');
      const nullable = !type.endsWith('!');
      const what = `${prefix}${field.name}`;
      if (check.value) {
        const once = `${value.start}:${what}:${reader.text}`;
        if (valueReported.has(once)) continue;
        valueReported.add(once);
        const path = prefix ? `${check.into}.${prefix.slice(check.value.only.length + 1)}` : check.into;
        const diagnostic = analysis.diagnostic('error', codes.optimisticValue, value.start, value.end,
          `The ${value.type} written for ${path.replace(/\.$/, '')} in the optimistic value of ${check.where} has no "${field.name}", which ` +
          `${reader.text} reads there${member !== undefined ? ` when it is a ${member}` : ''} on a ${check.type}: the value replaces what that query ` +
          `shows, so it cannot show it until the server answers. Write ${field.name} in it` +
          (field.args ? ` (${field.name}: value for every set of arguments, or ${field.name}: (args) => value)` : '') +
          (list ? `: ${field.name}: [] for none, or its items` : nullable ? `, or ${field.name}: null` : '') + '.', { recipe: 'fill' });
        diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field.name} is read here`)];
        diagnostics.push(diagnostic);
        continue;
      }
      const message = `The value ${check.where} inserts into ${check.into} has no "${what}", which ${reader.text} reads on ${prefix ? `the ${prefix.slice(0, -1)} of each item` : `each ${value.type}`} ` +
          `of that list${prefix && member !== undefined ? ` when it is a ${member}` : ''}: without it the list cannot show the new object until the server answers. Write ${field.name} in it` +
          (field.args ? ' (once: a new object has the same value whatever arguments it is read with)' : '') +
          (list ? `: ${field.name}: [] for none yet, or its items (object literals, or xs.map((x) => ({ ... })))` : nullable ? `, or ${field.name}: null` : '') +
          '. (Other lists of the same type show it only where it has every field their items read.)';
      const diagnostic = analysis.diagnostic('error', codes.insertValue, value.start, value.end, message, { recipe: 'fill' });
      diagnostic.related = [this.locate(reader.file, reader.start, reader.end, `${field.name} is read here`)];
      diagnostics.push(diagnostic);
    }
  }

  /** Query data written for a field: it has to select what the list's items read under it, as its own query or fragment does. */
  /**
   * The arguments a read gives the field at `key`, as code (`size: 24`): a variable as the
   * reader wrote it, a value every query computes (`size: AVATAR`) and an operation's
   * variable by its expression, a fragment's argument by its name.
   */
  private writtenAs(reader: Source, name: string): string {
    const root = reader.root;
    const ambient = 'ambient' in root && Array.isArray(root.ambient) ? root.ambient.find((value) => value.name === name) : undefined;
    if (ambient) return ambient.text;
    const variable = 'variables' in root ? root.variables.find((each) => each.name === name) : undefined;
    return variable?.expr ?? name;
  }

  private argumentsOf(reader: Source, key: string): string {
    return (reader.set.fields.get(key)?.args ?? [])
      .map((arg) => `${arg.name}: ${arg.value.kind === 'variable' ? this.writtenAs(reader, arg.value.name) : printValue(arg.value)}`).join(', ');
  }

  /**
   * The first field `demand` reads on an object of `type` that `view` does not select. Below a field of an
   * interface or union, each member the data may be is checked: `member` is the one at the deepest such
   * field above what is missing, and `at` the path to that field (empty: the data itself).
   */
  private lacking(r: InsertReport, view: DataView, demand: readonly Source[], type: string, prefix: string): Lack | undefined {
    const { itemFields } = r;
    const keys = this.identityOf(type);
    const has = view.fields(type);
    for (const [key, field] of itemFields(demand, type)) {
      if (field.name.startsWith('__') || keys.includes(field.name)) continue;
      const found = has.get(key);
      // A field with arguments is read as a call, with the arguments of the read that needs it.
      const call = field.args ? `${prefix}${field.name}({ ${this.argumentsOf(field.readers[0]!, key)} })` : `${prefix}${field.name}`;
      if (!found) return { what: `${prefix}${field.name}`, call, reader: field.readers[0]! };
      // Selected only when a condition holds: not there when it does not.
      if (found.when !== undefined) return { what: `${prefix}${field.name}`, call, reader: field.readers[0]!, when: found.when };
      const definition = this.schema.field(type, field.name);
      const named = definition && getNamedType(definition.type);
      if (!named || !field.nested.length || !isCompositeType(named)) continue;
      for (const member of isObjectType(named) ? [named.name] : this.schema.possibleTypes(named.name)) {
        const deeper = this.lacking(r, found.nested, field.nested, member, `${prefix}${field.name}.`);
        if (deeper) return deeper.member !== undefined || isObjectType(named) ? deeper : { ...deeper, member, at: `${prefix}${field.name}` };
      }
    }
    return undefined;
  }

  /** The type query data is of: its root's, or the field's at the end of its path. */
  private dataType(source: DataSource): string | undefined {
    let sets: SelectionSet[] = [source.root.set];
    for (const key of source.path) {
      const next: SelectionSet[] = [];
      const visit = (set: SelectionSet) => {
        const field = set.fields.get(key);
        if (field?.set) next.push(field.set);
        for (const inline of set.inline.values()) visit(inline);
      };
      sets.forEach(visit);
      sets = next;
    }
    return sets[0]?.type;
  }

  /**
   * The first object with key fields the project's reads of `field` on `type` reach below it
   * (`edges.node`, a Todo): its path under the field, its type and a reader. Undefined when
   * every object read below it has none: the value can be written whole.
   */
  private keyedBelow(
    itemFields: (sources: readonly Source[], type: string) => ReadonlyMap<string, { name: string; nested: Source[]; readers: Source[] }>,
    sources: readonly Source[],
    type: string,
    field: string,
  ): { path: string; type: string; reader: Source } | undefined {
    const seen = new Set<string>();
    const walk = (at: readonly Source[], owner: string, only: string | undefined, path: string): { path: string; type: string; reader: Source } | undefined => {
      for (const read of itemFields(at, owner).values()) {
        if (only !== undefined && read.name !== only) continue;
        const definition = this.schema.field(owner, read.name);
        const named = definition && getNamedType(definition.type);
        if (!named || !isCompositeType(named)) continue;
        const here = only === undefined ? `${path}${read.name}` : path;
        for (const member of this.schema.possibleTypes(named.name)) {
          if (this.identityOf(member).length) return { path: here, type: member, reader: read.readers[0]! };
          const id = `${member}:${here}`;
          if (seen.has(id) || !read.nested.length) continue;
          seen.add(id);
          const found = walk(read.nested, member, undefined, here ? `${here}.` : '');
          if (found) return found;
        }
      }
      return undefined;
    };
    return walk(sources, type, field, '');
  }

  /**
   * The fields with arguments an optimistic value writes as one value (`reactors: { totalCount }`),
   * against the sets of arguments the project reads each with on the types it writes them for:
   * more than one (a variable is a set of its own) is TACTIQL1370, listing each with where it is
   * read, which asks for a function of the arguments. With `refetch: false`, a read with a
   * variable argument below the value is TACTIQL1371: the mutation cannot repeat it, and nothing
   * asks that query again.
   */
  private valueArguments(operation: OperationIR, check: ValueCheck, analysis: ModuleAnalysis, readers: Set<string>, describe: (source: Source) => { text: string }): Diagnostic[] {
    const out: Diagnostic[] = [];
    const applies = (condition: string, type: string) => condition === type || this.schema.possibleTypes(condition).includes(type);
    const variable = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(variable)) || (value.kind === 'object' && value.fields.some((field) => variable(field.value)));
    /** The arguments of a read as code: a variable as its reader wrote it. */
    const written = (read: ListRead) => read.field.args.map((arg) => {
      if (arg.value.kind !== 'variable') return `${arg.name}: ${printValue(arg.value)}`;
      const name = arg.value.name;
      const root = read.root;
      const ambient = 'ambient' in root && Array.isArray(root.ambient) ? root.ambient.find((value) => value.name === name) : undefined;
      const variable = 'variables' in root ? root.variables.find((each) => each.name === name) : undefined;
      return `${arg.name}: ${ambient?.text ?? variable?.expr ?? name}`;
    }).join(', ');
    const sorted = (reads: readonly ListRead[]) => [...reads].sort((a, b) => compareText(a.root.file, b.root.file) || a.root.start - b.root.start || compareText(a.path.join('.'), b.path.join('.')));
    for (const plain of check.plain) {
      const sets = new Map<string, ListRead>();
      for (const read of sorted(this.readsOf(plain.field))) {
        if (!read.field.args.length || !plain.owners.some((owner) => applies(read.owner.type, owner))) continue;
        readers.add(read.root.file);
        const key = read.field.args.some((arg) => variable(arg.value)) ? `${read.root.file}#${read.root.name}#${read.path.join('.')}` : printArguments(read.field.args);
        if (!sets.has(key)) sets.set(key, read);
      }
      if (sets.size < 2) continue;
      const listed = [...sets.values()].map((read) => `(${written(read)}) in ${describe({ set: read.owner, root: read.root, path: read.path }).text}`);
      const diagnostic = analysis.diagnostic('error', codes.optimisticValue, plain.start, plain.end,
        `"${plain.field}" is written as one value in the optimistic value of ${check.where}, and the project reads ${plain.owners.join(' | ')}.${plain.field} ` +
        `with ${sets.size} sets of arguments: ${listed.join('; ')}. One value would show under each of them: write a function of the arguments, ` +
        `${plain.field}: (args) => ..., which the runtime calls for each set a query reads (${plain.field}: () => ... says it is the same for all).`, { recipe: 'function' });
      diagnostic.related = [...sets.values()].map((read) => {
        const at = describe({ set: read.owner, root: read.root, path: read.path }) as { file?: string; start?: number; end?: number; text: string };
        return this.locate(at.file ?? read.root.file, at.start ?? read.root.start, at.end ?? read.root.end, `${plain.field}(${written(read)}) is read here`);
      });
      out.push(diagnostic);
    }
    if (operation.refetch?.kind !== 'false') return out;
    const kept = (start: number, end: number, where: string, path: string, found: ListRead) => {
      readers.add(found.root.file);
      const at = describe({ set: found.owner, root: found.root, path: found.path });
      const diagnostic = analysis.diagnostic('warning', codes.optimisticValueKept, start, end,
        `With refetch: false, ${at.text} keeps the value the optimistic value of ${where} writes for ${path} until its next answer: ` +
        `it reads ${found.field.name}(${written(found)}), whose variable argument the mutation cannot repeat, so its result does not carry ` +
        'what that query shows there, and nothing asks it again. Leave refetch: false out to ask it once the mutation succeeds.', { recipe: 'leave-refetch' });
      diagnostic.related = [this.locate(found.root.file, found.root.start, found.root.end, `${found.field.name}(${written(found)}) is read here`)];
      out.push(diagnostic);
    };
    // A read with a variable argument at or below the field, on a type the value is written for.
    const below = (set: SelectionSet, read: ListRead, seen: Set<string>): ListRead | undefined => {
      for (const field of set.fields.values()) {
        if (field.args.some((arg) => variable(arg.value))) return { ...read, owner: set, field, path: [...read.path, field.key] };
        if (field.set) {
          const deeper = below(field.set, { ...read, path: [...read.path, field.key] }, seen);
          if (deeper) return deeper;
        }
      }
      for (const inline of set.inline.values()) {
        const deeper = below(inline, read, seen);
        if (deeper) return deeper;
      }
      for (const spread of set.spreads.values()) {
        if (seen.has(spread.name)) continue;
        seen.add(spread.name);
        const fragment = this.analyze(spread.file)?.fragments.get(spread.name);
        const deeper = fragment && below(fragment.set, { ...read, root: fragment, path: [] }, seen);
        if (deeper) return deeper;
      }
      return undefined;
    };
    for (const read of sorted(this.readsOf(check.field))) {
      if (!check.parents.some((parent) => applies(read.owner.type, parent))) continue;
      const found = read.field.args.some((arg) => variable(arg.value)) ? read : read.field.set && below(read.field.set, read, new Set());
      if (!found) continue;
      kept(check.start, check.end, check.where, check.path, found);
      break;
    }
    return out;
  }

  /**
   * What query data selects, as the document of its query sends it (what the query's readers
   * read merged in), or for data a fragment receives, as the fragment and those it spreads
   * select it, or for a later page of a feed read again by the path, as its entity is selected in
   * each route's pages operation. Undefined where the compiler does not know (a mutation's result).
   */
  private dataView(source: DataSource, itemFields: (sources: readonly Source[], type: string) => ReadonlyMap<string, { name: string; nested: Source[]; readers: Source[] }>): DataView | undefined {
    const { root, path } = source;
    // A derived pages operation has no document of its own: each route's copies its entity's set.
    if (root.kind === 'fragment' || root.derived) {
      // The sets at the path, inline fragments included.
      let sets: SelectionSet[] = [root.kind === 'fragment' ? root.set : root.derived!.entity];
      for (const key of path) {
        const next: SelectionSet[] = [];
        const visit = (set: SelectionSet) => {
          const field = set.fields.get(key);
          if (field?.set) next.push(field.set);
          for (const inline of set.inline.values()) visit(inline);
        };
        sets.forEach(visit);
        sets = next;
      }
      /** The guards of a field every read of it is under, as code. */
      const when = (readers: readonly Source[]) => {
        const guards = readers.map((reader) => reader.set.fields.get(reader.path[reader.path.length - 1]!)?.cond);
        if (guards.some((guard) => !guard)) return undefined;
        // `guard:[0,"show"]`: the prop `show` is true; `not:` false; a value every query computes (ambient) holds.
        const words = (key: string) => {
          const at = key.indexOf(':');
          const [use, rest] = [key.slice(0, at), key.slice(at + 1)];
          if (use === 'ambient') return `${rest.startsWith('false') ? 'a value every query computes is false' : 'a value every query computes is true'}`;
          try {
            const [index, ...path] = JSON.parse(rest) as [number, ...string[]];
            return `${path.length ? path.join('.') : `argument ${index + 1}`} is ${use === 'not' ? 'false' : 'true'}`;
          } catch {
            return key;
          }
        };
        return [...new Set(guards.flatMap((guard) => [...guard!].map(words)))].join(' or ');
      };
      const view = (sources: readonly Source[]): DataView => ({
        fields: (type) => new Map([...itemFields(sources, type)].map(([key, field]) => [key, { name: field.name, nested: view(field.nested), when: when(field.readers) }])),
      });
      return view(sets.map((set) => ({ set, root, path })));
    }
    if (root.operation !== 'query') return undefined;
    const document = parse(this.link(root).document);
    const fragments = new Map(document.definitions.flatMap((definition) => (definition.kind === Kind.FRAGMENT_DEFINITION ? [[definition.name.value, definition] as const] : [])));
    const operation = document.definitions.find((definition) => definition.kind === Kind.OPERATION_DEFINITION);
    if (!operation || operation.kind !== Kind.OPERATION_DEFINITION) return undefined;
    /** The fields of these selection sets by response key, through the fragments whose type condition holds for `type` (any, without one). */
    const collect = (sets: readonly SelectionSetNode[], type: string | undefined) => {
      // `when`: the conditions of the selections of a field, undefined once one has none.
      const out = new Map<string, { name: string; sets: SelectionSetNode[]; when: string[] | undefined }>();
      /** `@include(if: $a)` / `@skip(if: $a)` of a selection, as words, within those of what it is in. */
      const condition = (node: { readonly directives?: readonly DirectiveNode[] | undefined }, outer: string | undefined) => {
        const own = (node.directives ?? []).flatMap((directive) => {
          const test = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
          const text = test?.kind === Kind.VARIABLE ? `$${test.name.value}` : test ? print(test) : '';
          return directive.name.value === 'include' ? [`${text} is true`] : directive.name.value === 'skip' ? [`${text} is false`] : [];
        });
        return own.length || outer !== undefined ? [...(outer === undefined ? [] : [outer]), ...own].join(' and ') : undefined;
      };
      const applies = (condition: string | undefined) => !condition || type === undefined || condition === type || this.schema.possibleTypes(condition).includes(type);
      const visit = (set: SelectionSetNode, seen: ReadonlySet<string>, outer: string | undefined) => {
        for (const selection of set.selections) {
          const when = condition(selection, outer);
          if (selection.kind === Kind.FIELD) {
            const key = selection.alias?.value ?? selection.name.value;
            let at = out.get(key);
            if (!at) out.set(key, (at = { name: selection.name.value, sets: [], when: [] }));
            at.when = when === undefined || !at.when ? undefined : [...at.when, when];
            if (selection.selectionSet) at.sets.push(selection.selectionSet);
          } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            if (applies(selection.typeCondition?.name.value)) visit(selection.selectionSet, seen, when);
          } else {
            const fragment = fragments.get(selection.name.value);
            if (fragment && !seen.has(fragment.name.value) && applies(fragment.typeCondition.name.value)) visit(fragment.selectionSet, new Set([...seen, fragment.name.value]), when);
          }
        }
      };
      for (const set of sets) visit(set, new Set(), undefined);
      return out;
    };
    let sets: SelectionSetNode[] = [operation.selectionSet];
    for (const key of path) sets = collect(sets, undefined).get(key)?.sets ?? [];
    const view = (at: readonly SelectionSetNode[]): DataView => ({
      fields: (type) => new Map([...collect(at, type)].map(([key, field]) => [key, { name: field.name, nested: view(field.sets), when: field.when && [...new Set(field.when)].join(' or ') }])),
    });
    return view(sets);
  }
}
