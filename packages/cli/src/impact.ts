/**
 * `tactiql impact <next schema...>`: what a proposed schema change does to the app, read by read (`projectImpact`), for
 * whoever owns the schema: what breaks, what may break where the compiler cannot follow the data, what gets something
 * else, what is newly deprecated and read, and how much changes nothing. Several projects (`--project`, repeated) give one
 * report. With `--manifest` (repeated) and `--schema <current>`, the documents of released builds instead of the source
 * (`manifestImpact`): no config, no TypeScript, no compiler.
 *
 * Each read is the line `tactiql why Type.field` prints for it.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import {
  compareNames,
  manifestImpact,
  projectImpact,
  SchemaModel,
  type ChangeImpact,
  type Compiler,
  type ImpactReport,
  type ImpactSeverity,
} from '@tactiql/compiler';
import { fieldReadJson, fieldReadLine } from './at.ts';
import { UsageError } from './errors.ts';
import type { Context } from './index.ts';

export interface ImpactOptions {
  /** Persisted operations manifests (`{ id: document }`) to read instead of, or beside, the source. */
  manifests: readonly string[];
  /** The current schema's files, for manifests read without a project. */
  schema?: string | undefined;
  /** Config files of the projects to report on; none: the one `--config` or the directory names. */
  projects: readonly string[];
  failOn?: string | undefined;
}

const LEVELS = ['breaking', 'meaning', 'deprecated'] as const;
/** What each `--fail-on` level fails on: a level and every more serious one. */
const FAILS: Record<(typeof LEVELS)[number], readonly ImpactSeverity[]> = {
  breaking: ['breaking', 'unknown'],
  meaning: ['breaking', 'unknown', 'meaning'],
  deprecated: ['breaking', 'unknown', 'meaning', 'deprecated'],
};
const RANK: Record<ImpactSeverity, number> = { breaking: 0, unknown: 1, meaning: 2, deprecated: 3, safe: 4 };
const HEADINGS: Record<Exclude<ImpactSeverity, 'safe'>, string> = {
  breaking: 'Breaking',
  unknown: 'May break: read or written where the compiler cannot follow the data',
  meaning: 'Changes what it gets',
  deprecated: 'Deprecated and read',
};
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const TYPESCRIPT = 'TypeScript reports the code that does not handle it once the schema module is generated';
/** The most removed fields the text names by name under Safe; --json lists them all. */
const SAFE_NAMES = 10;

/** One change across the projects and manifests: its most serious severity, and each source's evidence, as lines and as JSON. */
interface Entry {
  key: string;
  impact: ChangeImpact;
  severity: ImpactSeverity;
  typescript: boolean;
  notes: string[];
  lines: string[];
  json: { reads: unknown[]; requests: unknown[]; mentions: unknown[]; sends: unknown[]; notKnown: unknown[] };
}

/** A project's or a manifest's report, made into lines while its paths display against its own root. */
interface Source {
  label: string;
  report: ImpactReport;
  /** Request names the source projects send: a manifest's other requests are deployed only. */
  names?: ReadonlySet<string>;
  /** The report's `notKnown` for --json, as `addSource` writes them. */
  notKnown?: unknown[];
}

function readManifest(context: Context, file: string): Record<string, string> {
  const path = resolve(context.cwd, file);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new UsageError(`--manifest ${file}: no such file. Give the persisted operations manifest of a build, like dist/persisted-operations.json.`);
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`--manifest ${file} is not JSON: ${(error as Error).message}. A manifest is { "<id>": "<document>", ... }, as "tactiql persist" writes it.`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || Object.values(manifest).some((each) => typeof each !== 'string')) {
    throw new UsageError(`--manifest ${file} is not a manifest: it maps ids to documents, { "<id>": "<document>", ... }, as "tactiql persist" writes it.`);
  }
  return manifest as Record<string, string>;
}

/** The schema of files named on the command line: a message names them as given, from `cwd`. */
function schemaOf(files: readonly string[], cwd: string, later?: 'defer'): SchemaModel {
  try {
    return SchemaModel.fromFiles(files, later, cwd);
  } catch (error) {
    throw new UsageError((error as Error).message.replace(/^tactiql: /, ''));
  }
}

