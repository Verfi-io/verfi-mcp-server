const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

test('compiled MCP preserves buyer gates, annotations, native proof, hashes, idempotency and errors over HTTP', async () => {
  const requests = [];
  let status = 200;
  let payload = { success: true, data: { status: 'claimed', claimId: 'fixture' } };
  let routeHandler = null;
  const api = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsedBody = body ? JSON.parse(body) : null;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: parsedBody });
    if (routeHandler) {
      const handled = routeHandler(req, parsedBody);
      if (handled) {
        res.writeHead(handled.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(handled.body));
        return;
      }
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(__dirname, '../dist/index.js')],
    env: {
      ...process.env,
      VERFI_API_KEY: 'sk_fixture',
      VERFI_API_URL: `http://127.0.0.1:${api.address().port}/tenant/v1`,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'contract-test', version: '1.0.0' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));
    assert.ok(byName.verfi_get_claim_status);

    // OpenAI/MCP safety annotations
    for (const readOnly of ['verfi_search_session', 'verfi_get_proof', 'verfi_verify_consent', 'verfi_get_claim_status', 'verfi_list_sessions', 'verfi_add_sdk']) {
      assert.equal(byName[readOnly].annotations?.readOnlyHint, true, `${readOnly} readOnlyHint`);
      assert.equal(byName[readOnly].annotations?.destructiveHint, false, `${readOnly} destructiveHint`);
    }
    for (const destructive of ['verfi_claim_session', 'verfi_unclaim_session']) {
      assert.equal(byName[destructive].annotations?.readOnlyHint, false, `${destructive} readOnlyHint`);
      assert.equal(byName[destructive].annotations?.destructiveHint, true, `${destructive} destructiveHint`);
    }
    assert.equal(byName.verfi_update_expiration.annotations?.readOnlyHint, false);
    assert.equal(byName.verfi_update_expiration.annotations?.destructiveHint, false);

    // Claim with full buyer gates including requireDisclosedEntity & rejectPartnerLinks
    const args = {
      verfiID: 'VF-a1b2c3d4',
      idempotencyKey: 'fixture-operation-0001',
      requireRecording: true,
      requireVerticals: ['auto_insurance'],
      requireVerifiedScore: 0.2,
      minQualityScore: 50,
      requirePII: ['email', 'phone'],
      emailHash: 'a'.repeat(64),
      phoneHash: 'b'.repeat(64),
      requireClaimMode: 'exclusive',
      requireDisclosedEntity: ['Acme Insurance'],
      rejectPartnerLinks: true,
    };
    const result = await client.callTool({ name: 'verfi_claim_session', arguments: args });
    assert.equal(result.isError, undefined);
    assert.deepEqual(JSON.parse(result.content[0].text), payload);
    assert.equal(requests[0].headers['idempotency-key'], args.idempotencyKey);
    assert.equal(requests[0].headers.authorization, 'Bearer sk_fixture');
    assert.equal(requests[0].url, '/tenant/v1/sessions/VF-a1b2c3d4/claim');
    assert.deepEqual(requests[0].body, {
      requireRecording: true,
      requireVerticals: ['auto_insurance'],
      requireVerifiedScore: 0.2,
      minQualityScore: 50,
      requirePII: ['email', 'phone'],
      emailHash: 'a'.repeat(64),
      phoneHash: 'b'.repeat(64),
      requireClaimMode: 'exclusive',
      requireDisclosedEntity: ['Acme Insurance'],
      rejectPartnerLinks: true,
    });
    await client.callTool({ name: 'verfi_claim_session', arguments: args });
    assert.deepEqual(requests[1], requests[0]);
    await client.callTool({ name: 'verfi_claim_session', arguments: { verfiID: args.verfiID, requireRecording: false, requireVerifiedScore: 0, minQualityScore: 0 } });
    assert.deepEqual(requests[2].body, { requireRecording: false, requireVerifiedScore: 0, minQualityScore: 0 });
    const count = requests.length;
    for (const invalid of [
      { requirePII: ['email'] },
      { emailHash: 'a'.repeat(64) },
      { requirePII: ['email', 'email'] },
      { requirePII: ['phone'], phoneHash: 'bad' },
      { requireClaimMode: 'invalid' },
      { minQualityScore: 101 },
      { requireVerifiedScore: -1 },
      { requireRecording: 'true' },
      { requireVerticals: [] },
      { requireDisclosedEntity: '!' },
      { idempotencyKey: 'short' },
    ]) {
      const rejected = await client.callTool({ name: 'verfi_claim_session', arguments: { verfiID: args.verfiID, ...invalid } });
      assert.equal(rejected.isError, true);
    }
    assert.equal(requests.length, count, 'invalid requests must not reach API');

    status = 409; payload = { error: 'no_recording' };
    const rejected = await client.callTool({ name: 'verfi_claim_session', arguments: args });
    assert.equal(rejected.isError, true);
    assert.deepEqual(JSON.parse(rejected.content[0].text), payload);

    status = 200; payload = { success: true, data: { claimMode: 'exclusive', claimable: false, hasValidRecording: true, recordingStatus: 'valid' } };
    const availability = await client.callTool({ name: 'verfi_get_claim_status', arguments: { verfiID: args.verfiID } });
    assert.deepEqual(JSON.parse(availability.content[0].text), payload);
    assert.equal(requests.at(-1).url, `/tenant/v1/sessions/${args.verfiID}/claim-status`);

    // Native submission preservation in verfi_verify_consent
    routeHandler = (req) => {
      if (req.url === '/tenant/v1/sessions/VF-native01/proof') {
        return { status: 200, body: { success: true, data: { evidenceType: 'native_submission', disclosures: [{ text: 'Call consent', agreed: true }] } } };
      }
      if (req.url === '/tenant/v1/sessions/VF-web00001/proof') {
        return {
          status: 200,
          body: {
            success: true,
            data: {
              status: 'claimed',
              proof_url: 'https://proof.verfi.io/p/tok',
              consent: { given: true, tcpa_compliant: true, one_to_one: true, disclosure_verified_against_dom: true, has_partner_link: false, partner_links: [] },
              verification: { tamper_detected: false },
            },
          },
        };
      }
      if (req.url === '/tenant/v1/sessions/VF-web00001' || req.url.startsWith('/tenant/v1/sessions/VF-web00001?')) {
        return {
          status: 200,
          body: {
            success: true,
            data: {
              claim: { expirationDate: '2029-12-22T00:00:00.000Z' },
              verification: { emailMatch: true, phoneMatch: null },
            },
          },
        };
      }
      if (req.url === '/tenant/v1/sessions/VF-proofonly/proof') {
        return {
          status: 200,
          body: {
            success: true,
            data: {
              status: 'claimed',
              proof_url: 'https://proof.verfi.io/p/tok2',
              consent: { given: true, tcpa_compliant: true, one_to_one: true },
              verification: { tamper_detected: false },
            },
          },
        };
      }
      if (req.url === '/tenant/v1/sessions/VF-proofonly') {
        return { status: 403, body: { error: 'insufficient_scope' } };
      }
      return null;
    };
    const nativeVerify = await client.callTool({ name: 'verfi_verify_consent', arguments: { verfiID: 'VF-native01' } });
    const nativeParsed = JSON.parse(nativeVerify.content[0].text);
    assert.equal(nativeParsed.evidence_type, 'native_submission');
    assert.equal(nativeParsed.native_evidence.disclosures[0].agreed, true);

    const webVerifyNoPii = await client.callTool({ name: 'verfi_verify_consent', arguments: { verfiID: 'VF-web00001' } });
    const webNoPiiParsed = JSON.parse(webVerifyNoPii.content[0].text);
    assert.equal(webNoPiiParsed.evidence_type, 'web_session');
    assert.equal(webNoPiiParsed.expiration_date, '2029-12-22T00:00:00.000Z');
    assert.equal(webNoPiiParsed.pii_binding.email_match, null);

    const proofOnlyVerify = await client.callTool({ name: 'verfi_verify_consent', arguments: { verfiID: 'VF-proofonly' } });
    assert.equal(proofOnlyVerify.isError, undefined);
    const proofOnlyParsed = JSON.parse(proofOnlyVerify.content[0].text);
    assert.equal(proofOnlyParsed.consent_valid, true);
    assert.equal(proofOnlyParsed.expiration_date, undefined);

    const webVerify = await client.callTool({ name: 'verfi_verify_consent', arguments: { verfiID: 'VF-web00001', email_hash: 'a'.repeat(64) } });
    const webParsed = JSON.parse(webVerify.content[0].text);
    assert.equal(webParsed.evidence_type, 'web_session');
    assert.equal(webParsed.disclosure_verified_against_dom, true);
    assert.equal(webParsed.pii_binding.email_match, true);
    assert.equal(webParsed.expiration_date, '2029-12-22T00:00:00.000Z');
    routeHandler = null;

    const hash = 'a'.repeat(64);
    await client.callTool({ name: 'verfi_search_session', arguments: { verfiID: args.verfiID, email: hash } });
    assert.equal(requests.at(-1).url, `/tenant/v1/sessions/${args.verfiID}?email=${hash}`);

    const sdk = await client.callTool({ name: 'verfi_add_sdk', arguments: { publicKey: 'pk_fixture' } });
    const defaultSdk = JSON.parse(sdk.content[0].text);
    assert.match(defaultSdk.snippet, /v2\/index.js\?field=verfiProof&apiKey=pk_fixture&verticals=auto_insurance/);
    assert.equal(defaultSdk.deferred_start_snippet, undefined);
    assert.equal(defaultSdk.recording_disclosure_url, 'https://verfi.io/docs/integration-guide#recording-disclosure');

    const cipaSdk = await client.callTool({ name: 'verfi_add_sdk', arguments: { publicKey: 'pk_fixture', autoStart: false, maskInputs: true } });
    const cipaPayload = JSON.parse(cipaSdk.content[0].text);
    assert.match(cipaPayload.snippet, /<script id="verfi-sdk" async src="https:\/\/sdk\.verfi\.io\/v2\/index\.js\?field=verfiProof&apiKey=pk_fixture&verticals=auto_insurance&autoStart=false&maskInputs=true"><\/script>/);
    assert.match(cipaPayload.deferred_start_snippet, /Replace myCmp with your site's CMP/);
    assert.match(cipaPayload.deferred_start_snippet, /myCmp\.getConsent\?\.\(\)\?\.sessionRecording/);
    assert.match(cipaPayload.deferred_start_snippet, /addEventListener\("load", syncVerfiRecording\)/);
    assert.match(cipaPayload.deferred_start_snippet, /window\.Verfi\?\.start\(\)/);
    assert.match(cipaPayload.deferred_start_snippet, /window\.Verfi\?\.stopRecording\(\)/);
    assert.match(cipaPayload.deferred_start_snippet, /\n  syncVerfiRecording\(\);\n<\/script>/);
  } finally {
    await client.close();
    await new Promise(resolve => api.close(resolve));
  }
});

