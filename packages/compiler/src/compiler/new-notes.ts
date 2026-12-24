/** The notes a module's compile has that its last one did not: a build tool prints each when it appears, not at every compile. */
import type { Diagnostic } from '../diagnostics/diagnostics.ts';

export class NewNotes {
  /** The notes of each module's last compile handed out, by place and text (see `SessionResult`). */
  private readonly byModule = new Map<string, Set<string>>();

  of(id: string, notes: readonly Diagnostic[]): Diagnostic[] {
    // By text, not offset: a line added above it does not make it new.
    const key = (note: Diagnostic) => `${note.code}\0${note.file}\0${note.message}`;
    const before = this.byModule.get(id);
    this.byModule.set(id, new Set(notes.map(key)));
    return notes.filter((note) => !before?.has(key(note)));
  }

  clear(): void {
    this.byModule.clear();
  }
}
