# Decisions

This file records every choice that the brief (`BRIEF.md`) does not fix. Where the brief is silent, the rule is: keep less data, send less over the network, add less code.

Each entry has an identifier, a status and the reason.

## Open items for the owner

| ID | Item | Status |
|---|---|---|
| O-001 | **Project email for the Git identity.** Resolved on 2026-11-29: the repository uses the project address, and earlier commits were rewritten to it before any push. | Resolved |
| O-002 | **Cloudflare account.** Resolved on 2026-11-29: a new Cloudflare account was created under the project email, separate from the owner's other accounts. Deployment uses an API token limited to that account, held as an environment network secret and never written to any file. | Resolved |
| O-003 | **Real-device timing of Argon2id** (brief 6.2, 14). This needs a low-cost Android phone with 2 GB of memory. It cannot be measured in CI. | Not yet measured |
| O-004 | **Size budget.** Decided by the owner on 2026-11-29: see D-022. | Decided |
| O-005 | **How the site's files are deployed.** In this cloud environment, the network proxy puts the API token in every request to `api.cloudflare.com`. That overwrites the short-lived upload pass that Workers Static Assets uses, so uploading the static files fails with 401. Everything else deploys from here. The owner chooses: deploy from GitHub Actions (recommended, see D-039), deploy from the owner's own computer, or bundle the files into the Worker. | Owner to decide |
| O-006 | **The rate limiter on the live site.** The limits are configured, and a 429 was seen during the live test. But this container's traffic leaves through a pool of proxy addresses, so the 5-a-minute limit could not be confirmed from one address. Test it from one ordinary phone before launch. | Not yet confirmed |
| O-007 | **Payment method and account name.** Turning on R2 can require a payment method, which ties the Cloudflare account to whoever pays. The account was also named after the project email. Before launch, rename the account to something plain, and decide how the account is paid for. | Owner to decide |
| O-008 | **The `workers.dev` address names the project email.** The staging address `moshi.moshipw9.workers.dev` contains the first part of the project Gmail address. Use it only for private testing. The public site needs its own neutral domain (brief 13). | Staging only |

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

## Client for messages (milestone 3)

**D-023: The English word list is the EFF large list, unchanged.** `client/wordlists/en.txt` holds its 7,776 words, one per line, in the original order. The source file was taken from the npm package `eff-diceware-passphrase@3.0.0`, because eff.org could not be reached from the build container. Its SHA-256 is `addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e`, which matches the hash published for the EFF original. Four words contain hyphens (for example `t-shirt`). They are kept, because removing them would change the 7,776-word count that the strength figure depends on. The generator picks words with rejection sampling over `crypto.getRandomValues`, so every word is equally likely.

**D-024: How a typed English sentence is scored.** Run as it comes, `@zxcvbn-ts` overrates sentences badly. It scores every space as a random character, so "i love you so much my dear" came out at 79 bits. Moshi therefore takes the lower of two estimates:
1. zxcvbn on the words joined without spaces;
2. a word-level estimate, in which each word costs log2 of its rank in zxcvbn's English common-words list. A word not on the list costs as much as the rarest listed word, plus one bit. A repeated word costs almost nothing.

The meter shows Weak below 2^45, Fair from 2^45 to just under 2^60, and Strong from 2^60. Only Strong is accepted. With this method, everyday sentences come out at about 50 bits and are refused. Unusual sentences of six or seven words reach 70 to 100 bits. The zxcvbn dictionaries loaded are English common words, first names, word sequences and the diceware list. Surnames, Wikipedia titles and leaked passwords are left out: they matter little for sentences of six or more words, and leaving them out cuts the download from about 820 KB to 260 KB compressed. The chunk downloads only when someone types a sentence of six or more words of their own. If a check cannot run, for example because the connection drops, the sentence is refused ("fail closed").

**D-025: Typed sentences are scored as English only when the page is in English.** A typed sentence may be in any language (brief 7.6). Moshi cannot tell which language it is in, so the English strength estimate runs when the page language is English. In other languages, only the six-word minimum and the block list apply, until a strength check exists for that language.