test('server.json, package.json, and openai-plugin manifests stay aligned', () => {
  const pkg = require('../package.json');
  const server = require('../server.json');
  const plugin = require('../plugin/plugin.json');
  const openaiManifest = require('../openai-plugin/.codex-plugin/plugin.json');
  const openaiMcp = require('../openai-plugin/.mcp.json');

  assert.equal(pkg.mcpName, server.name);
  assert.equal(pkg.version, server.version);
  assert.equal(server.packages[0].registryType, 'npm');
  assert.equal(server.packages[0].identifier, pkg.name);
  assert.equal(server.packages[0].version, pkg.version);
  assert.deepEqual(server.remotes, [{ type: 'streamable-http', url: 'https://mcp.verfi.io/mcp' }]);
  assert.equal(openaiManifest.version, plugin.version);
  assert.equal(openaiManifest.skills, './skills/');
  assert.equal(openaiManifest.mcpServers, './.mcp.json');
  assert.equal(openaiMcp.mcpServers.verfi.type, 'streamable-http');
  assert.equal(openaiMcp.mcpServers.verfi.url, 'https://mcp.verfi.io/mcp');
  const openAiAuth = openaiMcp.mcpServers.verfi.extensions['com.openai'].auth;
  assert.equal(openAiAuth.type, 'oauth');
  assert.equal(openAiAuth.authorizationUrl, 'https://clerk.verfi.io/oauth/authorize');
  assert.equal(openAiAuth.tokenUrl, 'https://clerk.verfi.io/oauth/token');
  assert.equal(openAiAuth.registrationUrl, 'https://clerk.verfi.io/oauth/register');
  assert.equal(openAiAuth.client.mode, 'dcr');
});
