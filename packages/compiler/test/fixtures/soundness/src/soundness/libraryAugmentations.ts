// These declarations are visible to every module. Keep the examples that use them in their own
// modules so an edit of an unrelated file can still produce an operations snapshot.
export {};

declare global {
  interface Array<T> {
    readonly tag?: string;
  }
  interface Set<T> {
    readonly tag?: string;
  }
  interface Map<K, V> {
    readonly tag?: string;
  }
  interface Iterator<T, TReturn, TNext> {
    readonly tag?: string;
  }
  interface Date {
    readonly tag?: string;
  }
  interface Error {
    readonly tag?: string;
  }
  interface ReadonlyArray<T> {
    eachItem(visit: (item: T) => unknown): void;
    readonly firstItem: T | undefined;
    countDone(): number;
  }
  interface Array<T> {
    lastItem(): T | undefined;
  }
  interface Set<T> {
    anyItem(): T | undefined;
  }
  interface Promise<T> {
    readonly label?: string;
  }
  interface JSON {
    readonly pretty?: boolean;
  }
}
