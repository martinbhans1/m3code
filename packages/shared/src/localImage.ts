/**
 * The server-disk path an agent's markdown image points at, or null when the
 * href is already something the phone can load (http, data:) or is relative.
 * Agents write Windows paths as `/C:/...`, `C:/...` or `file:///C:/...`.
 */
export function localImagePathFromHref(href: string): string | null {
  let value = href.trim();
  if (value.startsWith("<") && value.endsWith(">")) {
    value = value.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(value)) {
    value = value.replace(/^file:\/\/(localhost)?/i, "");
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) {
    return null;
  }
  try {
    value = decodeURI(value);
  } catch {
    // Keep the raw text; the server rejects anything that is not a real file.
  }
  if (/^\/[a-z]:[\\/]/i.test(value)) {
    return value.slice(1);
  }
  if (/^[a-z]:[\\/]/i.test(value)) {
    return value;
  }
  // `//host` and `/\host` are network paths; never send those to the server.
  if (value.startsWith("/") && !/^\/[\\/]/.test(value)) {
    return value;
  }
  return null;
}

// Raster formats only, matching what the server will serve as a local image.
const LOCAL_IMAGE_EXTENSION_PATTERN = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i;

/**
 * The disk path of a picture a markdown *link* points at, or null. Agents
 * often link a screenshot (`[shot](C:/.../shot.png)`) instead of embedding it
 * with `![...]`, which leaves the user a path they cannot open from a phone.
 */
export function localImageLinkPath(href: string): string | null {
  const path = localImagePathFromHref(href);
  return path && LOCAL_IMAGE_EXTENSION_PATTERN.test(path) ? path : null;
}

const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const IMAGE_LINK_PATTERN = /(^|[^!\\\]])\[([^\]\n]*)\]\((<[^>\n]+>|[^()\s]+)\)/g;

function promoteInLine(line: string): string {
  // Leave inline code alone: split on backtick spans and only touch the prose.
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(IMAGE_LINK_PATTERN, (match, lead: string, label: string, href: string) =>
            localImageLinkPath(href) ? `${lead}![${label}](${href})` : match,
          ),
    )
    .join("");
}

/**
 * Turn markdown links to local picture files into embedded images, so a
 * screenshot shows in the chat whichever way the agent wrote it. Fenced and
 * inline code are left untouched.
 */
export function promoteLocalImageLinks(markdown: string): string {
  if (!markdown.includes("](")) return markdown;
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const opener = FENCE_PATTERN.exec(line)?.[1];
      if (fence) {
        if (opener && opener[0] === fence[0] && opener.length >= fence.length) fence = null;
        return line;
      }
      if (opener) {
        fence = opener;
        return line;
      }
      return promoteInLine(line);
    })
    .join("\n");
}
