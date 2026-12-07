// The module hooks of a React Server Components process: react-server-dom-webpack's loader
// turns 'use client' modules into client references. It expects sources as strings, and
// cannot follow a relative source map URL, so sources reach it as strings without one.
import { register } from 'node:module';

const strings = `export async function load(url, context, next) {
  const result = await next(url, context);
  if (result.format !== 'module' || !result.source) return result;
  const source = typeof result.source === 'string' ? result.source : new TextDecoder().decode(result.source);
  return { ...result, source: source.replace(/^\\/\\/# sourceMappingURL=.*$/m, '') };
}`;
register('data:text/javascript,' + encodeURIComponent(strings));
register('react-server-dom-webpack/node-loader', import.meta.url);
