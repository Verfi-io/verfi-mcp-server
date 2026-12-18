# Verfi SDK reference

Use the current SDK installation and field configuration at https://verfi.io/docs/integration-guide.

```html
<script async src="https://sdk.verfi.io/v2/index.js?field=verfiProof&apiKey=YOUR_PUBLIC_KEY&verticals=auto_insurance&claimMode=multi"></script>
```

Configuration is in URL query parameters, not a data-key attribute. `field` names the injected proof-URL form field. Pass its populated value with the lead; do not assume a `verfi-id` hidden field or a session-created browser event. Missing proof is not success. Verify the field reaches the router on a fresh interactive test submission.

`verticals` declares the lander's intent. `claimMode` is `multi` (default) or `exclusive`. Both are fixed when the session is created. They are not buyer request settings. Never put an `sk_` secret in the SDK tag.

## Recording disclosure, deferred start & masking (CIPA)

See https://verfi.io/docs/integration-guide#recording-disclosure for full examples.

- **Pre-recording notice:** Publishers should disclose session recording clearly to visitors before capture begins (especially in two-party-consent / wiretapping jurisdictions such as California CIPA §§ 631–632). Confirm wording and placement with legal counsel.
- **Deferred / CMP-gated start (`autoStart=false`):** Pass `autoStart=false` on the SDK script URL (or set `window.verfiRecorderConfig = { autoStart: false }` before loading). In deferred mode the SDK makes zero network calls and records nothing until `window.Verfi.start()` is called. Give the async `<script>` tag `id="verfi-sdk"` and wire a `load` listener to your consent state so early CMP consent still triggers `window.Verfi.start()` once the script loads.
- **Hard-stop & save ordering (`stopRecording()`):** Calling `window.Verfi.stopRecording()` halts DOM capture, cancels pending uploads, and blocks further saves. If your code explicitly stops recording after a form submission, always `await window.Verfi.save()` *before* calling `window.Verfi.stopRecording()`.
- **Visual replay masking:**
  - Password inputs (`type="password"`) are always masked automatically. By default, ordinary form inputs remain visible in unlocked, contact-verified replays on `proof.verfi.io`.
  - **Per-field / block masking (`data-verfi-mask`):** Add `data-verfi-mask` to sensitive inputs or wrapping containers to redact values before capture while preserving canonical email/phone unlock hashes. Add `data-verfi-mask="false"` on a descendant to opt a specific non-sensitive field out of an enclosing `data-verfi-mask` container (it does not override page-wide `maskInputs=true`).
  - **Page-wide typed input masking (`maskInputs=true`):** Pass `maskInputs=true` on the SDK script URL (or `window.verfiRecorderConfig = { maskInputs: true }`) to mask all typed inputs in replays while preserving checkboxes, radios, selects, and SHA-256 contact verification.
  - **Element exclusion (`class="verfi-private"`):** Completely omits the element and its children from the replay snapshot.
- `autoStart` and `maskInputs` are read only from the SDK script URL or `window.verfiRecorderConfig` — never from the host page's URL query string.

## PII hashing & buyer gates

PII hashing uses SHA-256 of the captured string without email/phone normalization. Verify the actual capture field mapping and match it to the buyer's values before enabling required matches. For buyer gates, hashes, scopes and QA cases, read [api-reference.md](api-reference.md).
