import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  Compiler,
  formatDiagnostic,
  formatExplanation,
  loadConfig,
  registry,
  useColor,
  writeSchemaModule,
  type CheckResult,
} from '@nogql/compiler';

const HELP = `nogql <command> [options]

Commands:
  codegen           Generate the TypeScript schema module from the GraphQL schema
  check             Analyze the project and report problems
  print [filter]    Print the GraphQL documents the project produces
  persist [file]    Write the persisted operations manifest ({ id: document })
  explain [code]    Explain a diagnostic code and how to fix it; lists all codes without one

Options:
  --config <file>   Config file (default: nogql.config.{ts,mjs,js,json})
  --cwd <dir>       Directory to run in
  -h, --help        Show this help
`;

function reportDiagnostics(result: CheckResult, root: string): boolean {
  const color = useColor();
  for (const diagnostic of result.diagnostics) console.error(formatDiagnostic(diagnostic, { cwd: root, color }) + '\n');
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
  const warnings = result.diagnostics.length - errors;
  if (errors || warnings) console.error(`\n${errors} error(s), ${warnings} warning(s)`);
  return errors === 0;
}

export async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      cwd: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, argument] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return;
  }

  if (command === 'explain') {
    if (!argument) {
      for (const [code, info] of Object.entries(registry)) console.log(`${code}  ${info.title}`);
      return;
    }
    const text = formatExplanation(argument);
    if (text) console.log(text);
    else {
      console.error(`Unknown code "${argument}". Run "nogql explain" for the list.`);
      process.exitCode = 2;
    }
    return;
  }

  const cwd = resolve(values.cwd ?? process.cwd());
  const config = await loadConfig(cwd, values.config);
  const display = (file: string) => relative(cwd, file) || file;

  if (command === 'codegen') {
    const changed = writeSchemaModule(config);
    console.log(`${changed ? 'Wrote' : 'Up to date:'} ${display(config.output)}`);
    return;
  }

  if (command !== 'check' && command !== 'print' && command !== 'persist') {
    console.error(`Unknown command "${command}".\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }

  const compiler = await Compiler.create(config);
  try {
    const result = compiler.check();
    const ok = reportDiagnostics(result, config.root);
    if (!ok) process.exitCode = 1;

    if (command === 'check') {
      if (ok) console.log(`${result.operations.length} operation(s) OK`);
    } else if (command === 'print') {
      const operations = result.operations.filter((operation) => !argument || operation.name.includes(argument));
      for (const operation of operations) {
        console.log(`# ${display(operation.file)} (${operation.id})\n${operation.document}`);
        // With `fragmentArguments: 'native'` the persisted document differs from what the client sends.
        if (operation.persistedDocument !== operation.document) {
          console.log(`# persisted (fragment arguments)\n${operation.persistedDocument}`);
        }
      }
    } else if (ok) {
      const file = resolve(cwd, argument ?? config.persisted?.manifest ?? 'persisted-operations.json');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(result.manifest, null, 2) + '\n');
      console.log(`Wrote ${result.operations.length} operation(s) to ${display(file)}`);
    }
  } finally {
    compiler.close();
  }
}
