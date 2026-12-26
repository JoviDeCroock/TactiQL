import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Two list modules take their directory's name. a.ts's function then produces
 * the same operation name as a/list.ts, with a different document. Return the
 * file to remove to fix the conflict.
 */
export function addManifestConflict(root: string): string {
  const page = `import { startQuery } from '../graphql';
export function Page() { return startQuery().viewer?.name; }`;
  for (const dir of ['a', 'b']) {
    mkdirSync(join(root, 'src', dir), { recursive: true });
    writeFileSync(join(root, 'src', dir, 'list.ts'), page);
  }
  const conflict = join(root, 'src', 'a.ts');
  writeFileSync(
    conflict,
    page.replace('../graphql', './graphql').replace('function Page', 'function list_Page').replace('?.name', '?.id'),
  );
  return conflict;
}
