/**
 * The shared compiler of a build: Turbopack runs the loader in a worker process per core, and
 * every worker of one build asks one compiler process (`compile-server.ts`) over a Unix socket,
 * instead of each starting a compiler and a type checker of its own.
 *
 * - The owner: the process that runs Turbopack (`next build`, `next dev`'s server), the parent
 *   of the loader workers (or this process, for a worker thread). One compiler process per
 *   owner and mode; it ends with its owner.
 * - The socket: in a directory only this user can write. `withTactiql()` makes one (mkdtemp, mode
 *   0700; in /tmp where the temporary directory cannot be written in; where neither can, it says
 *   so once and the workers compile on their own) and puts it in `TACTIQL_NEXT_COMPILER_DIR`,
 *   which the workers inherit; without it,
 *   `tactiql-<uid>` in the temporary directory. Where the socket's path would be longer than a
 *   socket takes (a long temporary directory), `tactiql-<uid>` in /tmp. Each is used only when it
 *   is a directory, not a link, owned by this user, and closed to the group and others.
 * - A worker that finds no compiler starts one (detached: Turbopack may end the worker); the
 *   first to listen on the socket serves, a second exits. When none starts, the worker compiles
 *   in its own session, as before, and the build says so once.
 * - `TACTIQL_NEXT_SHARED_COMPILER=0`: every worker compiles in its own session.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { compileModule, type CompileReply, type CompileRequest } from './session-host.ts';

/** Where `withTactiql()` puts the private directory of the build's sockets. */
export const DIR_VARIABLE = 'TACTIQL_NEXT_COMPILER_DIR';
/** `0`: every loader worker compiles in its own session. */
export const SHARED_VARIABLE = 'TACTIQL_NEXT_SHARED_COMPILER';
/** The owner's process id, for a test that stands in for Turbopack's process. */
export const OWNER_VARIABLE = 'TACTIQL_NEXT_COMPILER_OWNER';
/** What stands for /tmp, for a test. */
export const SHORT_VARIABLE = 'TACTIQL_NEXT_COMPILER_SHORT_DIR';
/** How long, in milliseconds, the compiler process waits for a request once its owner's parent is gone (a test sets it shorter). */
export const ORPHAN_VARIABLE = 'TACTIQL_NEXT_COMPILER_ORPHAN_IDLE';
/** The process `withTactiql()` ran in, which a build's workers inherit: once it has ended, so has the build. */
export const BUILD_VARIABLE = 'TACTIQL_NEXT_BUILD_PID';
/** How the compiler process is told what to serve (see `compile-server.ts`). */
export const SERVER_VARIABLE = 'TACTIQL_COMPILE_SERVER';

/** How long a worker waits for a compiler process it started before it compiles on its own. */
const START_TIMEOUT = 60_000;
/** The longest path a Unix socket takes (macOS: 104 bytes with the terminator). */
const SOCKET_PATH_MAX = 103;

/** What the compiler process is started with. */
export interface ServerSpec {
  socket: string;
  /** The private directory; `removeDir`: it is the build's own (`withTactiql`), removed with the last socket. */
  dir: string;
  removeDir: boolean;
  owner: number;
  /** When the owner started, as `ps` says it; empty where it cannot say. */
  ownerStart: string;
  /**
   * The owner's parent (`next dev`'s supervisor, which starts the server that runs Turbopack); 0
   * where `ps` cannot say. Killed, it leaves the server running with nobody to use it.
   */
  ownerParent: number;
  log: string;
}

const serverEntry = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './compile-server.ts' : './compile-server.js', import.meta.url));

/** Why `dir` is not a directory only this user can use, or undefined when it is. */
export function privateProblem(dir: string): string | undefined {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch {
    return 'does not exist';
  }
  if (stat.isSymbolicLink()) return 'is a link';
  if (!stat.isDirectory()) return 'is not a directory';
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) return `belongs to another user (uid ${stat.uid})`;
  if (stat.mode & 0o077) return `is open to other users (mode ${(stat.mode & 0o777).toString(8)})`;
  return undefined;
}

/**
 * `withTactiql`'s private directory of a build's sockets: made for this user only, in the
 * temporary directory. Its name and a socket's take 33 bytes (`/tactiql-XXXXXX/<12 hex>.sock`),
 * which leaves 70 of a socket's 103 to the temporary directory: macOS's is 48, and a test
 * runner's own directory in it (as the e2e makes) is 62. Where this user cannot write in the
 * temporary directory, in /tmp; where neither can be written in, why.
 */