/** Adds a source's changes to the entries, its paths as `display` gives them, its lines prefixed by its label when there are several sources. */
function addSource(context: Context, entries: Map<string, Entry>, source: Source, several: boolean): void {
  const prefix = several ? `${source.label}: ` : '';
  const at = (where: { file: string; line: number; column: number } | undefined) => (where ? `${context.display(where.file)}:${where.line}:${where.column}` : '');
  source.notKnown = source.report.notKnown.map((site) => ({ ...(several ? { project: source.label } : {}), ...site, file: context.display(site.file) }));
  for (const impact of source.report.changes) {
    const { change } = impact;
    const key = `${change.kind}|${change.coordinate}|${change.description}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = { key, impact, severity: impact.severity, typescript: !!impact.typescript, notes: [], lines: [], json: { reads: [], requests: [], mentions: [], sends: [], notKnown: [] } };
      entries.set(key, entry);
    }
    // A manifest's request the source sends too is the source's: only those it no longer sends are said, as deployed only.
    const deployedOnly = source.names !== undefined;
    const requests = deployedOnly ? impact.requests.filter((request) => !source.names!.has(request.operation)) : impact.requests;
    const sends = deployedOnly ? impact.sends.filter((each) => !source.names!.has(each.operation)) : impact.sends;
    if (deployedOnly && impact.severity !== 'safe' && !requests.length && !sends.length && (impact.requests.length || impact.sends.length)) continue;
    if (RANK[impact.severity] < RANK[entry.severity]) entry.severity = impact.severity;
    if (impact.typescript) entry.typescript = true;
    if (impact.note) entry.notes.push(several ? `${source.label}: ${impact.note}` : impact.note);
    const asked = change.type && change.field ? [`${change.type}.${change.field}`] : undefined;
    for (const read of impact.reads) {
      entry.lines.push(`${prefix}${fieldReadLine(context, read, asked ?? [`${read.on}.${read.field}`])}`);
      entry.json.reads.push({ ...(several ? { project: source.label } : {}), ...fieldReadJson(context, read) });
    }
    for (const request of requests) {
      const where = request.at ? at(request.at) : request.id ? `id ${request.id.slice(0, 12)}` : '';
      entry.lines.push(`${prefix}${request.operation} data.${request.path.join('.')}${where ? `  (${where}${deployedOnly ? ', deployed only' : ''})` : deployedOnly ? '  (deployed only)' : ''}  ${request.message}`);
      entry.json.requests.push({ ...(several ? { project: source.label } : {}), ...request, ...(request.at ? { at: { ...request.at, file: context.display(request.at.file) } } : {}), ...(deployedOnly ? { deployedOnly: true } : {}) });
    }
    for (const mention of impact.mentions) {
      const where = mention.line !== undefined ? `${context.display(mention.file)}:${mention.line}:${mention.column}` : context.display(mention.file);
      entry.lines.push(`${prefix}${where}  ${mention.text}`);
      entry.json.mentions.push({ ...(several ? { project: source.label } : {}), ...mention, file: context.display(mention.file) });
    }
    for (const each of sends) {
      const where = each.at ? at(each.at) : each.id ? `id ${each.id.slice(0, 12)}` : '';
      entry.lines.push(`${prefix}${each.operation} sends ${change.type} in ${each.variables.join(', ')}${where ? `  (${where}${deployedOnly ? ', deployed only' : ''})` : ''}`);
      entry.json.sends.push({ ...(several ? { project: source.label } : {}), ...each, ...(each.at ? { at: { ...each.at, file: context.display(each.at.file) } } : {}) });
    }
    const fetchedBy = deployedOnly ? impact.fetchedBy.filter((name) => !source.names!.has(name)) : impact.fetchedBy;
    if (fetchedBy.length) {
      entry.lines.push(`${prefix}fetched by ${fetchedBy.join(', ')}`);
      entry.json.requests.push(...fetchedBy.map((operation) => ({ ...(several ? { project: source.label } : {}), operation, fetches: true })));
    }
    for (const site of impact.notKnown) {
      entry.lines.push(`${prefix}may be ${site.writes ? 'written' : 'read'} at ${context.display(site.file)}:${site.line}:${site.column}  ${site.text}  ${site.code ? `${site.code} ` : ''}${site.message}`);
      entry.json.notKnown.push({ ...(several ? { project: source.label } : {}), ...site, file: context.display(site.file) });
    }
  }
}

/**
 * Runs the command. `withProject` runs `use` with each project's compiler, the context displaying paths against that
 * project's root while it runs (as every other command does).
 */
export async function impactCommand(
  context: Context,
  next: readonly string[],
  options: ImpactOptions,
  withProject: <T>(config: string | undefined, use: (compiler: Compiler) => T) => Promise<T>,
): Promise<number> {
  if (!next.length) throw new UsageError('Give the next schema: tactiql impact next.graphql (SDL files, or an introspection result .json).');
  const level = (options.failOn ?? 'breaking') as (typeof LEVELS)[number];
  if (!LEVELS.includes(level)) throw new UsageError(`--fail-on ${options.failOn}: give one of ${LEVELS.join(', ')} (each fails on it and on what is more serious).`);
  if (options.schema !== undefined && !options.manifests.length) throw new UsageError('--schema names the current schema of --manifest: give the manifests too, or run in the project.');
  const nextFiles = next.map((file) => resolve(context.cwd, file));
  const manifestOnly = options.manifests.length > 0 && !options.projects.length && options.schema !== undefined;
  if (options.manifests.length && !manifestOnly && options.schema !== undefined) throw new UsageError('Give --schema with --manifest alone; with --project, the projects\' schema is the current one.');

  const sources: Source[] = [];
  const against = new Set<string>();
  const projects: { config: string; schema: string[] }[] = [];
  const sdls = new Map<string, string>();
  let entries = new Map<string, Entry>();
  if (!manifestOnly) {
    const configs = options.projects.length ? options.projects : [undefined];
    const several = configs.length > 1 || options.manifests.length > 0;
    for (const config of configs) {
      await withProject(config, (compiler) => {
        const label = relative(context.cwd, compiler.config.root) || '.';
        const nextModel = schemaOf(nextFiles, context.cwd, compiler.config.later);
        const report = projectImpact(compiler, nextModel.schema);
        for (const file of compiler.config.schema) against.add(relative(context.cwd, file));
        projects.push({ config: relative(context.cwd, compiler.config.configFile ?? compiler.config.root), schema: compiler.config.schema.map((file) => relative(context.cwd, file)) });
        sdls.set(label, compiler.schema.sdl ?? '');
        const source = { label, report };
        sources.push(source);
        addSource(context, entries, source, several);
      });
    }
    if (options.manifests.length) {
      // Beside the source: the requests deployed builds send that the projects no longer do.
      const names = new Set(sources.flatMap((source) => source.report.changes.flatMap((impact) => [...impact.requests, ...impact.reads.flatMap((read) => read.operations.map((operation) => ({ operation: operation.name })))].map((each) => each.operation))));
      const firstProject = options.projects[0];
      await withProject(firstProject, (compiler) => {
        for (const file of options.manifests) {
          const report = manifestImpact(compiler.schema.schema, schemaOf(nextFiles, context.cwd, compiler.config.later).schema, [readManifest(context, file)]);
          const source = { label: relative(context.cwd, resolve(context.cwd, file)), report, names: new Set([...names, ...compiler.check().operations.map((operation) => operation.name)]) };
          sources.push(source);
          addSource(context, entries, source, true);
        }
      });
    }
  } else {
    const current = schemaOf([resolve(context.cwd, options.schema!)], context.cwd);
    const nextModel = schemaOf(nextFiles, context.cwd);
    against.add(options.schema!);
    const several = options.manifests.length > 1;
    for (const file of options.manifests) {
      const report = manifestImpact(current.schema, nextModel.schema, [readManifest(context, file)]);
      const source = { label: file, report };
      sources.push(source);
      addSource(context, entries, source, several);
    }
  }
  entries = new Map([...entries].sort(([, a], [, b]) => RANK[a.severity] - RANK[b.severity] || compareNames(a.impact.change.coordinate, b.impact.change.coordinate)));

  const all = [...entries.values()];
  const counts = { breaking: 0, unknown: 0, meaning: 0, deprecated: 0, safe: 0 };
  for (const entry of all) counts[entry.severity]++;
  const failing = all.some((entry) => FAILS[level].includes(entry.severity));
  // A request that fails against the current schema: written so by TactiQL (a bug of its own) or, in a manifest, a build
  // that an earlier change of the schema broke already. Never an effect of this change.
  const current = sources.flatMap((source) => source.report.current.map((failure) => ({ source: source.label, ...failure, ...(source.names || manifestOnly ? { deployed: true } : {}) })));
  const differ = new Set(sdls.values()).size > 1;
  const safe = all.filter((entry) => entry.severity === 'safe');
  const removedUnread = safe.filter((entry) => entry.impact.change.kind === 'field-removed' || entry.impact.change.kind === 'type-removed').map((entry) => entry.impact.change.coordinate);
  const added = safe.filter((entry) => entry.impact.change.kind.endsWith('-added')).length;
  const notKnown = sources.flatMap((source) => source.notKnown ?? []);

  if (context.json) {
    context.emit({
      ok: !failing,
      diagnostics: [],
      against: [...against],
      ...(manifestOnly ? {} : { projects }),
      ...(options.manifests.length ? { manifests: options.manifests } : {}),
      ...(differ ? { schemasDiffer: [...sdls.keys()] } : {}),
      failOn: level,
      requests: sources.reduce((sum, source) => sum + source.report.requests, 0),
      counts,
      changes: all.map((entry) => ({
        kind: entry.impact.change.kind,
        coordinate: entry.impact.change.coordinate,
        change: entry.impact.change.description,
        ...Object.fromEntries((['type', 'field', 'argument', 'value', 'member'] as const).flatMap((key) => (entry.impact.change[key] ? [[key, entry.impact.change[key]]] : []))),
        severity: entry.severity,
        ...(entry.typescript ? { typescript: true } : {}),
        note: entry.notes.join('; '),
        ...entry.json,
      })),
      safe: { removedUnread, added, other: safe.length - removedUnread.length - added },
      current,
      notKnown,
      incomplete: notKnown.length > 0,
    });
    return failing ? 1 : 0;
  }

  const whose = manifestOnly ? (options.manifests.length === 1 ? 'these requests' : 'the requests of these builds') : sources.length > 1 ? 'these apps' : 'this app';
  const plural = manifestOnly || sources.length > 1;
  const parts = [
    `${count(counts.breaking, 'change')} ${counts.breaking === 1 ? 'breaks' : 'break'} ${whose}`,
    ...(counts.unknown ? [`${counts.unknown} may break ${plural ? 'them' : 'it'}`] : []),
    `${counts.meaning} ${counts.meaning === 1 ? 'changes' : 'change'} what ${plural ? 'they get' : 'it gets'}`,
    ...(counts.deprecated ? [`${counts.deprecated} ${counts.deprecated === 1 ? 'deprecates' : 'deprecate'} what ${plural ? 'they read' : 'it reads'}`] : []),
    `${counts.safe} ${counts.safe === 1 ? 'is' : 'are'} safe`,
  ];
  const lines = [`Against ${[...against].join(', ')}${sources.length > 1 ? ` (${sources.map((source) => source.label).join(', ')})` : ''}: ${parts.join(', ')}.`];
  if (differ) lines.push(`The projects read different schemas: each is compared against its own (${[...sdls.keys()].join(', ')}).`);
  for (const severity of ['breaking', 'unknown', 'meaning', 'deprecated'] as const) {
    const group = all.filter((entry) => entry.severity === severity);
    if (!group.length) continue;
    lines.push('', HEADINGS[severity]);
    for (const entry of group) {
      const notes = [...new Set(entry.notes)].filter(Boolean).join('; ');
      lines.push(`  ${entry.impact.change.description}${notes ? ` · ${notes}` : ''}${entry.typescript ? `; ${TYPESCRIPT}` : ''}`);
      for (const line of entry.lines) lines.push(`    ${line}`);
    }
  }
  const named = removedUnread.slice(0, SAFE_NAMES).join(', ') + (removedUnread.length > SAFE_NAMES ? `, and ${removedUnread.length - SAFE_NAMES} more` : '');
  const other = safe.length - removedUnread.length - added;
  const safeParts = [
    ...(removedUnread.length ? [`${removedUnread.length} removed that no request fetches (${named})`] : []),
    ...(added ? [`${added} added`] : []),
    ...(other ? [`${count(other, 'other change')} no request or read depends on`] : []),
  ];
  if (safeParts.length) lines.push('', `Safe: ${safeParts.join('; ')}.`);
  const ours = current.filter((failure) => !failure.deployed && !failure.reported);
  const reported = current.filter((failure) => !failure.deployed && failure.reported);
  const theirs = current.filter((failure) => failure.deployed);
  // A request may fail in several ways: the sentences count requests.
  const requests = (failures: typeof current) => new Set(failures.map((each) => each.operation)).size;
  const [reportedRequests, oursRequests, theirsRequests] = [requests(reported), requests(ours), requests(theirs)];
  if (reported.length) {
    lines.push('', `${count(reportedRequests, 'request')} of modules with errors already ${reportedRequests === 1 ? 'fails' : 'fail'} against the current schema (tactiql check reports ${reportedRequests === 1 ? 'it' : 'them'}); left out above.`);
  }
  if (ours.length) {
    lines.push('', `${count(oursRequests, 'request')} TactiQL wrote ${oursRequests === 1 ? 'fails' : 'fail'} against the current schema: a bug of TactiQL's, please report it. Left out above:`);
    for (const failure of ours.slice(0, SAFE_NAMES)) lines.push(`  ${failure.operation} data.${failure.path.join('.')}  ${failure.message}`);
  }
  if (theirs.length) {
    lines.push('', `${count(theirsRequests, 'deployed request')} already ${theirsRequests === 1 ? 'fails' : 'fail'} against the current schema: an earlier change broke ${theirsRequests === 1 ? 'it' : 'them'}, not this one. Left out above:`);
    for (const failure of theirs.slice(0, SAFE_NAMES)) lines.push(`  ${failure.operation} data.${failure.path.join('.')}  ${failure.message}`);
  }
  if (failing) lines.push('', `Exit 1: --fail-on ${level}.`);
  console.log(lines.join('\n'));
  return failing ? 1 : 0;
}