**D-026: The block list is a starter list.** `client/blocklists/en.txt` holds about 150 well-known English phrases: proverbs, public-domain verses, hymns, nursery rhymes, speeches and slogans. A sentence is refused if it shares 4 or more consecutive words with a listed phrase, or covers a whole listed phrase. The reviewers for each live language must extend the list before launch.

**D-027: Additions to the design reference.**
- The Sent up screen adds a "Do not collect it yourself" warning, because brief 3 requires it. It also adds a "Show the sentence again" button, so a sender who did not memorise the generated sentence can still pass it on; the sentence stays hidden until the button is pressed.
- The Read screen adds Copy the text, with the clipboard warning that brief 10 requires.
- When the message read carries a new sentence, the Read screen shows it in a warning panel.
- The Safety screen adds two panels: Do not translate this page (brief 10) and Leave now.
- The decoy link and the file panel are left out until milestones 5 and 4.

**D-028: Replies follow the newest sentence.** A reply goes under the sentence the reader used, unless the message carried a `next_sentence`. In that case the reply goes under the new sentence, because brief 3 says "the next message is then posted under the new sentence". In this way the sentence changes with every exchange.

**D-029: Back and history.** Back links are buttons inside the page. They never touch the browser history, which holds a single entry (brief 10). The phone's own Back button therefore leaves the site, which is a quick exit in itself. On phones, the Back link replaces the brand in the top bar, as in the design. From 600 px up, it sits above the heading.

**D-030: Layout between 600 and 899 px.** Brief 12 says that below 900 px the smoke column moves above the content. From 600 to 899 px it shows as a row: a small smoke illustration with the one line of text. Below 600 px the page uses the phone design, which has no smoke column.

**D-031: The language selector is hidden while only one language is live.** It appears automatically once a second reviewed language is added.

**D-032: There is no `<noscript>` message.** Brief 10 forbids hard-coded text in markup. Without JavaScript the page cannot work at all, and a translated `<noscript>` text cannot be chosen without JavaScript.

**D-033: Dates use British conventions in English.** "Monday 30 November at 16:45", a 24-hour clock in the device's own time zone, worked out on the device.

**D-034: The Worker entry module exports only handlers.** The Workers runtime refuses to start a Worker whose entry module exports anything other than handlers and classes. Miniflare's test harness did not catch this; running `wrangler dev` did. The shared constants moved to `worker/shared.ts`, and `tests/api/static.test.ts` now checks what the entry module exports.

**D-035: Local development secrets.** `npm run dev` and the end-to-end tests generate random secrets into `.dev.vars.e2e`, which git ignores. They are deliberately not in `.dev.vars`, because the Vitest Workers plugin would read them, which would make the API tests depend on local files.

**D-036: Size at milestone 3** (compressed): core JavaScript and CSS 16.9 KB; first load in total 82.5 KB, including fonts and the Argon2 worker; word list chunk 24 KB; English strength checker 260 KB, loaded on demand. `dist/size-report.json` is written by every build.

## Staging deployment (2026-11-29)

**D-037: First deployment to Cloudflare.** On the project account:
- the R2 bucket `moshi-blobs` was created, with a lifecycle rule `delete-after-31-days`;
- the Worker `moshi` was deployed with its Durable Object class, the R2 binding and both rate limits;
- `LOCATOR_PEPPER` and `WRAP_KEY_20261129` were created with `scripts/secrets.mjs`, and their values were never displayed.

A live test against the staging address passed:
- posting a slot and uploading a blob;
- `409` when the slot is occupied;
- one collection, decrypted correctly;
- a second collection whose response is byte-for-byte the same as for a slot that never existed;
- the blob still available during the lock, and deleted by burn;
- every security header from brief 7.4 present.

This first deployment has no static files (see O-005). The API was deployed from a temporary configuration, which differs from `wrangler.toml` only in leaving out `[assets]`.

