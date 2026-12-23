const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');

test('server.json, plugin/, and openai-plugin/ manifests stay aligned on remote mcp.verfi.io', () => {
  const pkg = require('../package.json');
  const server = require('../server.json');
  const plugin = require('../plugin/plugin.json');
  const pluginMcp = require('../plugin/mcp.json');
  const openaiManifest = require('../openai-plugin/.codex-plugin/plugin.json');
  const openaiMcp = require('../openai-plugin/.mcp.json');

  assert.equal(pkg.private, true);
  assert.equal(pkg.mcpName, server.name);
  assert.equal(pkg.version, server.version);
  assert.equal(server.name, 'io.verfi/mcp-server');
  assert.equal(server.packages, undefined, 'server.json should be remote-only with no npm stdio packages');
  assert.deepEqual(server.remotes, [{ type: 'streamable-http', url: 'https://mcp.verfi.io/mcp' }]);

  assert.equal(pluginMcp.mcpServers.verfi.type, 'streamable-http');
  assert.equal(pluginMcp.mcpServers.verfi.url, 'https://mcp.verfi.io/mcp');
  assert.equal(pluginMcp.mcpServers.verfi.command, undefined);

  assert.equal(openaiManifest.version, plugin.version);
  assert.equal(openaiManifest.skills, './skills/');
  assert.equal(openaiManifest.mcpServers, './.mcp.json');
  assert.ok(openaiManifest.interface.shortDescription.length <= 30);
  assert.ok(openaiManifest.interface.supportURL.startsWith('https://'));
  assert.equal(openaiManifest.extensions['com.openai'].review.test_cases.positive.length, 5);
  assert.equal(openaiManifest.extensions['com.openai'].review.test_cases.negative.length, 3);

  assert.equal('$schema' in openaiMcp, false);
  assert.equal(openaiMcp.mcpServers.verfi.type, 'streamable-http');
  assert.equal(openaiMcp.mcpServers.verfi.url, 'https://mcp.verfi.io/mcp');
  const openAiAuth = openaiMcp.mcpServers.verfi.extensions['com.openai'].auth;
  assert.equal(openAiAuth.type, 'oauth');
  assert.equal(openAiAuth.authorizationUrl, 'https://clerk.verfi.io/oauth/authorize');
  assert.equal(openAiAuth.tokenUrl, 'https://clerk.verfi.io/oauth/token');
  assert.equal(openAiAuth.registrationUrl, 'https://clerk.verfi.io/oauth/register');
  assert.equal(openAiAuth.client.mode, 'dcr');
});

test('OpenAI Plugin Directory archive builds cleanly without disallowed terms', () => {
  execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'build-openai-plugin.mjs')], {
    cwd: rootDir,
    stdio: 'pipe',
  });

  const zipPath = path.join(rootDir, 'build', 'verfi-openai-plugin.zip');
  assert.ok(fs.existsSync(zipPath), 'verfi-openai-plugin.zip should be produced');

  const listing = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
  for (const requiredEntry of [
    '.codex-plugin/plugin.json',
    '.mcp.json',
    'skills/verfi/SKILL.md',
    'assets/icon.png',
  ]) {
    assert.ok(listing.includes(requiredEntry), `missing ${requiredEntry} in ZIP`);
  }

  const skillText = fs.readFileSync(path.join(rootDir, 'plugin', 'skills', 'verfi', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skillText, /\brrweb\b/i);
  assert.doesNotMatch(skillText, /@verfi\/mcp-server/);
});
