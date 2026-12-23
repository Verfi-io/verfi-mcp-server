#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const API_BASE = (process.env.VERFI_API_URL || "https://api.verfi.io/tenant/v1").replace(/\/+$/, "");
const API_KEY = process.env.VERFI_API_KEY || "";

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const DESTRUCTIVE_IDEMPOTENT_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const MUTATING_NON_DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const disclosedEntitySchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .refine(
    (value) => {
      if (value.length < 2 || value.length > 120) return false;
      const normalized = value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^\p{L}\p{N}+]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
      return normalized.length >= 2 && /[\p{L}\p{N}]/u.test(normalized);
    },
    { message: "Each disclosed entity must be 2–120 characters with at least one letter or digit" }
  );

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
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: "invalid_upstream_response", status: res.status };
  }
  return { status: res.status, data };
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function registerVerfiTool<S extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: {
    description: string;
    inputSchema: S;
    annotations: ToolAnnotations;
  },
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>
): void {
  const register = server.registerTool.bind(server) as unknown as (
    toolName: string,
    toolConfig: {
      description: string;
      inputSchema: z.ZodRawShape;
      annotations: ToolAnnotations;
    },
    cb: (args: Record<string, unknown>) => Promise<CallToolResult>
  ) => unknown;

  register(name, config, (args) => handler(args as z.infer<z.ZodObject<S>>));
}

// --- Server ---

const PKG_VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")).version || "0.4.0";
  } catch {
    return "0.4.0";
  }
})();

const server = new McpServer({
  name: "verfi",
  version: PKG_VERSION,
});

// --- Tools ---

