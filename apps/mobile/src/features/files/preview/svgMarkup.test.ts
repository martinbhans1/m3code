import { describe, expect, it } from "vite-plus/test";

import {
  fitSize,
  flattenPeleSvg,
  PELE_DARK_PALETTE,
  sanitizeSvgForNative,
  svgIntrinsicSize,
} from "./svgMarkup";

describe("sanitizeSvgForNative", () => {
  it("removes scripts, embedded HTML, styles, handlers and remote links", () => {
    const svg = sanitizeSvgForNative(
      `<svg onload="alert(1)"><script>alert(2)</script><style>rect{}</style>` +
        `<foreignObject><div/></foreignObject><image href="https://x.test/a.png"/>` +
        `<use xlink:href="#shape"/><image href="data:image/png;base64,AAAA"/></svg>`,
    );
    expect(svg).not.toContain("alert");
    expect(svg).not.toContain("<style");
    expect(svg).not.toContain("foreignObject");
    expect(svg).not.toContain("https://");
    expect(svg).toContain('xlink:href="#shape"');
    expect(svg).toContain('href="data:image/png;base64,AAAA"');
  });
});

describe("svgIntrinsicSize", () => {
  it("reads width and height, or falls back to the viewBox", () => {
    expect(svgIntrinsicSize('<svg width="120px" height="40">')).toEqual({ width: 120, height: 40 });
    expect(svgIntrinsicSize('<svg viewBox="0 0 300 150">')).toEqual({ width: 300, height: 150 });
    expect(svgIntrinsicSize('<svg width="600" viewBox="0 0 300 150">')).toEqual({
      width: 600,
      height: 300,
    });
    expect(svgIntrinsicSize('<svg width="100%">')).toBeNull();
    expect(svgIntrinsicSize("not svg")).toBeNull();
  });

  it("fits a drawing to the screen without blowing up tiny icons", () => {
    expect(fitSize({ width: 800, height: 400 }, 400)).toEqual({ width: 400, height: 200 });
    expect(fitSize({ width: 16, height: 16 }, 400)).toEqual({ width: 32, height: 32 });
    expect(fitSize(null, 300)).toEqual({ width: 300, height: 300 });
  });
});

describe("flattenPeleSvg", () => {
  const source =
    '<svg xmlns="http://www.w3.org/2000/svg" class="pele" viewBox="0 0 10 10" ' +
    'style="max-width:100%;--_bg:var(--pele-bg,#fff);--_fg:var(--pele-fg,#1f1f1f);' +
    '--_r:var(--pele-radius,4px);font:16px sans-serif;font-family:var(--pele-font,sans-serif)" ' +
    'fill="var(--_fg)"><rect fill="var(--_bg)" style="rx:var(--_r)"/></svg>';

  it("resolves pele's colour variables to their defaults", () => {
    const flat = flattenPeleSvg(source);
    expect(flat).not.toContain("var(");
    expect(flat).toContain('fill="#1f1f1f"');
    expect(flat).toContain('fill="#fff"');
    expect(flat).toContain('rx="4"');
    expect(flat).toContain('font-family="sans-serif"');
    expect(flat).not.toContain("style=");
  });

  it("leaves no CSS variables in real pele output", async () => {
    const pele = await import("pele/lazy");
    for (const source of [
      "graph TD\n A[Start] --> B{Ok?}\n B -->|Yes| C[Done]",
      'pie title Pets\n "Dogs" : 3\n "Cats" : 2',
      "sequenceDiagram\n Alice->>Bob: Hi",
    ]) {
      await pele.load(pele.detectType(source));
      const { svg } = await pele.renderAsync(source, { links: false, images: false });
      const flat = flattenPeleSvg(svg, PELE_DARK_PALETTE);
      expect(flat).not.toContain("var(");
      expect(flat).toContain("<svg");
    }
  });

  it("applies a palette over the defaults", () => {
    const flat = flattenPeleSvg(source, { "--pele-fg": "#eeeeee" });
    expect(flat).toContain('fill="#eeeeee"');
    expect(flat).toContain('fill="#fff"');
  });
});
