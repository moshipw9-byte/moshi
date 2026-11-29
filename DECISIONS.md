# Decisions

This file records every choice that the brief (`BRIEF.md`) does not fix. Where the brief is silent, the rule is: keep less data, send less over the network, add less code.

Each entry has an identifier, a status and the reason.

## Open items for the owner

| ID | Item | Status |
|---|---|---|
| O-001 | **Project email for the Git identity.** The repository uses `user.name "Moshi"` and the placeholder `moshi@invalid.example`. Replace it with the project email once that address exists, and rewrite the history before the first public push. | Waiting for owner |
| O-002 | **Cloudflare account.** A Cloudflare account named "moshi" now exists. If it sits under a login that is linked to the owner's other work, use it for private staging only. Before public launch, make a separate project email its Super Administrator and remove every other member (brief, section 2 rule 8, and section 13). The repository holds no account ID, email or domain. | Staging only |
| O-003 | **Real-device timing of Argon2id** (brief 6.2, 14). This needs a low-cost Android phone with 2 GB of memory. It cannot be measured in CI. | Not yet measured |
| O-004 | **Size budget.** Decided by the owner on 2026-11-29: see D-022. | Decided |

## Cryptography (milestone 1)

**D-001: The vectors are checked by a second, independent implementation.** `crypto/make-vectors.ts` writes `crypto/vectors.json` using our own code. That alone would be circular, so `tests/unit/verify_vectors.py` recomputes every vector with libsodium (Argon2id and XChaCha20-Poly1305, through PyNaCl) and pyca/cryptography (HKDF and AES-GCM). The two share no code. Both run in CI. PyNaCl and pyca/cryptography are test-only tools and are never shipped.

**D-002: `key_b` never exists as raw bytes in production.** It is made with `deriveKey` as a non-extractable AES-GCM `CryptoKey`. `key_a`, `locator` and `burn` must be raw bytes: `@noble/ciphers` takes raw keys, and the server needs the locator and burn token. They are wiped after use. The vector file records `key_b` by computing the same HKDF output with `deriveBits`. That path is used only by the generator and the tests.

**D-003: Hex and base64url.** Test vectors use hex for keys and nonces, so they are easy to read. Everything on the wire uses base64url without padding. The decoder is strict: it rejects padding, the standard alphabet and non-canonical trailing bits.

**D-004: File chunks use kind byte `0x03`.** The brief defines `0x01` (message) and `0x02` (decoy) only. The chunk header is `0x01 0x03`. The additional authenticated data for a chunk is `version | 0x03 | chunk index (4 bytes, big-endian)`. This stops chunks from being reordered, and stops a chunk from being accepted as a message envelope. Because the plaintext records the chunk count, chunks cannot be dropped from the end.

**D-005: File chunk sizes and padding.** Each chunk carries at most 1,048,572 bytes of file data: 1 MiB minus the 4-byte length prefix. Each chunk is padded the same way as a message, to the smallest of 4, 16, 64 or 256 KiB or 1 MiB. Without this padding, the server would learn each file's exact size. With it, every full chunk is exactly 1 MiB plus 70 bytes of overhead. The Worker therefore accepts chunk bodies of up to 1 MiB plus 70 bytes. For a file of several chunks, the `blob` field in the plaintext holds the chunk ids joined by `.`, in order. This keeps the plaintext schema of brief 6.3 unchanged.

**D-006: `burn_hash` and `kill_hash` are base64url.** These are SHA-256 digests, sent in base64url like every other binary value on the wire.

**D-007: The plaintext JSON leaves out empty optional fields.** `files`, `next_sentence` and `kill` are left out when they are empty. Field order is fixed (`v`, `text`, `files`, `next_sentence`, `kill`) so that the length of a given message is predictable.

**D-008: The browser test covers Chromium only in this container.** `tests/browser/run.mjs` runs the vectors in Chromium, Firefox and WebKit. Only Chromium is installed in the development container. CI installs all three engines.

## Worker and storage (milestone 2)

**D-009: One secret per wrap key, instead of a single `WRAP_KEYS` secret.** Brief 6.5 names a single secret, `WRAP_KEYS`. Cloudflare secrets cannot be read back once set. Rotating a single secret that holds every key would therefore mean keeping a copy of all the keys somewhere, which breaks brief 13. Instead, each key is its own secret, `WRAP_KEY_<yyyymmdd>`, and the newest date is current. Rotation adds one secret, and retirement deletes one. No person and no file ever holds an existing key. `docs/SECURITY.md` sets out the procedure, and `scripts/secrets.mjs` carries it out.

**D-010: `LOCATOR_PEPPER` is 32 random bytes in base64url.** The HMAC key is the decoded bytes, and the HMAC data is the decoded 32-byte locator.

**D-011: Empty slots leave nothing in storage.** The Durable Object creates its SQLite table only when a message is stored. A `GET`, `burn` or `kill` on an empty slot therefore leaves no trace that the slot was asked for. Destruction calls `deleteAll()` and does not recreate the table.

**D-012: Strict input checks on the server.**
- An envelope must decode to exactly 4 KiB, 16 KiB or 64 KiB plus 70 bytes, and start with `0x01 0x01` or `0x01 0x02`.
- A blob must start with `0x01 0x03`, and be no larger than 1 MiB plus 70 bytes.
- Tokens and hashes must decode to exactly 32 bytes, and blob ids to exactly 16.
- Blob ids in a slot must be unique, and there may be at most 10.
- Anything else on `POST /v1/slots/{locator}` gets `400`. The brief lists only 201 and 409; 400 is for malformed requests and reveals nothing about any slot.

