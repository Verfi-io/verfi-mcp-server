# Verfi MCP & Agent Plugin

Public distribution repository for [Verfi](https://verfi.io)'s hosted MCP server (**`https://mcp.verfi.io/mcp`**), [Agent Plugins](https://agent-plugins.org/) skill bundle, OpenAI ChatGPT / Codex Plugin Directory manifest, and official [MCP Registry](https://registry.modelcontextprotocol.io/) listing (`io.verfi/mcp-server`).

Verfi's managed Streamable HTTP MCP server runs at **`https://mcp.verfi.io/mcp`** (full operational access, 10 tools) and **`https://mcp.verfi.io/mcp/readonly`** (strictly read-only, zero-PII, zero-wallet-spend analytics, 5 tools) with OAuth 2.1 (PKCE + DCR + CIMD) — no local `npx` binary or static API key on developer laptops required. See the plain-English ChatGPT & Claude guide at [verfi.io/ai-assistant](https://verfi.io/ai-assistant).

## Tools (`https://mcp.verfi.io/mcp` & `/mcp/readonly`)

| Tool | Read-Only (`/mcp/readonly`) | Description |
|------|-----------------------------|-------------|
| `verfi_get_analytics_summary` | Yes | PII-free session & claim analytics rollup (lead quality, verified intent, per-domain hostnames, channels, devices, disclosure health, daily trends, and buyer 409 gate rejections). |
| `verfi_search_session` | Yes (hostname-only metadata) | Look up a session by Verfi ID with optional SHA-256 PII hash verification. |
| `verfi_get_claim_status` | Yes | Read claim mode, availability, and recording validity (not a reservation). |
| `verfi_list_sessions` | Yes (hostname-only metadata) | List your organization's claimed or unclaimed sessions (paginated). |
| `verfi_get_sdk_snippet` | Yes | Generate a read-only SDK v2 HTML snippet and setup instructions (including CIPA controls). |
| `verfi_verify_consent` | No | Check if a lead has valid TCPA consent, DOM disclosure verification, and PII hash binding. |
| `verfi_get_proof` | No | Get full machine-readable consent proof and shareable proof link for a session. |
| `verfi_claim_session` | No | Claim a session with 1:1 buyer gates and a persisted idempotency key. |
| `verfi_unclaim_session` | No | Release a claimed session. |
| `verfi_update_expiration` | No | Update a claimed session's retention expiration date within account and Vault limits. |

## Setup

### Hosted Remote MCP (`https://mcp.verfi.io/mcp/readonly` or `/mcp`, OAuth 2.1)

Choose the endpoint URL matching your intended access level:
- **Read-Only Analytics (`https://mcp.verfi.io/mcp/readonly`):** Strictly read-only, zero-PII, zero-wallet-spend (`sessions:search` only, 5 tools). Recommended for analytics, ops, and leadership.
- **Full Operational Access (`https://mcp.verfi.io/mcp`):** All 10 tools, including proof minting and billable claim/unclaim operations.

- **ChatGPT & Claude (Connectors UI):** Add remote MCP URL `https://mcp.verfi.io/mcp/readonly` for strictly read-only analytics — or `https://mcp.verfi.io/mcp` for all 10 operational tools. See [verfi.io/ai-assistant](https://verfi.io/ai-assistant) for 3-step setup instructions and example prompts.
- **Claude Code, Cursor, Windsurf (JSON — swap to `/mcp` if you need claim/proof write tools):**

```json
{
  "mcpServers": {
    "verfi": {
      "type": "http",
      "url": "https://mcp.verfi.io/mcp/readonly"
    }
  }
}
```

- **VS Code (`.vscode/mcp.json` — swap to `/mcp` for full operational access):**

```json
{
  "servers": {
    "verfi": {
      "type": "http",
      "url": "https://mcp.verfi.io/mcp/readonly"
    }
  }
}
```

- **Standalone Codex CLI (`~/.codex/config.toml` — swap to `/mcp` for full operational access):**

```toml
[mcp_servers.verfi]
url = "https://mcp.verfi.io/mcp/readonly"
```

Then run `codex mcp login verfi` to complete OAuth 2.1 authorization (or register and sign in in one step with `codex mcp add verfi --url https://mcp.verfi.io/mcp/readonly`, or `--url https://mcp.verfi.io/mcp` for full access).

- **Claude Desktop (`claude_desktop_config.json`) & stdio-only MCP clients (swap to `/mcp` for full operational access):**

```json
{
  "mcpServers": {
    "verfi": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.verfi.io/mcp/readonly"]
    }
  }
}
```

> **Legacy `@verfi/mcp-server` npm package:** Versions `<=0.4.2` of the local stdio npm package are deprecated in favor of the managed remote MCP server at `https://mcp.verfi.io/mcp`. For headless or server-to-server automation using an `sk_...` API key, call the Verfi Tenant REST API directly or use [`@verfi/sdk`](https://www.npmjs.com/package/@verfi/sdk).

## OAuth 2.1 Scopes

When you authorize a client via OAuth 2.1 (`https://clerk.verfi.io`), scopes govern tool access:

- `sessions:search` → `verfi_get_analytics_summary`, `verfi_search_session`, `verfi_get_claim_status`, `verfi_list_sessions` (sole scope advertised and enforced by `/mcp/readonly`)
- `sessions:proof` → `verfi_get_proof`, `verfi_verify_consent`
- `sessions:claim` → `verfi_claim_session`
- `sessions:unclaim` → `verfi_unclaim_session`
- `sessions:expiration` → `verfi_update_expiration`

## What's In This Repository

- [`server.json`](./server.json) — Official MCP Registry definition (`io.verfi/mcp-server`) pointing to `https://mcp.verfi.io/mcp`.
- [`plugin/`](./plugin) — Portable [Agent Plugins](https://agent-plugins.org/) v1.0.0 package bundling the canonical Verfi consent-verification skill (`plugin/skills/verfi/SKILL.md`) and remote MCP config (`plugin/mcp.json`). See [`plugin/README.md`](./plugin/README.md).
- [`openai-plugin/`](./openai-plugin) — OpenAI ChatGPT / Codex Plugin Directory package targeting `https://mcp.verfi.io/mcp` (OAuth 2.1 DCR + PKCE). Build the submission archive with `npm run build:openai-plugin` (outputs `build/verfi-openai-plugin.zip`).

## REST API & TypeScript SDK Quick Reference

Direct REST does not require MCP installation. You can also install the zero-dependency TypeScript SDK (`npm install @verfi/sdk`) for browser `window.Verfi` types and a typed server client.

- **Production base URL:** `https://api.verfi.io/tenant/v1`
- **Staging base URL:** `https://api.staging.verfi.io/api/tenant/v1`
- **Auth header:** `Authorization: Bearer sk_...` (server-side only; use `pk_...` for the browser SDK)
- **OpenAPI spec:** `https://api.verfi.io/.well-known/openapi.json`
- **Docs:** `https://verfi.io/docs/agent-plugin`

## License

MIT