**D-038: The deploy token.** It is a user API token named `moshi-deploy`, with Workers Scripts and Workers R2 Storage (Read and Edit) on the project account only. It is held as a network secret on the owner's personal cloud environment, which adds it to requests to `api.cloudflare.com`. It is never in any file or variable. Account Settings: Read was not offered in the new dashboard and turned out to be unnecessary, because the account ID is given to wrangler directly.

**D-039: Recommendation for O-005: deploy from GitHub Actions.** Brief 2 rule 7 and milestone 6 want every release built from the public repository with published hashes. A deploy job in public CI does exactly that: anyone can see which commit was built, the build log shows the hashes, and the job can be restricted to tagged releases. The deploy token would live as an encrypted GitHub Actions secret on the project repository. This needs the GitHub repository to exist.

**D-040: Cloudflare rewrote the live page, so there is now a check after every deployment.** The first browser test on `moshi.pw` found that Cloudflare was injecting its Web Analytics script (`static.cloudflareinsights.com/beacon.min.js`) into `index.html` for browser clients. The Content Security Policy blocked it, so it never ran. Even so, it breaks brief 2 rules 3 and 6 (no analytics; no other hosts), and it makes the served page differ from the published hash. Three measures:
1. The owner turns off Web Analytics for the zone. This setting is not part of the code, and `docs/SECURITY.md` lists it.
2. Every response now carries `Cache-Control: no-store, no-transform`, and immutable assets carry `no-transform` too. This asks intermediaries not to rewrite responses. The brief specifies `no-store`; `no-transform` is added on top of it, and takes nothing away.
3. `scripts/check-live.mjs` runs after each deployment. It fetches the page as a mobile browser would, and compares the page and every asset byte for byte with the build. It fails on any difference, on any third-party script or stylesheet, and on a wrong `Cache-Control` header. Run before the fix, it reported exactly the injected script; all assets matched.

**D-041: The public domain is `moshi.pw`.** The owner attached it to the Worker as a Custom Domain. Points to confirm before launch: WHOIS privacy (brief 13), and whether `.pw` addresses are blocked by networks that users rely on (see O-008).

**D-042: Clearer wording about which sentence opens a reply.** In owner testing, a reply was "not found" because it was collected with the new sentence carried inside it, rather than with the old sentence it was placed under. The behaviour was correct (D-028); the wording invited the mistake. Three screens now say it plainly:
- the replier's Sent up screen has a panel headed "Which sentence opens this reply" ("the sentence you both already know. Not the new one"), and the new-sentence panel is headed "After that, you both use the new sentence";
- the hint under the reply screen's checkbox says the same;
- No message waiting adds: "A reply that sets a new sentence still waits under the old sentence."

An end-to-end test now collects with the new sentence too early, and checks both the empty result and the explanation.

**D-043: The reply's Sent up screen shows "What happens next" in two numbered steps.** Owner review found that two separate panels (which sentence opens the reply, and the new sentence) still confused new users. They are replaced by one panel:
1. "Now: your contact opens this reply with the sentence you both use today."
2. "After that: you both use this new sentence for every message and reply", followed by the sentence and "Learn it now. It is not shown again."

The reply screen's checkbox now reads "Switch to a new sentence after this reply", with a hint in the same words. The Read screen's panel is headed "Your contact switched to a new sentence". This replaces the wording in D-042.

**D-044: Collecting and creating are limited to 30 a minute per address, not 5.** Decided by the owner on 2026-11-29. This changes brief 7.2 and supersedes the limit in D-021; the sharing of one counter by both actions stays. The reason is that many mobile networks put hundreds or thousands of phones behind one shared address (carrier-grade NAT). At 5 a minute, strangers on the same network would lock each other out; one person testing alone also ran into the limit within a minute. The protection given up is negligible: generated sentences carry about 90 bits and typed ones at least 2^60, so guessing through the website is hopeless at either rate. `burn`, `kill` and blob uploads stay at 20 a minute; milestone 4 will review the upload limit, because one message may need up to 10 chunks. The wait message now adds that it can be caused by people sharing a connection. The browser test now simulates a `429`; the limits themselves are tested against the Worker.

