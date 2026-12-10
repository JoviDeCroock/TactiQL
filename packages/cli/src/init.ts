import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { companionPath, dependsOnGraphcache, loadConfig, scalarsHint, SchemaModel, unconfiguredScalars, writeSchemaModule } from '@nogql/compiler';
import { UsageError } from './errors.ts';
import { writeAgentsFile } from './guide.ts';
import type { Context } from './index.ts';

const CONFIG_FILES = ['nogql.config.ts', 'nogql.config.mts', 'nogql.config.mjs', 'nogql.config.js', 'nogql.config.json'];

/** `schema.graphql` when it is there, otherwise the only (or first) SDL file in the directory. */
function findSchema(dir: string): string | undefined {
  if (existsSync(join(dir, 'schema.graphql'))) return 'schema.graphql';
  const candidates = readdirSync(dir).filter((name) => /\.(graphqls?|gql)$/.test(name)).sort();
  return candidates[0];
}

function dependencies(dir: string): Record<string, string> {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return { ...manifest.dependencies, ...manifest.devDependencies };
  } catch {
    return {};
  }
}

/** Packages that bring `@preact/signals-core`, which `signals: true` builds on. */
const SIGNALS_PACKAGES = ['@preact/signals', '@preact/signals-react', '@preact/signals-core'];

function configSource(schema: string, deps: Record<string, string>): string {
  const runtime = deps.preact && !deps.react ? "  runtime: '@nogql/runtime/preact',\n" : '';
  // A signals package in the project: queries as signals, `api.live()`.
  const signals = SIGNALS_PACKAGES.some((name) => deps[name]) ? '  signals: true,\n' : '';
  // The operations snapshot, committed: pull requests show what a change costs (`nogql diff`).
  const body = `{\n  schema: '${schema}',\n  output: 'src/graphql.ts',\n${runtime}${signals}  snapshot: true,\n}`;
  // `defineConfig` only adds types; without the compiler installed a plain object works.
  return deps['@nogql/compiler']
    ? `import { defineConfig } from '@nogql/compiler';\n\nexport default defineConfig(${body});\n`
    : `export default ${body};\n`;
}

/**
 * `QueryRoot`: Suspense and an error boundary in one, above the components that start
 * queries, with a retry button. Imports `QueryBoundary` from the generated module.
 */
function queryRootSource(generated: string, preact: boolean): string {
  const children = preact ? "import type { ComponentChildren } from 'preact';" : "import type { ReactNode } from 'react';";
  return `${children}
import { QueryBoundary } from './${generated}';

/**
 * Put it around the app: what shows while queries load for the first time, and what shows
 * when one fails (or anything else below throws). Retry renders the children again, and the
 * queries that failed ask again. Nest more of them to keep a failure local.
 */
export function QueryRoot({ children }: { children: ${preact ? 'ComponentChildren' : 'ReactNode'} }) {
  return (
    <QueryBoundary
      pending={<p>Loading…</p>}
      fallback={(error, retry) => (
        <div role="alert">
          <p>{error.message}</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
    >
      {children}
    </QueryBoundary>
  );
}
`;
}

/**
 * `client.ts` for a project with Graphcache: the urql client with the generated options
 * spread into `cacheExchange()`, where the app's own `updates` go.
 */
function clientSource(cache: string): string {
  return `import { Client, fetchExchange } from '@urql/core';
import { cacheExchange } from '@urql/exchange-graphcache';
import { graphcache } from './${cache}';

/** Pass it to urql's Provider. graphcache (generated): possibleTypes and keys; updates and the rest are yours. */
export const client = new Client({
  url: '/graphql',
  exchanges: [cacheExchange({ ...graphcache, updates: {} }), fetchExchange],
});
`;
}

