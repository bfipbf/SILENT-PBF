import fs from "node:fs/promises";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { encryptResponse } from "./large-response-crypto.mjs";

const apiKey = process.env.SF_BFI_PROD_APIKEY || "";
const issueBody = process.env.ISSUE_BODY || "";
const evidenceFile = (process.env.RUNNER_TEMP || "/tmp") + "/jim-request-comment.md";
const fence = "\x60\x60\x60";
const credentialOrigin = "https://gateway.prod.bravo.bfi.co.id";
// GitHub comment max is 65,536 characters. Reserve room for the publisher's
// request echo and PRIVATE audit wrapper; archive only if inline exceeds budget.
const maxPrivateCommentBytes = 62000;

function readRequest(text) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  let section = null;
  for (const line of lines) {
    if (/^### Jim Request\s*$/.test(line)) {
      section = [];
      sections.push(section);
    } else if (section && /^#{1,3}\s+/.test(line)) {
      section = null;
    } else if (section) {
      section.push(line);
    }
  }
  if (sections.length !== 1) throw new Error("Harus ada tepat satu heading ### Jim Request.");
  const matches = [...sections[0].join("\n").matchAll(/(?:^|\n)\x60{3}json[ \t]*\n([\s\S]*?)\n\x60{3}[ \t]*(?=\n|$)/gi)];
  if (matches.length !== 1 || Buffer.byteLength(matches[0][1], "utf8") > 10000) {
    throw new Error("Jim Request wajib berisi satu JSON code block maksimal 10 KB.");
  }
  let request;
  try { request = JSON.parse(matches[0][1]); }
  catch { throw new Error("JSON Jim Request tidak valid."); }
  if (!request || Array.isArray(request) || typeof request !== "object") {
    throw new Error("Request harus JSON object.");
  }
  if (Object.keys(request).some(k => !["url", "method", "body"].includes(k))) {
    throw new Error("Property yang didukung: url, method, body.");
  }
  if (typeof request.url !== "string" || request.url.length > 2048) {
    throw new Error("url wajib berupa string maksimal 2048 karakter.");
  }
  let url;
  try { url = new URL(request.url); } catch { throw new Error("URL tidak valid."); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("Hanya URL HTTPS tanpa credentials atau fragment yang diperbolehkan.");
  }
  const method = String(request.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "POST"].includes(method)) {
    throw new Error("Method yang didukung: GET, HEAD, POST.");
  }
  if (method !== "POST" && Object.hasOwn(request, "body")) {
    throw new Error("body hanya dapat digunakan untuk POST.");
  }
  if (method === "POST" && (!Object.hasOwn(request, "body") || request.body === null)) {
    throw new Error("POST memerlukan property body.");
  }
  return { url, method, body: request.body };
}

// Protect the runner from local-network targets; this is not a hostname/path allowlist.
async function checkDestination(url) {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") || net.isIP(hostname)) {
    throw new Error("URL ke localhost, jaringan lokal, atau alamat IP langsung ditolak.");
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records.length) throw new Error("DNS target tidak ditemukan.");
  for (const { address } of records) {
    const v4 = net.isIP(address) === 4 ? address.split(".").map(Number) : null;
    if (v4 && (v4[0] === 0 || v4[0] === 10 || v4[0] === 127 ||
      v4[0] >= 224 || (v4[0] === 169 && v4[1] === 254) ||
      (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) ||
      (v4[0] === 192 && v4[1] === 168) ||
      (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127) ||
      (v4[0] === 192 && v4[1] === 0 && v4[2] === 0))) {
      throw new Error("URL mengarah ke alamat jaringan non-public.");
    }
    if (net.isIP(address) === 6 && (
      address === "::1" || address === "::" ||
      /^f[cd]/i.test(address) || /^fe[89ab]/i.test(address) ||
      /^::ffff:/i.test(address))) {
      throw new Error("URL mengarah ke alamat jaringan non-public.");
    }
  }
}

