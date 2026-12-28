/**
 * Which modules a dev server compiles from their text alone: those no type of the schema can be in
 * (`Compiler.schemaModules`). Their code never depends on another file, and a check of the project analyses none of them
 * but those the data gets into all the same (see `checkModules` in compiler.ts). A check knows those once it has analysed
 * the rest. A dev server learns them as it goes: compiling a module that holds data finds the modules it hands the data
 * to, which are compiled whole from then on. One served before that is compiled again after the request, and sent when it
 * has something else to say (`BuildSession.followUp`): a server without one compiles every module whole.
 *
 * What only a module that was not served hands on is not said: nothing of it runs. `tactiql check` says it.
 */
import type { Compiler } from '../compiler/compiler.ts';
import type { CompiledResult } from './session-types.ts';

export class TextModules {
  /** The modules handed out that were compiled from their text. */
  private readonly served = new Set<string>();
  /** The modules outside the schema's reach that data got into: whole from then on, also once it no longer does. */
  private readonly landed = new Set<string>();
  /** The modules that hand on a function that returns data (`TransformResult.handsGetter`). */
  private readonly getters = new Map<string, 'always' | 'with errors'>();
  /** The modules whose last compile has an error. */
  private readonly failing = new Set<string>();

  /** Whether a module may be compiled from its text (when no type of the schema can be in it, which the compiler tells). */
  allows(id: string): boolean {
    return !this.landed.has(id) && !this.everyModule();
  }

  /** Takes a compile into account. Returns the modules served from their text that have to be compiled whole now. */
  compiled(compiler: Compiler, id: string, result: CompiledResult): string[] {
    if (result.errors.length) this.failing.add(id);
    else this.failing.delete(id);
    if (result.handsGetter) this.getters.set(id, result.handsGetter);
    else this.getters.delete(id);
    if (result.fromText) this.served.add(id);
    else {
      this.served.delete(id);
      for (const file of compiler.dataLandedIn()) this.landed.add(file);
    }
    return this.stale();
  }

  /** The modules served from their text that a type of the schema can be in since a change. */
  entered(compiler: Compiler): string[] {
    if (!this.served.size) return [];
    return compiler.schemaModules().filter((file) => this.served.has(file));
  }

  /** A module that is gone. */
  forget(id: string): void {
    this.served.delete(id);
    this.getters.delete(id);
    this.failing.delete(id);
  }

  /** Whether some module may keep a function that returns data: which one, only its whole analysis tells. */
  private everyModule(): boolean {
    for (const hands of this.getters.values()) if (hands === 'always' || this.failing.size) return true;
    return false;
  }

  private stale(): string[] {
    if (!this.served.size) return [];
    return this.everyModule() ? [...this.served] : [...this.landed].filter((id) => this.served.has(id));
  }
}
