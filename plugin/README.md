# Verfi Agent Plugin

An [Agent Plugins](https://agent-plugins.org/) v1.0.0 package that bundles Verfi's
consent-verification skill and hosted remote MCP configuration into one portable
directory any compatible client (ChatGPT, Codex, Claude, Cursor, etc.) can discover
and load.

TCPA consent verification for lead generation: verify lead consent before
contact, pull machine-readable proof for disputes, and manage consent sessions
via Verfi.

## What's inside

```
plugin/
├── plugin.json          # manifest (Agent Plugins 1.0.0)
├── mcp.json             # hosted Streamable HTTP MCP config (https://mcp.verfi.io/mcp)
└── skills/
    └── verfi/
        ├── SKILL.md     # Verfi consent-verification skill (canonical source)
        └── references/  # api-reference, proof-schema, sdk-reference
```

- **Skill** — SDK install, API auth, session lifecycle (create → claim → verify → proof), compliance workflows. This is the canonical home for the Verfi skill.
- **Hosted MCP server** — 9 tools served over Streamable HTTP at `https://mcp.verfi.io/mcp` with OAuth 2.1 (PKCE + DCR + CIMD). No local `npx` binary or static API key is required.

## Install

Clone or copy this `plugin/` directory into your client's Agent Plugins location,
then authorize your Verfi account when prompted via OAuth 2.1.

Do not embed secrets in headers — authorization is client-managed via OAuth 2.1
per the Agent Plugins specification.

## Spec conformance

Both `plugin.json` and `mcp.json` validate against the canonical
[1.0.0 schemas](https://agent-plugins.org/schemas/). License: MIT.

## Building a lead-router integration

Start at https://verfi.io/docs/agent-plugin or read the [web-session integration contract](https://verfi.io/docs/agent-integration.md). Direct REST does not require MCP installation.
