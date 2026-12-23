# @verfi/mcp-server

MCP server for [Verfi](https://verfi.io) — TCPA consent verification tools for AI agents.

## Tools

| Tool | Description |
|------|-------------|
| `verfi_verify_consent` | Check if a lead has valid consent. The primary tool for compliance verification. |
| `verfi_get_proof` | Get full machine-readable consent proof for a session. |
| `verfi_search_session` | Look up a session by Verfi ID with optional PII hash verification. |
| `verfi_get_claim_status` | Read claim mode, availability and recording validity (not a reservation). |
| `verfi_claim_session` | Claim with buyer gates and a persisted idempotency key. |
| `verfi_unclaim_session` | Release a claimed session. |
| `verfi_list_sessions` | List your claimed sessions (paginated). |
| `verfi_update_expiration` | Update a claimed session's expiration date. |
| `verfi_get_sdk_snippet` | Generate a read-only SDK v2 HTML snippet and setup instructions. |

## Setup

### Hosted Remote MCP (ChatGPT, Codex, and OAuth 2.1 Clients)

Connect directly to Verfi's hosted Streamable HTTP MCP server with OAuth 2.1 (CIMD + DCR + PKCE):

```json
{
  "mcpServers": {
    "verfi": {
      "type": "http",
      "url": "https://mcp.verfi.io/mcp"
    }
  }
}
```

### Claude Desktop (Local Stdio)

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "verfi": {
      "command": "npx",
      "args": ["-y", "@verfi/mcp-server"],
      "env": {
        "VERFI_API_KEY": "sk_your_secret_key_here"
      }
    }
  }
}
```

### Cursor / Windsurf

Add to your MCP config:

```json
{
  "verfi": {
    "command": "npx",
    "args": ["-y", "@verfi/mcp-server"],
    "env": {
      "VERFI_API_KEY": "sk_your_secret_key_here"
    }
  }
}
```

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `VERFI_API_KEY` | Yes | Your Verfi secret API key (`sk_...`) |
| `VERFI_API_URL` | No | API base URL (defaults to `https://api.verfi.io/tenant/v1`) |

## Agent Plugin & OpenAI Plugin Directory

This repo ships:
- A portable [Agent Plugins](https://agent-plugins.org/) v1.0.0 package in [`plugin/`](./plugin) bundling the Verfi consent-verification skill and local stdio MCP server. See [`plugin/README.md`](./plugin/README.md).
- An OpenAI ChatGPT / Codex Plugin Directory package in [`openai-plugin/`](./openai-plugin) targeting `https://mcp.verfi.io/mcp` (OAuth 2.1). Build the submission archive with `npm run build:openai-plugin` (outputs `build/verfi-openai-plugin.zip`).

## Quick Start

```
Developer: "Check if lead VF-a1b2c3d4 has valid TCPA consent"

Agent calls: verfi_verify_consent({ verfiID: "VF-a1b2c3d4" })

→ { consent_valid: true, tcpa_compliant: true, proof_url: "..." }
```

## API Key Scopes

Your API key's scopes determine which tools are available:

- `sessions:search` → `verfi_search_session`, `verfi_get_claim_status`
- `sessions:proof` → `verfi_get_proof`, `verfi_verify_consent`
- `sessions:claim` → `verfi_claim_session`
- `sessions:unclaim` → `verfi_unclaim_session`
- `sessions:expiration` → `verfi_update_expiration`

Generate API keys in the [Verfi dashboard](https://app.verfi.io) under Integration > API Keys.

## License

MIT

## REST API & TypeScript SDK Quick Reference

Direct REST does not require MCP installation. You can also install the zero-dependency TypeScript SDK (`npm install @verfi/sdk`) for browser `window.Verfi` types and a typed server client.

- **Production base URL:** `https://api.verfi.io/tenant/v1`
- **Staging base URL:** `https://api.staging.verfi.io/api/tenant/v1`
- **Auth header:** `Authorization: Bearer sk_...` (server-side only; use `pk_...` for the browser SDK)
- **OpenAPI spec:** `https://api.verfi.io/.well-known/openapi.json`

| Method & Path | Scope | Purpose |
|---|---|---|
| `POST /sessions/{verfiID}/claim` | `sessions:claim` | Single-call claim & verification with opt-in gates (`requirePII`, `requireClaimMode`, `requireRecording`, `requireVerticals`, `requireVerifiedScore`, `minQualityScore`, `requireDisclosedEntity`, `rejectPartnerLinks`) and `Idempotency-Key` header |
| `GET /sessions/{verfiID}/proof` | `sessions:proof` | Machine-readable proof JSON (`data`) plus a 24-hour tokenized shareable `data.proof_url` for web sessions |
| `GET /sessions/{verfiID}` | `sessions:search` | Optional diagnostic lookup with `?email=<SHA256_HEX>&phone=<SHA256_HEX>` (exact SDK-captured UTF-8 string, no normalization) |
| `GET /sessions/{verfiID}/claim-status` | `sessions:search` | Read-only claim mode, availability, and recording validity check |
| `GET /sessions` | `sessions:claim` | Paginated list of claimed (`status=claimed`) or released (`status=unclaimed`) sessions |
| `PUT /sessions/{verfiID}/expiration` | `sessions:expiration` | Update claimed session retention (3-year default, up to 5 years) |
| `POST /sessions/{verfiID}/unclaim` | `sessions:unclaim` | Release this tenant's active claim |

## Building a lead-router integration

Start at https://verfi.io/docs/integration-guide (SDK + API) or https://verfi.io/docs/agent-plugin, or read the [web-session integration contract](https://verfi.io/docs/agent-integration.md).

`@verfi/mcp-server` `0.4.x` exposes `verfi_get_claim_status` (`sessions:search`), OpenAI/MCP tool safety annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), native Instant Form preservation in `verfi_verify_consent`, and `verfi_claim_session` options `requireRecording`, `requireVerticals`, `requireVerifiedScore`, `minQualityScore`, `requirePII`, `emailHash`, `phoneHash`, `requireClaimMode`, `requireDisclosedEntity`, `rejectPartnerLinks`, and `idempotencyKey`. Required PII can be enforced atomically inside `POST /sessions/{verfiID}/claim` using `requirePII` with corresponding exact-capture hashes; `verfi_search_session` remains optional diagnostics. Verify the selected environment's live OpenAPI spec supports `requirePII` and `requireClaimMode` before enabling them, as older API deployments ignore unknown fields. Proof summaries do not perform a combined acceptance decision; when `verfi_verify_consent` checks hashes it also needs `sessions:search`.
