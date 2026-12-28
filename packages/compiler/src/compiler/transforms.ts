/**
 * The compiled text of a module (`transform`).
 */
import { existsSync } from 'node:fs';
import MagicString from 'magic-string';
import '../analysis/analysis-frames.ts';
import { hasByteOrderMark, sourceText } from '../shared/source-text.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { TypeLists, writeArtifact } from '../link/compact.ts';
import { CheckerEnded } from '../checker/checker-failure.ts';
import { during } from '../shared/doing.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { entered, within } from '../checker/text-reads.ts';
import { type LinkedOperation, sentOperations, type TransformResult, type TransformOptions, unique, LEFT_OUT, SNAPSHOT_BINDING, coreRuntimeOf, connectRuntimeOf, markedMap } from './compiler-types.ts';
import { type KeySites } from '../analysis/analysis-results.ts';
import { ModuleDiagnostics } from './module-diagnostics.ts';

export abstract class Transforms extends ModuleDiagnostics {
  /**
   * The operations of a module, linked, without compiling it (the manifest of a project):
   * none for a module with an error, whose operations no build could ship.
   */
  operationsOf(file: string): LinkedOperation[] {
    const analysis = this.analyze(file);
    if (!analysis || analysis.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) return [];
    const operations = analysis.operations.map((operation) => this.link(operation));
    return operations.some((operation) => operation.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) ? [] : sentOperations(operations);
  }

  /**
   * Compiles one module: `startQuery()` calls receive their operation and variables,
   * executor calls (`mutation.addTodo(args)`) become `mutation(operation, "addTodo",
   * variables)`, and calls of fields with arguments become reads of the aliased
   * response key.
   */
  transform(file: string, code?: string, options: TransformOptions = {}): TransformResult | undefined {
    try {
      return during({ task: 'compiling', file }, () => this.transformModule(file, code, options));
    } catch (error) {
      // Thrown part way (the checker failed outside a module's analysis, or tactiql did): what it computed is dropped, so
      // the next compile starts from the start rather than from half a result.
      if (!(error instanceof CheckerEnded)) this.bind();
      throw error;
    }
  }

  private transformModule(file: string, given: string | undefined, options: TransformOptions): TransformResult | undefined {
    // A bundler may give the module with its byte order mark (Vite does to a plugin that runs first): it is compiled
    // without it, as the checker reads it, and its map points into the text given (see `compileModule`).
    const code = given === undefined ? undefined : sourceText(given);
    // A bundler may hand the module over by another name than the program's: its real path, where the program knows it
    // through a symlinked folder the tsconfig's `include` walks into (see file-identity.ts). Served as written, it would
    // pass its children no response keys, and they would read another site's.
    let known = file;
    const leftOut = (name: string) => (options.text ? this.outOfReach(name) : !!options.once && !options.verify && !options.guard && this.leftOut(name));
    let left = leftOut(file);
    let analysis = left ? this.analysisOf(file) : this.analyze(file);
    if (!analysis && (known = this.knownName(file)) !== file) analysis = this.analyze(known);
    if (!analysis && code !== undefined && this.isProjectSource(known) && existsSync(known)) {
      // A file the checker has not heard of yet, typically one that was just created.
      this.update({ created: [known] });
      analysis = this.analyze(known);
    }
    if (!analysis) return code !== undefined && this.isProjectSource(file) ? this.outsideProgram(file, code) : undefined;
    if (code !== undefined && code !== analysis.sourceText) {
      this.update({ overlay: { [analysis.file]: code } });
      left = leftOut(analysis.file);
      analysis = left ? this.analysisOf(analysis.file) : this.analyze(analysis.file);
      if (!analysis) return undefined;
    }
    const analysed = analysis;
    return within(this.outputFrame(analysed.file), () => {
      // What the analysis computed, read here as its plain fields: owed as its frame owes it.
      entered(analysed.file);
      return this.compileModule(file, analysed, { ...options, once: left }, given !== undefined && hasByteOrderMark(given) ? given : undefined);
    });
  }

  /** Whether the check of the whole project made of this snapshot, if one was, left a module out. */
  private leftOut(file: string): boolean {
    return !!(this.snapshotData.get(LEFT_OUT) as ReadonlySet<string> | undefined)?.has(file);
  }

  /** The modules a type of the schema can be in (`schemaModules`), to ask of one module. */
  protected reachedBySchema(): ReadonlySet<string> {
    return this.perSnapshot('reachedBySchema', () => new Set(this.schemaModules()));
  }