export function buildDir(): { dir: string } | { refused: string } {
  const why: string[] = [];
  for (const parent of [tmpdir(), process.env[SHORT_VARIABLE] || '/tmp']) {
    try {
      return { dir: mkdtempSync(join(parent, 'tactiql-')) };
    } catch (error) {
      why.push(`${parent} cannot be written in (${(error as NodeJS.ErrnoException).code ?? (error as Error).message})`);
    }
  }
  return { refused: why.join(', and ') };
}

/** What `withTactiql` says when it cannot make the directory of the build's sockets: the workers then compile on their own, without a word each. */
export function noBuildDirWarning(reason: string): string {
  return `tactiql: the shared compiler of this build cannot start (${reason}); each worker compiles with a type checker of its own, and the build uses more memory.`;
}

/** The private directory of the sockets: `withTactiql`'s (`env`), else this user's (`user`); or why there is none. */
export function compilerDir(): { dir: string; source: 'env' | 'user' } | { refused: string } {
  const fromEnv = process.env[DIR_VARIABLE];
  const dir = fromEnv || join(tmpdir(), `tactiql-${process.getuid?.() ?? 'user'}`);
  try {
    // Made again when it went (a `next dev` restarted while the last compiler process removed it): checked below like any.
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { refused: `${dir} cannot be made (${(error as Error).message})` };
  }
  const problem = privateProblem(dir);
  return problem ? { refused: `${dir} ${problem}` } : { dir, source: fromEnv ? 'env' : 'user' };
}

/**
 * This user's directory in /tmp, for a socket whose path is too long in the build's directory:
 * `/tmp/tactiql-<uid>/<12 hex>.sock` takes 34 bytes. Made for this user only; refused, with why,
 * when it is not that.
 */
