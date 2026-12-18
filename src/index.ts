#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API_BASE = process.env.VERFI_API_URL || "https://api.verfi.io/tenant/v1";
const API_KEY = process.env.VERFI_API_KEY || "";

async function apiCall(
  method: string,
  path: string,
  body?: Record<string, unknown>,
  idempotencyKey?: string
): Promise<{ status: number; data: unknown }> {
  const url = `${API_BASE}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function textResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

// --- Server ---

const PKG_VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")).version || "0.3.1";
  } catch {
    return "0.3.1";
  }
})();

const server = new McpServer({
  name: "verfi",
  version: PKG_VERSION,
});

// --- Tools ---

server.tool(
  "verfi_search_session",
  "Look up a consent session by Verfi ID. Optionally verify email/phone hashes match. Returns session status, metadata, and PII verification results.",
  {
    verfiID: z.string().describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
    email: z.string().optional().describe("SHA-256 hash of email to verify against session"),
    phone: z.string().optional().describe("SHA-256 hash of phone to verify against session"),
  },
  async ({ verfiID, email, phone }) => {
    const params = new URLSearchParams();
    if (email) params.set("email", email);
    if (phone) params.set("phone", phone);
    const qs = params.toString() ? `?${params}` : "";
    const { data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}${qs}`);
    return textResult(data);
  }
);

server.tool(
  "verfi_get_proof",
  "Get machine-readable consent proof for a session. Returns structured data including consent status, interaction metrics, form data, device info, and tamper verification. All PII is SHA-256 hashed.",
  {
    verfiID: z.string().describe("Verfi session ID (e.g. VF-a1b2c3d4)"),
  },
  async ({ verfiID }) => {
    const { data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/proof`);
    return textResult(data);
  }
);

server.tool(
  "verfi_verify_consent",
  "Verify consent validity for a lead. Given a Verfi ID and optional PII hashes, returns whether consent was given, TCPA compliance status, and interaction quality. This is the primary tool for checking if a lead has valid consent before contacting them.",
  {
    verfiID: z.string().describe("Verfi session ID (e.g. VF-a1b2c3d4)"),
    email_hash: z.string().optional().describe("SHA-256 hash of the consumer's email to verify binding"),
    phone_hash: z.string().optional().describe("SHA-256 hash of the consumer's phone to verify binding"),
  },
  async ({ verfiID, email_hash, phone_hash }) => {
    // Get proof data
    const { status, data: proofResult } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/proof`);

    if (status !== 200) {
      return textResult(proofResult);
    }

    const proof = (proofResult as any)?.data;
    if (!proof) {
      return textResult({ consent_valid: false, error: "No proof data available" });
    }

    // Verify PII binding if hashes provided
    let emailMatch: boolean | null = null;
    let phoneMatch: boolean | null = null;

    if (email_hash || phone_hash) {
      const params = new URLSearchParams();
      if (email_hash) params.set("email", email_hash);
      if (phone_hash) params.set("phone", phone_hash);
      const { data: searchResult } = await apiCall(
        "GET",
        `/sessions/${encodeURIComponent(verfiID)}?${params}`
      );
      const searchData = (searchResult as any)?.data;
      emailMatch = searchData?.verification?.emailMatch ?? null;
      phoneMatch = searchData?.verification?.phoneMatch ?? null;
    }

    // Build verification summary
    const result = {
      consent_valid: proof.consent?.given === true,
      tcpa_compliant: proof.consent?.tcpa_compliant === true,
      consent_language: proof.consent?.language || null,
      one_to_one_consent: proof.consent?.one_to_one === true,
      session_duration_ms: proof.session?.duration_ms,
      total_interactions: proof.interactions?.total_events,
      form_fields_filled: proof.form_data?.fields_filled?.length || 0,
      consent_checkbox_interacted: proof.form_data?.consent_checkbox_interacted === true,
      pii_binding: {
        email_match: emailMatch,
        phone_match: phoneMatch,
        fields_bound: proof.pii_binding?.fields_bound || [],
      },
      tamper_detected: proof.verification?.tamper_detected === true,
      proof_url: proof.proof_url,
      status: proof.status,
    };

    return textResult(result);
  }
);

