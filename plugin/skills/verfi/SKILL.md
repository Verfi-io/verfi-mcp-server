---
name: verfi
description: TCPA consent verification for lead generation. Use when adding consent capture to web forms, verifying lead consent before contact, claiming/managing consent sessions, pulling proof for disputed leads, or integrating with the Verfi API. Covers SDK installation, API authentication, session lifecycle (create → claim → verify → proof), and compliance workflows.
---

# Verfi — Consent Verification for Lead Gen

Verfi captures verifiable proof of consumer consent. Publishers add a script tag to capture sessions; buyers verify consent via API before contacting leads.

## When to Use This Skill

- Adding consent capture to a web form
- Checking if a lead has valid TCPA consent
- Claiming sessions for long-term retention
- Pulling machine-readable proof for disputes
- Integrating Verfi into an existing lead gen pipeline

## Lead-router integration

For claim gates, PII binding, status mapping and retries, read [references/api-reference.md](references/api-reference.md) before writing the integration. It is the web-session buyer contract. Entry point: https://verfi.io/docs/agent-plugin. Direct REST does not require plugin installation. Native lead-form evidence is a different contract.

Use buyer-selected thresholds and match policy. Include required PII matching in the claim request; accept only exact successful claim response fields. A proof summary or a claim alone is not a legal-compliance guarantee. Inspect MCP tools/list: older installed releases lack the gates and claim-status tool. Use direct REST when needed.

## Quick Start

### 1. Capture Consent (Publisher)

Add the SDK to any page with a form:

```html
<script async src="https://sdk.verfi.io/v2/index.js?field=verfiProof&apiKey=YOUR_PUBLIC_KEY&verticals=auto_insurance"></script>
```

The SDK auto-detects forms, records interactions (mouse, clicks, keystrokes, scroll), and generates a Verfi ID (`VF-xxxxxxxx`) on form submission.

### 2. Verify Consent (Buyer)

```bash
curl -H "Authorization: Bearer sk_YOUR_SECRET_KEY" \
  https://api.verfi.io/tenant/v1/sessions/VF-a1b2c3d4/proof
```

Returns consent status, interaction metrics, form data, device info, and tamper verification. All PII is SHA-256 hashed.

### 3. Claim Session

```bash
curl -X POST -H "Authorization: Bearer sk_YOUR_SECRET_KEY" \
  -H "Idempotency-Key: REPLACE_WITH_PERSISTED_UUID" \
  -H "Content-Type: application/json" -d '{"requireRecording":true,"requireVerticals":["auto_insurance"]}' \
  https://api.verfi.io/tenant/v1/sessions/VF-a1b2c3d4/claim
```

Starts claimed retention (3-year default, up to 5 years within account and Vault storage limits; Vault storage is billed separately). Unclaimed web sessions follow Verfi's current unclaimed retention policy—check the session's returned `expirationDate`.

## Authentication

Two key types:

| Key | Format | Use |
|-----|--------|-----|
| Public | `pk_...` | SDK script tag (client-side) |
| Secret | `sk_...` | API calls (server-side, Bearer token) |

Secret keys have scopes: `sessions:claim`, `sessions:unclaim`, `sessions:search`, `sessions:proof`, `sessions:expiration`, `sessions:quality`.

