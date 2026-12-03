import { describe, expect, it } from "vite-plus/test";

import { localImagePathFromHref, promoteLocalImageLinks } from "./localImage.ts";

describe("localImagePathFromHref", () => {
  it("reads the Windows path shapes agents write", () => {
    expect(localImagePathFromHref("/C:/Users/Martin/shot.png")).toBe("C:/Users/Martin/shot.png");
    expect(localImagePathFromHref("C:/Users/Martin/shot.png")).toBe("C:/Users/Martin/shot.png");
    expect(localImagePathFromHref("C:\\Users\\Martin\\shot.png")).toBe(
      "C:\\Users\\Martin\\shot.png",
    );
    expect(localImagePathFromHref("</C:/Users/Martin/shot.png>")).toBe("C:/Users/Martin/shot.png");
    expect(localImagePathFromHref("file:///C:/Users/Martin/my%20shot.png")).toBe(
      "C:/Users/Martin/my shot.png",
    );
  });

  it("reads POSIX absolute paths", () => {
    expect(localImagePathFromHref("/Users/martin/shot.png")).toBe("/Users/martin/shot.png");
    expect(localImagePathFromHref("file:///tmp/shot.png")).toBe("/tmp/shot.png");
  });

  it("leaves loadable and relative hrefs alone", () => {
    expect(localImagePathFromHref("https://example.com/shot.png")).toBeNull();
    expect(localImagePathFromHref("data:image/png;base64,AAAA")).toBeNull();
    expect(localImagePathFromHref("//cdn.example.com/shot.png")).toBeNull();
    expect(localImagePathFromHref("/\\evil\\share\\x.png")).toBeNull();
    expect(localImagePathFromHref("file:///\\evil\\share\\x.png")).toBeNull();
    expect(localImagePathFromHref("screenshot-after-reload")).toBeNull();
  });
});

describe("promoteLocalImageLinks", () => {
  it("turns a link to a local picture into an embedded image", () => {
    expect(promoteLocalImageLinks("Here: [Settings](C:/Users/me/shots/settings.png)")).toBe(
      "Here: ![Settings](C:/Users/me/shots/settings.png)",
    );
    expect(promoteLocalImageLinks("[shot](/tmp/a.JPG) and [b](</C:/my%20dir/b.webp>)")).toBe(
      "![shot](/tmp/a.JPG) and ![b](</C:/my%20dir/b.webp>)",
    );
  });

  it("leaves images, other files, web links and code alone", () => {
    const untouched = [
      "![already](C:/a.png)",
      "[code](C:/repo/src/app.ts)",
      "[vector](C:/a.svg)",
      "[web](https://example.com/a.png)",
      "`[shot](C:/a.png)`",
      "```\n[shot](C:/a.png)\n```",
      "\\[shot](C:/a.png)",
    ];
    for (const text of untouched) {
      expect(promoteLocalImageLinks(text)).toBe(text);
    }
  });

  it("resumes after a fenced block closes", () => {
    expect(promoteLocalImageLinks("~~~\nx\n~~~\n[s](C:/a.png)")).toBe(
      "~~~\nx\n~~~\n![s](C:/a.png)",
    );
  });
});