function shortDir(): { dir: string } | { refused: string } {
  const dir = join(process.env[SHORT_VARIABLE] || '/tmp', `tactiql-${process.getuid?.() ?? 'user'}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { refused: `${dir} cannot be made (${(error as Error).message})` };
  }
  const problem = privateProblem(dir);
  return problem ? { refused: `${dir} ${problem}` } : { dir };
}

/** The process that runs Turbopack: the parent of a worker process, or this process for a worker thread. */
export function ownerOf(): number {
  const set = Number(process.env[OWNER_VARIABLE]);
  if (Number.isInteger(set) && set > 0) return set;
  return isMainThread ? process.ppid : process.pid;
}

/** A process's parent, as `ps` says it; undefined where it cannot say. */
export function parentOf(pid: number): number | undefined {
  try {
    const parent = Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim());
    return Number.isInteger(parent) && parent > 0 ? parent : undefined;
  } catch {
    return undefined;
  }
}

/** When a process started, as `ps` says it: with its id, how a process is told from a later one given the same id. */
export function startOf(pid: number): string | undefined {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || undefined;
  } catch {
    return undefined;
  }
}

let serverStamp: string | undefined;
/** The compiler process's code as installed: a worker of another install never talks to it. */
function stampOfServer(): string {
  if (serverStamp === undefined) {
    const stat = statSync(serverEntry);
    serverStamp = `${stat.size}:${stat.mtimeMs}`;
  }
  return serverStamp;
}

/** The socket of the compiler process of a project, mode and owner, in `dir`. */
export function socketPathOf(dir: string, request: Pick<CompileRequest, 'options' | 'production'>, owner: number): string {
  let root = request.options.root;
  try {
    root = realpathSync(root);
  } catch {
    // No such directory: named as it is written.
  }
  const hash = createHash('sha256').update(JSON.stringify([root, request.options.next?.distDir ?? '.next', request.production, owner, stampOfServer()])).digest('hex').slice(0, 12);
  return join(dir, `${hash}.sock`);
}

/** A connection to a compiler process: requests answered in order, one line of JSON each way. */
class Connection {
  private readonly pending = new Map<number, { resolve(reply: CompileReply): void; reject(error: Error): void; file: string }>();
  private next = 1;
  private buffer = '';
  closed = false;
  private readonly socket: Socket;

  constructor(socket: Socket, onClose: () => void) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.unref();
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end: number;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        const { id, reply } = JSON.parse(line) as { id: number; reply: CompileReply };
        const waiting = this.pending.get(id);
        this.pending.delete(id);
        if (!this.pending.size) socket.unref();
        waiting?.resolve(reply);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      this.closed = true;
      onClose();
      for (const { reject, file } of this.pending.values()) {
        reject(new Error(`tactiql: the shared compiler process ended while it compiled ${file}; the next module starts it again.`));
      }
      this.pending.clear();
    });
  }

  request(request: CompileRequest): Promise<CompileReply> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, file: request.file });
      this.socket.ref();
      this.socket.write(`${JSON.stringify({ id, request })}\n`);
    });
  }
}

function tryConnect(path: string): Promise<Socket | undefined> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.removeAllListeners('error');
      resolve(socket);
    });
    socket.once('error', () => resolve(undefined));
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Removes the log of a compiler process that never served, which leaves it for this one to read, and the build's own directory when it was the last file there. */
function removeLog(spec: ServerSpec): void {
  try {
    rmSync(spec.log, { force: true });
    if (spec.removeDir) rmdirSync(spec.dir);
  } catch {
    // Another compiler process still has its files there: the last one removes it.
  }
}

/** Starts a compiler process; resolves with why it ended when it ends before serving (another one serving ends it with 0). */
function startServer(spec: ServerSpec): { ended: Promise<string | undefined> } {
  const log = openSync(spec.log, 'a', 0o600);
  const child = spawn(process.execPath, [serverEntry], {
    detached: true,
    stdio: ['ignore', 'ignore', log],
    env: { ...process.env, [SERVER_VARIABLE]: JSON.stringify(spec) },
  });
  closeSync(log);
  child.unref();
  const ended = new Promise<string | undefined>((resolve) => {
    child.once('error', (error) => resolve(error.message));
    child.once('exit', (code, signal) => {
      if (code === 0) return resolve(undefined);
      let said = '';
      try {
        said = readFileSync(spec.log, 'utf8').trim().split('\n').slice(-3).join(' ');
      } catch {
        // It wrote no log: the exit code is all there is to say.
      }
      removeLog(spec);
      resolve(`it exited with ${signal ?? code}${said ? `: ${said}` : ''}`);
    });
  });
  return { ended };
}

/** Connects to the compiler process of `spec`, starting it when none answers; rejects with why there is none. */
async function connectTo(spec: Omit<ServerSpec, 'ownerStart' | 'ownerParent'>): Promise<Socket> {
  const deadline = Date.now() + START_TIMEOUT;
  let started: { ended: Promise<string | undefined> } | undefined;
  let failure: string | undefined;
  for (;;) {
    const socket = await tryConnect(spec.socket);
    if (socket) return socket;
    if (!started) {
      // Empty where `ps` cannot be run: the compiler process then follows its owner by id alone.
      started = startServer({ ...spec, ownerStart: startOf(spec.owner) ?? '', ownerParent: parentOf(spec.owner) ?? 0 });
      void started.ended.then((reason) => (failure = reason ?? failure));
    }
    if (failure) throw new Error(`the compiler process did not start: ${failure}`);
    if (Date.now() > deadline) throw new Error(`the compiler process did not answer in ${START_TIMEOUT / 1000} s`);
    await sleep(50);
  }
}

const connections = new Map<string, Promise<Connection>>();

function connectionFor(spec: Omit<ServerSpec, 'ownerStart' | 'ownerParent'>): Promise<Connection> {
  let known = connections.get(spec.socket);
  if (!known) {
    known = connectTo(spec).then((socket) => new Connection(socket, () => connections.delete(spec.socket)));
    connections.set(spec.socket, known);
    known.catch(() => connections.delete(spec.socket));
  }
  return known;
}

/** Why this worker compiles on its own, once it does. */
let ownReason: string | undefined;

/**
 * The build of this worker, as it was when this module was loaded: once the build is killed, the
 * parent of a worker process is the system's first process, never a build.
 */
const startingOwner = ownerOf();
/** Whether `startingOwner` is this worker process's parent, rather than set or this process. */
const ownerIsParent = isMainThread && !(Number.isInteger(Number(process.env[OWNER_VARIABLE])) && Number(process.env[OWNER_VARIABLE]) > 0);

/** The process `withTactiql()` ran in, as the environment says it when this module was loaded (see `BUILD_VARIABLE`). */
const startingBuild = Number(process.env[BUILD_VARIABLE]);

/**
 * The process whose end says the build of this worker has ended, if it has. A worker process can
 * load this module only after its build was killed: its parent is then the system's first
 * process, which never ends, and a compiler process that followed it would stay. So for a worker
 * process, the build has ended too when its parent is that process, or is no longer the one it
 * was. On Linux a subreaper (systemd --user, tini, a container's init) takes such a worker in
 * place of the first process, and stays: the process `withTactiql()` ran in, gone with the
 * build, says it then.
 */
function buildEnded(owner: number): number | undefined {
  if (!alive(owner)) return owner;
  if (ownerIsParent && (owner === 1 || process.ppid !== owner)) return owner;
  if (Number.isInteger(startingBuild) && startingBuild > 0 && !alive(startingBuild)) return startingBuild;
  return undefined;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** This user's directory in the temporary directory, made for this user only; undefined when it is not that. */
function userDir(): string | undefined {
  const dir = join(tmpdir(), `tactiql-${process.getuid?.() ?? 'user'}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    // There already, or not to be made: the check below tells.
  }
  return privateProblem(dir) ? undefined : dir;
}