**D-013: `POST /v1/slots/{locator}` during the 10-minute lock gets `409`.** The collector burns the slot before placing a reply in it (brief 3, Reply), so a reply never collides with the lock.

**D-014: A retired wrap key destroys the slot.** If a record's `kid` is no longer configured, collecting it destroys the slot and returns the uniform `404`.

**D-015: The timing of `404`s.** Every slot response waits a random 50 to 150 ms after it has been processed. An expired slot that is destroyed during a `GET` does extra work: it deletes its R2 objects. The random delay is meant to cover that difference. The difference is not measured in CI, because timing in Miniflare does not reflect production.

**D-016: Blob downloads are not rate-limited.** Brief 7.2 limits only slot `GET`s and `POST`s. Blob ids are 128 random bits, known only from inside a decrypted message, so guessing them is not practical. A reader on a slow connection may need to retry.

**D-017: Requests outside `/v1/` and `/`.** A non-`GET` request outside `/v1/` gets `405`. Assets under `/assets/` with a hashed name are cached as immutable. Everything else, including `/`, is `no-store`. The Worker removes `ETag`, `Last-Modified`, `Set-Cookie` and `Server-Timing` from asset responses: an ETag can act as a cookie.

**D-018: Wrangler telemetry is off.** `send_metrics = false` in `wrangler.toml`, and `WRANGLER_SEND_METRICS=false` in the scripts. This keeps the operator's tooling from reporting usage to Cloudflare.

**D-019: Tests use `@cloudflare/vitest-plugin`.** `@cloudflare/vitest-pool-workers` is deprecated and has been renamed. Both are development tools only.

## Changes agreed with the owner (2026-11-29)

**D-020: Protocol version 2. The kind byte is encrypted.** This resolves R-003. Version 2 is the brief's version 1 with one change. The envelope is `version (0x02) | nonce_a (24) | nonce_b (12) | ciphertext`. The padded plaintext is `kind (1) | length (4, big-endian) | plaintext | zeros`, padded to 4, 16 or 64 KiB. The additional data for both layers is `0x02 0x00`. It is never sent, and it keeps message envelopes and file chunks apart. Chunks are `0x02 | nonce_a | nonce_b | ciphertext`, with the additional data `0x02 0x03 | index`. A message and a decoy envelope now look the same, both in transit and in storage. Key derivation does not change, so the salt and the HKDF labels keep their `moshi/v1/` names. Version 1 was never deployed, and nothing accepts it. The plaintext JSON field `"v": 1` is the version of the plaintext schema, which has not changed. Envelope overhead is now 69 bytes, and the largest message plaintext is 65,531 bytes. D-004 and D-005 above describe version 1. The chunk rules in them still apply, except for the header byte and the overhead.

**D-021: Creating a slot shares the strict limit.** This resolves R-001. `GET /v1/slots/*` and `POST /v1/slots/{locator}` together are limited to 5 a minute for each IP address (binding `SLOT_LIMIT`). `burn`, `kill` and blob uploads keep the 20-a-minute `POST_LIMIT`. A normal session stays within the limit. A sender with a decoy makes 2 slot posts. A recipient makes 1 or 2 collection attempts and then 1 reply.

**D-022: Size budget, with heavy libraries loaded only when needed.** This resolves O-004. Each screen is checked against its own budget, in compressed bytes:

| What | Loaded when | Budget |
|---|---|---|
| Core JavaScript and CSS | first visit | 150 KB, the brief's cap |
| First load in total, including fonts and the Argon2 WebAssembly | first visit | 400 KB, the brief's cap |
| `@zxcvbn-ts` and its English dictionaries | the user chooses to type their own sentence | recorded at build time, no cap |
| `pdf-lib` and the office-file cleaner | the user attaches a file of that type | recorded at build time, no cap |

The build fails if either of the first two budgets is exceeded.

## Points in the brief that need review

These are not changes. They are places where following the brief exactly has a cost that the owner should know about.

**R-001 (resolved by D-021): `POST /v1/slots/{locator}` reveals whether a slot is occupied.** A `409` reply tells the caller that a message is waiting under that locator, and the message is not collected. POST is allowed 20 requests a minute, against 5 for GET. Anyone who knows or suspects a sentence can therefore check for a waiting message without collecting it, and without the recipient finding a destroyed message. Each guess still costs one Argon2id run. Proposal: count slot POSTs against the stricter GET limit. Blob uploads keep the 20-a-minute limit.

**R-003 (resolved by D-020): The kind byte shows which slots are decoys.** The envelope header (`version | kind`) is not encrypted. Anyone who can unwrap the stored data can therefore see which slots are decoys, and a decoy implies that a real slot exists. That means the operator under compulsion, or a thief who also holds the wrap keys. The sentence-derived keys are still needed to read anything, and slots cannot be linked to each other. Changing this needs protocol version 2, which would move the kind inside the encryption. Recommendation: do it before launch, while no version 1 messages exist.

**R-002: Someone who holds the sentence can block the slot.** Anyone who knows the sentence can post first and so stop the real sender. This follows from the design and is covered by "someone who learns the sentence" in the threat model. It is recorded here so the Safety screen can mention it if the reviewers think it worth saying.