server.tool(
  "verfi_get_claim_status",
  "Read web-session claimMode, claimable and recording validity before claiming. Requires sessions:search. Not a reservation or buyer-gate evaluation; multi mode does not check your existing claim.",
  { verfiID: z.string().describe("Verfi session ID or proof URL") },
  async ({ verfiID }) => {
    const { status, data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/claim-status`);
    return { ...textResult(data), isError: status >= 400 };
  }
);

server.tool(
  "verfi_claim_session",
  "Claim a web session using buyer gates. Requires sessions:claim. Use requirePII with exact-capture hashes to enforce matching in this call; requireClaimMode checks, never changes, publisher mode. Only success=true and data.status=claimed indicates claim success. Reuse the same idempotencyKey and body for identical retries; wallet receipts may replay a historical success without re-evaluating gates.",
  {
    verfiID: z.string().describe("Verfi session ID to claim"),
    expirationDate: z.string().optional().describe("Optional ISO expiration, default 3 years, maximum 5."),
    requirePII: z.array(z.enum(["email", "phone"])).min(1).max(2).refine(fields => new Set(fields).size === fields.length).optional().describe("Every selected field must match (AND). Requires corresponding hash."),
    emailHash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("SHA-256 of exact captured UTF-8 email; select email in requirePII."),
    phoneHash: z.string().regex(/^[a-f0-9]{64}$/).optional().describe("SHA-256 of exact captured UTF-8 phone; select phone in requirePII."),
    requireClaimMode: z.enum(["exclusive", "multi"]).optional().describe("Checks immutable publisher mode; does not change it."),
    requireRecording: z.boolean().optional().describe("Require valid recording; failure is 409 no_recording."),
    requireVerticals: z.array(z.string()).min(1).optional().describe("Any overlap with declared verticals passes. Select the vertical for this lead type."),
    requireVerifiedScore: z.number().min(0).max(1).optional().describe("Minimum cached metadata keyword score against declared starter verticals, not replay analysis."),
    minQualityScore: z.number().min(0).max(100).optional().describe("Minimum behavioral human-confidence score, higher is more human-like."),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).optional().describe("Required for wallet-enrolled tenants. Persist per operation; reuse identical session/body on retries. UUID recommended."),
  },
  async ({ verfiID, idempotencyKey, ...options }) => {
    for (const field of ["email", "phone"] as const) {
      const selected = options.requirePII?.includes(field);
      const supplied = options[`${field}Hash`] !== undefined;
      if (selected && !supplied) return { ...textResult({ error: "invalid_pii_hash" }), isError: true };
      if (supplied && !selected) return { ...textResult({ error: "invalid_pii_requirement" }), isError: true };
    }
    const body = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
    const { status, data } = await apiCall("POST", `/sessions/${encodeURIComponent(verfiID)}/claim`, body, idempotencyKey);
    return { ...textResult(data), isError: status >= 400 };
  }
);

server.tool(
  "verfi_unclaim_session",
  "Release a previously claimed session. Retention drops to 30 days. Only the claiming tenant can unclaim.",
  {
    verfiID: z.string().describe("Verfi session ID to unclaim"),
  },
  async ({ verfiID }) => {
    const { data } = await apiCall("POST", `/sessions/${encodeURIComponent(verfiID)}/unclaim`);
    return textResult(data);
  }
);

server.tool(
  "verfi_list_sessions",
  "List sessions claimed by your organization. Returns paginated results with session status and metadata.",
  {
    page: z.number().optional().describe("Page number (default 1)"),
    limit: z.number().optional().describe("Results per page (1-100, default 20)"),
    status: z
      .enum(["claimed", "unclaimed"])
      .optional()
      .describe("Filter by this tenant's claim status"),
  },
  async ({ page, limit, status }) => {
    const params = new URLSearchParams();
    if (page) params.set("page", String(page));
    if (limit) params.set("limit", String(limit));
    if (status) params.set("status", status);
    const qs = params.toString() ? `?${params}` : "";
    const { data } = await apiCall("GET", `/sessions${qs}`);
    return textResult(data);
  }
);

server.tool(
  "verfi_update_expiration",
  "Update the expiration date of a claimed session. Must be 30+ days from now, max 5 years from claim date. Rate limited: 3 updates/month per session.",
  {
    verfiID: z.string().describe("Verfi session ID"),
    expirationDate: z.string().describe("New expiration date (ISO 8601)"),
  },
  async ({ verfiID, expirationDate }) => {
    const { data } = await apiCall("PUT", `/sessions/${encodeURIComponent(verfiID)}/expiration`, {
      expirationDate,
    });
    return textResult(data);
  }
);

server.tool(
  "verfi_add_sdk",
  "Get the Verfi SDK integration snippet and setup instructions for capturing consent on a web form, including optional CIPA deferred-start (autoStart=false) and replay input-masking (maskInputs=true) controls.",
  {
    publicKey: z
      .string()
      .optional()
      .describe("Your Verfi public API key (pk_). If not provided, returns generic instructions."),
    autoStart: z
      .boolean()
      .optional()
      .describe("Set false to append autoStart=false so recording waits for window.Verfi.start() after pre-recording notice or CMP consent."),
    maskInputs: z
      .boolean()
      .optional()
      .describe("Set true to append maskInputs=true so all typed inputs are masked in replays while preserving SHA-256 contact verification."),
  },
  async ({ publicKey, autoStart, maskInputs }) => {
    const key = publicKey || "pk_YOUR_PUBLIC_KEY";
    const deferStart = autoStart === false;
    const maskAllInputs = maskInputs === true;
    const extraParams = `${deferStart ? "&autoStart=false" : ""}${maskAllInputs ? "&maskInputs=true" : ""}`;
    const scriptIdAttr = deferStart ? ' id="verfi-sdk"' : "";
    const snippet = `<script${scriptIdAttr} async src="https://sdk.verfi.io/v2/index.js?field=verfiProof&apiKey=${encodeURIComponent(key)}&verticals=auto_insurance${extraParams}"></script>`;
    const deferredStartSnippet = deferStart
      ? `<script>
  // Replace myCmp with your site's CMP or consent notice API
  let recordingConsented = Boolean(myCmp.getConsent?.().sessionRecording);
  function syncVerfiRecording() {
    if (recordingConsented) window.Verfi?.start();
    else window.Verfi?.stopRecording();
  }
  document.getElementById("verfi-sdk")?.addEventListener("load", syncVerfiRecording);
  myCmp.onConsentChange(({ sessionRecording }) => {
    recordingConsented = Boolean(sessionRecording);
    syncVerfiRecording();
  });
  syncVerfiRecording();
</script>`
      : undefined;
    const instructions = {
      snippet,
      ...(deferredStartSnippet ? { deferred_start_snippet: deferredStartSnippet } : {}),
      setup_steps: [
        "1. Disclose session recording before capture starts (see https://verfi.io/docs/integration-guide#recording-disclosure)",
        "2. Add the script tag to your HTML page, before the closing </body> tag",
        deferStart
          ? "3. Call window.Verfi.start() once your notice or CMP grants consent (attach a load listener on #verfi-sdk for early consent), and call window.Verfi.stopRecording() on withdrawal"
          : "3. The SDK auto-detects forms and begins recording consent sessions",
        "4. Each form submission generates a unique Verfi ID (VF-xxxxxxxx); if calling stopRecording() after submit, always await window.Verfi.save() first",
        "5. Set the correct vertical for the lander; pass the populated verfiProof field to the buyer",
        "6. Follow https://verfi.io/docs/agent-plugin for PII validation, gated claims and retries",
      ],
      privacy_controls: {
        deferred_start: "Pass autoStart=false on the script URL (zero network calls or capture until window.Verfi.start()).",
        per_field_masking: 'Add data-verfi-mask to sensitive inputs or containers (data-verfi-mask="false" opts a child out of an enclosing data-verfi-mask container, not page-wide maskInputs=true).',
        page_wide_input_masking: "Pass maskInputs=true on the script URL to mask all typed inputs in replays while preserving SHA-256 contact verification.",
        element_exclusion: 'Add class="verfi-private" to omit elements from the replay snapshot.',
        save_before_stop: "Always await window.Verfi.save() before window.Verfi.stopRecording() because stopRecording() halts capture and blocks further uploads.",
      },
      api_key_note:
        "You need two API keys: a public key (pk_) for the SDK and a secret key (sk_) for the tenant API. Generate both in the Verfi dashboard under Integration > API Keys.",
      docs_url: "https://verfi.io/docs/agent-plugin",
      recording_disclosure_url: "https://verfi.io/docs/integration-guide#recording-disclosure",
    };
    return textResult(instructions);
  }
);

// --- Start ---

async function main() {
  if (!API_KEY) {
    console.error(
      "Warning: VERFI_API_KEY not set. Tools will fail on API calls. Set it in your MCP config."
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Verfi MCP Server started");
}

main().catch(console.error);

process.stdin.on("close", () => {
  server.close();
});