/** The marker of a build's one warning (see `firstToSay`): by its owner, as `ps` says when it started, and its mode. */
function markerName(owner: number, start: string | undefined, production: boolean): string {
  return `${createHash('sha256').update(JSON.stringify([owner, start, production])).digest('hex').slice(0, 16)}.own`;
}

/**
 * Removes the markers of the builds this process runs (as their owner), in either mode: called by
 * `withTactiql` as the process ends. A marker in withTactiql's directory goes with it; one in this
 * user's directory stayed when no compiler process started.
 */
export function removeOwnMarkers(): void {
  const start = startOf(process.pid);
  const dirs = [process.env[DIR_VARIABLE], join(tmpdir(), `tactiql-${process.getuid?.() ?? 'user'}`)];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const production of [true, false]) rmSync(join(dir, markerName(process.pid, start, production)), { force: true });
  }
}

/**
 * Whether this worker is the one of its build to say why it compiles on its own: the first to
 * leave a marker for its owner and mode, in withTactiql's directory or else in this user's. Where
 * neither can be used, each worker says it.
 */
function firstToSay(reason: string, owner: number, production: boolean): boolean {
  const name = markerName(owner, startOf(owner), production);
  const fromEnv = process.env[DIR_VARIABLE];
  // This user's directory only where withTactiql's cannot be used: made only then.
  for (const dirOf of [() => (fromEnv && !privateProblem(fromEnv) ? fromEnv : undefined), userDir]) {
    const dir = dirOf();
    if (!dir) continue;
    try {
      writeFileSync(join(dir, name), reason, { flag: 'wx', mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    }
  }
  return true;
}

/** The warning a worker that compiles on its own gives the build, once. */
export function ownSessionWarning(reason: string): string {
  return `tactiql: the shared compiler of this build did not start (${reason}); this worker compiles with a type checker of its own, and the build uses more memory.`;
}

export const WINDOWS_REASON = 'on Windows each worker of Turbopack compiles with a compiler of its own: the shared compiler runs on macOS and Linux';

/** Compiles a module in the build's shared compiler process, or in this worker's session; `warning`: what the build says once of it. */
export async function compileShared(request: CompileRequest): Promise<{ reply: CompileReply; warning?: string }> {
  if (process.env[SHARED_VARIABLE] === '0') return { reply: await compileModule(request) };
  const owner = startingOwner;
  // A killed build leaves its workers running: one asked to compile after it would start a
  // compiler process and make directories that nothing ends or removes.
  const ended = buildEnded(owner);
  if (ended !== undefined) throw new Error(`tactiql: the build this worker compiled for has ended (process ${ended}); nothing is compiled for it.`);
  if (ownReason === undefined) {
    const own = (reason: string) => {
      ownReason = reason;
      return firstToSay(reason, owner, request.production);
    };
    let warn: string | undefined;
    if (process.platform === 'win32') {
      if (own(WINDOWS_REASON)) warn = `tactiql: ${WINDOWS_REASON}.`;
    } else {
      const place = compilerDir();
      if ('refused' in place) {
        if (own(place.refused)) warn = ownSessionWarning(place.refused);
      } else {
        let dir = place.dir;
        let socket = socketPathOf(dir, request, owner);
        let tooLong: string | undefined;
        if (Buffer.byteLength(socket) > SOCKET_PATH_MAX) {
          const long = `the socket's path ${socket} is ${Buffer.byteLength(socket)} bytes, more than the ${SOCKET_PATH_MAX} a socket takes`;
          const short = shortDir();
          if ('refused' in short) {
            tooLong = `${long}, and ${short.refused}`;
          } else {
            dir = short.dir;
            socket = socketPathOf(dir, request, owner);
            if (Buffer.byteLength(socket) > SOCKET_PATH_MAX) tooLong = `${long}, and in ${dir} it is ${Buffer.byteLength(socket)}`;
          }
        }
        if (tooLong) {
          if (own(tooLong)) warn = ownSessionWarning(tooLong);
        } else {
          let connection: Connection;
          try {
            // Only withTactiql's directory goes with the compiler process; this user's stay.
            connection = await connectionFor({ socket, dir, removeDir: dir === place.dir && place.source === 'env', owner, log: socket.replace(/\.sock$/, '.log') });
          } catch (error) {
            const reason = (error as Error).message;
            if (own(reason)) warn = ownSessionWarning(reason);
            return { reply: await compileModule(request), ...(warn ? { warning: warn } : {}) };
          }
          return { reply: await connection.request(request) };
        }
      }
    }
    return { reply: await compileModule(request), ...(warn ? { warning: warn } : {}) };
  }
  return { reply: await compileModule(request) };
}