## Files (milestone 4)

**D-045: The limit for burn, kill and uploads is 60 a minute per address, not 20.** One message can need up to 10 chunk uploads, and phones on shared mobile addresses share the counter (the same reasoning as D-044). Changes brief 7.2.

**D-046: A file's type is decided by its bytes, never by its name.** JPEG, PNG, WebP and PDF are recognised by their signatures. A zip is accepted only if it is a DOCX (`word/` part), an XLSX (`xl/` part) or an ODT (`mimetype` entry). Plain text must be UTF-8 without null bytes, with a `.txt` name or the `text/plain` type. Everything else is refused, including office files with macros and password-protected PDFs, with a reason the user can act on. File names are reduced to the last path part. Control and direction-override characters are removed, the name is shortened to 120 characters, and the correct extension is added if it is missing.

**D-047: What each cleaner removes.**
- **Images** are redrawn on a canvas and encoded again in the same format; WebP becomes PNG where the browser cannot encode WebP. The browser applies the EXIF rotation while decoding, so the picture keeps its orientation. EXIF, XMP, IPTC, comments, text chunks and colour profiles are all lost. The longest side is limited to 4,096 px, to protect memory on 2 GB phones.
- **PDF** (pdf-lib, loaded on demand): the Info dictionary, document and page XMP, PieceInfo, annotation authors and dates, and the file ID are removed. Every object the document no longer reaches is then deleted, because otherwise old metadata left by incremental saves is written out again.
- **DOCX, XLSX, ODT** (fflate, loaded on demand):
  - document properties are emptied;
  - comment authors, initials and dates are removed, and the comment text is emptied, while the comments' anchors stay so the file still opens;
  - tracked-change authors and dates are removed, and the changes themselves stay;
  - the people lists are emptied, along with Excel's saved folder path, Word's template path and LibreOffice's printer settings;
  - the zip is rebuilt with a fixed date on every entry, and the ODT `mimetype` stays first and uncompressed.

  Excel table names are kept, because Excel requires them. Rejected options: SharePoint `customXml` parts are left as they are, because their schema varies and emptying them can break documents. Revision-session IDs (`w:rsid`) are left too: they are random numbers, not names.
- **Text** is passed through unchanged.

The Write screen tells the user, for each file, that visible content (faces in a photo, names written in a document) is not changed.

**D-048: `fflate` 0.8.2 is a runtime dependency.** It is about 8 KB compressed, and loaded only when an office file is attached. DOCX, XLSX and ODT files are zip archives, and the browser has no built-in way to rebuild a zip archive. `pdf-lib` 1.17.1 is named by the brief.

**D-049: Upload order, download order, and when the server copy is destroyed.**
- **Sending:** files are cleaned when chosen. On sending, each file gets a fresh 32-byte key and is uploaded chunk by chunk before the slot is posted. The slot lists every chunk id, so destroying the slot deletes the files.
- **Failed sends:** if a send fails part-way, the chunks already uploaded have no slot. The R2 lifecycle rule deletes them after 31 days.
- **Collecting:** files are downloaded and decrypted straight after the message opens, with three tries each. The server copy is destroyed only when every file has arrived (brief 3). If a file fails, the reader can press Try again within the 10-minute lock.
- **Destruction regardless:** Reply, Close and forget, and Leave now destroy the server copy whether or not the files have arrived.
- **On the reader's phone:** decrypted files are held in memory as `Blob`s, which cannot be overwritten, and are released when the page forgets the session.
- **Viewing and saving:** photos and plain text can be viewed inside the page without saving. Saving goes through a `blob:` URL that is revoked 250 ms after the download starts; some browsers fail if it is revoked in the same moment.

