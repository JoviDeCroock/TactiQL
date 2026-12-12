// What `next dev` (Turbopack) does with each shape of packages/compiler/test/fixtures/server-shapes.ts
// at request time: the `runtime` column of that table.
// Usage: node e2e/shapes-runtime.mjs <phase: main|proxy|edge|c77> [port]; the proxy (c20), instrumentation
// (c21, it stops the server from serving) and c77 (a compile error Next.js reports on every route) run apart.
// Writes the shapes into examples/.shapes (a copy of examples/next with serverComponents off,
// so no TACTIQL1185 stops a module from compiling), requests each route, invokes the actions,
// and prints one JSON line per request: whether the runtime's guard error was logged.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [phase = 'main', portText = '4460'] = process.argv.slice(2);
const port = Number(portText);
const worktree = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const example = join(worktree, 'examples', 'next');
const dir = join(worktree, 'examples', '.shapes');
const { shapes } = await import(pathToFileURL(join(worktree, 'packages/compiler/test/fixtures/server-shapes.ts')).href);

rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
for (const entry of ['next.config.ts', 'package.json', 'schema.graphql', 'tsconfig.json', 'next-env.d.ts', 'src', 'node_modules']) {
  cpSync(join(example, entry), join(dir, entry), { recursive: true, verbatimSymlinks: true });
}
writeFileSync(join(dir, 'tactiql.config.ts'), readFileSync(join(example, 'tactiql.config.ts'), 'utf8').replace('serverComponents: true', 'serverComponents: false'));
for (const entry of readdirSync(join(dir, 'src', 'app'))) if (entry !== 'layout.tsx' && entry !== 'graphql') rmSync(join(dir, 'src', 'app', entry), { recursive: true, force: true });

const own = { c20: 'proxy', c21: 'edge', c77: 'c77' };
const chosen = shapes.filter((shape) => (own[shape.id] ?? 'main') === phase);
for (const shape of chosen) {
  for (const [file, text] of Object.entries(shape.files)) {
    if (file.startsWith('..')) continue; // what Next writes into its build directory
    const path = join(dir, 'src', file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
}
if (phase === 'edge' || phase === 'proxy') {
  mkdirSync(join(dir, 'src', 'app', 'plain'), { recursive: true });
  writeFileSync(join(dir, 'src', 'app', 'plain', 'page.tsx'), 'export default function Page() { return <p>plain</p>; }\n');
}

/** The requests that make Next.js run each shape's code. */
function requestsOf(shape) {
  const out = [];
  const query = { c36: '?a=1', c62: '?tab=a' }[shape.id] ?? '';
  for (const file of Object.keys(shape.files)) {
    let match;
    if ((match = /^app\/(.*)\/(page|route|opengraph-image)\.tsx?$/.exec(file))) {
      const segments = match[1].split('/').filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith('@')).map((segment) =>
        segment.startsWith('(.)') ? segment.slice(3) : segment.startsWith('[') ? 'x' : segment);
      const path = '/' + segments.join('/') + (match[2] === 'opengraph-image' ? '/opengraph-image' : '');
      if (shape.id === 'c15' && path !== '/c15/photo') continue;
      out.push({ method: shape.id === 'c50' && match[2] === 'route' ? 'POST' : 'GET', path: path + query,
        // The intercepting route renders on a client navigation from /c15: the router's request for /c15/photo.
        ...(shape.id === 'c15' ? { headers: { RSC: '1', 'Next-Url': '/c15', 'Next-Router-State-Tree': encodeURIComponent(JSON.stringify(['', { children: ['c15', { children: ['__PAGE__', {}] }] }])) } } : {}) });
    } else if (file === 'app/_lib/page.tsx') out.push({ method: 'GET', path: '/_lib' });
    else if ((match = /^pages\/(.*)\.tsx$/.exec(file))) out.push({ method: 'GET', path: '/' + match[1] });
  }
  if (phase === 'edge' || phase === 'proxy') out.push({ method: 'GET', path: '/plain' });
  return out;
}

const nextBin = join(dir, 'node_modules', 'next', 'dist', 'bin', 'next');
const child = spawn(process.execPath, [nextBin, 'dev', '-p', String(port)], {
  cwd: dir,
  env: { ...process.env, NEXT_DIST_DIR: 'build', NEXT_TELEMETRY_DISABLED: '1' },
});
let output = '';
child.stdout.on('data', (chunk) => (output += chunk));
child.stderr.on('data', (chunk) => (output += chunk));
const exited = new Promise((resolve) => child.once('exit', resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const GUARD = /runs in a client component, and this is a server component/;
const errorLine = (text) => text.split('\n').find((line) => /⨯|Error/.test(line))?.trim().slice(0, 160);

try {
  for (let i = 0; i < 600; i++) {
    try {
      await fetch(`http://localhost:${port}/graphql`);
      break;
    } catch {
      await sleep(100);
    }
  }
  if (phase === 'edge' || phase === 'proxy') {
    await sleep(1500);
    console.log(JSON.stringify({ id: 'startup', guard: GUARD.test(output), error: errorLine(output) }));
  }
  for (const shape of chosen) {
    for (const request of requestsOf(shape)) {
      const before = output.length;
      let status = 0;
      try {
        const response = await fetch(`http://localhost:${port}${request.path}`, { method: request.method, headers: request.headers ?? {} });
        status = response.status;
        await response.text();
      } catch {}
      await sleep(600);
      const slice = output.slice(before);
      console.log(JSON.stringify({ id: shape.id, expected: shape.runtime, method: request.method, path: request.path, status, guard: GUARD.test(slice), error: errorLine(slice) }));
    }
    // Actions: invoke each one of the shape's modules, as the browser would.
    if (/'use server'/.test(Object.values(shape.files).join('\n'))) {
      const manifestFile = join(dir, 'build', 'dev', 'server', 'server-reference-manifest.json');
      const manifest = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : { node: {} };
      const ids = Object.entries(manifest.node ?? {}).filter(([, entry]) => JSON.stringify(entry).includes(`app/${shape.id}/`)).map(([id]) => id);
      for (const id of ids) {
        const before = output.length;
        let status = 0;
        try {
          const response = await fetch(`http://localhost:${port}/${shape.id}`, {
            method: 'POST',
            headers: { 'Next-Action': id, Accept: 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8' },
            body: '[]',
          });
          status = response.status;
          await response.text();
        } catch {}
        await sleep(600);
        const slice = output.slice(before);
        console.log(JSON.stringify({ id: shape.id, expected: shape.runtime, method: 'ACTION', path: id.slice(0, 10), status, guard: GUARD.test(slice), error: errorLine(slice) }));
      }
      if (!ids.length) console.log(JSON.stringify({ id: shape.id, expected: shape.runtime, method: 'ACTION', path: 'none found', status: 0, guard: false }));
    }
  }
} finally {
  child.kill('SIGTERM');
  await exited;
  writeFileSync(join(dir, `next-dev-${phase}.log`), output);
  console.log(`server log: ${join(dir, `next-dev-${phase}.log`)}; remove ${dir} when done`);
}
