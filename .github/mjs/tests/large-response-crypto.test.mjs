import test from "node:test";
import assert from "node:assert/strict";
import { encryptResponse, decryptResponse, sha256 } from "../large-response-crypto.mjs";

test("round-trip large UTF-8 JSON without dropping bytes", () => {
  const original = Buffer.from(JSON.stringify({
    data: { summary: { pefindo: { score: "9999", risk: "XX" } } },
    padding: "Référence_日本語_".repeat(9000)
  }), "utf8");
  assert.ok(original.length > 100000);
  const sealed = encryptResponse(original);
  assert.equal(sealed.originalBytes, original.length);
  assert.equal(sealed.originalSha256, sha256(original));
  assert.equal(sealed.keyHex.length, 64);
  assert.ok(!sealed.blob.includes(Buffer.from("9999")));
  assert.deepEqual(decryptResponse(sealed.blob, sealed.keyHex), original);
});

test("keys are fresh and GCM rejects corruption or an incorrect key", () => {
  const original = Buffer.from("synthetic integration response");
  const a = encryptResponse(original), b = encryptResponse(original);
  assert.notEqual(a.keyHex, b.keyHex);
  assert.notDeepEqual(a.blob, b.blob);
  assert.throws(() => decryptResponse(a.blob, b.keyHex), /auth|unable|decrypt/i);
  const tampered = Buffer.from(a.blob);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptResponse(tampered, a.keyHex), /auth|unable|decrypt/i);
  assert.throws(() => decryptResponse(Buffer.from("not an artifact"), a.keyHex));
});

test("empty and Unicode responses also round-trip", () => {
  for (const txt of ["", "{\"status\":\"FOUND\"}", "Dikecualikan dari Penilaian"]) {
    const original = Buffer.from(txt, "utf8");
    const sealed = encryptResponse(original);
    assert.deepEqual(decryptResponse(sealed.blob, sealed.keyHex), original);
  }
});
