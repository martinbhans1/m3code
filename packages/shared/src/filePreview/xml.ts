/**
 * A small, forgiving XML parser for the document formats the file previews
 * read (Office Open XML, OpenDocument, EPUB). It has no DOM dependency so the
 * same code runs in a browser worker and in React Native.
 *
 * Names keep their namespace prefix (`w:p`, `text:span`); formats in practice
 * use fixed prefixes, and the helpers below match on the local name when asked.
 */

export interface XmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: ReadonlyArray<XmlNode>;
}

export type XmlNode = XmlElement | string;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  shy: "\u00ad",
  euro: "€",
  middot: "·",
  laquo: "«",
  raquo: "»",
};

export function decodeXmlEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (match, entity: string) => {
    if (entity[0] === "#") {
      const codePoint =
        entity[1] === "x" || entity[1] === "X"
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

const ATTRIBUTE_PATTERN = /([^\s=/>]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  ATTRIBUTE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ATTRIBUTE_PATTERN.exec(source)) !== null) {
    const name = match[1];
    if (!name) continue;
    attributes[name] = decodeXmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

interface MutableElement {
  name: string;
  attributes: Record<string, string>;
  children: XmlNode[];
}

/** HTML elements that never have content, so XHTML-ish input without `/>` still nests. */
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * Parse XML (or reasonably well-formed XHTML) into an element tree. Malformed
 * input degrades instead of throwing: unmatched closing tags are ignored and
 * unclosed elements are closed at the end. Throws only when there is no
 * element at all.
 */
export function parseXml(source: string, options?: { readonly html?: boolean }): XmlElement {
  const html = options?.html ?? false;
  const root: MutableElement = { name: "#document", attributes: {}, children: [] };
  const stack: MutableElement[] = [root];
  let index = 0;
  const length = source.length;

  const appendText = (text: string) => {
    if (text.length === 0) return;
    const parent = stack[stack.length - 1]!;
    const last = parent.children[parent.children.length - 1];
    if (typeof last === "string") {
      parent.children[parent.children.length - 1] = last + text;
    } else {
      parent.children.push(text);
    }
  };

  while (index < length) {
    const open = source.indexOf("<", index);
    if (open === -1) {
      appendText(decodeXmlEntities(source.slice(index)));
      break;
    }
    if (open > index) appendText(decodeXmlEntities(source.slice(index, open)));

    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      index = end === -1 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      appendText(source.slice(open + 9, end === -1 ? length : end));
      index = end === -1 ? length : end + 3;
      continue;
    }
    if (source[open + 1] === "?" || source[open + 1] === "!") {
      const end = source.indexOf(">", open + 2);
      index = end === -1 ? length : end + 1;
      continue;
    }

    // Find the end of the tag, skipping `>` inside quoted attribute values.
    let cursor = open + 1;
    let quote: string | null = null;
    while (cursor < length) {
      const character = source[cursor];
      if (quote) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === ">") {
        break;
      }
      cursor += 1;
    }
    const tagBody = source.slice(open + 1, cursor);
    index = cursor + 1;

    if (tagBody.startsWith("/")) {
      const name = tagBody.slice(1).trim();
      const matchName = html ? name.toLowerCase() : name;
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.name === matchName) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagBody.endsWith("/");
    const body = selfClosing ? tagBody.slice(0, -1) : tagBody;
    const nameMatch = /^[^\s/>]+/.exec(body);
    if (!nameMatch) {
      appendText("<");
      index = open + 1;
      continue;
    }
    const name = html ? nameMatch[0].toLowerCase() : nameMatch[0];
    const element: MutableElement = {
      name,
      attributes: parseAttributes(body.slice(nameMatch[0].length)),
      children: [],
    };
    stack[stack.length - 1]!.children.push(element);
    if (!selfClosing && !(html && VOID_ELEMENTS.has(name))) {
      if (html && (name === "script" || name === "style")) {
        const close = source.toLowerCase().indexOf(`</${name}`, index);
        const end = close === -1 ? length : close;
        element.children.push(source.slice(index, end));
        const closeEnd = close === -1 ? length : source.indexOf(">", close);
        index = closeEnd === -1 ? length : closeEnd + 1;
        continue;
      }
      stack.push(element);
    }
  }

  const documentElement = root.children.find(
    (child): child is MutableElement => typeof child !== "string",
  );
  if (!documentElement) {
    throw new Error("The document has no XML content.");
  }
  return documentElement;
}

export function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

export function isElement(node: XmlNode | undefined): node is XmlElement {
  return typeof node === "object" && node !== null;
}

/** Direct child elements, optionally filtered by full or local name. */
export function childElements(element: XmlElement, name?: string): XmlElement[] {
  const result: XmlElement[] = [];
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (name === undefined || child.name === name || localName(child.name) === name) {
      result.push(child);
    }
  }
  return result;
}

export function firstChild(element: XmlElement, name: string): XmlElement | undefined {
  for (const child of element.children) {
    if (isElement(child) && (child.name === name || localName(child.name) === name)) return child;
  }
  return undefined;
}

/** Depth-first search for the first descendant with the given name. */
export function findDescendant(element: XmlElement, name: string): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.name === name || localName(child.name) === name) return child;
    const nested = findDescendant(child, name);
    if (nested) return nested;
  }
  return undefined;
}

export function findDescendants(element: XmlElement, name: string, into: XmlElement[] = []) {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.name === name || localName(child.name) === name) into.push(child);
    else findDescendants(child, name, into);
  }
  return into;
}

/** Attribute by full name, falling back to a match on the local name. */
export function attribute(element: XmlElement, name: string): string | undefined {
  const direct = element.attributes[name];
  if (direct !== undefined) return direct;
  for (const key in element.attributes) {
    if (localName(key) === name) return element.attributes[key];
  }
  return undefined;
}

/**
 * A namespaced attribute such as `r:id`, ignoring an unprefixed attribute of
 * the same local name (PowerPoint's `<p:sldId id="256" r:id="rId2"/>`).
 */
export function prefixedAttribute(element: XmlElement, name: string): string | undefined {
  for (const key in element.attributes) {
    if (key.includes(":") && localName(key) === name) return element.attributes[key];
  }
  return undefined;
}

export function textContent(node: XmlNode): string {
  if (typeof node === "string") return node;
  let text = "";
  for (const child of node.children) text += textContent(child);
  return text;
}
