import type { IncomingMessage, ServerResponse } from 'node:http';
import tactiql from '@tactiql/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { createRest } from './server/rest.ts';

/** Serves the REST API under /api, in `vite` and `vite preview`, and prints each call. */
function restApi(): Plugin {
  const rest = createRest();
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(`/api${req.url}`, 'http://localhost');
    const response = await rest(new Request(url, { method: req.method, body: chunks.length ? Buffer.concat(chunks) : undefined }));
    console.log(`${req.method} ${url.pathname}${url.search} ${response.status}`);
    res.writeHead(response.status, { 'content-type': 'application/json' }).end(await response.text());
  };
  const serve = (middlewares: { use(path: string, handler: (req: IncomingMessage, res: ServerResponse, next: (error: unknown) => void) => void): unknown }) =>
    void middlewares.use('/api', (req, res, next) => void answer(req, res).catch(next));
  return {
    name: 'rest-api',
    configureServer: (server) => serve(server.middlewares),
    configurePreviewServer: (server) => serve(server.middlewares),
  };
}

export default defineConfig({
  plugins: [tactiql(), react(), restApi()],
});
