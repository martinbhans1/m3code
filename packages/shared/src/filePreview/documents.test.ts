import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vite-plus/test";

import type { DocBlock } from "./documentModel.ts";
import { parseDocx } from "./docx.ts";
import { parseEpub } from "./epub.ts";
import { parseNotebook } from "./notebook.ts";
import { parseOdp, parseOdt } from "./opendocument.ts";
import { parsePreview } from "./parse.ts";
import { parseRtf } from "./rtf.ts";
import { parsePptx } from "./slides.ts";
import {
  columnLetters,
  formatExcelSerial,
  parseDelimited,
  parseOds,
  parseXlsx,
} from "./spreadsheet.ts";

const PNG_1X1 = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (character) => character.charCodeAt(0),
);

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, value]) => [
        name,
        typeof value === "string" ? strToU8(value) : value,
      ]),
    ),
  );

const blockText = (block: DocBlock | undefined): string =>
  block && (block.type === "paragraph" || block.type === "heading")
    ? block.inlines.map((inline) => inline.text).join("")
    : "";

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="r" xmlns:a="a"';

describe("parseDocx", () => {
  const docx = zip({
    "_rels/.rels": `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<Relationships>
      <Relationship Id="rLink" Type="hyperlink" Target="https://example.com/x" TargetMode="External"/>
      <Relationship Id="rImg" Type="image" Target="media/pic.png"/>
    </Relationships>`,
    "word/media/pic.png": PNG_1X1,
    "word/styles.xml": `<w:styles ${W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>`,
    "word/numbering.xml": `<w:numbering ${W}>
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>`,
    "word/document.xml": `<w:document ${W}><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Quarterly report</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:hyperlink r:id="rLink"><w:r><w:t>a link</w:t></w:r></w:hyperlink><w:del><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First</w:t></w:r></w:p>
      <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>Bullet</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:drawing><wp:docPr xmlns:wp="wp" descr="A chart"/><a:blip r:embed="rImg"/></w:drawing></w:r></w:p>
    </w:body></w:document>`,
  });

  it("keeps headings, formatting, links, lists, tables and images", () => {
    const { blocks } = parseDocx(docx);
    expect(blocks[0]).toEqual({
      type: "heading",
      level: 1,
      inlines: [{ text: "Quarterly report" }],
    });
    expect(blocks[1]).toEqual({
      type: "paragraph",
      inlines: [
        { text: "Bold", bold: true },
        { text: " and " },
        { text: "a link", href: "https://example.com/x" },
      ],
    });
    expect(blocks[2]).toMatchObject({ list: { ordered: true, depth: 0 } });
    expect(blocks[3]).toMatchObject({ list: { ordered: false, depth: 0 } });
    expect(blocks[4]).toMatchObject({ type: "table" });
    const table = blocks[4] as Extract<DocBlock, { type: "table" }>;
    expect(blockText(table.rows[0]![1]!.blocks[0])).toBe("B1");
    expect(table.rows[0]![1]!.colSpan).toBe(2);
    expect(blocks[5]).toMatchObject({
      type: "image",
      image: { mimeType: "image/png", alt: "A chart" },
    });
  });
});

