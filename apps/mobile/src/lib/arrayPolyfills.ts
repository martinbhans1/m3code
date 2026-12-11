/**
 * ES2023 array methods the phone's Hermes runtime does not ship.
 *
 * Shared code (and the mobile app itself) calls `toSorted` and friends, which
 * browsers and Node have had for years. Hermes throws "undefined is not a
 * function" on them, and because the first call sits in the home screen the
 * app aborted on launch. Each method is installed only when it is missing, so
 * a future Hermes that has them keeps its native versions.
 */

type Comparator<T> = ((a: T, b: T) => number) | undefined;

function define(name: string, value: (this: unknown[], ...args: never[]) => unknown): void {
  if (typeof (Array.prototype as unknown as Record<string, unknown>)[name] === "function") {
    return;
  }
  // oxlint-disable-next-line no-extend-native -- this module exists to fill in missing built-ins
  Object.defineProperty(Array.prototype, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

export function installArrayPolyfills(): void {
  define("toSorted", function toSorted<T>(this: T[], compare?: Comparator<T>) {
    return Array.prototype.slice.call(this).sort(compare);
  });

  define("toReversed", function toReversed<T>(this: T[]) {
    // oxlint-disable-next-line unicorn/no-array-reverse -- this IS toReversed; calling it would recurse
    return Array.prototype.slice.call(this).reverse();
  });

  define("toSpliced", function toSpliced<
    T,
  >(this: T[], start: number, deleteCount?: number, ...items: T[]) {
    const copy: T[] = Array.prototype.slice.call(this);
    if (arguments.length === 0) return copy;
    if (arguments.length === 1) {
      copy.splice(start);
      return copy;
    }
    copy.splice(start, deleteCount ?? 0, ...items);
    return copy;
  });

  define("with", function withValue<T>(this: T[], index: number, value: T) {
    const copy: T[] = Array.prototype.slice.call(this);
    const integer = Math.trunc(index) || 0;
    const actual = integer < 0 ? copy.length + integer : integer;
    if (actual < 0 || actual >= copy.length) {
      throw new RangeError("Invalid index : " + index);
    }
    copy[actual] = value;
    return copy;
  });

  define("findLast", function findLast<
    T,
  >(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) {
      const value = this[index] as T;
      if (predicate.call(thisArg, value, index, this)) return value;
    }
    return undefined;
  });

  define("findLastIndex", function findLastIndex<
    T,
  >(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
    for (let index = this.length - 1; index >= 0; index -= 1) {
      if (predicate.call(thisArg, this[index] as T, index, this)) return index;
    }
    return -1;
  });
}

installArrayPolyfills();
