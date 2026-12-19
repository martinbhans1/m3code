// Each entry needs a matching private HTTPS listener on the paired computer.
const previewPorts = new Map([
  ["5173", "15173"],
  ["5175", "15175"],
]);

export function resolvePreviewLink(href: string, httpBaseUrl: string | null): string | null {
  if (
    !httpBaseUrl ||
    !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+(?:[/?#]|$)/i.test(href)
  ) {
    return null;
  }
  try {
    const target = new URL(href);
    const port = previewPorts.get(target.port);
    const server = new URL(httpBaseUrl);
    if (
      !port ||
      server.protocol !== "https:" ||
      !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(server.hostname)
    ) {
      return null;
    }
    // Change only the origin. A path beginning with // must stay on this machine.
    target.protocol = "https:";
    target.hostname = server.hostname;
    target.port = port;
    return target.href;
  } catch {
    // Malformed links keep the platform's usual handling.
    return null;
  }
}