function hideSecrets(value) {
  let out = String(value ?? "");
  if (apiKey) out = out.split(apiKey).join("[HIDDEN]");
  return out;
}
function quote(value) { return "'" + String(value).replaceAll("'", "'\\''") + "'"; }
async function main() {
  let request;
  let response;
  let result = {};
  let responseText = null;
  let textTruncated = false;
  let errorMessage = "";
  let sentBody;
  try {
    request = readRequest(issueBody);
    await checkDestination(request.url);
    const headers = { "Accept": "application/json" };
    // Never forward the production key to an arbitrary destination.
    if (request.url.origin === credentialOrigin) {
      if (!apiKey) throw new Error("GitHub Secret SF_BFI_PROD_APIKEY belum tersedia.");
      headers["X-Apikey"] = apiKey;
    }
    if (request.method === "POST") {
      sentBody = JSON.stringify(request.body);
      if (Buffer.byteLength(sentBody, "utf8") > 10000) {
        throw new Error("POST body maksimal 10 KB.");
      }
      headers["Content-Type"] = "application/json";
    }
    response = await fetch(request.url, {
      method: request.method,
      headers,
      ...(sentBody === undefined ? {} : { body: sentBody }),
      redirect: "error",
      signal: AbortSignal.timeout(30000)
    });
    responseText = await response.text();
    try { result = JSON.parse(responseText); }
    catch {
      textTruncated = responseText.length > 2000;
      result = { text: responseText.slice(0, 2000) };
    }
    if (!response.ok) {
      errorMessage = "Gateway HTTP " + response.status;
      process.exitCode = 1;
    }
  } catch (error) {
    errorMessage = error.message;
    process.exitCode = 1;
  }

  const status = response ? response.status : "N/A";
  const method = request?.method || "N/A";
  const curl = request
    ? ["curl --location --request " + method + " " + quote(request.url.toString()),
       "  --header 'Accept: application/json'",
       ...(request.url.origin === credentialOrigin ? ["  --header 'X-Apikey: [HIDDEN]'"] : []),
       ...(sentBody === undefined ? [] : ["  --header 'Content-Type: application/json'", "  --data " + quote(sentBody)])].join(" \\\n")
    : "Request tidak valid; cURL tidak tersedia.";
  const lines = [
    "## Jim API — Issue #" + (process.env.ISSUE_NUMBER || "?"), "",
    "Status: **" + (errorMessage ? "FAILED" : "SUCCESS") + "** · HTTP " + status + " · " + method, "",
    "<details>", "<summary>cURL (API key masked)</summary>", "", fence + "bash",
    hideSecrets(curl), fence, "", "</details>", "",
    "<details>", "<summary>Response JSON — HTTP " + status + "</summary>", ""
  ];
  if (errorMessage) lines.push("Error: " + hideSecrets(errorMessage), "");
  const buildEvidence = payload => [
    ...lines, fence + "json", hideSecrets(JSON.stringify(payload, null, 2)),
    fence, "", "</details>"
  ].join("\n");
  let evidence = buildEvidence(result);

  // publish-jim-private.mjs prepends the raw Jim Request fence. Its bytes also
  // count against GitHub's 65,536-character IssueComment.body limit.
  const requestBlock = issueBody.match(/(?:^|\n)### Jim Request[ \t]*\r?\n`{3}json\r?\n([\s\S]*?)\r?\n`{3}/);
  const publisherOverhead = Buffer.byteLength(requestBlock?.[1] || "", "utf8") + 1600;

  if (textTruncated || (responseText !== null && Buffer.byteLength(responseText, "utf8") > 60000) ||
      Buffer.byteLength(evidence, "utf8") + publisherOverhead > maxPrivateCommentBytes) {
    if (responseText === null) throw Error("Evidence exceeds comment limit before a response was received.");
    const runId = String(process.env.GITHUB_RUN_ID || "");
    if (!/^[0-9]+$/.test(runId)) throw Error("Invalid GitHub run identifier.");
    // Public Actions receives ONLY AES-256-GCM ciphertext. The random key is
    // included in this metadata file and published solely to PRIVATE-PBF.
    const sealed = encryptResponse(Buffer.from(responseText, "utf8"));
    await fs.writeFile(path.join(process.env.RUNNER_TEMP || "/tmp",
      "jim-response-" + runId + ".enc"), sealed.blob, { mode: 0o600 });
    evidence = buildEvidence({
      notice: "Full response encrypted and stored in one-day PUBLIC Actions artifact. Key is PRIVATE-only.",
      response_bytes: sealed.originalBytes,
      response_sha256: sealed.originalSha256,
      encryption: "AES-256-GCM",
      format: "JIMENC01 + iv(12) + authTag(16) + ciphertext",
      artifact_name: "jim-encrypted-" + runId,
      artifact_url: "__JIM_ARTIFACT_URL__",
      key_hex_private: sealed.keyHex,
      decrypt_script: ".github/mjs/decrypt-jim-response.mjs"
    });
    if (Buffer.byteLength(evidence, "utf8") + publisherOverhead > maxPrivateCommentBytes) {
      throw Error("Even encrypted response metadata exceeds GitHub's safe comment budget.");
    }
  }
  await fs.writeFile(evidenceFile, evidence, { mode: 0o600 });
  console.log("Jim API " + (errorMessage ? "FAILED" : "SUCCESS") + " HTTP " + status + " (detail di Issue).");
}
await main();
