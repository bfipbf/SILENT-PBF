import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

// An encrypted artifact is safe to retain in the PUBLIC workflow only if its
// independently generated 256-bit key is published exclusively to PRIVATE-PBF.
// Wire format: "JIMENC01" (8 bytes) + IV (12) + GCM tag (16) + ciphertext.
const MAGIC = Buffer.from("JIMENC01", "ascii");
export const FORMAT = "JIMENC01 | iv(12) | authTag(16) | ciphertext";
export function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
export function encryptResponse(bytes) {
  const clear = Buffer.from(bytes);
  const key = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clear), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    blob: Buffer.concat([MAGIC, iv, tag, encrypted]),
    keyHex: key.toString("hex"),
    originalBytes: clear.length,
    originalSha256: sha256(clear)
  };
}
export function decryptResponse(blob, keyHex) {
  const envelope = Buffer.from(blob);
  if (envelope.length < 36 || !envelope.subarray(0, 8).equals(MAGIC)) {
    throw Error("Invalid encrypted response format.");
  }
  if (typeof keyHex !== "string" || !/^[0-9a-f]{64}$/i.test(keyHex)) {
    throw Error("A 256-bit hexadecimal PRIVATE key is required.");
  }
  const iv = envelope.subarray(8, 20), tag = envelope.subarray(20, 36);
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(envelope.subarray(36)), decipher.final()]);
}
