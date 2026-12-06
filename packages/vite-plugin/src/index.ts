import {
  Compiler,
  loadConfig,
  resolveConfig,
  type Diagnostic,
  type LinkedOperation,
  type NogqlConfig,
  type ResolvedConfig,
} from '@nogql/compiler';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EnvironmentModuleNode, Plugin } from 'vite';

export interface NogqlPluginOptions {
  /** Inline config, or the path of a config file. Defaults to `nogql.config.*` in the Vite root. */
  config?: NogqlConfig | string;
  /**
   * Compile reads of hoisted arguments with the development check (the transform's
   * `verify`). Defaults to on in `serve` and off in `build`; documents and ids are the
   * same either way.
   */
  verify?: boolean;
}

const SOURCE = /\.[cm]?[jt]sx?$/;

export default function nogql(options: NogqlPluginOptions = {}): Plugin {
  let root = process.cwd();
  let build = false;
  let config: ResolvedConfig;
  let compiler: Compiler | undefined;
  let lastUpdate = '';
  /** Modules whose compiled output embeds fragments of the keyed module. */
  const dependents = new Map<string, Set<string>>();
  /** The operations each compiled module contains, so a module that changes replaces its own. */
  const operations = new Map<string, readonly LinkedOperation[]>();

  const describe = (diagnostic: Diagnostic) => ({
    message: `${diagnostic.code}: ${diagnostic.message}`,
    id: diagnostic.file,
    loc: { file: diagnostic.file, line: diagnostic.line, column: diagnostic.column - 1 },
  });

  return {
    name: 'nogql',
    enforce: 'pre',

    configResolved(resolved) {
      root = resolved.root;
      build = resolved.command === 'build';
    },

    async buildStart() {
      config =
        typeof options.config === 'object'
          ? resolveConfig(options.config, root)
          : await loadConfig(root, options.config);
      // Keep documents around in dev: urql validates them and devtools can show them.
      if (!build && config.persisted) config.persisted.stripDocuments = false;
      compiler?.close();
      compiler = await Compiler.create(config);
      for (const file of config.schema) this.addWatchFile(file);
    },

    transform(code, id) {
      if (!compiler || id.includes('?') || !SOURCE.test(id) || id.includes('/node_modules/')) return;
      if (id === config.output) return;
      const result = compiler.transform(id, code, { verify: options.verify ?? !build });
      if (!result) return;

      for (const diagnostic of result.diagnostics) {
        if (diagnostic.severity === 'error') this.error(describe(diagnostic));
        else this.warn(describe(diagnostic));
      }
      for (const dependency of result.dependencies) {
        this.addWatchFile(dependency);
        let modules = dependents.get(dependency);
        if (!modules) dependents.set(dependency, (modules = new Set()));
        modules.add(id);
      }
      operations.set(id, result.operations);

      if (result.code === undefined) return;
      return { code: result.code, map: result.map as never };
    },

    hotUpdate({ type, file, timestamp }) {
      if (!compiler) return;
      // The hook runs once per environment; the compiler only needs to hear it once.
      const update = `${file}@${timestamp}`;
      if (update !== lastUpdate) {
        lastUpdate = update;
        if (config.schema.includes(file)) compiler.reloadSchema();
        else if (SOURCE.test(file)) {
          // The checker only looks at files it was told about: a new file is otherwise
          // served uncompiled until the next restart.
          if (type === 'create') compiler.update({ created: [file] });
          else if (type === 'delete') compiler.update({ deleted: [file] });
          else compiler.update({ changed: [file] });
        }
        if (type === 'delete') operations.delete(file);
      }

      // A fragment change alters the query text embedded in the modules that spread it.
      // Reads of data a called hook returns land in that hook's query, even when this
      // module just started calling it and is not one of its dependencies yet.
      const affected = new Set([...(dependents.get(file) ?? []), ...(SOURCE.test(file) && !file.includes('/node_modules/') ? compiler.dependentsOf(file) : [])]);
      if (!affected.size) return;
      const modules = new Set<EnvironmentModuleNode>(this.environment.moduleGraph.getModulesByFile(file));
      for (const dependent of affected) {
        for (const module of this.environment.moduleGraph.getModulesByFile(dependent) ?? []) modules.add(module);
      }
      return [...modules];
    },

    // Written to the configured path rather than emitted as an asset: the manifest is
    // for the server, and SSR builds drop emitted assets.
    writeBundle() {
      if (!config.persisted) return;
      const manifest: Record<string, string> = {};
      const named = new Map<string, LinkedOperation>();
      const all = [...operations.values()].flat().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
      for (const operation of all) {
        // Servers and tooling tell operations apart by name; two different ones under
        // one name would silently shadow each other.
        const other = named.get(operation.name);
        if (other && other.id !== operation.id) {
          this.error(`nogql: two operations are named "${operation.name}" (${other.file} and ${operation.file}). Rename one of the functions or modules.`);
        }
        named.set(operation.name, operation);
        manifest[operation.id] = operation.persistedDocument;
      }
      mkdirSync(dirname(config.persisted.manifest), { recursive: true });
      writeFileSync(config.persisted.manifest, JSON.stringify(manifest, null, 2) + '\n');
    },

    closeBundle() {
      if (!build) return;
      compiler?.close();
      compiler = undefined;
    },
  };
}

export { nogql };