**D-050: Size at milestone 4** (compressed): core JavaScript and CSS 21.7 KB; first load 87.5 KB; PDF cleaner 174 KB and office cleaner 7.5 KB, each loaded only when such a file is attached.

## Simpler for first-time users (owner request, 2026-11-29)

**D-051: Plainer guidance on the main path.** The owner asked for "much better explanations for people who do not know how to use it". These additions depart from the design reference, and every safety warning the brief requires is still on screen.
- **Home:** a one-line hint under each button ("Leave a secret message for one person." and "Open a message someone left for you. You need the sentence they told you."), and a "How it works" panel in three numbered steps.
- **Posting:** "Step 1 of 2" and "Step 2 of 2" above the Write and Sentence headings. The sentence screen says what the sentence is for, and that the user must be able to tell it to their contact ("Say them out loud once…").
- **Sent up for a new message:** one "What to do now" panel in three numbered steps (tell the sentence face to face; they open the site and type it; do not open it yourself). This replaces three separate panels.
- **Collect:** the lead now starts "Someone left you a message?"
- **Reply:** the checkbox reads "Change the sentence after this reply (recommended)", and says why. The new sentence is chosen automatically and shown after sending; the editor and strength bar are folded away behind "Choose the new sentence myself".

The end-to-end tests check the new home guidance and the folded-away editor.

**D-052: Icons beside the labels (owner request).** Eighteen icons from Lucide 1.55.0 (ISC licence, `client/icons/LICENSE-lucide.txt`, also published under `/assets/`) are copied into `index.html` as inline SVG symbols, so nothing is fetched (brief 2 rule 6). Rules:
- An icon always sits beside its words, never instead of them, and carries `aria-hidden="true"`.
- Only neutral shapes are used: pen, envelope, lock, key, eye, download, paper clip, arrows, a warning triangle, and a shield on the safety link.
- Warning panels and the Read banner get a small triangle.
- File names show a picture, document or spreadsheet icon.

Button labels now sit in a `[data-label]` span, so busy states change the words without removing the icon. The icons add 1.6 KB compressed to the first load.

## Decoy sentence (milestone 5, part 1)

**D-053: How the decoy is built.** Brief 8, with one detail the brief leaves open.
- **The kill reference names the slot too.** Destroying the paired slot needs its locator as well as its kill token, because the kill endpoint is addressed by locator. The plaintext field `kill` therefore holds `"<locator>.<kill token>"`, both base64url. It travels only inside the encryption.
- **Posting order.** The client derives keys for both sentences (two Argon2id runs) and makes two kill tokens. It posts the decoy slot first (kind `0x02`, inside the encryption since D-020), then the real slot. If the real post fails, the client kills the decoy again, so a decoy is never left on its own.
- **Files** belong to the real message only. Both slots use the same `ttl`.
- **Collecting.** When either slot is collected, the client sends `kill` for the paired slot. It sends `burn` for its own slot only after that kill request has finished. So collecting the decoy sends "kill the real slot, then burn the decoy", in the order brief 8 sets.
- **What the screen shows.** The Read screen for a decoy is built by the same code as any other. A test compares the visible headings and buttons of a decoy collection and an ordinary one, and requires them to be identical.

**D-054: Rules for the decoy sentence.**
- It is generated by default and must pass the same strength checks as the real sentence. A weak decoy could be guessed, and collecting it destroys the real message. That would let an attacker delete messages, even though it would not let them read any.
- After normalisation, it must differ from the real sentence. This is checked both when the decoy is saved and when the message is sent.
- The harmless note follows the same 2,000-character limit as a message.
- The Sent up screen adds a step: "Also tell them the decoy sentence, and that it is the decoy". "Show the sentence again" reveals both sentences, each labelled.

