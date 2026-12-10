import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import dns from "node:dns/promises";
import { decryptResponse, sha256 } from "../large-response-crypto.mjs";

// All HTTP and DNS interactions are intercepted. No real provider requests.
async function scenario(name, responseBody, large) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "jim-evidence-test-"));
  const saved = { fetch: global.fetch, lookup: dns.lookup, env: { ...process.env } };
  const apiCalls = [], privateComments = [];
  try {
    const runId = large ? "420011" : "420012";
    process.env.SF_BFI_PROD_APIKEY = "FAKE_APIKEY_UNIT_TEST";
    process.env.PRIVATE_PBF_TOKEN = "FAKE_PRIVATE_TOKEN_UNIT_TEST";
    process.env.GITHUB_RUN_ID = runId;
    process.env.ISSUE_NUMBER = "94";
    process.env.RUNNER_TEMP = tmp;
    process.env.EVIDENCE_FILE = path.join(tmp, "jim-request-comment.md");
    process.env.EVIDENCE_KIND = "request";
    process.env.LARGE_RESPONSE_ARTIFACT_URL = large ?
      "https://github.com/bfipbf/SILENT-PBF/actions/runs/" + runId + "/artifacts/9999" : "";
    process.env.ISSUE_BODY = "## Permintaan Awal ke ChatGPT\nSynthetic case\n\n<!--\n### Jim Request\n```json\n" +
      JSON.stringify({
        url: "https://gateway.prod.bravo.bfi.co.id/sf/cnv/v1/inquiry/FAKE/summary/FAKE",
        method: "GET"
      }, null, 2) + "\n```\n-->";
    dns.lookup = async () => [{ address: "1.1.1.1", family: 4 }];
    global.fetch = async (url, options = {}) => {
      const u = String(url);
      if (u === "https://gateway.prod.bravo.bfi.co.id/sf/cnv/v1/inquiry/FAKE/summary/FAKE") {
        apiCalls.push({ method: options.method, hasApiKey: options.headers?.["X-Apikey"] === "FAKE_APIKEY_UNIT_TEST" });
        return new Response(responseBody, { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const p = "https://api.github.com/repos/bfipbf/PRIVATE-PBF";
      if (u.startsWith(p + "/issues?state=all")) {
        return new Response(JSON.stringify([{ number: 79, body: "<!-- silent-pbf-issue:94 -->" }]), { status: 200 });
      }
      if (u.startsWith(p + "/issues/79/comments")) {
        if (options.method === "POST") {
          privateComments.push(JSON.parse(options.body).body);
          return new Response(JSON.stringify({ id: privateComments.length }), { status: 201 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
      throw Error("Unexpected network URL in Jim unit test: " + u);
    };
    await import("../jim-request.mjs?test=" + name);
    assert.equal(process.exitCode || 0, 0);
    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0].method, "GET");
    assert.ok(apiCalls[0].hasApiKey);
    const evidence = await fs.readFile(path.join(tmp, "jim-request-comment.md"), "utf8");
    if (large) {
      assert.ok(evidence.includes("__JIM_ARTIFACT_URL__"));
      assert.ok(!evidence.includes("B".repeat(1000)));
      const match = evidence.match(/"key_hex_private":\s*"([0-9a-f]{64})"/);
      assert.ok(match, "PRIVATE-only decryption key present in staged private evidence");
      const bytes = await fs.readFile(path.join(tmp, "jim-response-" + runId + ".enc"));
      assert.equal(bytes.subarray(0, 8).toString("ascii"), "JIMENC01");
      assert.ok(!bytes.includes(Buffer.from("B".repeat(1000))));
      const decoded = decryptResponse(bytes, match[1]);
      assert.equal(decoded.toString("utf8"), responseBody);
      assert.ok(evidence.includes(sha256(decoded)));
    } else {
      assert.ok(evidence.includes('"score": "9999"'));
      await assert.rejects(fs.stat(path.join(tmp, "jim-response-" + runId + ".enc")), /ENOENT/);
    }
    await import("../publish-jim-private.mjs?test=" + name);
    assert.equal(privateComments.length, 1);
    assert.ok(privateComments[0].includes("jim-evidence:" + runId + ":request"));
    if (large) {
      assert.ok(privateComments[0].includes("/runs/" + runId + "/artifacts/9999"));
      assert.ok(!privateComments[0].includes("__JIM_ARTIFACT_URL__"));
      assert.ok(!privateComments[0].includes("B".repeat(1000)));
    } else {
      assert.ok(privateComments[0].includes('"score": "9999"'));
    }
  } finally {
    global.fetch = saved.fetch;
    dns.lookup = saved.lookup;
    process.env = saved.env;
    process.exitCode = 0;
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
test("large Jim response is encrypted in PUBLIC file; key and URL go PRIVATE only", async () => {
  await scenario("large", JSON.stringify({ data: { padding: "B".repeat(90000) } }), true);
});
test("small Jim response is recorded in linked PRIVATE comment", async () => {
  await scenario("small", JSON.stringify({ data: { summary: { pefindo: { score: "9999" } } } }), false);
});
