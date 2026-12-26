// What compiled fixtures of the compiler's test app import from `@preact/signals`: values, no subscriptions.
export function signal<T>(value: T) {
  return {
    value,
    peek() {
      return this.value;
    },
  };
}
export function computed<T>(compute: () => T) {
  return {
    get value() {
      return compute();
    },
    peek: compute,
  };
}
