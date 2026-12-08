// What the signal fixtures need from @preact/signals: the same declarations, by module.
declare module '@preact/signals-core' {
  class Signal<T = any> {
    constructor(value?: T);
    subscribe(fn: (value: T) => void): () => void;
    valueOf(): T;
    peek(): T;
    get value(): T;
    set value(value: T);
  }
  interface ReadonlySignal<T = any> {
    readonly value: T;
    peek(): T;
    subscribe(fn: (value: T) => void): () => void;
    valueOf(): T;
  }
  class Computed<T = any> extends Signal<T> {
    get value(): T;
  }
  function signal<T>(value: T): Signal<T>;
  function signal<T = undefined>(): Signal<T | undefined>;
  function computed<T>(fn: () => T): ReadonlySignal<T>;
  function effect(fn: () => unknown): () => void;
  export { Signal, ReadonlySignal, Computed, signal, computed, effect };
}
declare module '@preact/signals' {
  import { Signal, type ReadonlySignal } from '@preact/signals-core';
  export { Signal, ReadonlySignal, signal, computed, effect } from '@preact/signals-core';
  export function useSignal<T>(value: T): Signal<T>;
  export function useSignal<T = undefined>(): Signal<T | undefined>;
  export function useComputed<T>(compute: () => T): ReadonlySignal<T>;
  export function useSignalEffect(cb: () => unknown): void;
}
