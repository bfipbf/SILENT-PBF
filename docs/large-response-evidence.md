# Large response evidence for Jim and Direct Request

## Why this exists

GitHub issue comments can be at most **65,536 characters**. The old 50,000-byte
response guard was a project implementation choice, not GitHub's limit.
The new implementation uses **62,000 UTF-8 bytes** as the maximum evidence
budget to leave room for audit metadata and the original request. Raw HTTP
response length is separately checked and non-JSON bodies are never silently
truncated without an archive.

## Jim Request (public SILENT-PBF workflow)

- Inline response when the complete PRIVATE evidence comment fits.
- When too large, Jim encrypts the exact response bytes with a fresh
  **AES-256-GCM** key before saving the only artifact file in the PUBLIC Actions
  run. The public artifact contains **ciphertext only**.
- The key, plaintext SHA-256, response size and artifact URL are recorded **only
  in the linked PRIVATE-PBF issue**. The public issue, job output and artifact
  do not receive plaintext or the key.
- Artifact retention is **1 day**. Do not rerun the request simply because
  the artifact expired or upload failed. Inspect the PRIVATE run evidence first.
- Download and unzip the encrypted artifact. On a trusted local system, read
  the hexadecimal `key_hex_private` from the PRIVATE issue and set it as the
  `JIM_RESPONSE_KEY_HEX` environment variable **without pasting it into
  shell history, logs or public comments**. Then run:

  `node .github/mjs/decrypt-jim-response.mjs <input.enc> <output.json> <response_sha256>`

  The helper refuses to overwrite the output and verifies SHA-256.
  Erase plaintext copies securely under your organization's data policy.

## Direct Request (private PRIVATE-PBF workflow)

- Inline response in the PRIVATE issue if the complete comment fits.
- Otherwise, write the full response to a PRIVATE workflow temporary file,
  then upload it as a PRIVATE Actions artifact with **1-day retention**.
- The PRIVATE comment reports bytes, SHA-256 and a verified artifact URL.
  If upload fails, the audit explicitly says so; there is no automatic retry.

**Neither flow performs extra API calls just to archive a large response.**
HTTP 200 is transport success, not proof that the business fields are valid.
Avoid uploading sensitive responses to public artifacts in plaintext.
