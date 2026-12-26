export declare function useMemo<T>(compute: () => T, deps: readonly unknown[]): T;
// A library's helper that runs the callback it is given with the object (callbackNeighboursCaught.ts).
export declare function libApply<T>(box: T, done: (box: T) => void): void;
