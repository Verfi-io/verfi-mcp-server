#!/usr/bin/env node
/**
 * Builds the OpenAI ChatGPT / Codex Plugin Directory submission zip
 * from openai-plugin/ manifests + canonical plugin/skills/verfi/.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stageDir = join(rootDir, "build", "openai-plugin");
const zipPath = join(rootDir, "build", "verfi-openai-plugin.zip");

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

rmSync(stageDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
mkdirSync(stageDir, { recursive: true });

// 1. Copy OpenAI plugin manifests and assets
cpSync(join(rootDir, "openai-plugin", ".codex-plugin"), join(stageDir, ".codex-plugin"), { recursive: true });
cpSync(join(rootDir, "openai-plugin", ".mcp.json"), join(stageDir, ".mcp.json"));
cpSync(join(rootDir, "openai-plugin", "assets"), join(stageDir, "assets"), { recursive: true });

// 2. Copy canonical skills directory
cpSync(join(rootDir, "plugin", "skills"), join(stageDir, "skills"), { recursive: true });

// 3. Validate manifest & contents
const manifest = JSON.parse(readFileSync(join(stageDir, ".codex-plugin", "plugin.json"), "utf8"));
const mcp = JSON.parse(readFileSync(join(stageDir, ".mcp.json"), "utf8"));

if (manifest.name !== "verfi" || manifest.skills !== "./skills/" || manifest.mcpServers !== "./.mcp.json") {
  throw new Error("Invalid .codex-plugin/plugin.json root fields");
}
if (!manifest.interface?.shortDescription || manifest.interface.shortDescription.length > 30) {
  throw new Error("interface.shortDescription must be 30 characters or fewer");
}
if (!manifest.interface?.supportURL?.startsWith("https://")) {
  throw new Error("interface.supportURL must be an HTTPS URL");
}
const reviewTestCases = manifest.extensions?.["com.openai"]?.review?.test_cases;
if (
  !Array.isArray(reviewTestCases?.positive) ||
  reviewTestCases.positive.length !== 5 ||
  !Array.isArray(reviewTestCases?.negative) ||
  reviewTestCases.negative.length !== 3
) {
  throw new Error("extensions['com.openai'].review.test_cases must declare 5 positive and 3 negative test cases");
}
if ("$schema" in mcp) {
  throw new Error(".mcp.json must not include top-level $schema for OpenAI Plugin Directory");
}
const verfiServer = mcp.mcpServers?.verfi;
const openAiAuth = verfiServer?.extensions?.["com.openai"]?.auth;
if (verfiServer?.type !== "streamable-http" || verfiServer?.url !== "https://mcp.verfi.io/mcp") {
  throw new Error("Invalid .mcp.json remote MCP endpoint");
}
if (
  openAiAuth?.type !== "oauth" ||
  !openAiAuth?.authorizationUrl?.startsWith("https://") ||
  !openAiAuth?.tokenUrl?.startsWith("https://") ||
  !openAiAuth?.client?.mode ||
  (openAiAuth.client.mode === "dcr" && !openAiAuth?.registrationUrl?.startsWith("https://"))
) {
  throw new Error("Incomplete OpenAI OAuth configuration in .mcp.json");
}
if (!existsSync(join(stageDir, "skills", "verfi", "SKILL.md"))) {
  throw new Error("Missing skills/verfi/SKILL.md in staged OpenAI plugin");
}

for (const file of walkFiles(stageDir)) {
  if (/\.(md|json|txt)$/i.test(file)) {
    const contents = readFileSync(file, "utf8");
    if (/\brrweb\b/i.test(contents)) {
      throw new Error(`Disallowed internal implementation term found in ${file}`);
    }
  }
}

// 4. Create zip with entries rooted at the archive root (no extra outer folder)
execFileSync("zip", ["-rq", zipPath, "."], { cwd: stageDir, stdio: "inherit" });
console.log(`Built OpenAI Plugin Directory archive: ${zipPath}`);
