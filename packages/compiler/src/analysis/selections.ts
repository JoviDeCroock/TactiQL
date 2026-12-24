/**
 * Selecting a field in the targets a read reaches (`selectField`), and the rewrite of a field call
 * into a read of its response key. What it calls further up the chain is declared as abstract
 * members in the layers below, or here when no other layer calls it.
 */
import { dirname, relative, sep } from 'node:path';
import type { GraphQLField } from 'graphql';
import type { Edit, ReadProvenance } from './analysis-results.ts';
import type { CheckedRead, Target } from './analysis-types.ts';
import { dedupeTargets, isOptionalArgument, readableWithout, responsePath, shortHash, variablePaths } from './analyze-functions.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { START_QUERY } from '../schema/codegen.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { ambientBindingKey, createSelectionSet, mergeCondition, type Argument, type ArgValue, type RootIR, type SelectionSet } from '../ir.ts';
import { keyOf } from '../shared/node-keys.ts';
import { MutationCalls } from './operations/mutation-calls.ts';
import { printArguments } from '../shared/print.ts';
import { isRequiredInput } from '../schema/schema-defaults.ts';

export abstract class Selections extends MutationCalls {
  protected aliasEdits = new Map<string, Edit>();
  protected checkedReads = new Map<string, CheckedRead>();
  /**
   * Reads of fields whose arguments were rejected (TACTIQL1002, TACTIQL1003): the field is
   * not selected, and what is read from it would only repeat that error as TACTIQL1001.
   */
  protected rejectedFields = new Set<string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Records where a read lands for `tactiql why`, and a structural read with its declarations (in `Provenance`). */
  protected abstract recordRead(read: Ast.Node, land: ReadProvenance['lands'][number], structural?: Sync.Symbol): void;

  /** The data copies write a field as (see `Target.written`); what cannot be traced is reported (in `ObjectMembers`). */
  protected abstract writtenTargets(targets: readonly Target[], name: string, access: Ast.Node): readonly Target[];

  // ---------------------------------------------------------------------------
  // Selections
  // ---------------------------------------------------------------------------

