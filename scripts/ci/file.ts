import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));

/** A test file as timings.json names it: its path from the repository root. */
export const fileOf = (path: string) => relative(repo, path).replaceAll('\\', '/');
