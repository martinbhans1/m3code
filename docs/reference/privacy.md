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
