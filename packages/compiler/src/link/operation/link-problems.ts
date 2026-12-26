/**
 * What is wrong with a linked operation, and the values its fragments' variables stand for.
 */
import { isInterfaceType, parse, TypeInfo, validate, visit, visitWithTypeInfo, GraphQLError, type DocumentNode } from 'graphql';
import { codes, type Code, type ExtraArgs } from '../../diagnostics/diagnostics.ts';
import { type Argument, type ArgValue, type FragmentIR, type RootIR, type SpreadNode } from '../../ir.ts';
import { printValue } from '../../shared/print.ts';
import { collectVariables, FIELD_STEP, lackingFields, originsOf, variable } from '../link-functions.ts';
import type { LinkProblem } from '../link.ts';
import { ownNames, type OwnNames } from '../own-names.ts';
import { AddedFields } from './added-fields.ts';

export abstract class LinkProblems extends AddedFields {
  /**
   * Reports what GraphQL rejects of a document. Fields one response key cannot hold are no problem: they are sent
   * under keys of their own (see own-names.ts), and the document with those is returned.
   */
  protected validate(document: string, native: boolean): OwnNames | undefined {
    const name = this.operation.name;
    const label = native ? ' (with fragment arguments)' : '';
    try {
      const parsed = parse(document, { experimentalFragmentArguments: native });
      let errors = validate(this.host.schema, parsed);
      const named = errors.some((error) => /conflict because (subfields|they return conflicting types)/.test(error.message))
        ? ownNames(this.host.schema, parsed, document) : undefined;
      if (named) errors = validate(this.host.schema, parse(named.document, { experimentalFragmentArguments: native })).length ? errors : [];
      for (const error of errors) {
        const problem = this.problem(codes.invalidDocument, `The query built for ${name}${label} is not valid: ${error.message}`, undefined, { recipe: 'report-bug' });
        const origins = originsOf(parsed, error);
        if (origins.length && !problem.origins) problem.origins = origins;
      }
      this.incomplete(parsed);
      return named;
    } catch (cause) {
      this.problem(codes.invalidDocument, `The query built for ${name}${label} could not be parsed: ${(cause as Error).message}`, undefined, { recipe: 'report-bug' });
      return undefined;
    }
  }

  /**
   * A field of an interface the document selects that a type the schema says implements the interface does not
   * have (graphql-js calls such a schema invalid, and TactiQL compiles against it as it is): the server's answer for
   * that type has no such field, so it is an error at the read (TACTIQL2007), naming the types and the field.
   */
  private incomplete(document: DocumentNode): void {
    const lacking = lackingFields(this.host.schema);
    if (!lacking.size) return;
    const info = new TypeInfo(this.host.schema);
    visit(document, visitWithTypeInfo(info, {
      Field: (node) => {
        const parent = info.getParentType();
        const types = parent && isInterfaceType(parent) ? lacking.get(`${parent.name}.${node.name.value}`) : undefined;
        if (!types) return;
        const field = `${parent!.name}.${node.name.value}`;
        const which = types.length === 1 ? types[0]! : `${types.slice(0, -1).join(', ')} and ${types.at(-1)}`;
        const problem = this.problem(codes.incompleteImplementation,
          `${field}, which ${which} ${types.length === 1 ? 'does' : 'do'} not have, though the schema says ${types.length === 1 ? 'it implements' : 'they implement'} ${parent!.name}: ` +
          `the server's answer for ${types.length === 1 ? `a ${which}` : 'those types'} has no ${node.name.value}.`,
          undefined, { recipe: 'narrow-to-types' });
        const origins = originsOf(document, new GraphQLError(problem.message, { nodes: [node] }));
        if (origins.length && !problem.origins) problem.origins = origins;
      },
    }));
  }

  /** A file as messages name it (see `LinkHost.relative`). */
  private named(file: string): string {
    return this.host.relative?.(file) ?? file;
  }

