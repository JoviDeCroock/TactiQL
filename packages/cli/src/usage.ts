/**
 * `tactiql usage`: where the project reads each field of a type, and with `--unused` or `--deprecated` what it does not.
 */
import { Compiler, why, schemaUsage, type SchemaUsage, UnknownType } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { Context } from './context.ts';

/** How many of a thing: `1 read`, `3 reads`. */
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The most places `usage` lists in text under "Not known"; `--json` has them all. */
const USAGE_SITES = 20;

/**
 * `tactiql usage [Type...]`: what the app fetches of the schema (`schemaUsage`), for the API's owner. Exit 0; with
 * `--unused`, 1 while places the compiler cannot follow may read fields it would list (the list is incomplete); 2 for
 * a type the schema does not have.
 */
export function usageCommand(context: Context, compiler: Compiler, types: readonly string[], options: { unused: boolean; deprecated: boolean }): number {
  if (options.unused && options.deprecated) throw new UsageError('Give --unused or --deprecated, not both: each is a list of its own.');
  let usage: SchemaUsage;
  try {
    usage = schemaUsage(compiler, types.length ? types : undefined);
  } catch (error) {
    if (error instanceof UnknownType) throw new UsageError(error.message, 'usage', undefined, error.nearest);
    throw error;
  }
  const incomplete = usage.notKnown.length > 0;
  const status = options.unused && incomplete ? 1 : 0;
  const place = (site: { file: string; line: number; column: number }) => `${context.display(site.file)}:${site.line}:${site.column}`;
  if (context.json) {
    context.emit({
      ok: status === 0,
      diagnostics: [],
      scope: "fetched by this app's operations",
      types: usage.types,
      fetched: usage.fetched,
      unused: usage.unused,
      deprecated: usage.deprecated.map((entry) => ({ ...entry, reads: entry.reads.map((read) => ({ ...read, file: context.display(read.file) })) })),
      notKnown: usage.notKnown.map((site) => ({ ...site, file: context.display(site.file) })),
      incomplete,
    });
    return status;
  }
  const lines: string[] = [];
  const byType = <T extends { type: string; field: string }>(entries: readonly T[], line: (entry: T, width: number) => string) => {
    let type: string | undefined;
    const width = Math.max(0, ...entries.map((entry) => entry.field.length));
    for (const entry of entries) {
      if (entry.type !== type) lines.push(entry.type);
      type = entry.type;
      lines.push(`  ${line(entry, width)}`.trimEnd());
    }
  };
  const scope = `${count(usage.types.length, 'type')}; other clients of the API are not seen`;
  if (options.unused) {
    if (incomplete) lines.push(`Incomplete: ${count(usage.notKnown.length, 'place')} the compiler cannot follow may read fields of these types (Not known, below).`);
    lines.push(`Fields no operation of this app fetches, of the types it fetches (${scope}):`, '');
    if (!usage.unused.length) lines.push('None: every field of these types is fetched.');
    byType(usage.unused, (entry, width) => {
      const notes = [
        ...(entry.deprecated !== undefined ? ['deprecated'] : []),
        ...(entry.mayBeReadAt ? [`may be read at ${place(usage.notKnown[entry.mayBeReadAt[0]!]!)}${entry.mayBeReadAt.length > 1 ? ` and ${entry.mayBeReadAt.length - 1} more` : ''}`] : []),
      ];
      return `${entry.field.padEnd(width)}  ${notes.join(' · ')}`;
    });
  } else if (options.deprecated) {
    lines.push(`Deprecated fields fetched by this app's operations (${scope}):`, '');
    if (!usage.deprecated.length) lines.push('None.');
    for (const entry of usage.deprecated) {
      lines.push(`${entry.type}.${entry.field}: ${entry.reason} (${count(entry.operations.length, 'operation')})`);
      if (!entry.reads.length) lines.push(entry.key ? '  fetched as a key field; nothing in the code reads it' : '  nothing in the code reads it (tactiql print --json --fields says why it is fetched)');
      for (const read of entry.reads) lines.push(`  ${place(read)}  ${read.text}`);
    }
  } else {
    lines.push(`Fields fetched by this app's operations (${scope}):`, '');
    byType(usage.fetched, (entry, width) => {
      const why = entry.reads ? `${count(entry.reads, 'read')} in ${count(entry.modules, 'module')}` : entry.key ? 'key, no read' : 'no read (tactiql print --json --fields says why)';
      return `${entry.field.padEnd(width)}  ${[why, count(entry.operations.length, 'operation'), ...(entry.deprecated !== undefined ? ['deprecated'] : [])].join(' · ')}`;
    });
  }
  if (incomplete) {
    lines.push('', `Not known: ${count(usage.notKnown.length, 'place')} where schema data goes that the compiler cannot follow; any field of these types may be read there:`);
    for (const site of usage.notKnown.slice(0, USAGE_SITES)) lines.push(`  ${place(site)}  ${site.types.join(', ') || '?'}  ${site.code ? `${site.code} ` : ''}${site.message}`);
    if (usage.notKnown.length > USAGE_SITES) lines.push(`  and ${usage.notKnown.length - USAGE_SITES} more (--json lists them; tactiql check shows each)`);
  }
  console.log(lines.join('\n'));
  return status;
}