Generate keys in the [Verfi dashboard](https://app.verfi.io) under Integration > API Keys.

## API Endpoints

Base URL: `https://api.verfi.io/tenant/v1`

All endpoints require `Authorization: Bearer sk_...` header.

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/sessions` | — | List claimed sessions (paginated) |
| GET | `/sessions/analytics` | `sessions:search` | PII-free aggregate session & claim analytics (quality, intent, domains, channels, disclosure health, gate rejections) |
| GET | `/sessions/{verfiID}` | `sessions:search` | Look up session, verify PII hashes |
| GET | `/sessions/{verfiID}/claim-status` | `sessions:search` | Read availability and recording validity; not a reservation |
| GET | `/sessions/{verfiID}/proof` | `sessions:proof` | Machine-readable proof data |
| POST | `/sessions/{verfiID}/claim` | `sessions:claim` | Claim session (3-year default retention; Vault storage billed separately) |
| POST | `/sessions/{verfiID}/unclaim` | `sessions:unclaim` | Release active claim (ends claimed retention and stops future Vault billing) |
| PUT | `/sessions/{verfiID}/expiration` | `sessions:expiration` | Update expiration date |

Full API reference: see [references/api-reference.md](references/api-reference.md)

## Common Workflows

### Publisher: Add Consent Capture to a Form

1. Get a public API key from the Verfi dashboard (SDK Setup also provides interactive toggles for `autoStart=false` and `maskInputs=true`)
2. Disclose session recording before capture starts; for notice-gated or CMP flows (e.g. California CIPA), pass `autoStart=false` and start capture via `window.Verfi.start()` after consent (see [references/sdk-reference.md](references/sdk-reference.md) and https://verfi.io/docs/integration-guide#recording-disclosure)
3. Add the SDK script tag to the page (before `</body>`), optionally redacting sensitive fields with `data-verfi-mask` or all typed inputs with `maskInputs=true`
4. Each form submission creates a session with a unique Verfi ID (if stopping recording manually after submit, always `await window.Verfi.save()` before `window.Verfi.stopRecording()`)
5. Pass the Verfi ID alongside the lead data to buyers

### Buyer: Verify and Claim a Lead

1. Receive lead with Verfi ID from publisher
2. Call `GET /sessions/{verfiID}/proof` to check consent
3. Inspect `data.consent` evidence against the buyer's policy; do not interpret heuristic flags as a legal determination
4. If the buyer requires PII binding, include `requirePII` and corresponding `emailHash`/`phoneHash` in the claim; verify the selected live API supports these fields first
5. Call `POST /sessions/{verfiID}/claim` with buyer gates and a persisted idempotency key; see the integration contract
6. Require all selected PII checks and exact claim success before passing the lead; apply the buyer's separate contact/consent policy

### Dispute: Pull Proof for a Challenged Lead

1. Look up the Verfi ID associated with the disputed lead
2. Call `GET /sessions/{verfiID}/proof` for machine-readable proof
3. Proof includes: consent language, interaction timeline, form data, device info, tamper detection
4. Share the `proof_url` for a human-readable proof page
5. Integrity hash verifies the proof hasn't been tampered with

### Audit: Bulk Verify Consent Across a Lead List

1. Call `GET /sessions` to list all claimed sessions
2. For each session, call `GET /sessions/{verfiID}/proof`
3. Flag sessions where `consent.given === false` or `verification.tamper_detected === true`
4. Flag failures for the buyer's policy; do not automatically unclaim retained evidence

## MCP Server

### Hosted Remote MCP (ChatGPT, Claude, Codex, and OAuth 2.1 Clients)

Connect directly to Verfi's hosted Streamable HTTP MCP server via OAuth 2.1 — choose `https://mcp.verfi.io/mcp/readonly` (5 strictly read-only, zero-PII, zero-wallet-spend tools under `sessions:search` only) or `https://mcp.verfi.io/mcp` (all 10 operational tools, including proof minting and billable claims). Plain-English setup guide: https://verfi.io/ai-assistant.

- **ChatGPT / Claude (Connectors UI):** Add remote MCP URL `https://mcp.verfi.io/mcp/readonly` for read-only analytics or `https://mcp.verfi.io/mcp` for full operational tools in Plugins / Connectors settings.
- **Claude Code, Cursor, Windsurf (JSON — defaults below to read-only `/mcp/readonly`; replace with `/mcp` for claim/proof write tools):**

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

- **VS Code (`.vscode/mcp.json` — replace with `/mcp` for full operational tools):**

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

- **Codex CLI (`~/.codex/config.toml` — replace with `/mcp` for full operational tools):**

```toml
[mcp_servers.verfi]
url = "https://mcp.verfi.io/mcp/readonly"
```

Then run `codex mcp login verfi` to complete OAuth 2.1 authorization.

- **Claude Desktop (`claude_desktop_config.json`) or stdio-only clients (replace with `/mcp` for full operational tools):**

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

For headless or server-to-server automation without OAuth, call the Verfi Tenant REST API directly with `Authorization: Bearer sk_...` or use `@verfi/sdk`.

## OpenAPI Spec

Auto-discoverable at: `https://api.verfi.io/.well-known/openapi.json`

Compatible with OpenAI GPT Actions, LangChain, CrewAI, and any framework that generates tools from OpenAPI specs.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| SDK not recording sessions | Check public key is correct, script loads without errors |
| 401 Unauthorized | Verify secret key, check `Authorization: Bearer sk_...` format |
| 403 Insufficient permissions | API key missing required scope — update in dashboard |
| Session not claimable (409) | Session already claimed or status isn't "recorded" |
| Proof shows `consent.given: false` | Form may not have consent language/checkbox detected by SDK |