describe("spreadsheets", () => {
  it("parses quoted CSV fields with embedded delimiters and newlines", () => {
    const sheet = parseDelimited('name,notes\n"Smith, J","line 1\nline 2"\nplain,"say ""hi"""\n');
    expect(sheet.rows).toEqual([
      ["name", "notes"],
      ["Smith, J", "line 1\nline 2"],
      ["plain", 'say "hi"'],
    ]);
    expect(sheet.columnCount).toBe(2);
  });

  it("sniffs semicolons and tabs", () => {
    expect(parseDelimited("a;b;c\n1;2;3").rows[1]).toEqual(["1", "2", "3"]);
    expect(parseDelimited("a\tb\n1\t2", { name: "x.tsv" }).rows[1]).toEqual(["1", "2"]);
  });

  it("formats Excel serial dates in both date systems", () => {
    expect(formatExcelSerial(45292, "date", false)).toBe("2024-01-01");
    expect(formatExcelSerial(1, "date", false)).toBe("1900-01-01");
    expect(formatExcelSerial(61, "date", false)).toBe("1900-03-01");
    expect(formatExcelSerial(0, "date", true)).toBe("1904-01-01");
    expect(formatExcelSerial(45292.5, "datetime", false)).toBe("2024-01-01 12:00");
  });

  it("names columns like a spreadsheet", () => {
    expect([0, 25, 26, 701, 702].map(columnLetters)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });

  it("reads Excel shared strings, numbers, booleans, dates and column widths", () => {
    const xlsx = zip({
      "xl/workbook.xml": `<workbook xmlns:r="r"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>Item</t></si><si><r><t>Rich </t></r><r><t>text</t></r></si></sst>`,
      "xl/styles.xml": `<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="1" width="20"/></cols><sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
        <row r="3"><c r="A3"><v>0.30000000000000004</v></c><c r="B3" s="1"><v>45292</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" s="2"><v>0.125</v></c><c r="E3" t="inlineStr"><is><t>inline &amp; more</t></is></c></row>
      </sheetData></worksheet>`,
    });
    const [sheet] = parseXlsx(xlsx).sheets;
    expect(sheet!.name).toBe("Data");
    expect(sheet!.rows).toEqual([
      ["Item", "", "Rich text"],
      [],
      ["0.3", "2024-01-01", "TRUE", "12.5%", "inline & more"],
    ]);
    expect(sheet!.columnWidths?.[0]).toBe(145);
  });

  it("reads OpenDocument sheets without expanding filler rows", () => {
    const ods = zip({
      "content.xml": `<office:document-content xmlns:office="o" xmlns:table="t" xmlns:text="x"><office:body><office:spreadsheet>
        <table:table table:name="Budget">
          <table:table-row><table:table-cell office:value-type="string"><text:p>Rent</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="1200"><text:p>1,200</text:p></table:table-cell></table:table-row>
          <table:table-row table:number-rows-repeated="1048575"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>
        </table:table>
      </office:spreadsheet></office:body></office:document-content>`,
    });
    const [sheet] = parseOds(ods).sheets;
    expect(sheet!.name).toBe("Budget");
    expect(sheet!.rows).toEqual([["Rent", "1,200"]]);
  });
});

describe("presentations", () => {
  it("outlines PowerPoint slides with titles, bullets, pictures and notes", () => {
    const pptx = zip({
      "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId2" Type="slide" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships><Relationship Id="rImg" Type="image" Target="../media/a.png"/><Relationship Id="rN" Type="notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`,
      "ppt/media/a.png": PNG_1X1,
      "ppt/slides/slide1.xml": `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Roadmap</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:nvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:rPr b="1"/><a:t>Ship it</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Soon</a:t></a:r></a:p></p:txBody></p:sp>
        <p:pic><p:blipFill><a:blip r:embed="rImg"/></p:blipFill></p:pic>
      </p:spTree></p:cSld></p:sld>`,
      "ppt/notesSlides/notesSlide1.xml": `<p:notes xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Say hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
    });
    const deck = parsePptx(pptx);
    expect(deck.aspectRatio).toBeCloseTo(16 / 9, 3);
    const [slide] = deck.slides;
    expect(slide!.title).toBe("Roadmap");
    expect(slide!.notes).toBe("Say hello");
    expect(slide!.blocks[0]).toEqual({
      type: "paragraph",
      inlines: [{ text: "Ship it", bold: true }],
      list: { ordered: false, depth: 0 },
    });
    expect(slide!.blocks[1]).toMatchObject({ list: { depth: 1 } });
    expect(slide!.blocks[2]).toMatchObject({ type: "image" });
  });

  it("outlines OpenDocument presentations", () => {
    const odp = zip({
      "content.xml": `<office:document-content xmlns:office="o" xmlns:draw="d" xmlns:text="t" xmlns:presentation="p"><office:body><office:presentation>
        <draw:page draw:name="page1">
          <draw:frame presentation:class="title"><draw:text-box><text:p>Welcome</text:p></draw:text-box></draw:frame>
          <draw:frame presentation:class="outline"><draw:text-box><text:list><text:list-item><text:p>Point one</text:p></text:list-item></text:list></draw:text-box></draw:frame>
          <presentation:notes><draw:frame><draw:text-box><text:p>Remember</text:p></draw:text-box></draw:frame></presentation:notes>
        </draw:page>
      </office:presentation></office:body></office:document-content>`,
    });
    const [slide] = parseOdp(odp).slides;
    expect(slide!.title).toBe("Welcome");
    expect(slide!.notes).toBe("Remember");
    expect(blockText(slide!.blocks[0])).toBe("Point one");
    expect(slide!.blocks[0]).toMatchObject({ list: { depth: 0 } });
  });
});

describe("text documents", () => {
  it("reads OpenDocument text with styles, headings, lists and tables", () => {
    const odt = zip({
      "content.xml": `<office:document-content xmlns:office="o" xmlns:text="t" xmlns:style="s" xmlns:fo="f" xmlns:table="tb">
        <office:automatic-styles>
          <style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
          <text:list-style style:name="L1"><text:list-level-style-number text:level="1"/></text:list-style>
        </office:automatic-styles>
        <office:body><office:text>
          <text:h text:outline-level="2">Intro</text:h>
          <text:p>Plain<text:s text:c="2"/><text:span text:style-name="T1">bold</text:span></text:p>
          <text:list text:style-name="L1"><text:list-item><text:p>One</text:p></text:list-item></text:list>
          <table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table>
        </office:text></office:body></office:document-content>`,
      "meta.xml": `<office:document-meta xmlns:office="o" xmlns:dc="dc"><office:meta><dc:title>Notes</dc:title></office:meta></office:document-meta>`,
    });
    const document = parseOdt(odt);
    expect(document.title).toBe("Notes");
    expect(document.blocks[0]).toEqual({ type: "heading", level: 2, inlines: [{ text: "Intro" }] });
    expect(document.blocks[1]).toEqual({
      type: "paragraph",
      inlines: [{ text: "Plain  " }, { text: "bold", bold: true }],
    });
    expect(document.blocks[2]).toMatchObject({ list: { ordered: true, depth: 0 } });
    expect(document.blocks[3]).toMatchObject({ type: "table" });
  });

  it("reads RTF formatting, escapes, Unicode and tables", () => {
    const document = parseRtf(
      String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}}{\*\generator Test;}` +
        String.raw`\pard\outlinelevel0 Title\par` +
        String.raw`\pard Plain {\b bold} \'e9t\'e9 \u` +
        "8364? done\\par" +
        String.raw`\trowd\pard\intbl A\cell\pard\intbl B\cell\row` +
        String.raw`\pard After\par}`,
    );
    expect(document.blocks[0]).toEqual({ type: "heading", level: 1, inlines: [{ text: "Title" }] });
    expect(document.blocks[1]).toEqual({
      type: "paragraph",
      inlines: [{ text: "Plain " }, { text: "bold", bold: true }, { text: " été € done" }],
    });
    expect(document.blocks[2]).toMatchObject({ type: "table" });
    const table = document.blocks[2] as Extract<DocBlock, { type: "table" }>;
    expect(table.rows[0]!.map((cell) => blockText(cell.blocks[0]))).toEqual(["A", "B"]);
    expect(blockText(document.blocks[3])).toBe("After");
  });

  it("reads an EPUB's spine in order without its scripts", () => {
    const epub = zip({
      "META-INF/container.xml": `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`,
      "OEBPS/content.opf": `<package><metadata><dc:title xmlns:dc="dc">A Book</dc:title></metadata>
        <manifest><item id="c1" href="text/one.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="text/two.xhtml" media-type="application/xhtml+xml"/></manifest>
        <spine><itemref idref="c2"/><itemref idref="c1"/></spine></package>`,
      "OEBPS/text/one.xhtml": `<html><body><h1>Chapter One</h1><p>Hello <em>there</em>.</p><img src="../img/a.png" alt="pic"/></body></html>`,
      "OEBPS/text/two.xhtml": `<html><head><script>alert(1)</script></head><body><h2>Preface</h2><ul><li>first</li><li>second</li></ul></body></html>`,
      "OEBPS/img/a.png": PNG_1X1,
    });
    const document = parseEpub(epub);
    expect(document.title).toBe("A Book");
    expect(document.blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "pageBreak",
      "heading",
      "paragraph",
      "image",
    ]);
    expect(blockText(document.blocks[0])).toBe("Preface");
    expect(document.blocks[1]).toMatchObject({ list: { ordered: false, depth: 0 } });
    expect(document.blocks[5]).toEqual({
      type: "paragraph",
      inlines: [{ text: "Hello " }, { text: "there", italic: true }, { text: "." }],
    });
  });
});

describe("parseNotebook", () => {
  it("reads cells and the outputs both platforms can show", () => {
    const notebook = parseNotebook(
      JSON.stringify({
        metadata: { language_info: { name: "python" } },
        nbformat: 4,
        cells: [
          { cell_type: "markdown", source: ["# Title\n", "Text"] },
          {
            cell_type: "code",
            execution_count: 3,
            source: "print('hi')",
            outputs: [
              { output_type: "stream", name: "stdout", text: ["hi\n"] },
              {
                output_type: "display_data",
                data: { "image/png": "iVBOR\n", "text/plain": "<Figure>" },
              },
              {
                output_type: "execute_result",
                data: { "text/html": "<b>x</b>", "text/plain": "x" },
              },
              {
                output_type: "error",
                ename: "ValueError",
                evalue: "bad",
                traceback: ["\u001b[31mTraceback\u001b[0m"],
              },
            ],
          },
        ],
      }),
    );
    expect(notebook.language).toBe("python");
    expect(notebook.cells[0]).toEqual({
      kind: "markdown",
      source: "# Title\nText",
      executionCount: null,
      outputs: [],
    });
    expect(notebook.cells[1]!.executionCount).toBe(3);
    expect(notebook.cells[1]!.outputs).toEqual([
      { kind: "text", text: "hi\n", stream: "stdout" },
      { kind: "image", mimeType: "image/png", base64: "iVBOR" },
      { kind: "text", text: "x" },
      { kind: "error", name: "ValueError", message: "bad", traceback: "Traceback" },
    ]);
  });

  it("rejects JSON that is not a notebook", () => {
    expect(() => parseNotebook("{}")).toThrow("not a Jupyter notebook");
    expect(() => parseNotebook("{")).toThrow("not valid JSON");
  });
});

describe("parsePreview", () => {
  it("dispatches by kind", () => {
    const result = parsePreview("delimited", strToU8("a,b\n1,2"), "x.csv");
    expect(result.kind).toBe("workbook");
  });
});