  /** Whether no type of the schema can be in a module, and it hands no object on that may hold data all the same (see `TransformOptions.text`). */
  private outOfReach(file: string): boolean {
    const analysis = this.analysisOf(file);
    // (Known by another name, it is compiled whole: where data landed is told by the program's.)
    return analysis?.file === file && !this.reachedBySchema().has(analysis.file) && !analysis.handsLooseObject();
  }

  /**
   * A module's compiled output, under its output frame (`outputFrame`). `marked`: the text the module was given in,
   * which starts with a byte order mark: the map's sources are that text, and its first line's columns count the mark.
   * `options.once`: the module is compiled from its text (`leftOut`, `outOfReach`), which `analysis` holds alone.
   */
  private compileModule(file: string, analysis: ModuleAnalysis, options: TransformOptions, marked?: string): TransformResult | undefined {
    const operations = analysis.operations.map((operation) => this.link(operation));
    // Asked before what the output depends on is taken: the answer reads the functions the module hands on.
    const hands: TransformResult['handsGetter'] = options.text === undefined || options.once || !analysis.handsOnGetter(false) ? undefined : analysis.handsOnGetter(true) ? 'always' : 'with errors';
    const stripped = options.stripDocuments ?? this.config.persisted?.stripDocuments === true;
    const own = options.once ? this.textDiagnostics(analysis, undefined, stripped) : this.ownDiagnostics(analysis, undefined, stripped);
    const diagnostics = this.shown(unique([...own, ...operations.flatMap((operation) => operation.diagnostics)]));
    // Computed when the module is done: rewriting it can still ask about other modules.
    const watching = this.dependsOnImporters(analysis.file) ? { watchesProject: true as const } : {};
    const done = <T extends { code: string | undefined }>(result: T, written: ReadonlySet<string> = new Set()) => {
      // By the program's name: the uses are recorded under it, whatever name the tool handed the module over by.
      const depends = this.dependencyOf(analysis.file);
      // A tool that only knows files is given every file a dispatched call's next implementation may be written in.
      const dependencies = depends.dispatched ? [...new Set([...depends.files, ...this.callerIndex().projectFiles()])].filter((other) => other !== analysis.file).sort() : depends.files;
      const names = new Set([...written].map((other) => this.baseNameKey(other)));
      // An operation's artifact holds its name, its id and its document, which spreads fragments by theirs, and a
      // diagnostic can name a fragment of another module (TACTIQL1110 names the one a component it renders spreads):
      // every module name its analysis and linking asked for (`depends.baseNames`).
      if ((result.code !== undefined && operations.length) || diagnostics.length) for (const name of depends.baseNames) names.add(name);
      return { ...result, ...(options.text && options.once ? { fromText: true as const } : {}), ...(hands ? { handsGetter: hands } : {}), dependencies, depends, namesInCode: [...names].sort(), ...watching };
    };
    // What compiled code needs of the generated module's runtime comes from the core where it
    // can: a module that only calls `connect` is rewritten for that alone.
    const imports = analysis.importEdits(connectRuntimeOf(this.config));
    // Development builds wrap what a client component receives from a server component again (see `ServerGraph.snapshotEdits`).
    const snapshots = options.verify && this.config.serverComponents ? this.server().snapshotEdits(this.serverSourceFile(analysis.file)!, SNAPSHOT_BINDING) : [];
    this.recordKeyPlan(analysis);
    // (Of its operations and fragments: a module left out has none.)
    const keySites: KeySites = options.once ? { constants: new Map(), takers: new Map() } : this.keySites(analysis);
    const keyed = keySites.constants.size > 0 || keySites.takers.size > 0;
    // Live queries a hot update disposes with the module (see `TransformOptions.hot`).
    const lives = options.hot ? analysis.moduleLives() : [];
    // A module that reads `api.accept` or one of the api's calls (`api.preload`) without an operation
    // of its own still installs what runs them.
    const features = this.featuresFrom();
    const ofApi = features ? analysis.readsOfApi() : { accept: false, calls: false };
    const accepts = ofApi.accept;
    const guard = !!(options.verify || options.guard);
    if (!operations.length && !analysis.edits.length && !imports.length && !snapshots.length && !keyed && !lives.length && !analysis.laterSites.length && !accepts && !ofApi.calls && !(guard && analysis.ownFields.size)) {
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
    }

    // Code with errors is not rewritten: its edits may not even be well-formed (a field
    // call nested in another field call's arguments), and the diagnostics are what matter.
    if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
    }

