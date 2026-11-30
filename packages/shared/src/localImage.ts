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
