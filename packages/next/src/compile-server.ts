/**
 * The shared compiler process of a build (see `shared-compiler.ts`): one session per project
 * and mode, which every loader worker of the build asks over a Unix socket in a private
 * directory. It serves one request at a time, as a session compiles, and ends with its owner,
 * the process that runs Turbopack: polled each second by its id, and by when it started, so
 * that a later process given the same id is not taken for it. It ends too when the owner's
 * parent is gone (a killed `next dev` leaves its server running, which nothing uses then) and no
 * request came for a while (`ORPHAN_IDLE`). A request read once its owner has ended is not
 * compiled: the process ends instead. On the way out it closes its
 * sessions (their type checkers with them), removes its socket and log, and the private
 * directory of the build once nothing else is in it.
 */
import { readdirSync, rmdirSync, rmSync, chmodSync, unlinkSync } from 'node:fs';
import { createServer, connect, type Server, type Socket } from 'node:net';
import { closeSessions, compileModule, type CompileRequest } from './session-host.ts';
import { ORPHAN_VARIABLE, privateProblem, SERVER_VARIABLE, startOf, type ServerSpec } from './shared-compiler.ts';

/** With no worker connected and no request for this long, the process ends even while its owner runs. */
const IDLE_BACKSTOP = 30 * 60_000;
/** With the owner's parent gone, no request for this long: the process ends. */
const ORPHAN_IDLE = Number(process.env[ORPHAN_VARIABLE]) || 60_000;

const spec = JSON.parse(process.env[SERVER_VARIABLE] ?? 'null') as ServerSpec | null;
delete process.env[SERVER_VARIABLE];
if (!spec) {
  process.stderr.write('tactiql: the shared compiler process is started by @tactiql/next/loader\n');
  process.exit(2);
}
const problem = privateProblem(spec.dir);
if (problem) {
  process.stderr.write(`tactiql: ${spec.dir} ${problem}\n`);
  process.exit(2);
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Whether the owner is still the process the worker saw. Its id alone can be given to a later
 * process once it ended, so its start time (`ps`) is compared too. Where `ps` cannot be run, or
 * could not when the worker started this process (`ownerStart` empty), the id alone decides:
 * the process keeps serving, and ends when the id is gone.
 */
function ownerIsTheSame(): boolean {
  if (!alive(spec!.owner)) return false;
  if (!spec!.ownerStart) return true;
  const now = startOf(spec!.owner);
  return now === undefined || now === spec!.ownerStart;
}

if (!ownerIsTheSame()) {
  process.stderr.write(`tactiql: the process ${spec.owner} that runs the build has ended\n`);
  process.exit(3);
}

const sockets = new Set<Socket>();
let lastRequest = Date.now();
/** Requests taken and not yet answered. */
let pending = 0;
let queue: Promise<unknown> = Promise.resolve();
let listening = false;
let ending = false;

async function end(code = 0): Promise<never> {
  if (!ending) {
    ending = true;
    clearInterval(watch);
    server.close();
    for (const socket of sockets) socket.destroy();
    await closeSessions();
    if (listening) rmSync(spec!.socket, { force: true });
    // Ended before it served: the log says why, and the worker that started this process reads it, then removes it (`startServer`).
    const unread = code !== 0 && !listening;
    if (!unread) rmSync(spec!.log, { force: true });
    if (spec!.removeDir && !unread) {
      try {
        // The build's own directory: empty once its last compiler process left (the markers of workers that compiled on their own go with it).
        for (const name of readdirSync(spec!.dir)) if (name.endsWith('.own')) rmSync(`${spec!.dir}/${name}`, { force: true });
        rmdirSync(spec!.dir);
      } catch {
        // Another compiler process still has its files there: the last one removes it.
      }
    }
  }
  process.exit(code);
}

/** A request from a worker: answered in the order they came, one at a time. */
function serve(socket: Socket): void {
  sockets.add(socket);
  socket.setEncoding('utf8');
  let buffer = '';
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      const { id, request } = JSON.parse(line) as { id: number; request: CompileRequest };
      lastRequest = Date.now();
      pending++;
      queue = queue.then(async () => {
        try {
          // A request of a build that has ended (its workers sent it before it was killed): nobody
          // reads the answer, and a compile can take seconds that the process, its checker and its
          // socket would stay for. A compile blocks this process, so the watch cannot end it first.
          // Once ending, nothing more: a second `end()` would exit before the first one's cleanup.
          if (ending) return;
          if (!alive(spec!.owner)) return void end();
          const reply = await compileModule(request, { projectOnly: true });
          if (!socket.destroyed) socket.write(`${JSON.stringify({ id, reply })}\n`);
        } finally {
          pending--;
          lastRequest = Date.now();
        }
      });
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => sockets.delete(socket));
}

const server: Server = createServer(serve);

function listen(retry: boolean): void {
  server.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EADDRINUSE' || !retry) {
      process.stderr.write(`tactiql: the shared compiler cannot listen on ${spec!.socket}: ${error.message}\n`);
      void end(1);
      return;
    }
    // Another compiler process serves there (a worker started one at the same moment): this one is not needed.
    // A socket nothing answers on is one a process left behind as it was killed: removed, then listened on.
    const probe = connect(spec!.socket);
    probe.once('connect', () => {
      probe.destroy();
      process.exit(0);
    });
    probe.once('error', () => {
      try {
        unlinkSync(spec!.socket);
      } catch {
        // Another process removed it first.
      }
      listen(false);
    });
  });
  server.listen(spec!.socket, () => {
    listening = true;
    chmodSync(spec!.socket, 0o600);
  });
}

let ticks = 0;
const watch = setInterval(() => {
  ticks++;
  if (!alive(spec.owner)) return void end();
  // Every ten seconds, the start time too (see `ownerIsTheSame`): an id the system gave a new process is not the owner.
  if (ticks % 10 === 0 && !ownerIsTheSame()) return void end();
  if (!sockets.size && Date.now() - lastRequest > IDLE_BACKSTOP) return void end();
  if (spec.ownerParent > 1 && !pending && Date.now() - lastRequest > ORPHAN_IDLE && !alive(spec.ownerParent)) return void end();
}, 1000);

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void end());
process.on('uncaughtException', (error) => {
  try {
    process.stderr.write(`tactiql: the shared compiler failed: ${error.stack ?? error.message}\n`);
  } catch {
    // stderr is closed: the process ends all the same.
  }
  void end(1);
});
process.stderr.on('error', () => {});

listen(true);