    const verify = !!options.verify;
    let declarations = '';
    const linkedOf = new Map(analysis.operations.map((operation, index) => [operation, operations[index]!]));
    // An artifact that names many types at its interface and union positions is written compact,
    // with the module's lists of types (see compact.ts); the core runtime expands it.
    const core = coreRuntimeOf(this.config.runtime);
    const lists = new TypeLists();
    let compacted = false;
    for (const operation of analysis.operations) {
      const linked = linkedOf.get(operation)!;
      const artifact = this.artifact(operation, linked, { strip: stripped, verify, guard, pages: analysis.isFeed(operation) });
      const written = core ? writeArtifact(artifact, lists, analysis.binding('$tactiqlArtifact'), analysis.binding('$tactiqlTypes')) : undefined;
      if (written?.compact) compacted = true;
      declarations += `const ${analysis.artifactBinding(operation)} = ${written?.code ?? JSON.stringify(artifact)};`;
    }
    // Code of lazy components a query renders for certain: their imports start with it (see link/lazy-code.ts). With server components
    // only in a `'use client'` module: a server's module that imports a component compiles it for the server.
    const client = !this.config.serverComponents || this.server().isClientBoundary(this.serverSourceFile(analysis.file)!);
    const loaders = new Map<number, string>();
    if (features && client && operations.some((linked) => linked.loads)) {
      const install = analysis.binding('$tactiqlLazyCode');
      declarations = `import { installLazyCode as ${install} } from ${JSON.stringify(`${features}/lazy-code`)};` + declarations;
      // A loader that only its own call may run (`dynamic(() => import('./Details'))`) is held in a variable as that call is made.
      const heldLoader = (start: number) => {
        if (!loaders.has(start)) loaders.set(start, analysis.binding(`$tactiqlLoader${loaders.size || ''}`));
        return `() => ${loaders.get(start)}?.()`;
      };
      for (const [operation, { loads }] of linkedOf) {
        if (!loads) continue;
        const codes = loads.map(({ code, when }) => `[${typeof code === 'string' ? `() => import(${JSON.stringify(code)})` : heldLoader(code)}${when.length ? `, ${JSON.stringify(when)}` : ''}]`);
        declarations += `${install}(${analysis.artifactBinding(operation)}, [${codes.join(', ')}]);`;
      }
    }
    if (loaders.size) declarations = `let ${[...loaders.values()].join(', ')};` + declarations;
    if (compacted) {
      declarations = `import { compactArtifact as ${analysis.binding('$tactiqlArtifact')} } from ${JSON.stringify(core)};const ${analysis.binding('$tactiqlTypes')} = ${JSON.stringify(lists.lists)};` + declarations;
    }
    // The runtime's features this module's operations need, installed above them (see features.ts of the runtime): an
    // app loads a feature in the chunks of the modules that use it. An import that only runs a module would be dropped by a
    // bundler (the runtime has no side effects), so the install is a call.
    if (features && analysis.operations.some((operation) => analysis.isFeed(operation))) {
      const install = analysis.binding('$tactiqlFeeds');
      declarations = `import { installFeeds as ${install} } from ${JSON.stringify(`${features}/feeds`)};${install}();` + declarations;
    }
    // Mutations, subscriptions and `api.accept()` patch what is on screen: the store of mutations does.
    if (features && (accepts || analysis.operations.some((operation) => operation.operation !== 'query'))) {
      const install = analysis.binding('$tactiqlMutations');
      declarations = `import { installMutations as ${install} } from ${JSON.stringify(`${features}/mutations`)};${install}();` + declarations;
    }
    // `insert` and `remove` show an object in a list and take it out: the lists' part of the store does.
    if (features && analysis.operations.some((operation) => operation.changesLists)) {
      const install = analysis.binding('$tactiqlLists');
      declarations = `import { installLists as ${install} } from ${JSON.stringify(`${features}/lists`)};${install}();` + declarations;
    }
    // An optimistic value and `patch` show what a call writes while it runs: the written values' part of the store does.
    if (features && analysis.operations.some((operation) => operation.optimistic || operation.patch)) {
      const install = analysis.binding('$tactiqlPatches');
      declarations = `import { installPatches as ${install} } from ${JSON.stringify(`${features}/patches`)};${install}();` + declarations;
    }
    // Fields sent under keys of their own (types of a union that return one field differently): results get their names back.
    if (features && [...linkedOf.values()].some((linked) => linked.names || linked.routes?.some((route) => route.pages.names))) {
      const install = analysis.binding('$tactiqlNames');
      declarations = `import { installNames as ${install} } from ${JSON.stringify(`${features}/names`)};${install}();` + declarations;
    }
    // `api.preload()`, `api.pages()`, `api.watch()` and `api.setDirectives()` run outside a render: what runs them does.
    if (ofApi.calls) {
      const install = analysis.binding('$tactiqlApiCalls');
      declarations = `import { installApiCalls as ${install} } from ${JSON.stringify(`${features}/api-calls`)};${install}();` + declarations;
    }
    // A query with parts (a deferred fragment spread, for `<Later>`) is answered in parts: what follows them does.
    if (features && [...linkedOf.values()].some((linked) => linked.parts?.length)) {
      const install = analysis.binding('$tactiqlLater');
      declarations = `import { installLater as ${install} } from ${JSON.stringify(`${features}/later`)};${install}();` + declarations;
    }
    // Ambient values are computed here with this module's names for what they read.
    const edits = analysis.rewrites((operation) => analysis.ambientVariables(linkedOf.get(operation)!.variables), verify, analysis.keyRewrites(keySites));
    // `<Later>` is handed the objects its parts arrive on, as this module's compiled code reads them.
    edits.push(...analysis.laterEdits(edits, (site) => this.laterKeys(site)));
    edits.push(...imports, ...snapshots, ...[...loaders].map(([start, name]) => ({ start, end: start, text: `${name} = ` })));
    // The check's helper comes from the framework-free core where there is one: a module of
    // definitions compiled with the check loads no view library either.
    if (guard) declarations = analysis.verifyDeclarations(coreRuntimeOf(this.config.runtime) ?? this.config.runtime, verify) + declarations;
    declarations = analysis.ambientImports() + declarations;
    // `again` is the view library's (it reads the client of the Provider above): the configured runtime's.
    declarations = analysis.againDeclarations(this.config.runtime) + declarations;
    if (snapshots.length) declarations = `import { guardSnapshot as ${SNAPSHOT_BINDING} } from ${JSON.stringify(coreRuntimeOf(this.config.runtime) ?? this.config.runtime)};` + declarations;

