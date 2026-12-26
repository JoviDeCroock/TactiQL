/**
 * What is said of server components, cache lifetimes and Graphcache's config.
 */
import { relative } from 'node:path';
import '../analysis/analysis-frames.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { type LaterSite } from '../analysis/analysis-results.ts';
import { type Ast } from '../checker/backend.ts';
import { partKeys } from '../link/later.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { MIN_PREFETCHABLE_STALE } from '../project/next.ts';
import { ServerGraph, type ServerOrigin } from '../project/server.ts';
import { entered, WHOLE_PROJECT, within } from '../checker/text-reads.ts';
import { type Uses, type TextReads, isComponentOrigin, originNoun } from './compiler-types.ts';
import { Linking } from './linking.ts';

export abstract class ServerNotes extends Linking {
  /** Whether what a module specifier is of leaves nothing in the code that runs (in `ModuleDiagnostics`). */
  protected abstract importsTypesOnly(specifier: Ast.Node): boolean;
  /** The diagnostics the project shows (in `Compiler`). */
  abstract shown(diagnostics: readonly Diagnostic[]): Diagnostic[];

  /** The paths to what a part brings on an object, which tell it is in (see `partKeys`). */
  laterKeys(site: LaterSite): readonly (readonly string[])[] {
    const fragment = this.analyze(site.file)?.fragments.get(site.fragment);
    if (!fragment) return [];
    return partKeys(fragment, (name, file) => this.analyze(file)?.fragments.get(name), (type) => this.identityOf(type), (type, field) => this.schema.field(type, field)?.type);
  }

  /**
   * What each analysis and each module's links read of other files' text in this snapshot, which
   * analyses and links they entered, and the files read with none running (see text-reads.ts).
   */
  textReads(): { analyses: ReadonlyMap<string, TextReads>; links: ReadonlyMap<string, TextReads>; outputs: ReadonlyMap<string, TextReads>; unattributed: ReadonlyMap<string, number> } {
    const of = (uses: ReadonlyMap<string, Uses>) => new Map([...uses].map(([file, { texts, entered }]) => [file, { texts, entered }]));
    return { analyses: of(this.analysisUses), links: of(this.linkUses), outputs: of(this.outputUses), unattributed: this.unattributed };
  }

  /** The source file of a module of the project. */
  sourceFileOf(file: string): Ast.SourceFile | undefined {
    return this.program.getSourceFile(file);
  }

  /** `src/app/page.tsx:4:27`: a path from the root, since a Next.js app has many files of one name. */
  private where(at: { file: string; start: number; end: number }): string {
    const { line, column } = this.locate(at.file, at.start, at.end, '');
    return `${relative(this.config.root, at.file)}:${line}:${column}`;
  }

  /** What runs code on the server, for TACTIQL1185: `the route handler GET of src/app/api/route.ts`. */
  private describeOrigin(origin: ServerOrigin): string {
    const file = relative(this.config.root, origin.file);
    const name = origin.name;
    switch (origin.kind) {
      case 'route handler': return `the route handler ${name} of ${file}`;
      case 'server action': return `the server action ${name} of ${file}`;
      case 'proxy': return `the proxy (middleware) ${file}`;
      case 'instrumentation': return `${name} of ${file}, which Next.js runs when the server starts`;
      case 'metadata': return `the metadata file ${file}, which Next.js runs on the server`;
      case 'module': return `the top-level code of ${file}, a server module`;
      case 'entry':
      case 'unimported': {
        const what = origin.kind === 'entry' ? 'one of the files serverComponents.entries names' : 'a route of its own (nothing in the project imports it)';
        return `${name === 'default' ? 'the default export of' : name === 'top-level code' ? 'the top-level code of' : `the export ${name} of`} ${file}, ${what}`;
      }
      default:
        // A route file of the app router: its default export (or the module itself) is a server component; other exports Next.js calls.
        return name === 'default' || name === 'top-level code'
          ? `the ${origin.kind} ${file}, a server component`
          : `${name} of the ${origin.kind} ${file}, which Next.js calls on the server`;
    }
  }

  protected server(): ServerGraph {
    entered(WHOLE_PROJECT);
    return (this.serverGraph ??= new ServerGraph(this));
  }

  /** A module's source file to ask the server graph about: read for the graph, which reads every file (`WHOLE_PROJECT`). */
  protected serverSourceFile(file: string): Ast.SourceFile | undefined {
    const graph = this.server();
    return within(graph.frame, () => this.sourceFileOf(file));
  }

