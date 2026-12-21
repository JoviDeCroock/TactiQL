// The app's server, Node.js's http with nothing else: in development Vite renders the entry
// (`ssrLoadModule`, edits apply on the next load), in production the built one
// (`pnpm build && pnpm start`). /graphql is the endpoint (graphql.ts), /sign-in?name=ada and
// /sign-out set the visitor's cookie; every other path is the page, rendered by entry-server.tsx.
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { graphql } from './graphql.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

/** One page request, as entry-server.tsx's `render` takes it. */
export interface PageRequest {
  /** The server's own address: where its render reaches /graphql. */
  origin: string;
  cookie: string | undefined;
  userAgent: string | undefined;
  /** index.html, with `<!--app-->` where the page goes. */
  template: string;
  res: ServerResponse;
}

export type Render = (request: PageRequest) => Promise<void>;

const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css' };

export interface AppServer {
  url: string;
  close(): Promise<void>;
}

export interface ServerOptions {
  /** The built app (`pnpm build`) in place of Vite's development server. */
  production?: boolean;
  /** Where the build is: dist/ by default. */
  dist?: string;
  /** 0: one the system has free. */
  port?: number;
  /** In place of the entry's `render`: a test's. */
  render?: Render;
}

export async function startServer({ production = false, dist = join(root, 'dist'), port = 0, render: given }: ServerOptions = {}): Promise<AppServer> {
  let page: (req: IncomingMessage) => Promise<{ template: string; render: Render }>;
  let assets: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  let closeVite = async () => {};
  if (production) {
    const template = readFileSync(join(dist, 'client/index.html'), 'utf8');
    const entry = given ?? ((await import(pathToFileURL(join(dist, 'server/entry-server.js')).href)) as { render: Render }).render;
    page = async () => ({ template, render: entry });
    assets = async (req, res) => {
      const file = join(dist, 'client', new URL(req.url ?? '/', 'http://x').pathname);
      if (!req.url?.startsWith('/assets/') || !existsSync(file)) return false;
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      res.end(readFileSync(file));
      return true;
    };
  } else {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({ root, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
    closeVite = () => vite.close();
    page = async (req) => ({
      template: await vite.transformIndexHtml(req.url ?? '/', readFileSync(join(root, 'index.html'), 'utf8')),
      render: given ?? ((await vite.ssrLoadModule('/src/entry-server.tsx')) as { render: Render }).render,
    });
    assets = (req, res) =>
      new Promise((resolve) => {
        vite.middlewares(req, res, () => resolve(false));
        res.on('finish', () => resolve(true));
      });
  }

  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      // These responses read or set the visitor's cookie. Assets can be shared.
      if (['/', '/graphql', '/sign-in', '/sign-out'].includes(url.pathname)) res.setHeader('cache-control', 'private, no-store');
      if (url.pathname === '/graphql') return await graphql(req, res);
      if (url.pathname === '/sign-in') {
        const name = /^\w+$/.test(url.searchParams.get('name') ?? '') ? url.searchParams.get('name') : 'ada';
        res.writeHead(303, { location: '/', 'set-cookie': `user=${name}; Path=/; HttpOnly; SameSite=Lax` });
        return void res.end();
      }
      if (url.pathname === '/sign-out') {
        res.writeHead(303, { location: '/', 'set-cookie': 'user=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
        return void res.end();
      }
      if (url.pathname !== '/' && assets && (await assets(req, res))) return;
      if (url.pathname !== '/') {
        res.writeHead(404);
        return void res.end();
      }
      const { template, render } = await page(req);
      await render({ origin, cookie: req.headers.cookie, userAgent: req.headers['user-agent'], template, res });
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  // The renderer sends the visitor's cookie to our own GraphQL endpoint.
  // A reverse proxy can give the incoming request a different public host.
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    url: origin,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await closeVite();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const production = process.argv.includes('--production');
  const { url } = await startServer({ production, port: Number(process.env.PORT ?? 5173) });
  console.log(`${url} (${production ? 'production' : 'development'})`);
}
