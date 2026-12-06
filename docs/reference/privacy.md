# Usage analytics and privacy

M3 Code no longer collects or sends the inherited T3 product analytics. The
PostHog sender, project key, provider-account identifier lookup, installation
identifier creation, startup heartbeat, and provider analytics events have been
removed, rather than disabled with a setting. Legacy telemetry environment
variables cannot re-enable this deleted implementation.

This takes effect when running a build containing the removal. Already-running
older builds retain their previous behavior until replaced and restarted.

## What older builds were configured to send

The inherited server sent event batches directly to `https://us.i.posthog.com`
using the upstream project's bundled PostHog key. Its identity lookup read the
Codex account ID from `~/.codex/auth.json`, falling back to the Claude user ID in
`~/.claude.json`, then a locally persisted random ID. It sent an unsalted SHA-256
hash of the selected identifier, not the raw ID or authentication tokens.

All events included a timestamp, that stable identifier, operating system,
architecture, optional WSL distribution name, app version, and desktop/CLI
client type. Event-specific properties were:

| Event                              | Properties                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Server boot                        | Thread and project counts                                                                                    |
| Session recovery                   | Provider, recovery strategy, whether a resume cursor existed                                                 |
| Session start                      | Provider, runtime mode, whether a resume cursor, working directory, and model were present                   |
| Turn sent                          | Provider, model name (including custom names), interaction mode, attachment count, whether input was present |
| Turn interrupted / session stopped | Provider                                                                                                     |
| Approval response                  | Provider and approval decision                                                                               |
| Conversation rollback              | Provider and number of turns                                                                                 |
| Stop all sessions                  | Session count                                                                                                |

These analytics payloads did not include prompts, responses, source code, file
contents, file paths, raw account IDs, authentication tokens, or token-usage
counts. The network request also exposed a source IP to the receiving network
infrastructure; the code cannot establish how the recipient stored or retained
it. Inspecting this implementation establishes what it attempted to send, not
which historical requests were successfully received or retained.

## Other network traffic

Removing product analytics does not change traffic required by the configured
coding providers, MCP servers, or other explicitly configured integrations.
Provider requests can contain conversation text and code as part of normal agent
operation. They are separate from the deleted PostHog analytics.

Local metrics and connection status remain available. Optional OpenTelemetry
exporters and relay diagnostics require configured destinations; they are
separate from product analytics. Remote sharing also has its own authentication
and routing configuration. This change does not constitute an audit of every
dependency, integration, or remote endpoint.

## Browser previews

Preview websites cannot request clipboard access, location, notifications, or
other browser permissions. Both Electron permission request and permission check
handlers deny these capabilities. A per-site consent interface is not currently
available.

All signed filesystem assets, including workspace HTML and SVG, are served with
a response-level sandbox and an opaque origin. Scripts and forms can run inside
the preview, but the page cannot use the app's origin, storage, or authenticated
API session. Signed sibling assets allow anonymous CORS reads so module scripts
and fonts continue to load. Assets are no longer cached by the browser.

## SSH environments

M3 Code does not download the upstream `t3` package, run a generic `t3` command
from the remote host's PATH, or discover and reuse an unrelated T3 server.

To use SSH, install and build this m3code fork on the remote host with its runtime
dependencies. On the computer running the desktop app, set the user environment
variable `M3CODE_REMOTE_SERVER_ENTRY_PATH` to the absolute path of the remote
server entry point, for example `/srv/m3code/apps/server/dist/bin.mjs`, then
restart the desktop app. This path refers to the remote machine, not a local
file. The remote Node.js version must satisfy the app's supported version range.
Keep that remote checkout updated with the m3code version you intend to run.

If no absolute entry-point path is configured, SSH connection setup stops with
an explanation before making an SSH connection. The previous
`T3CODE_DEV_REMOTE_T3_SERVER_ENTRY_PATH` override remains supported in development
builds only. No m3code npm package is assumed to exist.

Managed remote state is isolated under `~/.m3`; launch metadata is under
`~/.m3/ssh-launch`. Existing upstream servers and their `~/.t3` state are left
alone. This is a new m3code state directory, so old upstream conversations are
not automatically imported.