**D-055: What a decoy cannot hide** (for THREAT-MODEL.md before launch).
- A collection of the decoy sends one extra request (`kill`) compared with an ordinary collection. A network observer sees only encrypted traffic; the operator sees a kill request on some other slot and cannot link the two slots.
- When the real message is larger than 4 KiB of plaintext (long text or many files), the two envelopes fall into different padding buckets. Anyone who could link the two slots could then tell which is the larger one; nobody can link them.
- Someone who forces a person to type a sentence, and later learns that a decoy exists, may demand the second sentence too. The decoy protects against a single forced opening, not against long coercion. The Safety screen should say this when the safety texts are reviewed.

## Usage numbers (owner request, 2026-11-30)

**D-056: Weekly totals, published at `/stats`.** The owner asked to know how many people use Moshi. This deliberately changes brief 16 ("analytics of any kind"), in the narrowest form that answers the question:
- **One Durable Object, `Stats`,** holds one row per ISO week: posted, collected, and expired unread. There are no timestamps, addresses, slot ids or user agents, and nothing per person.
- **When slots report.** A slot calls it after a successful store (posted), after the first collection (collected), and when it is destroyed at expiry without ever being opened (expired). Burned and killed slots are not counted as expired.
- **Counting is best effort.** A failure to count never affects a message.
- **Rows older than 52 weeks are deleted.**
- **`GET /v1/stats` publishes rounded figures only.** Each number is rounded to the nearest 10, and anything below 10 becomes `null`, shown as "fewer than 10", so that early, tiny numbers say little about activity. It shares the 60-a-minute limit.
- **The page `/stats`** uses the same styles, translations, neutral title, Leave now and integrity rules as the main page. It is a second page, so it sits outside brief 10's "one page at `/`". It is checked after every deployment like the main page.
- **Decoys count as messages of their own**, because the server cannot tell them apart (D-020). A message sent with a decoy counts 2 posted and 1 collected, and the page says so.
- **Why public:** Moshi has no accounts, so a private page would need a password system of its own. Publishing the numbers fits the public-good promise. Making the page private later means adding a secret to the Worker and checking it on `/v1/stats`.
- **What visitor counts exist:** Cloudflare's own server-side traffic counts (unique visitors, requests, countries) remain the source for visits. They add nothing to the page. Cloudflare Web Analytics, which injects a script, stays switched off.

`docs/TRANSPARENCY.md` now lists the weekly totals as something our code keeps.

**D-057: The numbers are private (owner decision, 2026-11-30).** This replaces the "public" part of D-056.
- `GET /v1/stats` needs `Authorization: Bearer <STATS_KEY>`. The key is a Worker secret of at least 32 characters, created by the owner in a password manager and added in the Cloudflare dashboard, so that it never passes through this project's tooling or chat.
- Comparison is constant-time: both values are hashed with SHA-256, then the digests are compared byte by byte.
- A missing or wrong key gets the uniform `404`, byte-for-byte the same as an unknown path, so the endpoint does not reveal that it exists. It shares the 60-a-minute limit.
- With the key, figures are exact; the rounding of D-056 is removed, because only the owner sees them.
- The `/stats` page asks for the key, sends it only in the header, empties the field at once, and hides the table when the page is hidden.
- If `STATS_KEY` is not set, nobody can see the numbers. Counting continues regardless.

## Delivery audit (2026-11-30)

**D-058: An open page must survive a deployment.** The audit confirmed that after every deployment, all files of the previous release return 404, because Workers Static Assets keeps only the current version. A phone that had the page open from before (phones keep tabs for days) then failed at **Lock and send up** or **Open the message**, since the Argon2id worker script was gone, and its "Generate" step failed because the word-list chunk was gone. The user saw "Something went wrong". Fixes:
- The Argon2id worker's code is built into `app.js` and started from a `blob:` URL (`worker-src 'self' blob:` is already allowed).
- The word list and the block list are loaded with the page. Core size rises from 24 KB to 65 KB compressed, inside the 150 KB budget.
- The parts that still load on demand (strength checker, PDF and office cleaners) report a failure as "Moshi was updated while this page was open… reload the page".
- A browser test loads the page, makes every `/assets/` request return 404, and then sends and opens a message.

