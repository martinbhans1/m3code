/**
 * SVG text prepared for react-native-svg's `SvgXml`, which draws plain SVG
 * attributes but understands neither CSS custom properties nor scripts. Files
 * come from agents and chat, so anything that could fetch or run is removed.
 */

const STRIPPED_ELEMENTS = /<(script|foreignObject|style)\b[\s\S]*?<\/\1\s*>/gi;
const STRIPPED_SELF_CLOSING = /<(script|foreignObject|style)\b[^>]*\/>/gi;
const EVENT_ATTRIBUTE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi;
const HREF_ATTRIBUTE = /\s+((?:xlink:)?href)\s*=\s*("([^"]*)"|'([^']*)')/gi;

/** Remove scripts, embedded HTML and links or images that would reach the network. */
export function sanitizeSvgForNative(xml: string): string {
  return xml
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(STRIPPED_ELEMENTS, "")
    .replace(STRIPPED_SELF_CLOSING, "")
    .replace(EVENT_ATTRIBUTE, "")
    .replace(
      HREF_ATTRIBUTE,
      (match, _name: string, _quoted: string, double?: string, single?: string) => {
        const value = (double ?? single ?? "").trim();
        // In-document references (gradients, <use>) and embedded pictures stay.
        return value.startsWith("#") || /^data:image\//i.test(value) ? match : "";
      },
    );
}

function rootSvgTag(xml: string): string | null {
  return xml.match(/<svg\b[^>]*>/i)?.[0] ?? null;
}

function attributeValue(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
  return match ? (match[2] ?? match[3] ?? null) : null;
}

function cssLength(value: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(px)?$/i);
  if (!match) return null;
  const parsed = Number(match[1]);
  return parsed > 0 ? parsed : null;
}

/** The drawing's natural size from its width/height or viewBox, to keep its aspect ratio. */
export function svgIntrinsicSize(xml: string): { width: number; height: number } | null {
  const tag = rootSvgTag(xml);
  if (!tag) return null;
  const width = cssLength(attributeValue(tag, "width"));
  const height = cssLength(attributeValue(tag, "height"));
  if (width && height) return { width, height };
  const viewBox = attributeValue(tag, "viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (viewBox && viewBox.length === 4 && viewBox[2]! > 0 && viewBox[3]! > 0) {
    const [, , boxWidth, boxHeight] = viewBox as [number, number, number, number];
    if (width) return { width, height: (width * boxHeight) / boxWidth };
    if (height) return { width: (height * boxWidth) / boxHeight, height };
    return { width: boxWidth, height: boxHeight };
  }
  return null;
}

/** Fit a drawing into the available width, never enlarging it past 2x. */
export function fitSize(
  natural: { width: number; height: number } | null,
  availableWidth: number,
): { width: number; height: number } {
  if (!natural || natural.width <= 0 || natural.height <= 0 || availableWidth <= 0) {
    return { width: Math.max(0, availableWidth), height: Math.max(0, availableWidth) };
  }
  const scale = Math.min(availableWidth / natural.width, 2);
  return { width: natural.width * scale, height: natural.height * scale };
}

/** Colours a pele diagram reads from `--pele-*` variables. */
export type PelePalette = Readonly<Record<string, string>>;

export const PELE_DARK_PALETTE: PelePalette = {
  "--pele-bg": "#171717",
  "--pele-fg": "#e5e5e5",
  "--pele-muted": "#a3a3a3",
  "--pele-line": "#d4d4d4",
  "--pele-surface": "#262626",
  "--pele-surface-alt": "#333333",
  "--pele-border": "#737373",
  "--pele-accent": "#7c9cf0",
};

const VAR_REFERENCE = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*?))?\s*\)/g;

/** Replace `var(--x, fallback)` with concrete values, innermost first. */
function resolveVariables(value: string, variables: ReadonlyMap<string, string>): string {
  let current = value;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = current.replace(
      VAR_REFERENCE,
      (_match, name: string, fallback?: string) => variables.get(name) ?? fallback?.trim() ?? "",
    );
    if (next === current) return next;
    current = next;
  }
  return current;
}

function parseDeclarations(style: string): Array<[string, string]> {
  const declarations: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  const push = (end: number) => {
    const part = style.slice(start, end);
    const colon = part.indexOf(":");
    if (colon > 0) declarations.push([part.slice(0, colon).trim(), part.slice(colon + 1).trim()]);
  };
  for (let index = 0; index < style.length; index += 1) {
    const char = style[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      push(index);
      start = index + 1;
    }
  }
  push(style.length);
  return declarations;
}

/**
 * pele colours its SVG through CSS custom properties declared on the root
 * element. Resolve them (with the palette for dark mode) and turn inline
 * styles into plain attributes so a native SVG view draws the same picture.
 */
export function flattenPeleSvg(svg: string, palette: PelePalette = {}): string {
  const tag = rootSvgTag(svg);
  if (!tag) return svg;
  const variables = new Map<string, string>(Object.entries(palette));
  const rootStyle = attributeValue(tag, "style") ?? "";
  let fontFamily: string | null = null;
  for (const [name, value] of parseDeclarations(rootStyle)) {
    if (name.startsWith("--") && !variables.has(name)) variables.set(name, value);
    if (name === "font-family") fontFamily = value;
  }
  // Variables may refer to each other (`--_fg: var(--pele-fg, #1f1f1f)`).
  for (const [name, value] of variables) variables.set(name, resolveVariables(value, variables));

  const resolvedFont = fontFamily ? resolveVariables(fontFamily, variables) : "sans-serif";
  const newRoot = tag
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/i, "")
    .replace(/\sclass\s*=\s*("[^"]*"|'[^']*')/i, "")
    .replace(/\s*(\/?)>$/, ` font-family="${resolvedFont.replace(/"/g, "'")}" font-size="16"$1>`);
  let body = svg.replace(tag, newRoot);

  // Inner `style="rx:var(--_r)"` and similar become attributes (`rx="4"`).
  body = body.replace(/\sstyle\s*=\s*"([^"]*)"/gi, (_match, style: string) => {
    const attributes = parseDeclarations(resolveVariables(style, variables))
      .filter(([name]) => /^[a-z-]+$/i.test(name))
      .map(([name, value]) => ` ${name}="${value.replace(/px$/i, "").replace(/"/g, "'")}"`);
    return attributes.join("");
  });
  return resolveVariables(body, variables);
}
