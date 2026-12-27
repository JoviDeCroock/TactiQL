import { startQuery } from '../graphql';

// A function kept by a generic class, or handed to a generic function beside the data, reads more of the data than the
// type it is called by names: only what is handed there says what `T` is. (Was: only `id` was fetched, and nothing said.)
type KgbRow = { id: string };
function kgbText(row: KgbRow) { return (row as any).text as string; }

class KgbBus<T> {
  private listeners = new Set<(item: T) => string>();
  on(listener: (item: T) => string) { this.listeners.add(listener); }
  emit(item: T) { const said: string[] = []; this.listeners.forEach((each) => said.push(each(item))); return said.join(); }
}
const kgbBus = new KgbBus<KgbRow>();
kgbBus.on(kgbText);
export function KgbEmitted() { return kgbBus.emit(startQuery().todo({ id: '1' })!); }

function kgbShow<T>({ item, shows }: { item: T; shows: readonly ((item: T) => string)[] }) { return shows.map((show) => show(item)); }
export function KgbShown() { return kgbShow<KgbRow>({ item: startQuery().todo({ id: '1' })!, shows: [kgbText] }); }

// A generic function this data is not handed to: what it reads is no read of it.
function kgbOther<T>(item: T) { return (item as any).done as string; }
export function KgbApart() { const row: KgbRow = startQuery().todo({ id: '1' })!; return [kgbOther({ done: 'x' }), row.id]; }