    // Rewrites compose inside-out; two that partly overlap cannot both be applied.
    const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
    const overlap = sorted.find((edit, index) => index > 0 && edit.start < sorted[index - 1]!.end);
    const output = new MagicString(analysis.sourceText);
    let failed = overlap && { start: overlap.start, end: overlap.end };
    if (!failed) {
      try {
        for (const edit of edits) {
          if (edit.start === edit.end) output.appendLeft(edit.start, edit.text);
          else if (edit.text) output.overwrite(edit.start, edit.end, edit.text);
          else output.remove(edit.start, edit.end);
        }
      } catch {
        failed = { start: 0, end: 0 };
      }
    }
    if (failed) {
      diagnostics.push(analysis.diagnostic('error', codes.overlappingRewrite, failed.start, failed.end,
        'tactiql cannot rewrite this expression together with the call around it. Move the inner call into its own ' +
        'variable (const result = ...;) and use the variable instead.'));
      return done({ code: undefined, map: undefined, operations: sentOperations(operations), diagnostics });
    }

    if (declarations) {
      // Kept on an existing line so line numbers stay stable.
      const { at, before, after } = analysis.insertion;
      output.appendRight(at, before + declarations + after);
    }
    if (lives.length) {
      // Vite calls `dispose` only on the module that accepts an update; a module it runs again
      // on the way there (the one of a definition whose reader changed) gets no call. Its
      // `hot.data` is kept for every run: each run disposes the live queries of the one before.
      const stop = '?.forEach((live) => live.dispose())';
      output.append(`\nif (import.meta.hot) { import.meta.hot.data.tactiqlLive${stop}; import.meta.hot.data.tactiqlLive = [${lives.join(', ')}]; ` +
        `import.meta.hot.prune((data) => data.tactiqlLive${stop}); }\n`);
    }

    // A client component's fragment checked again names it after this module.
    const written = new Set(analysis.namesWritten);
    if (snapshots.length) written.add(analysis.file);
    return done({
      code: output.toString(),
      map: marked === undefined ? output.generateMap({ hires: true, source: analysis.file, includeContent: true }) : markedMap(output, analysis.file, marked),
      operations: sentOperations(operations),
      diagnostics,
    }, written);
  }
}