  /** A code with several causes names the recipe for this one (`extra.recipe`). */
  protected problem<C extends Code>(code: C, message: string, at?: LinkProblem['at'], ...[extra]: ExtraArgs<C, Pick<LinkProblem, 'related' | 'help' | 'fix'>>): LinkProblem {
    const id = `${code}:${at?.file}:${at?.start}:${at?.end}:${message}`;
    const known = this.problems.get(id);
    if (known) return known;
    const problem: LinkProblem = { code, message, at };
    if (extra?.related) problem.related = extra.related;
    if (extra?.help) problem.help = extra.help;
    if (extra?.fix) problem.fix = extra.fix;
    if (extra?.recipe) problem.recipe = extra.recipe;
    this.problems.set(id, problem);
    return problem;
  }

  /**
   * A value bound to an argument as the source writes it, for help: an operation
   * variable is the expression it is computed from where the query starts.
   */
  protected sourceOf(value: ArgValue | undefined): string {
    if (!value) return '(not passed)';
    if (value.kind !== 'variable') return printValue(value);
    const expr = this.variables.find((each) => each.name === value.name)?.expr;
    if (expr === undefined) return `$${value.name}`;
    return expr.length > 60 ? `${expr.slice(0, 59)}…` : expr;
  }

  /** `$size is props.big ? 64 : 24`, for each operation variable some arguments use. */
  protected variablesOf(args: readonly Argument[]): string[] {
    const used = new Set<string>();
    for (const arg of args) collectVariables(arg.value, used);
    return [...used].flatMap((name) => {
      const source = this.sourceOf(variable(name));
      return source === `$${name}` ? [] : [`$${name} is ${source}`];
    });
  }

  protected resolve(spread: SpreadNode, stack: readonly string[], root: RootIR): FragmentIR | undefined {
    const again = stack.lastIndexOf(spread.name);
    if (again >= 0) {
      // Spread again on the same object (`first(todo)` -> `second(todo)` -> `first(todo)`, QA12 #10): what it selects is
      // selected there already (see `sameLevelCycle`). Only a cycle through a field is a data path that recurses.
      if (!stack.slice(again + 1).includes(FIELD_STEP)) return undefined;
      this.problem(codes.fragmentCycle,
        `Fragments cannot be recursive, but ${[...stack, spread.name].filter((name) => name !== FIELD_STEP).join(' → ')} spreads itself. Recursive components need a query per level.`,
        undefined, { recipe: 'query-per-level' });
      return undefined;
    }
    const fragment = this.host.fragmentOf(spread);
    if (!fragment) {
      // What a caller reads through a function it gets back: none, when it never reads through it.
      if (spread.optional) return undefined;
      // A module of the project whose analysis reported an error: that error is the cause, where the code to change is.
      if (this.host.failed?.(spread.file)) {
        this.failedModules.add(spread.file);
        return undefined;
      }
      // A module of the project that did not make it: nothing in the user's setup to change.
      if (this.host.inProject?.(spread.file)) {
        this.problem(codes.missingFragment,
          `Fragment "${spread.name}" was not found in ${spread.file}: that module is part of the project, and its analysis made no fragment of that name.`,
          undefined, {
            recipe: 'report-bug',
            help: `This is a compiler bug, not a problem with your setup: report it with the code that reads the data the fragment is named after ` +
              `(tactiql print ${root.name} shows the document). Until it is fixed, read what you need where the data is.`,
          });
      } else {
        this.problem(codes.missingFragment,
          `Fragment "${spread.name}" was not found in ${spread.file}: that module is not part of the TypeScript project. Include it in tsconfig.json ("include").`,
          undefined, { recipe: 'include-module' });
      }
      return undefined;
    }
    if (this.host.leftOut?.(fragment)) {
      this.leftOut.add(fragment);
      return fragment;
    }
    const existing = this.fragments.get(spread.name);
    if (existing && existing !== fragment) {
      this.problem(codes.duplicateName,
        `Two different fragments are named "${spread.name}" (${this.named(existing.file)} and ${this.named(fragment.file)}), and this query uses both. ` +
        'Rename one of the functions or modules.',
        { file: root.file, start: spread.start, end: spread.end }, { recipe: 'rename' });
      return undefined;
    }
    this.fragments.set(spread.name, fragment);
    return fragment;
  }
}
