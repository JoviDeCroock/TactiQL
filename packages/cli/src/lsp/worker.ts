/**
 * The worker thread of one project: it owns the project's compiler (made to write nothing) and
 * runs the server's jobs one at a time. The compiler is synchronous; here it keeps the server's
 * own thread free to read and answer messages while it checks.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { parentPort, workerData } from 'node:worker_threads';
import { Compiler, generatedFiles, liveWatchdogs, loadConfig, staleGeneratedFiles } from '@tactiql/compiler';
import { runHover, runJob, runReferences } from './jobs.ts';
import type { FromWorker, ToWorker } from './wire.ts';

const port = parentPort!;
const { root, configFile, current } = workerData as { root: string; configFile: string; current: Int32Array };
const post = (message: FromWorker) => port.postMessage(message);

let compiler: Compiler | undefined;
let closing = false;

async function close(): Promise<void> {
  closing = true;
  const checker = compiler?.checkerProcess();
  try {
    compiler?.close();
  } catch {
    // A checker that ended has nothing left to close.
  }
  compiler = undefined;
  // Closed is said once the checker's process is gone.
  // (A timer that does not keep the thread alive once the checker has ended.)
  if (checker) await Promise.race([checker.exited, sleep(5000, undefined, { ref: false })]);
  // The compiler's watchdog thread ends after it is closed.
  for (let waited = 0; liveWatchdogs() > 0 && waited < 5000; waited += 20) await sleep(20);
  // Timers that would keep the thread alive (a losing timeout of the race above, were it one).
  post({ type: 'closed', watchdogs: liveWatchdogs(), timers: process.getActiveResourcesInfo().filter((resource) => resource === 'Timeout').length });
  port.close();
}

port.on('message', (message: ToWorker) => {
  if (message.type === 'close') {
    void close();
    return;
  }
  if (message.type === 'hover' || message.type === 'references') {
    let answer: FromWorker = message.type === 'hover' ? { type: 'hover', id: message.id, hover: undefined, ms: 0 } : { type: 'references', id: message.id, locations: undefined, ms: 0 };
    try {
      if (compiler) answer = message.type === 'hover' ? runHover(compiler, message) : runReferences(compiler, message);
    } catch {
      // A question that fails (the checker ended) is answered with nothing; the next job reports the failure.
    }
    post(answer);
    return;
  }
  if (!compiler) return;
  try {
    if (message.fail) throw new Error(message.fail);
    // The server has newer text than the job's: its check stops (see `runJob`).
    post(runJob(compiler, message, () => Atomics.load(current, 0) !== message.generation));
  } catch (error) {
    const ended = (error as Error)?.name === 'CheckerEnded';
    if (!ended) {
      // An update that throws leaves the compiler on the texts before it; what failed after it may have left an
      // analysis or a link half done. An update of nothing drops everything derived from the checker, so the job can
      // be given again (see `Schedule.again`).
      try {
        compiler.update({});
      } catch {
        // The next job fails the same way, and the server says so.
      }
    }
    post({ type: 'error', message: error instanceof Error ? error.message : String(error), generation: message.generation, stage: message.stage, ended });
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
    checkerPid: compiler.checkerProcess()?.pid,
    watched: compiler.configFiles().filter((file) => !generated.includes(file)),
    generated,
    stale: staleGeneratedFiles(config, compiler.schema),
    snapshot: config.snapshot?.file,
  });
} catch (error) {
  post({ type: 'failed', message: error instanceof Error ? error.message : String(error) });
}
