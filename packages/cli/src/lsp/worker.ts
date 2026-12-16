/**
 * The worker thread of one project: it owns the project's compiler (made to write nothing) and
 * runs the server's jobs one at a time. The compiler is synchronous; here it keeps the server's
 * own thread free to read and answer messages while it checks.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { Compiler, generatedFiles, liveWatchdogs, loadConfig, type Diagnostic } from '@tactiql/compiler';
import { keyOf, kindOf } from './stages.ts';
import { wireOf, type FromWorker, type Job, type JobResult, type ToWorker, type WireDiagnostic } from './wire.ts';

const port = parentPort!;
const { root, configFile } = workerData as { root: string; configFile: string };
const post = (message: FromWorker) => port.postMessage(message);

let compiler: Compiler | undefined;
let closing = false;

interface Child {
  pid?: number;
  exitCode: number | null;
  signalCode: string | null;
  once(event: 'exit', listener: () => void): void;
}

/** The checker's process (the compiler does not say: its API's transport does). */
function checkerOf(c: Compiler): Child | undefined {
  return (c as unknown as { api?: { client?: { transport?: { child?: Child } } } }).api?.client?.transport?.child;
}

function run(job: Job): JobResult {
  const started = performance.now();
  const c = compiler!;
  if (Object.keys(job.overlay).length || job.restored.length || job.changed.length || job.created.length || job.deleted.length) {
    c.update({ overlay: job.overlay, restored: job.restored, changed: job.changed, created: job.created, deleted: job.deleted });
  }
  const wire = wireOf((file) => c.sourceTextOf(file));
  const covered: string[] = [];
  const outside: string[] = [];
  const diagnostics: WireDiagnostic[] = [];
  // The file a module is known by in the project (its analysis's).
  const modules = (files: readonly string[]) => files.flatMap((file) => {
    const analysis = c.analyze(file);
    if (!analysis) outside.push(file);
    return analysis ? [analysis.file] : [];
  });
  if (job.stage === 'module') {
    for (const file of modules(job.files)) {
      covered.push(file);
      for (const diagnostic of c.moduleDiagnostics(file) ?? []) if (diagnostic.file === file) diagnostics.push(wire(diagnostic, 'module'));
    }
  } else {
    const files = job.stage === 'file' ? [...new Set(modules(job.files))] : undefined;
    if (!files || files.length) {
      const checked = c.check(files);
      const found: Diagnostic[] = [...checked.diagnostics, ...c.checkedNotes(checked, files)];
      const own = new Map<string, Set<string>>();
      const ownOf = (file: string) => {
        let keys = own.get(file);
        if (!keys) own.set(file, (keys = new Set((c.moduleDiagnostics(file) ?? []).map(keyOf))));
        return keys;
      };
      for (const diagnostic of found) diagnostics.push(wire(diagnostic, kindOf(diagnostic, ownOf(diagnostic.file))));
      covered.push(...(files ?? c.sourceFiles()));
    }
  }
  return { type: 'result', stage: job.stage, generation: job.generation, covered, outside, diagnostics, ms: performance.now() - started };
}

async function close(): Promise<void> {
  closing = true;
  const child = compiler && checkerOf(compiler);
  try {
    compiler?.close();
  } catch {
    // A checker that ended has nothing left to close.
  }
  compiler = undefined;
  // Closed is said once the checker's process is gone.
  if (child && child.exitCode === null && child.signalCode === null) {
    await Promise.race([new Promise<void>((resolve) => child.once('exit', resolve)), sleep(5000)]);
  }
  // The compiler's watchdog thread ends after it is closed.
  for (let waited = 0; liveWatchdogs() > 0 && waited < 5000; waited += 20) await sleep(20);
  post({ type: 'closed', watchdogs: liveWatchdogs() });
  port.close();
}

port.on('message', (message: ToWorker) => {
  if (message.type === 'close') {
    void close();
    return;
  }
  if (!compiler) return;
  try {
    post(run(message));
  } catch (error) {
    post({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
      generation: message.generation,
      stage: message.stage,
      ended: (error as Error)?.name === 'CheckerEnded',
    });
  }
});

try {
  const config = await loadConfig(root, configFile);
  compiler = await Compiler.create(config, undefined, { writes: false });
  // Closed while it started.
  if (closing) {
    compiler.close();
    compiler = undefined;
    process.exit(0);
  }
  const generated = generatedFiles(config, compiler.schema).map((file) => file.path);
  post({
    type: 'ready',
    backend: compiler.backend.name,
    checkerPid: checkerOf(compiler)?.pid,
    watched: compiler.configFiles().filter((file) => !generated.includes(file)),
    generated,
  });
} catch (error) {
  post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
}