  protected selectField(
    targets: readonly Target[],
    typenames: readonly string[],
    fieldName: string,
    access: Ast.Node,
    known?: { readonly args: readonly Argument[]; readonly key: string },
    structural?: Sync.Symbol,
  ): readonly Target[] {
    const out: Target[] = [];
    // `known` arguments come from another function's selection (see `Returned`).
    const call = known ? undefined : this.callOf(access);
    // Read through a nested feed's page (page one with the parent, later pages in its pages
    // operation): compiled code reads one response key, the pages operation's, in every root.
    const feed = targets.find((target) => target.root.kind === 'operation' && this.operationMeta.get(target.root)?.pages?.nested)?.root;
    let feedKey: string | undefined;
    if (feed) targets = [...targets].sort((a, b) => Number(b.root === feed) - Number(a.root === feed));
    for (const target of targets) {
      const cond = target.late ? null : this.conditionOf(access, target.root);
      if (!target.late && target.set === target.root.set && target.root.kind === 'operation') this.checkRootGuard(access, target.root, fieldName);
      if (fieldName === '__typename') {
        const existing = target.set.fields.get(fieldName);
        if (existing) existing.cond = mergeCondition(existing.cond, cond);
        else target.set.fields.set(fieldName, { key: fieldName, name: fieldName, args: [], set: undefined, cond });
        this.recordRead(access, { root: target.root, set: target.set, key: fieldName, field: fieldName }, structural);
        continue;
      }

      // Select on the narrowest types the checker allows at this point: the whole
      // abstract type when nothing was ruled out, inline fragments otherwise.
      const possible = this.schema.possibleTypes(target.set.type);
      const narrowed = typenames.filter((name) => possible.includes(name));
      if (!narrowed.length) continue;
      const sets: SelectionSet[] = [];
      if (narrowed.length === possible.length && this.schema.field(target.set.type, fieldName)) {
        sets.push(target.set);
      } else {
        for (const name of narrowed) {
          if (!this.schema.field(name, fieldName)) continue;
          if (name === target.set.type) {
            sets.push(target.set);
            continue;
          }
          let inline = target.set.inline.get(name);
          if (!inline) target.set.inline.set(name, (inline = createSelectionSet(name)));
          sets.push(inline);
        }
      }

      for (const set of sets) {
        const definition = this.schema.field(set.type, fieldName)!;
        let args: readonly Argument[] = known?.args ?? [];
        if (definition.args.length && !known && !call && !readableWithout(definition)) {
          const optional = definition.args.every(isOptionalArgument);
          const required = definition.args.filter((arg) => !isOptionalArgument(arg)).map((arg) => `${arg.name}: <${String(arg.type)}>`);
          const byKey = this.keyNamesMore(access, set.type);
          if (byKey) {
            // Read by a key that names other fields too (`user[field]`, `field: 'name' | 'avatar'`): no call after the read
            // passes the arguments, since what it reads is not always this field.
            this.report('error', codes.argsNotCalled, access,
              `"${fieldName}" takes arguments, and "${this.text(byKey.key)}" may name it, but a read by key passes none. Read "${fieldName}" by name, ` +
                `${this.text(byKey.receiver)}.${fieldName}(${optional ? '' : `{ ${required.join(', ')} }`}), ` +
                (byKey.others.length
                  ? `and read by the key only the other fields, typed as their names (for example ${this.keyTypeExample(set.type, byKey.others)}).`
                  : 'and read no field by that key.'),
              { recipe: 'read-by-name' });
            this.rejectedFields.add(keyOf(access));
            continue;
          }
          if (access.kind === this.kind.BindingElement) {
            // (Its name in the braces: a call written there is no code.)
            const holder = this.holderOf(access);
            this.report('error', codes.argsNotCalled, access,
              `"${fieldName}" takes arguments, so it has to be called on its object: write ${holder.text}.${fieldName}(${optional ? '' : `{ ${required.join(', ')} }`}) ` +
                `where it is read${holder.how}, instead of taking it out in braces.`,
              { recipe: 'call-on-data' });
            this.rejectedFields.add(keyOf(access));
            continue;
          }
          this.report('error', codes.argsNotCalled, access,
            optional
              ? `"${fieldName}" takes arguments, so it has to be called: ${fieldName}({ ... }). Its arguments are optional, but it can be null, ` +
                `so reading it without a call would lose that: ${fieldName}() reads it with none.`
              : `"${fieldName}" takes arguments, so it has to be called with the ones it requires: ${this.text(access)}({ ${required.join(', ')} }).`,
            { ...this.callFix(definition, access), recipe: optional ? 'call-with-none' : 'pass-arguments' });
          this.rejectedFields.add(keyOf(access));
          continue;
        }
        if (definition.args.length && !known && call) {
          const printed = this.fieldArguments(definition, call, target.root);
          if (printed === undefined) {
            this.rejectedFields.add(keyOf(access));
            continue;
          }
          args = printed;
        }
        let key = known?.key ?? (args.length ? `${fieldName}_${shortHash(printArguments(args) + this.ambientIn(args, target.root))}` : fieldName);
        let note: string | undefined;
        if (feed && target.root === feed) feedKey ??= key;
        else if (feed && feedKey !== undefined && feedKey !== key) {
          // The page parameter at its default here, a variable there: the parent's page one.
          if (definition.args.length) note = `first page of ${feed.name}`;
          key = feedKey;
        }
        if (definition.args.length && call) {
          this.rewriteFieldCall(access, call, key);
          this.recordCheck(access, call, key, args, target.root, set);
        }

        let field = set.fields.get(key);
        if (field && (field.name !== fieldName || printArguments(field.args) !== printArguments(args))) {
          // The key is a short hash of the arguments, so that every module computes the
          // same one on its own; two argument lists can still hash alike.
          this.report('error', codes.responseKeyCollision, access,
            `${fieldName}${printArguments(args)} and ${field.name}${printArguments(field.args)} get the same response key "${key}" ` +
            `in this selection, so one would overwrite the other. Read one of them from its own query (a component with its own ${START_QUERY}()).`);
          continue;
        }
        if (field) field.cond = mergeCondition(field.cond, cond);
        else set.fields.set(key, (field = { key, name: fieldName, args, set: undefined, cond }));
        if (note) field.note ??= note;
        if (note && feed && feed.kind === 'operation') field.firstPageOf ??= feed;
        this.recordRead(access, { root: target.root, set, key, field: fieldName }, structural);

        const childType = this.schema.compositeFieldType(definition);
        if (childType) {
          field.set ??= createSelectionSet(childType);
          out.push(target.late ? { set: field.set, root: target.root, late: true } : { set: field.set, root: target.root });
        }
      }
    }
    if (targets.some((target) => target.written)) out.push(...this.writtenTargets(targets, fieldName, access));
    return dedupeTargets(out);
  }