registerVerfiTool(
  server,
  "verfi_search_session",
  {
    description:
      "Look up a consent session by Verfi ID or proof URL. Requires sessions:search. Optionally verify SHA-256 email/phone hashes match the captured session. Returns session status, expiration, metadata, and PII verification results.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
      email: z.string().optional().describe("SHA-256 hash of email to verify against session"),
      phone: z.string().optional().describe("SHA-256 hash of phone to verify against session"),
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  async ({ verfiID, email, phone }) => {
    const params = new URLSearchParams();
    if (email) params.set("email", email);
    if (phone) params.set("phone", phone);
    const qs = params.toString() ? `?${params}` : "";
    const { status, data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}${qs}`);
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_get_proof",
  {
    description:
      "Get machine-readable consent proof for a session. Requires sessions:proof. Returns structured evidence including consent status, disclosure checks, interaction metrics, form data, device info, tamper verification, and a tokenized shareable proof_url for web sessions. All PII is SHA-256 hashed.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  async ({ verfiID }) => {
    const { status, data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/proof`);
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_verify_consent",
  {
    description:
      "Inspect consent evidence for a lead. Requires sessions:proof (and sessions:search if email_hash or phone_hash is supplied). Returns recorded consent analysis flags, disclosure checks, PII hash binding, and interaction quality. Results support compliance review and do not constitute a legal determination that contact is lawful.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
      email_hash: z.string().optional().describe("SHA-256 hash of the consumer's email to verify binding"),
      phone_hash: z.string().optional().describe("SHA-256 hash of the consumer's phone to verify binding"),
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  async ({ verfiID, email_hash, phone_hash }) => {
    const { status, data: proofResult } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/proof`);

    if (status !== 200) {
      return textResult(proofResult, true);
    }

    const proof = (proofResult as { data?: Record<string, unknown> })?.data;
    if (!proof) {
      return textResult({ consent_valid: false, error: "No proof data available" }, true);
    }

    if (proof.evidenceType === "native_submission") {
      return textResult({
        evidence_type: "native_submission",
        native_evidence: proof,
        pii_binding: {
          supported: false,
          email_match: null,
          phone_match: null,
          ...(email_hash || phone_hash
            ? { note: "SHA-256 email/phone hash verification is not supported for native submissions." }
            : {}),
        },
        note: "Native Instant Form submission — inspect native_evidence disclosures and limitations directly; web replay and interaction checks do not apply.",
      });
    }

    const consent = (proof.consent ?? {}) as Record<string, unknown>;
    const session = (proof.session ?? {}) as Record<string, unknown>;
    const interactions = (proof.interactions ?? {}) as Record<string, unknown>;
    const formData = (proof.form_data ?? {}) as Record<string, unknown>;
    const piiBinding = (proof.pii_binding ?? {}) as Record<string, unknown>;
    const verification = (proof.verification ?? {}) as Record<string, unknown>;

    let emailMatch: boolean | null = null;
    let phoneMatch: boolean | null = null;
    let expirationDate: string | null =
      typeof proof.expiration_date === "string"
        ? proof.expiration_date
        : typeof proof.expirationDate === "string"
          ? proof.expirationDate
          : null;

    const requestedPiiLookup = Boolean(email_hash || phone_hash);
    if (requestedPiiLookup || expirationDate === null) {
      const params = new URLSearchParams();
      if (email_hash) params.set("email", email_hash);
      if (phone_hash) params.set("phone", phone_hash);
      const qs = params.toString() ? `?${params}` : "";
      const searchResp = await apiCall(
        "GET",
        `/sessions/${encodeURIComponent(verfiID)}${qs}`
      );
      if (searchResp.status >= 400) {
        if (requestedPiiLookup) {
          return textResult(searchResp.data, true);
        }
      } else {
        const searchData = (
          searchResp.data as {
            data?: {
              expirationDate?: string | null;
              claim?: { expirationDate?: string | null } | null;
              verification?: { emailMatch?: boolean | null; phoneMatch?: boolean | null };
            };
          }
        )?.data;
        if (requestedPiiLookup) {
          emailMatch = searchData?.verification?.emailMatch ?? null;
          phoneMatch = searchData?.verification?.phoneMatch ?? null;
        }
        expirationDate = searchData?.claim?.expirationDate ?? searchData?.expirationDate ?? expirationDate;
      }
    }

    const fieldsFilled = Array.isArray(formData.fields_filled) ? formData.fields_filled : [];

    const result = {
      evidence_type: "web_session",
      consent_valid: consent.given === true,
      tcpa_compliant: consent.tcpa_compliant === true,
      consent_language: consent.language || null,
      one_to_one_consent: consent.one_to_one === true,
      has_partner_link: consent.has_partner_link === true,
      partner_links: Array.isArray(consent.partner_links) ? consent.partner_links : [],
      disclosure_source: consent.disclosure_source ?? null,
      disclosure_visible:
        typeof consent.disclosure_visible === "boolean" ? consent.disclosure_visible : null,
      disclosure_verified_against_dom: consent.disclosure_verified_against_dom === true,
      disclosure_checkbox: consent.disclosure_checkbox ?? null,
      session_duration_ms: session.duration_ms ?? null,
      total_interactions: interactions.total_events ?? null,
      form_fields_filled: fieldsFilled.length,
      consent_checkbox_interacted: formData.consent_checkbox_interacted === true,
      pii_binding: {
        email_match: emailMatch,
        phone_match: phoneMatch,
        fields_bound: Array.isArray(piiBinding.fields_bound) ? piiBinding.fields_bound : [],
      },
      tamper_detected: verification.tamper_detected === true,
      proof_url: proof.proof_url ?? null,
      status: proof.status ?? null,
      ...(expirationDate !== null ? { expiration_date: expirationDate } : {}),
    };

    return textResult(result);
  }
);

registerVerfiTool(
  server,
  "verfi_get_claim_status",
  {
    description:
      "Read web-session claimMode, claimable status, and recording validity before claiming. Requires sessions:search. Not a reservation or buyer-gate evaluation; multi mode does not check your existing claim.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  async ({ verfiID }) => {
    const { status, data } = await apiCall("GET", `/sessions/${encodeURIComponent(verfiID)}/claim-status`);
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_claim_session",
  {
    description:
      "Claim a consent session using optional buyer gates. Requires sessions:claim. Billable action on wallet-enrolled accounts; claimed retention follows your account plan and optional Vault storage settings (Vault storage is billed separately; check returned expirationDate). Use requirePII with exact-capture SHA-256 hashes to enforce matching in this call; requireClaimMode checks publisher mode; requireDisclosedEntity verifies an authorized calling brand/DBA appeared visibly inline in the verified consent disclosure; rejectPartnerLinks rejects disclosures with marketing-partners hyperlinks. Only success=true and data.status=claimed indicates claim success. Reuse the same idempotencyKey and body for identical retries.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
      expirationDate: z
        .string()
        .optional()
        .describe("Optional ISO 8601 expiration date within account and Vault limits (default 3 years, API maximum 5 years from claim date)."),
      requirePII: z
        .array(z.enum(["email", "phone"]))
        .min(1)
        .max(2)
        .refine((fields) => new Set(fields).size === fields.length, {
          message: "requirePII must not contain duplicate fields",
        })
        .optional()
        .describe("Every selected field must match (AND). Requires corresponding SHA-256 hash."),
      emailHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
        .describe("SHA-256 hex digest of exact captured UTF-8 email; select email in requirePII."),
      phoneHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
        .describe("SHA-256 hex digest of exact captured UTF-8 phone; select phone in requirePII."),
      requireClaimMode: z
        .enum(["exclusive", "multi"])
        .optional()
        .describe("Checks immutable publisher mode; does not change it."),
      requireRecording: z
        .boolean()
        .optional()
        .describe("Require valid recording; failure returns 409 no_recording."),
      requireVerticals: z
        .array(z.string().min(1))
        .min(1)
        .optional()
        .describe("Any overlap with declared verticals passes."),
      requireVerifiedScore: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe("Minimum cached metadata keyword score against declared starter verticals."),
      minQualityScore: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe("Minimum behavioral human-confidence score (0-100, higher is more human-like)."),
      requireDisclosedEntity: z
        .union([disclosedEntitySchema, z.array(disclosedEntitySchema).min(1).max(10)])
        .optional()
        .describe(
          "Calling brand/DBA name(s) (1–10 entries, 2–120 chars each) that must appear visibly inline in the verified consent disclosure. Failure returns 409 with $0 charged."
        ),
      rejectPartnerLinks: z
        .boolean()
        .optional()
        .describe("If true, rejects with 409 partner_list_rejected whenever the consent disclosure contains a marketing-partners hyperlink."),
      idempotencyKey: z
        .string()
        .regex(/^[A-Za-z0-9_-]{16,128}$/)
        .optional()
        .describe("Required for wallet-enrolled tenants. Persist per operation and reuse identical session/body on retries (UUID recommended)."),
    },
    annotations: DESTRUCTIVE_IDEMPOTENT_ANNOTATIONS,
  },
  async ({ verfiID, idempotencyKey, ...options }) => {
    for (const field of ["email", "phone"] as const) {
      const selected = options.requirePII?.includes(field);
      const supplied = options[`${field}Hash`] !== undefined;
      if (selected && !supplied) return textResult({ error: "invalid_pii_hash" }, true);
      if (supplied && !selected) return textResult({ error: "invalid_pii_requirement" }, true);
    }
    const body = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
    const { status, data } = await apiCall("POST", `/sessions/${encodeURIComponent(verfiID)}/claim`, body, idempotencyKey);
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_unclaim_session",
  {
    description:
      "Release your organization's active claim on a session. Requires sessions:unclaim. Does not refund the original claim; ends your claimed retention (the underlying record follows Verfi's current unclaimed retention policy unless another active claim retains it) and stops future Vault storage billing cycles for this claim.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
    },
    annotations: DESTRUCTIVE_IDEMPOTENT_ANNOTATIONS,
  },
  async ({ verfiID }) => {
    const { status, data } = await apiCall("POST", `/sessions/${encodeURIComponent(verfiID)}/unclaim`);
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_list_sessions",
  {
    description:
      "List sessions claimed by your organization. Requires sessions:search. Returns paginated results with session status, expiration dates, and metadata.",
    inputSchema: {
      page: z.number().int().min(1).optional().describe("Page number (default 1)"),
      limit: z.number().int().min(1).max(100).optional().describe("Results per page (1-100, default 20)"),
      status: z
        .enum(["claimed", "unclaimed"])
        .optional()
        .describe("Filter by your organization's claim status ('claimed' for active claims, default; 'unclaimed' for released claims)"),
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  async ({ page, limit, status }) => {
    const params = new URLSearchParams();
    if (page !== undefined) params.set("page", String(page));
    if (limit !== undefined) params.set("limit", String(limit));
    if (status) params.set("status", status);
    const qs = params.toString() ? `?${params}` : "";
    const { status: httpStatus, data } = await apiCall("GET", `/sessions${qs}`);
    return textResult(data, httpStatus >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_update_expiration",
  {
    description:
      "Update the expiration date of a claimed session within your account retention and Vault storage limits (up to the API maximum from the original claim date; rate limited per session). Requires sessions:expiration.",
    inputSchema: {
      verfiID: z.string().min(1).describe("Verfi session ID (e.g. VF-a1b2c3d4) or full proof URL"),
      expirationDate: z.string().min(1).describe("New expiration date (ISO 8601)"),
    },
    annotations: MUTATING_NON_DESTRUCTIVE_ANNOTATIONS,
  },
  async ({ verfiID, expirationDate }) => {
    const { status, data } = await apiCall("PUT", `/sessions/${encodeURIComponent(verfiID)}/expiration`, {
      expirationDate,
    });
    return textResult(data, status >= 400);
  }
);

registerVerfiTool(
  server,
  "verfi_add_sdk",
  {
    description:
      "Get the Verfi SDK integration snippet and setup instructions for capturing consent on a web form, including optional CIPA deferred-start (autoStart=false) and replay input-masking (maskInputs=true) controls.",
    inputSchema: {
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
    annotations: READ_ONLY_ANNOTATIONS,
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
  let recordingConsented = Boolean(myCmp.getConsent?.()?.sessionRecording);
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
