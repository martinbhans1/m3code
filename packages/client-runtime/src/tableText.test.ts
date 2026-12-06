import { describe, expect, it } from "vite-plus/test";

import {
  approximateGraphemes,
  codeFenceFor,
  formatAlignedTable,
  formatTableForChat,
  monospaceWidth,
  splitGraphemes,
  wrapToWidth,
} from "./tableText.ts";

describe("monospaceWidth", () => {
  it("counts CJK, emoji, flags and keycaps as two columns and plain text as one", () => {
    expect(monospaceWidth("abc")).toBe(3);
    expect(monospaceWidth("東京")).toBe(4);
    expect(monospaceWidth("한국어")).toBe(6);
    expect(monospaceWidth("🇺🇸")).toBe(2);
    expect(monospaceWidth("1️⃣")).toBe(2);
    expect(monospaceWidth("👩‍💻")).toBe(2);
    expect(monospaceWidth("1")).toBe(1);
  });

  it("counts status emoji as two columns but plain symbols as one", () => {
    expect(monospaceWidth("✅")).toBe(2);
    expect(monospaceWidth("❌")).toBe(2);
    expect(monospaceWidth("⚠️")).toBe(2);
    expect(monospaceWidth("⚠")).toBe(1);
    expect(monospaceWidth("©")).toBe(1);
    expect(monospaceWidth("→")).toBe(1);
  });

  it("does not count combining accents as extra columns", () => {
    expect(monospaceWidth("café")).toBe(4);
  });
});

describe("approximateGraphemes", () => {
  it("agrees with Intl.Segmenter on joiners, modifiers, marks and flag pairs", () => {
    for (const text of ["👩‍💻 ok", "👍🏽", "é", "🇺🇸🇬🇧", "1️⃣2", "東京"]) {
      expect(approximateGraphemes(text)).toEqual(splitGraphemes(text));
    }
  });
});

describe("formatAlignedTable", () => {
  it("pads columns so wide and unicode cells still line up", () => {
    const aligned = formatAlignedTable({
      rows: [
        ["Name", "Amount"],
        ["Ada", "1,200"],
        ["東京", "5"],
        ["🇺🇸", "12"],
      ],
      aligns: ["left", "right"],
    });
    expect(aligned).toBe(
      ["Name  Amount", "----  ------", "Ada    1,200", "東京       5", "🇺🇸        12"].join("\n"),
    );
    // Every line ends at the same column once wide characters count double.
    const lines = aligned.split("\n");
    expect(new Set(lines.map(monospaceWidth))).toEqual(new Set([12]));
  });

  it("centers, fills ragged rows and trims trailing spaces", () => {
    expect(
      formatAlignedTable({
        rows: [
          ["A", "Status", "C"],
          ["x", "ok"],
          ["long value", "pending", "z"],
        ],
        aligns: [undefined, "center"],
      }),
    ).toBe(
      [
        "A           Status   C",
        "----------  -------  -",
        "x             ok",
        "long value  pending  z",
      ].join("\n"),
    );
  });

  it("folds whitespace and line breaks inside a cell onto one line", () => {
    expect(formatAlignedTable({ rows: [["Col"], ["line 1\n  line 2"]] })).toBe(
      ["Col", "-------------", "line 1 line 2"].join("\n"),
    );
  });

  it("returns nothing for an empty table", () => {
    expect(formatAlignedTable({ rows: [] })).toBe("");
    expect(formatTableForChat({ rows: [] })).toBe("");
  });
});

describe("formatTableForChat", () => {
  it("wraps the aligned table in a code fence", () => {
    expect(
      formatTableForChat({
        rows: [
          ["A", "B"],
          ["x", "yy"],
        ],
      }),
    ).toBe(["```", "A  B", "-  --", "x  yy", "```"].join("\n"));
  });

  it("uses a longer fence when a cell holds backticks", () => {
    const text = formatTableForChat({ rows: [["Code"], ["```"]] });
    expect(text.startsWith("````\n")).toBe(true);
    expect(text.endsWith("\n````")).toBe(true);
    expect(codeFenceFor("no ticks")).toBe("```");
  });
});

describe("wrapToWidth", () => {
  it("breaks at spaces and splits words longer than a line", () => {
    expect(wrapToWidth("the quick brown fox", 10)).toEqual(["the quick", "brown fox"]);
    expect(wrapToWidth("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });

  it("never splits a wide character across lines", () => {
    expect(wrapToWidth("東京大阪", 3)).toEqual(["東", "京", "大", "阪"]);
  });

  it("keeps an empty cell as one blank line", () => {
    expect(wrapToWidth("   ", 5)).toEqual([""]);
  });
});
