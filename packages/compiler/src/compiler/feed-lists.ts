/**
 * The lists of feeds a mutation's rows can go into, and the key fields of types.
 */
import { join } from 'node:path';
import { getNamedType, print, visit } from 'graphql';
import '../analysis/analysis-frames.ts';
import { type KeyFragment } from '../shared/print.ts';
import { MAX_CALLBACK_HOPS } from '../analysis/analyze-tables.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { type Ast } from '../checker/backend.ts';
import { identityFields, keyFieldsOf } from '../analysis/optimistic.ts';
import { type FeedOrigin, type OperationIR, type SelectionSet } from '../ir.ts';
import { keyFragmentsOf } from '../schema/schema.ts';
import { type Source } from './compiler-types.ts';
import { CallSites } from './call-sites.ts';

export abstract class FeedLists extends CallSites {
  /** Analyzes one module (in `Analyses`). */
  abstract analyze(file: string): ModuleAnalysis | undefined;

  /**
   * The `startPages()` calls a feed comes from, through the callers of the functions it is
   * handed to as a parameter (`<Add feed={feed} />`, and on through their own props) and the
   * providers of the contexts it is read from (`useContext(FeedContext)!`), with the modules
   * that says so and the first place it cannot be followed past, as written.
   */
  /**
   * The pages operations a feed comes from, where the compiler follows it to its every
   * `startPages()` (nothing it cannot follow past): `tactiql print` asks those feeds alone.
   * `files`: the modules followed, which the answer depends on.
   */
  protected feedNames(origin: () => FeedOrigin): { names: string[] | undefined; files: readonly string[] } {
    const feeds = this.feedsOf(origin());
    if (feeds.lost !== undefined || !feeds.pages.length) return { names: undefined, files: feeds.files };
    const names: string[] = [];
    for (const at of feeds.pages) {
      const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
      if (!pages) return { names: undefined, files: feeds.files };
      names.push(pages.name);
    }
    return { names, files: feeds.files };
  }

