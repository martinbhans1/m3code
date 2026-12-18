// Usage: node apps/web/measure-startup.mjs <production output> [second output]
import { chromium } from "playwright";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
const browser = await chromium.launch({ headless: true });
try {
  const runs = new Map();
  for (let iteration = 0; iteration < 8; iteration++) {
    const paths = process.argv.slice(2);
    for (const path of iteration % 2 ? paths.toReversed() : paths) {
      const index = readFileSync(join(path, "index.html"), "utf8");
      const size = (name) => statSync(join(path, name)).size;
      const initial = [...index.matchAll(/"(\/assets\/[^"]+\.js)"/g)].map((match) => match[1]);
      const page = await browser.newPage();
      const scripts = new Set();
      page.on("pageerror", (error) => console.error(error.message));

      await page.routeWebSocket("**/*", (socket) => socket.close());
      await page.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== "http://localhost:49999") return route.abort();
        if (url.pathname === "/.well-known/t3/environment")
          return route.fulfill({
            json: {
              environmentId: "demo",
              label: "Bench",
              platform: { os: "windows", arch: "x64" },
              serverVersion: "0.0.27",
              capabilities: { repositoryIdentity: true },
            },
          });
        if (url.pathname === "/api/auth/session")
          return route.fulfill({
            json: {
              authenticated: true,
              auth: {
                policy: "loopback-browser",
                bootstrapMethods: ["one-time-token"],
                sessionMethods: ["browser-session-cookie"],
                sessionCookieName: "t3_session",
              },
              sessionMethod: "browser-session-cookie",
              expiresAt: "2036-04-05T00:00:00.000Z",
            },
          });
        if (request.isNavigationRequest())
          return route.fulfill({ contentType: "text/html", body: index });
        if (!/^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname)) return route.abort();
        if (url.pathname.endsWith(".js")) scripts.add(url.pathname);
        return route.fulfill({ path: join(path, url.pathname) });
      });
      const start = performance.now();
      await page.goto("http://localhost:49999/demo/thread-1");
      await page.getByText("No projects yet", { exact: true }).first().waitFor({ timeout: 5000 });
      const elapsed = performance.now() - start;
      await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
      const sum = (files) => [...files].reduce((n, file) => n + size(file), 0);
      const run = runs.get(path) ?? {
        path,
        entry: sum(initial),
        requested: sum(scripts),
        requests: scripts.size,
        times: [],
      };
      if (iteration > 0) run.times.push(Math.round(elapsed));
      runs.set(path, run);
      await page.close();
    }
  }
  for (const run of runs.values())
    console.log({ ...run, median: run.times.toSorted((a, b) => a - b)[3] });
} finally {
  await browser.close();
}