export async function initProject(context: Context, options: { agents: boolean }): Promise<number> {
  const { cwd } = context;
  const created: string[] = [];
  const existing = CONFIG_FILES.find((name) => existsSync(join(cwd, name)));
  if (!existing) {
    const schema = findSchema(cwd);
    if (!schema) {
      throw new UsageError(`No GraphQL schema found in ${cwd}. Save your schema's SDL as schema.graphql and run "nogql init" again.`);
    }
    writeFileSync(join(cwd, 'nogql.config.ts'), configSource(schema, dependencies(cwd)));
    created.push('nogql.config.ts');
  }

  const config = await loadConfig(cwd);
  context.config = config;
  const schema = SchemaModel.fromFiles(config.schema);
  if (writeSchemaModule(config, schema)) created.push(context.display(config.output));
  const scalars = scalarsHint(unconfiguredScalars(schema, config.scalars));

  // A root QueryBoundary next to the generated module, unless there is one. Without a view
  // library (`runtime: '@nogql/runtime'`) there are no components to put under it.
  const views = config.runtime !== '@nogql/runtime';
  const root = join(dirname(config.output), 'QueryRoot.tsx');
  if (views && !existsSync(root)) {
    const generated = basename(config.output, extname(config.output));
    writeFileSync(root, queryRootSource(generated, config.runtime === '@nogql/runtime/preact'));
    created.push(context.display(root));
  }

  // With Graphcache: a client module with the generated options spread in, unless there is one.
  const cache = companionPath(config.output, 'cache');
  const client = join(dirname(config.output), 'client.ts');
  const graphcache = (config.graphcache ?? dependsOnGraphcache(config.root)) && existsSync(cache);
  if (graphcache && !existsSync(client)) {
    writeFileSync(client, clientSource(basename(cache).replace(/\.[cm]?ts$/, '')));
    created.push(context.display(client));
  }

  if (options.agents) {
    const outcome = writeAgentsFile(join(cwd, 'AGENTS.md'));
    created.push(outcome === 'created' ? 'AGENTS.md' : `AGENTS.md (${outcome})`);
  }

  // The hints name the framework the generated module is built for.
  const preact = config.runtime === '@nogql/runtime/preact';
  const next = [
    ...(scalars ? [scalars] : []),
    `Make sure tsconfig.json includes ${context.display(config.output)}.`,
    preact
      ? 'Add the Vite plugin: plugins: [nogql(), preact()], nogql from "@nogql/vite-plugin" and preact from "@preact/preset-vite" (other bundlers: @nogql/unplugin; no bundler: nogql transform).'
      : 'Add the Vite plugin: plugins: [nogql(), react()] from "@nogql/vite-plugin" (other bundlers: @nogql/unplugin; no bundler: nogql transform).',
    ...(graphcache ? [
      `Graphcache: cacheExchange({ ...graphcache, updates }) with graphcache from ${context.display(cache)} (written by codegen; ${context.display(client)} has it).`,
    ] : []),
    'Read data: const query = startQuery(); query.todos({ limit: 10 }) — imported from the generated module.',
    ...(config.snapshot ? [
      `${config.snapshot.explicit || existsSync(config.snapshot.file) ? '"nogql codegen" and the dev server write' : '"nogql codegen --snapshot" writes'} ` +
        `${context.display(config.snapshot.file)}, the operations snapshot: every request the app sends, field by field, with where each field is read. ` +
        'Commit it: pull requests then show what a change costs, "nogql check" fails when it is stale, and "nogql diff" says it in words against the base branch.',
    ] : []),
    ...(views ? [
      `Render the app inside <QueryRoot> (${context.display(join(dirname(config.output), 'QueryRoot.tsx'))}): ` +
        `${preact ? '<Suspense> (from preact/compat)' : 'Suspense'} and an error boundary in one; a failed first load shows its error with a retry button.`,
    ] : []),
    options.agents
      ? 'Run "nogql check" after every change, in this package (the one that depends on @nogql/cli).'
      : 'Run "nogql check" after every change, in this package (the one that depends on @nogql/cli); "nogql init --agents" adds the guide for coding agents to AGENTS.md.',
  ];
  if (context.json) {
    context.emit({ ok: true, diagnostics: [], created, config: existing ?? 'nogql.config.ts', next });
  } else {
    if (existing) console.log(`Using ${existing}.`);
    for (const file of created) console.log(`Wrote ${file}`);
    console.log(`\nNext:\n${next.map((step) => `  - ${step}`).join('\n')}`);
  }
  return 0;
}