  /**
   * Whether a feed pages by cursor as the runtime tells it (`FeedInfo.appends`: its page
   * parameter is no number): the variable it becomes is not an `Int` or a `Float`, or the
   * parameter is an object it reads fields of (`{ offset }`). An insert at the end of such a
   * `{ previous }` feed asks nothing. Undefined where the compiler cannot follow the feed to
   * each `startPages()`, or they differ.
   */
  protected pagesByCursor(origin: () => FeedOrigin): boolean | undefined {
    const feeds = this.feedsOf(origin());
    if (feeds.lost !== undefined || !feeds.pages.length) return undefined;
    const verdicts = new Set<boolean>();
    for (const at of feeds.pages) {
      const pages = this.analyze(at.file)?.operations.find((candidate) => candidate.start === at.start);
      const paged = pages?.variables.filter((variable) => /\$tactiql_(param\b|p_)/.test(variable.expr)) ?? [];
      if (!paged.length) return undefined;
      // The parameter itself (`offset`, `before ?? null`), not a field of it (`$tactiql_p_offset`).
      const whole = paged.filter((variable) => /\$tactiql_param\b(?!\s*[.?[])/.test(variable.expr));
      verdicts.add(!whole.length || whole.every((variable) => !['Int', 'Float'].includes(variable.type.replace(/!/g, ''))));
    }
    return verdicts.size === 1 ? [...verdicts][0] : undefined;
  }

  protected feedsOf(origin: FeedOrigin): { pages: FeedOrigin['pages']; files: string[]; lost?: string | undefined; unprovided?: string | undefined } {
    const pages = new Map<string, FeedOrigin['pages'][number]>();
    const files = new Set<string>();
    const seen = new Set<string>();
    const quote = (text: string | undefined) => (text === undefined ? undefined : `"${text}"`);
    let lost = quote(origin.lost);
    /** The context `lost` is about when no component of the project provides it, for the advice. */
    let unprovided: string | undefined;
    const add = (from: FeedOrigin) => {
      for (const at of from.pages) pages.set(`${at.file}:${at.start}`, at);
    };
    const visit = (param: FeedOrigin['params'][number], hops: number) => {
      const fn = param.fn;
      const id = `${fn.getSourceFile().fileName}:${fn.pos}:${param.index}:${param.path.join('.')}`;
      if (seen.has(id)) return;
      seen.add(id);
      const sites = this.callSitesOf(fn);
      if (hops > MAX_CALLBACK_HOPS || !sites.length) {
        // Nothing in the project calls it (a library's component, an entry rendered by a framework): its callers are out of sight.
        lost ??= `the parameter at ${this.position(param.fn.parameters[param.index] ?? fn)}, which nothing in the project passes it`;
        return;
      }
      for (const site of sites) {
        const file = site.getSourceFile().fileName;
        files.add(file);
        const passed = this.analysisOf(file)?.feedsPassed(site, param.index, param.path);
        if (!passed) continue;
        follow(passed, hops + 1);
      }
    };
    // A feed read from a context: what each provider of the context gives as its value there.
    const visitContext = (context: NonNullable<FeedOrigin['contexts']>[number], hops: number) => {
      const { declaration, path } = context;
      const id = `${declaration.getSourceFile().fileName}:${declaration.pos}:${path.join('.')}`;
      if (seen.has(id)) return;
      seen.add(id);
      const name = (declaration.name as Ast.Identifier).text;
      const providers = this.contextProvidersOf(declaration);
      if (hops > MAX_CALLBACK_HOPS) {
        lost ??= `the context ${name}, past more providers than it follows`;
        return;
      }
      if (!providers.length) {
        if (lost === undefined) {
          lost = `the context ${name}, which no component of the project provides`;
          unprovided = name;
        }
        return;
      }
      for (const file of providers) {
        files.add(file);
        const provided = this.analysisOf(file)?.contextFeeds(declaration, path);
        if (provided) follow(provided, hops + 1);
      }
    };
    const follow = (from: FeedOrigin, hops: number) => {
      add(from);
      lost ??= quote(from.lost);
      for (const next of from.params) visit(next, hops);
      for (const next of from.contexts ?? []) visitContext(next, hops);
    };
    add(origin);
    for (const param of origin.params) visit(param, 0);
    for (const context of origin.contexts ?? []) visitContext(context, 0);
    return { pages: [...pages.values()], files: [...files], lost, unprovided };
  }

  /** The list of a feed's pages operation whose items are of `type` (a connection's nodes): the first one, depth first. */
  protected feedList(pages: OperationIR, type: string): { source: Source; type: string } | undefined {
    const visit = (set: SelectionSet, path: readonly string[]): { source: Source; type: string } | undefined => {
      for (const field of set.fields.values()) {
        if (!field.set) continue;
        const at = [...path, field.key];
        const definition = this.schema.field(set.type, field.name);
        if (definition) {
          const printed = String(definition.type);
          const named = getNamedType(definition.type).name;
          if ((printed.startsWith('[') && named === type) || this.isConnectionOf(named, type)) return { source: { set: field.set, root: pages, path: at }, type: named };
        }
        const found = visit(field.set, at);
        if (found) return found;
      }
      for (const inline of set.inline.values()) {
        const found = visit(inline, path);
        if (found) return found;
      }
      return undefined;
    };
    return visit(pages.set, []);
  }

  private isConnectionOf(connection: string, node: string): boolean {
    const edges = this.schema.field(connection, 'edges');
    if (!edges || !String(edges.type).startsWith('[')) {
      const nodes = this.schema.field(connection, 'nodes');
      return !!nodes && String(nodes.type).startsWith('[') && getNamedType(nodes.type).name === node;
    }
    const edge = getNamedType(edges.type).name;
    const nodeField = this.schema.field(edge, 'node');
    return !!nodeField && getNamedType(nodeField.type).name === node;
  }

  /** The configured key fields a type has, without arguments. */
  keyFieldsOf(type: string): readonly string[] {
    let keys = this.keyFields.get(type);
    if (!keys) {
      keys = keyFieldsOf(this.schema, this.config.keyFields, type, this.config.keys);
      this.keyFields.set(type, keys);
    }
    return keys;
  }

  /** For an interface or union: the inline fragments that select the key fields of each type it can be. */
  keyFragmentsOf(type: string): readonly KeyFragment[] {
    let fragments = this.keyFragments.get(type);
    if (!fragments) {
      fragments = keyFragmentsOf(this.schema, (each) => this.keyFieldsOf(each), type);
      this.keyFragments.set(type, fragments);
    }
    return fragments;
  }

  /**
   * The fields that find an object on screen for an optimistic value: the configured
   * key fields, or `id` when the config turns adding them to selections off.
   */
  identityOf(type: string): readonly string[] {
    return this.config.keyFields.length ? this.keyFieldsOf(type) : identityFields(this.schema, [], type, this.config.keys);
  }
}