  /**
   * TACTIQL1271, a note of a dev server: a function whose body starts with 'use cache: private'
   * runs a definition (api.fetch, api.preload) and keeps its entry for a `stale` under 30 s,
   * which Next.js leaves out of every prefetch. The `stale` is what its `cacheLife()` call
   * says where the compiler can read it (a number written in the call, a profile of Next.js
   * or of next.config), else the `default` profile's; a value it cannot read says nothing.
   */
  cacheLifeNotes(file: string): Diagnostic[] {
    const analysis = this.analyze(file);
    if (!analysis) return [];
    // Part of the module's output: what it reads, the module's output frame owes.
    return within(this.outputFrame(analysis.file), () => {
      entered(analysis.file);
      return this.cacheLifeNotesOf(analysis);
    });
  }

  private cacheLifeNotesOf(analysis: ModuleAnalysis): Diagnostic[] {
    const next = this.config.next;
    const sourceFile = this.sourceFileOf(analysis.file);
    if (!this.config.serverComponents || !next || !sourceFile || !sourceFile.text.includes('use cache: private')) return [];
    const k = this.backend.ast.SyntaxKind;
    // The local names of next/cache's cacheLife.
    const cacheLifeNames = new Set<string>();
    for (const statement of sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      if ((declaration.moduleSpecifier as Ast.StringLiteral).text !== 'next/cache') continue;
      const named = declaration.importClause?.namedBindings;
      if (named?.kind !== k.NamedImports) continue;
      for (const element of (named as Ast.NamedImports).elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === 'cacheLife' || imported === 'unstable_cacheLife') cacheLifeNames.add(element.name.text);
      }
    }
    const directiveOf = (node: Ast.Node): string | undefined => {
      const body = (node as Ast.FunctionLikeDeclaration).body;
      if (!body || body.kind !== k.Block) return undefined;
      for (const statement of (body as Ast.Block).statements) {
        const expression = (statement as Ast.ExpressionStatement).expression;
        if (statement.kind !== k.ExpressionStatement || expression.kind !== k.StringLiteral) break;
        const text = (expression as Ast.StringLiteral).text;
        if (text === 'use cache' || text.startsWith('use cache:')) return text;
      }
      return undefined;
    };
    const isFunction = (node: Ast.Node) =>
      node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction || node.kind === k.MethodDeclaration;
    const out: Diagnostic[] = [];
    const visit = (node: Ast.Node) => {
      if (isFunction(node) && directiveOf(node) === 'use cache: private') check(node);
      node.forEachChild(visit);
    };
    // One private cache: the definitions it runs, and the stale its cacheLife() calls give (none: the default profile).
    const check = (fn: Ast.Node) => {
      const runs: Ast.CallExpression[] = [];
      const lives: { call: Ast.CallExpression; stale: number | undefined; said: string }[] = [];
      const inside = (node: Ast.Node) => {
        // A function of its own with a cache directive is another entry.
        if (node !== fn && isFunction(node) && directiveOf(node)) return;
        if (node.kind === k.CallExpression) {
          const call = node as Ast.CallExpression;
          const use = analysis.definitionUse(call);
          if (use && (use.kind === 'fetch' || use.kind === 'preload')) runs.push(call);
          const callee = call.expression;
          if (callee.kind === k.Identifier && cacheLifeNames.has((callee as Ast.Identifier).text)) {
            const arg = call.arguments[0];
            if (arg?.kind === k.StringLiteral) {
              const name = (arg as Ast.StringLiteral).text;
              lives.push({ call, stale: next.staleOf[name], said: `cacheLife('${name}')` });
            } else if (arg?.kind === k.ObjectLiteralExpression) {
              // The last that may set it: `{ stale }`, a spread or a computed name gives a value that is not written here.
              const property = (arg as Ast.ObjectLiteralExpression).properties.findLast((each) =>
                each.kind === k.SpreadAssignment || each.name?.kind === k.ComputedPropertyName || (each.name as Ast.Identifier | undefined)?.text === 'stale');
              const value = property?.kind === k.PropertyAssignment && property.name?.kind !== k.ComputedPropertyName ? (property as Ast.PropertyAssignment).initializer : undefined;
              if (!property) lives.push({ call, stale: next.staleOf['default'], said: 'cacheLife() without a stale' });
              else if (value?.kind === k.NumericLiteral) lives.push({ call, stale: Number((value as Ast.NumericLiteral).text), said: `cacheLife({ stale: ${(value as Ast.NumericLiteral).text} })` });
              else lives.push({ call, stale: undefined, said: '' });
            } else {
              lives.push({ call, stale: undefined, said: '' });
            }
          }
        }
        node.forEachChild(inside);
      };
      inside(fn);
      if (!runs.length) return;
      const entries = lives.length ? lives : [{ call: undefined, stale: next.staleOf['default'], said: "Next.js's default profile (experimental.staleTimes.static)" }];
      for (const { call, stale, said } of entries) {
        if (stale === undefined || stale >= MIN_PREFETCHABLE_STALE) continue;
        const at = call ?? fn;
        const start = at.getStart(sourceFile);
        const run = runs[0]!;
        const { line } = sourceFile.getLineAndCharacterOfPosition(run.getStart(sourceFile));
        out.push(analysis.diagnostic('note', codes.privateCacheNotPrefetched, start, call ? call.end : start + 1,
          `This 'use cache: private' entry is stale after ${stale} s (${said}), and Next.js leaves an entry whose stale is under ` +
          `${MIN_PREFETCHABLE_STALE} s out of every prefetch: a <Link prefetch> to the route (a runtime prefetch) holds no data of ` +
          `${sourceFile.text.slice(run.expression.getStart(sourceFile), run.expression.end)}(...) at line ${line + 1}, which the visitor's navigation then waits for. ` +
          `Give it ${MIN_PREFETCHABLE_STALE} s or more (cacheLife({ stale: ${MIN_PREFETCHABLE_STALE} })) to have it prefetched; or keep it fresher on purpose with ` +
          `// tactiql-ignore ${codes.privateCacheNotPrefetched} on the line before.`));
      }
    };
    visit(sourceFile);
    return this.shown(out);
  }

  /** With `serverComponents`: hooks in a server module (TACTIQL1185), a client made at its top level (TACTIQL1186). */
  protected serverDiagnostics(analysis: ModuleAnalysis): Diagnostic[] {
    if (!this.config.serverComponents) return [];
    const out: Diagnostic[] = [];
    for (const finding of this.server().findings(this.serverSourceFile(analysis.file)!)) {
      if (finding.code === 'visitor') {
        out.push(analysis.diagnostic('warning', codes.visitorWithoutVisitor, finding.start, finding.end,
          (finding.top
            ? "This client says its options are the signed-in visitor's (clientComponentsAsVisitor: true), but it is made once, when the server loads this module, for every request: "
            : "This client says its options are the signed-in visitor's (clientComponentsAsVisitor: true), but the function that makes it neither reads cookies() or headers() nor takes a request: ") +
          "<Hydrate> would lend its options to the HTML pass of client components' queries. Make it per request where the visitor is read: " +
          "export const getApi = cache(async () => connect({ url, fetchOptions: { headers: { authorization: token from (await cookies()) } }, clientComponentsAsVisitor: true })). " +
          "An api with the server's own token never has the flag.", { recipe: finding.top ? 'per-request' : 'drop-flag' }));
        continue;
      }
      if (finding.code === 'connect' && finding.signal) {
        out.push(analysis.diagnostic('warning', codes.connectPerProcess, finding.start, finding.end,
          'connect(signal) is for a browser session (sign-in, sign-out, another account), and the server runs this module: its ' +
          'signal is made once, when the server loads it, and every request would share its client and that client\'s cache. A ' +
          "server makes a client per request instead: export const getApi = cache(() => connect({ ... })) with cache from 'react' " +
          '(or connect(client) with a client made for the request), runs definitions with await getApi().fetch(definition, arg), ' +
          "and hands what it fetched to the browser's session with <Hydrate>. Keep connect(signal) in a 'use client' module."));
        continue;
      }
      if (finding.code === 'connect') {
        out.push(analysis.diagnostic('warning', codes.connectPerProcess, finding.start, finding.end,
          'This client is made once, when the server loads this module, and serves every request: its cache would hand one ' +
          "user's data to another, and <Hydrate> would send it to every browser. Make one per request with React's cache(): " +
          "export const getApi = cache(() => connect({ ... })), with cache imported from 'react'.", finding.fix ? { fix: finding.fix } : undefined));
        continue;
      }
      const { reach } = finding;
      const subject = finding.unit ? `${finding.unit} runs on the server` : 'this module runs on the server';
      const origin = finding.origin ?? reach?.origin;
      const component = !origin || isComponentOrigin(origin);
      let via: string;
      if (!reach) {
        via = `it is ${this.describeOrigin(origin!)}`;
      } else if (reach.how === 'imported') {
        via = `it is imported from ${this.where(reach)} (a server module) with no 'use client' module on the way`;
      } else {
        // `by the route handler GET of route.ts` when it is in the export itself; else the function it is in, and what runs that.
        via = `it is ${reach.how} at ${this.where(reach)}, ` + (reach.direct || !origin
          ? `by ${origin ? this.describeOrigin(origin) : 'a server component'}`
          : `${reach.by && reach.by !== 'a function' ? `in ${reach.by}, ` : ''}which runs for ${this.describeOrigin(origin)}`) +
          (component ? ", with no 'use client' module on the way" : '');
      }
      const fix = component
        ? 'Server components have no hooks. In a server component, await the data and pass it on as props: await api.fetch(definition, arg), ' +
          "with an api of React's cache(() => connect({ url })); for live data, put 'use client' at the top of the module that calls " +
          `${finding.name}() and render it from the server component.`
        : `Hooks run in client components only. In ${originNoun(origin!)}, await the data instead: await api.fetch(definition, arg), ` +
          "with an api of React's cache(() => connect({ url })).";
      const diagnostic = analysis.diagnostic('error', codes.hookInServerComponent, finding.start, finding.end,
        `${finding.name}() is a hook, and ${subject}: ${via}. ${fix}`, { recipe: 'await-in-server' });
      if (reach) {
        const label = reach.how === 'imported' ? 'imported here, from a server module' : `${reach.how} here, ${component ? 'in a server component' : 'on the server'}`;
        diagnostic.related = [this.locate(reach.file, reach.start, reach.end, label)];
      }
      out.push(diagnostic);
    }
    return out;
  }

  /**
   * Fixtures (data made in the code, see `FixtureSite`) passed to a component whose
   * fragment, or one it spreads, reads a field with arguments: the compiled read is of
   * a response key (`comments_253c1bf9`) a plain object does not have; `mock()` answers it.
   */
  /**
   * Graphcache normalizes a result by the query document of the operation: with
   * `stripDocuments` the compiled operations carry none, and it cannot write them. Said at
   * the import of `@urql/exchange-graphcache` in the builds that strip (`strip`: those of
   * this transform, or for a check of the project the config's setting).
   *
   * Without `graphcache` in the config the project is compiled for urql's document cache:
   * a module of the app that imports Graphcache is a warning, since what `tactiql print` says of
   * the queries a mutation asks again is then the other cache's rule (not in tests, and not with
   * `graphcache: false`, which says the import is meant).
   */
  protected graphcacheDiagnostics(analysis: ModuleAnalysis, strip: boolean | 'production'): Diagnostic[] {
    const unsaid = this.config.graphcache === undefined && !this.isTest(analysis.file);
    if (!strip && !unsaid) return [];
    const source = this.sourceFileOf(analysis.file);
    // By its name, or by where a path mapping takes it. A type is no part of the app that runs.
    const mapped = new Set(source?.imports.length
      ? this.callerIndex().resolvedImportsOf(analysis.file).filter(({ target }) => target?.includes('/node_modules/@urql/exchange-graphcache/')).map(({ specifier }) => specifier) : []);
    const node = source?.imports.find((specifier) => {
      const { text } = specifier as Ast.StringLiteral;
      return (/^(@urql\/exchange-graphcache|@tactiql\/runtime\/graphcache)(\/|$)/.test(text) || mapped.has(text)) && !this.importsTypesOnly(specifier);
    });
    if (!node) return [];
    const at = [node.end - (node as Ast.StringLiteral).text.length - 2, node.end] as const;
    const found: Diagnostic[] = unsaid ? [analysis.diagnostic('warning', codes.graphcacheUnsaid, at[0], at[1],
      "This module sets up Graphcache, and the config does not say the app runs on it: it is compiled for urql's document cache, so graphql.cache.ts is not written " +
      'and "tactiql print" names the queries a mutation asks again by the wrong cache\'s rule. Add graphcache: true to tactiql.config.ts (graphcache: false when the app\'s client keeps the document cache).',
      { recipe: 'say-graphcache' })] : [];
    if (!strip) return found;
    const setting = this.config.persisted?.stripDocuments === 'production' ? "stripDocuments: 'production'" : 'stripDocuments: true';
    return [...found, analysis.diagnostic('error', codes.stripWithGraphcache, at[0], at[1],
      `Graphcache needs the query documents to normalize results, and ${setting} leaves them out of the compiled operations${strip === 'production' ? ' of production builds' : ''}. ` +
      "Set persisted.stripDocuments to false and send ids with @urql/exchange-persisted (generateHash: persistedHash), which keeps the documents for the cache.")];
  }
}
