import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { installArrayPolyfills } from "./arrayPolyfills";

const METHODS = ["toSorted", "toReversed", "toSpliced", "with", "findLast", "findLastIndex"];
const prototype = Array.prototype as unknown as Record<string, unknown>;

describe("installArrayPolyfills", () => {
  const natives = new Map<string, unknown>();

  beforeEach(() => {
    for (const name of METHODS) {
      natives.set(name, prototype[name]);
      delete prototype[name];
    }
    installArrayPolyfills();
  });

  afterEach(() => {
    for (const [name, native] of natives) {
      // oxlint-disable-next-line no-extend-native -- restores the runtime's own methods
      Object.defineProperty(Array.prototype, name, {
        value: native,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  });

  it("installs every method as a non-enumerable function", () => {
    for (const name of METHODS) {
      expect(typeof prototype[name]).toBe("function");
    }
    expect(Object.keys([1, 2])).toEqual(["0", "1"]);
  });

  it("copies instead of mutating", () => {
    const source = [3, 1, 2];
    expect(source.toSorted()).toEqual([1, 2, 3]);
    expect(source.toSorted((a, b) => b - a)).toEqual([3, 2, 1]);
    expect(source.toReversed()).toEqual([2, 1, 3]);
    expect(source.with(-1, 9)).toEqual([3, 1, 9]);
    expect(source).toEqual([3, 1, 2]);
  });

  it("splices a copy", () => {
    const source = ["a", "b", "c", "d"];
    expect(source.toSpliced(1, 2, "x")).toEqual(["a", "x", "d"]);
    expect(source.toSpliced(2)).toEqual(["a", "b"]);
    expect(source.toSpliced(-1, 1)).toEqual(["a", "b", "c"]);
    expect(source).toEqual(["a", "b", "c", "d"]);
  });

  it("rejects out-of-range indexes in with", () => {
    expect(() => [1].with(1, 2)).toThrow(RangeError);
  });

  it("finds from the end", () => {
    const source = [1, 2, 3, 4];
    expect(source.findLast((value) => value % 2 === 1)).toBe(3);
    expect(source.findLastIndex((value) => value % 2 === 1)).toBe(2);
    expect(source.findLast((value) => value > 9)).toBeUndefined();
    expect(source.findLastIndex((value) => value > 9)).toBe(-1);
  });

  it("keeps a native method when one exists", () => {
    const native = function nativeToSorted() {};
    // oxlint-disable-next-line no-extend-native -- restores the runtime's own methods
    Object.defineProperty(Array.prototype, "toSorted", {
      value: native,
      writable: true,
      configurable: true,
    });
    installArrayPolyfills();
    expect(prototype.toSorted).toBe(native);
  });
});
