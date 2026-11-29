# Decisions

This file records every choice that the brief (`BRIEF.md`) does not fix. Where the brief is silent, the rule is: keep less data, send less over the network, add less code.

Each entry has an identifier, a status and the reason.

## Open items for the owner

| ID | Item | Status |
|---|---|---|
| O-001 | **Project email for the Git identity.** The repository uses `user.name "Moshi"` and the placeholder `moshi@invalid.example`. Replace it with the project email once that address exists, and rewrite the history before the first public push. | Waiting for owner |
| O-002 | **Cloudflare account.** A Cloudflare account named "moshi" now exists. If it sits under a login that is linked to the owner's other work, use it for private staging only. Before public launch, make a separate project email its Super Administrator and remove every other member (brief, section 2 rule 8, and section 13). The repository holds no account ID, email or domain. | Staging only |
| O-003 | **Real-device timing of Argon2id** (brief 6.2, 14). This needs a low-cost Android phone with 2 GB of memory. It cannot be measured in CI. | Not yet measured |
| O-004 | **Size budget conflict.** Brief 5 caps client JavaScript and CSS at 150 KB compressed. `@zxcvbn-ts` with its English dictionaries (about 300 KB compressed) and `pdf-lib` (about 200 KB compressed) cannot both fit in that cap. Proposal: load both as separate chunks, only on the screen that needs them. Apply the 150 KB cap to the code loaded on the first visit, and give each lazy chunk its own recorded budget. | Proposed; owner to confirm |

## Cryptography (milestone 1)

**D-001: The vectors are checked by a second, independent implementation.** `crypto/make-vectors.ts` writes `crypto/vectors.json` using our own code. That alone would be circular, so `tests/unit/verify_vectors.py` recomputes every vector with libsodium (Argon2id and XChaCha20-Poly1305, through PyNaCl) and pyca/cryptography (HKDF and AES-GCM). The two share no code. Both run in CI. PyNaCl and pyca/cryptography are test-only tools and are never shipped.

**D-002: `key_b` never exists as raw bytes in production.** It is made with `deriveKey` as a non-extractable AES-GCM `CryptoKey`. `key_a`, `locator` and `burn` must be raw bytes: `@noble/ciphers` takes raw keys, and the server needs the locator and burn token. They are wiped after use. The vector file records `key_b` by computing the same HKDF output with `deriveBits`. That path is used only by the generator and the tests.

**D-003: Hex and base64url.** Test vectors use hex for keys and nonces, so they are easy to read. Everything on the wire uses base64url without padding. The decoder is strict: it rejects padding, the standard alphabet and non-canonical trailing bits.

**D-004: File chunks use kind byte `0x03`.** The brief defines `0x01` (message) and `0x02` (decoy) only. The chunk header is `0x01 0x03`. The additional authenticated data for a chunk is `version | 0x03 | chunk index (4 bytes, big-endian)`. This stops chunks from being reordered, and stops a chunk from being accepted as a message envelope. Because the plaintext records the chunk count, chunks cannot be dropped from the end.

**D-005: File chunk sizes and padding.** Each chunk carries at most 1,048,572 bytes of file data: 1 MiB minus the 4-byte length prefix. Each chunk is padded the same way as a message, to the smallest of 4, 16, 64 or 256 KiB or 1 MiB. Without this padding, the server would learn each file's exact size. With it, every full chunk is exactly 1 MiB plus 70 bytes of overhead. The Worker therefore accepts chunk bodies of up to 1 MiB plus 70 bytes. For a file of several chunks, the `blob` field in the plaintext holds the chunk ids joined by `.`, in order. This keeps the plaintext schema of brief 6.3 unchanged.

**D-006: `burn_hash` and `kill_hash` are base64url.** These are SHA-256 digests, sent in base64url like every other binary value on the wire.

**D-007: The plaintext JSON leaves out empty optional fields.** `files`, `next_sentence` and `kill` are left out when they are empty. Field order is fixed (`v`, `text`, `files`, `next_sentence`, `kill`) so that the length of a given message is predictable.

**D-008: The browser test covers Chromium only in this container.** `tests/browser/run.mjs` runs the vectors in Chromium, Firefox and WebKit. Only Chromium is installed in the development container. CI installs all three engines.

## Points in the brief that need review

These are not changes. They are places where following the brief exactly has a cost that the owner should know about.

**R-001: `POST /v1/slots/{locator}` reveals whether a slot is occupied.** A `409` reply tells the caller that a message is waiting under that locator, and the message is not collected. POST is allowed 20 requests a minute, against 5 for GET. Anyone who knows or suspects a sentence can therefore check for a waiting message without collecting it, and without the recipient finding a destroyed message. Each guess still costs one Argon2id run. Proposal: count slot POSTs against the stricter GET limit. Blob uploads keep the 20-a-minute limit.

**R-002: Someone who holds the sentence can block the slot.** Anyone who knows the sentence can post first and so stop the real sender. This follows from the design and is covered by "someone who learns the sentence" in the threat model. It is recorded here so the Safety screen can mention it if the reviewers think it worth saying.
