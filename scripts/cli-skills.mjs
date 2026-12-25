// `tactiql init` writes the skills into an app, so @tactiql/cli carries them. Their one source is skills/ at the
// root, where `npx skills add` finds them: they are in the package's directory only while it is packed.
import { cpSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

const repo = dirname(import.meta.dirname);
const packed = join(repo, 'packages/cli/skills');

export function withCliSkills(pack) {
  rmSync(packed, { recursive: true, force: true });
  try {
    cpSync(join(repo, 'skills'), packed, { recursive: true });
    return pack();
  } finally {
    rmSync(packed, { recursive: true, force: true });
  }
}
