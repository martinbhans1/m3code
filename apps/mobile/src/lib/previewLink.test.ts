import { describe, expect, it } from "vite-plus/test";

import { resolvePreviewLink } from "./previewLink";

const server = "https://desktop.tail123.ts.net:443/pair?token=private";

describe("mobile preview links", () => {
  it("uses only the paired host and keeps the original page, query and hash", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(resolvePreviewLink(`http://${host}:5173/design-lab/tabs?a=b%20c#one`, server)).toBe(
        "https://desktop.tail123.ts.net:15173/design-lab/tabs?a=b%20c#one",
      );
    }
    expect(resolvePreviewLink("https://localhost:5175//example.com", server)).toBe(
      "https://desktop.tail123.ts.net:15175//example.com",
    );
  });

  it("leaves all other destinations and connections alone", () => {
    for (const href of [
      "http://localhost:8000/",
      "http://localhost.example.org:5173/",
      "http://localhost:5173@example.com/",
      "http://user@localhost:5173/",
      "file:///localhost:5173/",
      "https://example.com:5173/",
    ]) {
      expect(resolvePreviewLink(href, server)).toBeNull();
    }
    for (const base of [
      null,
      "bad",
      "https://relay.example.com",
      "https://pc.tail.ts.net.evil.com",
    ]) {
      expect(resolvePreviewLink("http://localhost:5173", base)).toBeNull();
    }
  });
});
