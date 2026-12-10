import fs from "node:fs/promises";
import { decryptResponse, sha256 } from "./large-response-crypto.mjs";

// Run this locally after downloading the encrypted public workflow artifact.
// Read the key from the PRIVATE issue; never paste it into a public issue/log.
// Usage: JIM_RESPONSE_KEY_HEX=<private key> node decrypt-jim-response.mjs in.enc out.json [sha256]
const [input, output, expectedSha256] = process.argv.slice(2);
if (!input || !output) throw Error("Usage: node decrypt-jim-response.mjs input.enc output.json [sha256]");
const plaintext = decryptResponse(await fs.readFile(input), process.env.JIM_RESPONSE_KEY_HEX);
const digest = sha256(plaintext);
if (expectedSha256 && digest !== expectedSha256) throw Error("SHA-256 mismatch; refusing output.");
await fs.writeFile(output, plaintext, { mode: 0o600, flag: "wx" });
console.log("Verified response saved locally. SHA-256: " + digest);