**D-059: The collect screen's own error text.** The generic error said "Nothing was sent", which is wrong when opening a message. Collection failures now say "The message could not be opened on this phone. Nothing was destroyed. Please try again."

**Correction to D-058.** The deploy logs show that the Argon2id worker file kept the same name (`kdf.6FRFFMHO.js`) in every release on 2026-11-29. Pages left open therefore did not lose it. Only the word-list chunk changed name (at 20:31), which broke sentence suggestion on the sender's side. The D-058 changes stand as prevention, but they were not the main cause of the failed deliveries. An earlier comparison had built the old release in a different folder, which changes esbuild's file names, and so wrongly suggested otherwise.

**D-060: Hashed assets are cached again.** The immutable-cache rule expected hexadecimal hashes. esbuild uses 8-character base32 (for example `app.Q7TOSYYO.js`), so every asset was served `no-store` and phones downloaded everything on every visit. The rule now matches `[A-Z0-9]{8}`, and an API test checks the header.

**D-061: Sending survives a lost answer.** Two changes:
- **Counting no longer sits in the reply's path.** Weekly counting runs through `ctx.waitUntil`, after the response, so it can no longer delay or fail a store or a collection.
- **The client retries a slot `POST` after a network failure or a 5xx**, up to three tries. If a retry finds the slot occupied, the first attempt was in fact stored and its answer was lost, so that counts as success. Blob uploads are retried the same way; a lost upload only leaves an unlisted chunk, which the 31-day rule deletes.

A browser test drops the first answer and checks that the message is delivered.

**D-062: Typing mistakes are caught on the phone before any attempt.** Suggested sentences are 7 words from the EFF list, so the collect screen can check what was typed:
- **Stray punctuation is cleaned.** When all 7 words are list words once stray punctuation is removed, the cleaned form is tried first. This covers a full stop from a double space, a final full stop, commas and curly quotes. If that finds nothing, exactly what was typed is tried. A miss opens and destroys nothing.
- **Suspect words are questioned.** When most words are list words but some are not, or the count is not 7, the page lists them, with the closest list word ("Did you mean ‘freckled’?"), and makes no attempt. Pressing Open again tries the text exactly as typed.
- **Sentences the person chose are left alone.** These are sentences where fewer than 4 words are list words.
- **The typed text now stays in the field after a miss**, so it can be compared with what the sender said. Leave now, Done and Close and forget still clear it.
- **No change to the protocol.** The normalisation rule (6.1) is unchanged for sentences the person types themselves.

**D-063: Changing the sentence after a reply is off by default (owner decision, 2026-11-30).** This changes brief 3 (Reply, step 3). The checkbox reads "Also change the sentence after this reply". Its hint says that it is safer if someone may have learned the sentence, but that both people must then remember a new one. In testing, the default-on switch was a leading cause of "No message waiting": the new sentence was shown once, after sending, and was easily lost. For people under stress, losing contact is the worse failure.

**D-064: A message can be reopened within its 10-minute lock (owner decision, 2026-11-30).** This changes brief 7.1 ("every later GET returns 404").
- **Server.** After the first opening, a `GET` with the same locator returns the envelope again until the lock ends. Burn, kill or the end of the lock destroys the slot as before. Only the first opening is counted.
- **Client.** The client no longer burns as soon as the files arrive. Close and forget, Reply and Leave now still burn at once; Leave now uses a `keepalive` request, so the burn survives the page being left. Reloading or closing the page (`pagehide`) clears memory but keeps the server copy, so a page lost by mistake can be reopened.
- **Cost.** For up to 10 minutes after the first opening, anyone else who knows the sentence can also read the message. Such a person could equally have opened it first, so the added exposure is small. The Read banner, the collect screen and the Sent up step now say plainly that a message is destroyed when closed, or 10 minutes after first opening, and that it can be reopened within that time.
- **Decoys.** The decoy pairing is unchanged: opening either sentence kills the other slot at once.