  /**
   * What the values a fragment's arguments take from its module are (`SMALL.size`), for the response key: a fragment calls
   * its variable by the argument, so two components given one object would read `avatar({ size: SMALL.size })` and
   * `avatar({ size: LARGE.size })` under one key. By the declarations read, their files as the generated module sees them:
   * one key wherever the project is checked out, and in lower case, as a checker names files on a disk that ignores case.
   */
  private ambientIn(args: readonly Argument[], root: RootIR): string {
    if (root.kind !== 'fragment' || !root.ambient) return '';
    const names = new Set(args.flatMap((arg) => variablesIn(arg.value)));
    const from = dirname(this.host.generatedFile).toLowerCase();
    const fileOf = (file: string) => relative(from, file.toLowerCase()).split(sep).join('/');
    return root.ambient.filter((value) => names.has(value.name)).map((value) => `|${JSON.stringify([value.name, value.template,
      value.bindings.map((binding) => (binding.file === undefined ? ambientBindingKey(binding) : `${fileOf(binding.file)}#${binding.local}`))])}`).join('');
  }

  /**
   * For a read by a key that is not written as one name (`user[field]`, `todo.author[key as keyof User]`): the key, what
   * it is read of, and the other fields of `typename` its type names that take no arguments. Undefined for any other read.
   */
  private keyNamesMore(access: Ast.Node, typename: string): { key: Ast.Node; receiver: Ast.Node; others: string[] } | undefined {
    if (access.kind !== this.kind.ElementAccessExpression) return undefined;
    const { argumentExpression: key, expression: receiver } = access as Ast.ElementAccessExpression;
    if (this.literalKey(key) !== undefined) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(key);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const others = members.flatMap((member) => member.flags & TypeFlags.StringLiteral ? [(member as Sync.StringLiteralType).value] : [])
      .filter((name) => name !== '__typename' && !!this.schema.field(typename, name) && !this.schema.field(typename, name)!.args.length);
    return { key, receiver, others: [...new Set(others)].sort() };
  }

  /**
   * Up to three of the names a key reads, as an example of the type to give it: scalars that are not deprecated where there
   * are any (a key typed 'author' | 'details' would be reported again, TACTIQL1343).
   */
  private keyTypeExample(typename: string, names: readonly string[]): string {
    const examples = this.schema.keyExamples([typename], names);
    return (examples.length ? examples : names).slice(0, 3).map((name) => `'${name}'`).join(' | ');
  }

  /** What to call a field on that a pattern takes out (`const { note } = todo`), and what to write first where that has no name. */
  protected holderOf(binding: Ast.Node): { text: string; how: string } {
    const k = this.kind;
    const of = binding.parent?.parent;
    const given = of?.kind === k.VariableDeclaration ? (of as Ast.VariableDeclaration).initializer : undefined;
    if (!given) return { text: '<data>', how: ' (with the object it is a field of kept under a name)' };
    const text = this.text(this.skipOuter(given));
    if (/^[\w$]+(?:\.[\w$]+)*$/.test(text)) return { text, how: '' };
    const name = text === `${START_QUERY}()` ? 'query' : 'data';
    return { text: name, how: ` (after const ${name} = ${this.shortText(given)})` };
  }

  /** Calling a field whose arguments are all optional is a certain fix: `todo.comments()`. */
  private callFix(field: GraphQLField<unknown, unknown>, access: Ast.Node): Pick<Diagnostic, 'fix'> | undefined {
    if (field.args.some(isRequiredInput)) return undefined;
    return {
      fix: {
        description: `Call ${field.name}() without arguments`,
        edits: [{ file: this.file, start: access.end, end: access.end, text: '()' }],
      },
    };
  }

  /** Remembers a read whose arguments hoist values, for the development check (see `rewrites`). */
  private recordCheck(access: Ast.Node, call: Ast.CallExpression, key: string, args: readonly Argument[], root: RootIR, set: SelectionSet): void {
    // Literal arguments are checked too: nothing to compare, but a fixture of `mock()` the
    // read is made on is handed the arguments (see `verifyArguments` of the runtime).
    const paths = variablePaths(args);
    const id = keyOf(access);
    let known = this.checkedReads.get(id);
    // Equal keys mean equal printed arguments, so the same variables at the same paths.
    if (!known) this.checkedReads.set(id, (known = { access, call, key, roots: new Map(), rootFiles: new Set(), paths, rootPaths: new Map() }));
    else if (known.key !== key) return;
    known.rootFiles.add(root.file);
    if (!known.rootPaths.has(root.name)) known.rootPaths.set(root.name, paths);
    let places = known.roots.get(root.name);
    if (!places) known.roots.set(root.name, (places = new Set()));
    if (root.kind !== 'fragment') return;
    const place = responsePath(root.set, set);
    // A set that is not found has no place to tell spreads apart by: the runtime skips the check there.
    places.add(place === undefined ? '?' : place.join('.'));
  }

  /** Compiled code reads the response key instead of calling the field. */
  private rewriteFieldCall(access: Ast.Node, call: Ast.CallExpression, key: string): void {
    const id = keyOf(access);
    // Two separate edits, the member name and the argument list, so everything
    // between them survives: `?.`, and parentheses around the callee.
    let edit: Edit;
    if (access.kind === this.kind.PropertyAccessExpression) {
      const name = (access as Ast.PropertyAccessExpression).name;
      edit = { start: name.getStart(this.sourceFile), end: name.end, text: key };
    } else if (access.kind === this.kind.ElementAccessExpression) {
      // The `[` token ends where the key's leading trivia starts, comments included, so
      // its position comes from the tree rather than from searching the text.
      const argument = (access as Ast.ElementAccessExpression).argumentExpression;
      const bracket = argument.pos - 1;
      const close = access.end - 1;
      if (this.sourceFile.text[bracket] !== '[' || this.sourceFile.text[close] !== ']') return;
      if (this.isPure(argument)) {
        edit = { start: bracket, end: access.end, text: `[${JSON.stringify(key)}]` };
      } else {
        // The key has effects (`q[(n++, 'todo')]`): it still runs, then the response key is read.
        edit = { start: bracket, end: bracket + 1, text: '[(' };
        const after: Edit = { start: close, end: access.end, text: `, ${JSON.stringify(key)})]` };
        const known = this.aliasEdits.get(`${id}:close`);
        if (known && known.text !== after.text) {
          this.report('error', codes.untraceable, access,
            'This call feeds more than one query with different arguments. Read it from a single query.', { recipe: 'pass-as-parameter' });
          return;
        }
        this.aliasEdits.set(`${id}:close`, after);
      }
    } else {
      return;
    }
    const existing = this.aliasEdits.get(id);
    if (existing && existing.text !== edit.text) {
      this.report('error', codes.untraceable, access,
        'This call feeds more than one query with different arguments. Read it from a single query.', { recipe: 'pass-as-parameter' });
      return;
    }
    this.aliasEdits.set(id, edit);
    this.aliasEdits.set(`${id}:call`, { start: call.expression.end, end: call.end, text: '' });
  }
}

/** The names of the variables in an argument's value. */
const variablesIn = (value: ArgValue): string[] =>
  value.kind === 'variable' ? [value.name] : value.kind === 'list' ? value.items.flatMap(variablesIn) : value.kind === 'object' ? value.fields.flatMap((field) => variablesIn(field.value)) : [];
