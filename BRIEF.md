# Moshi: build brief

Moshi is a website for sending a secret message to one person. The sender writes a message, locks it with a long sentence that both people know, and leaves it on the site for a set time. The recipient opens the site, types the sentence, reads the message once, and may reply. The message is destroyed when it is collected or when its time runs out.

Moshi means smoke in Kiswahili. A message rises, the one who knows the sentence reads it, and it is gone.

Moshi is a public good. It has no accounts, no adverts, no tracking and no paid tiers. The code is open source.

This brief is the specification. Where it states a decision, build to it. Where something is not covered, choose the option that keeps less data, sends less over the network and adds less code, and record the choice in `DECISIONS.md`.

## 1. Who it is for

Moshi is used most by people whose safety depends on what they say staying private:

- lesbian, gay, bisexual, transgender and queer people in countries where they are pursued by the state, by vigilantes or by their own families;
- activists, organisers and human rights defenders who need to pass on information and documents;
- journalists and their sources.

Its public face is an ordinary privacy tool that anyone might use. Nothing in the name, the domain, the page title, the favicon or the copy may suggest which communities it serves, because a visit to a site known as "the tool for queer people" is itself dangerous.

Design for the person at greatest risk:

- a cheap Android phone, often shared or inspected by others;
- a slow or expensive mobile connection;
- a reader whose first language may not be English;
- a phone that may be taken and searched, by force, at any time.

## 2. Non-negotiable rules

1. The sentence never leaves the user's device. Neither does the message in readable form.
2. All encryption and decryption happen in the browser. The server only ever sees encrypted data.
3. The server stores nothing that identifies a person: no accounts, no IP addresses, no cookies, no analytics, no request logs written by our code, no third-party scripts, fonts or images.
4. Nothing is written to the user's device: no localStorage, sessionStorage, IndexedDB, cookies, service workers or installable app.
5. Every message is destroyed when it is collected or when its time ends, whichever is first. The longest time is 30 days.
6. The site makes no request to any host other than its own, with one exception: the Leave now button navigates the tab to a neutral public site.
7. Every security-relevant line of code is in the public repository, and every release is published with SHA-256 hashes so that anyone can check what is being served.
8. No contact with the owner's existing identities. Section 13 sets out the separate accounts this project uses. Never use any credential, account, email address, name or domain linked to the owner's other work, and never write the owner's name into the code, commits, documentation or configuration.

## 3. What the site does

### Post a message

1. The user writes a message of up to 2,000 characters and may attach files (section 9).
2. The user chooses how long it stays: 10 minutes, 1 hour, 1 day, 1 week or 30 days. The default is 1 day.
3. The user chooses the sentence. By default, the site generates one (section 7.6). The user may type their own instead, and the site refuses it if it is weak.
4. Optionally, the user adds a decoy sentence and a harmless note (section 8).
5. The browser locks the message and sends it to the server. The confirmation screen shows when it will be destroyed and tells the user to give the sentence to the other person face to face. There is no link to share.

### Collect a message

1. The user types the sentence. Capital letters and extra spaces are ignored.
2. The browser derives the keys, which deliberately takes a few seconds, then fetches and decrypts the message.
3. The browser downloads and decrypts any files, then tells the server to destroy the message.
4. The message is shown once. It disappears when the page is closed, when the user taps Close and forget, or when the user taps Leave now. It is hidden whenever the user switches to another app or tab, and shown again on return.

### Reply

1. From the message screen, the user writes a reply and chooses how long it stays.
2. The reply is locked with the same sentence and placed in the same slot, so that the other person collects it with the sentence they already know.
3. By default, the reply also carries a new sentence for the next message. The new sentence travels inside the encrypted reply. The next message is then posted under the new sentence.

### When nothing is found

If no message is waiting under a sentence, the site shows the same screen whether the message was never there, has already been collected, has expired, or the sentence is wrong. The server's responses for these cases must be identical in status, body, headers and approximate timing.

### Known behaviour

The sender must not collect their own message, because collecting it destroys it. The confirmation screen says so in plain words.

## 4. Threat model

### Protected against

- **Theft of the server's data.** An attacker who copies all stored data, including the database, object storage and backups, obtains only ciphertext wrapped in a second server-side layer, indexed by keyed hashes. To read any message they must also steal the server secrets and then guess the sentence offline at the cost of Argon2id per guess.
- **A curious or compelled operator.** The operator cannot read messages, cannot tell who sent or collected them, and cannot link two messages to the same person.
- **Network observers between the user and the site.** TLS protects the traffic, and the encrypted content would remain unreadable even if TLS failed.
- **Guessing over the network.** Rate limits and the Argon2id cost make online guessing slow.
- **A phone searched later.** Nothing is stored on the device, no app is installed, and the page title, address and favicon are neutral.

### Not protected against, stated openly on the site

- A phone or computer that is already infected or watched while the user types.
- Someone who learns the sentence. They can read the message and can also write back as if they were the contact. The check-word habit and changing the sentence after every reply limit this.
- An internet provider seeing that a device visited the site. The Tor onion address (section 11) addresses this.
- Screenshots and photographs of the screen.
- A server that has been taken over and serves altered code. The open-source repository, published release hashes and the offline client (section 10) reduce this risk.

## 5. Architecture

### Hosting

- **Cloudflare**, on a new account created only for this project (section 13).
- One **Cloudflare Worker** that serves both the static client (Workers Static Assets) and the API under `/v1/`.
- **Durable Objects with SQLite storage**: one object per message slot. Each object holds at most one message, enforces single collection atomically, and uses an alarm to destroy the message at expiry.
- **R2** for encrypted file contents, with a lifecycle rule that deletes every object 31 days after upload as a backstop.
- No KV, D1, Queues, Analytics Engine, Logpush, Tail Workers or Workers Logs.

### Languages and libraries

- **Client:** TypeScript compiled to plain JavaScript with no framework. Build with esbuild. Total client JavaScript and CSS, excluding the Argon2 WebAssembly, must stay under 150 KB compressed.
- **Server:** TypeScript on Cloudflare Workers.
- **Cryptography libraries, pinned to exact versions and bundled:**
  - `hash-wasm` for Argon2id;
  - `@noble/ciphers` for XChaCha20-Poly1305;
  - the browser's Web Crypto API for AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256, SHA-256 and random numbers.
- No other runtime dependency without an entry in `DECISIONS.md` that justifies it.

### Repository layout

```
/client        static site: HTML, CSS, TypeScript, fonts, word lists, translations
/crypto        shared crypto module used by the client, with test vectors
/worker        Worker entry, API routes, Durable Object class
/offline       build script that produces the single-file offline client
/docs          SECURITY.md, THREAT-MODEL.md, RELEASES.md, transparency page source
/tests         unit, integration and end-to-end tests
DECISIONS.md   every choice not fixed by this brief
wrangler.toml
```

The licence is AGPL-3.0 for the whole repository.

## 6. Cryptography

All constants below form protocol version 1. Any change to them creates version 2. The version byte in each envelope allows old and new versions to exist side by side.

### 6.1 Normalising the sentence

1. Apply Unicode NFKC normalisation.
2. Convert to lower case with `toLowerCase()`, using no locale.
3. Replace every run of whitespace with a single space.
4. Trim spaces at both ends.

Do nothing else. Punctuation, accents and word order all count.

### 6.2 Deriving the keys

```
salt   = first 16 bytes of SHA-256("moshi/v1/argon2id")
master = Argon2id(password = UTF-8(normalised sentence), salt,
                  iterations = 3, memory = 65536 KiB, parallelism = 1, length = 32)

locator   = HKDF-SHA-256(ikm = master, salt = empty, info = "moshi/v1/locator",   length = 32)
key_a     = HKDF-SHA-256(ikm = master, salt = empty, info = "moshi/v1/xchacha",   length = 32)
key_b     = HKDF-SHA-256(ikm = master, salt = empty, info = "moshi/v1/aesgcm",    length = 32)
burn      = HKDF-SHA-256(ikm = master, salt = empty, info = "moshi/v1/burn",      length = 32)
```

The salt is fixed because the recipient must derive the same keys knowing only the sentence. The protections against precomputed guessing are the Argon2id cost, the sentence-strength rules in section 7.6, and the server pepper in section 6.5.

Run Argon2id in a Web Worker so that the page stays responsive, and show a progress state. On a low-cost Android phone with 2 GB of memory, the derivation must finish in under 6 seconds. Measure this on a real device and record the result in `DECISIONS.md`.

### 6.3 The plaintext

The plaintext is UTF-8 JSON:

```json
{
  "v": 1,
  "text": "the message",
  "files": [{ "blob": "base64url id", "name": "file.pdf", "type": "application/pdf", "size": 12345, "chunks": 1, "key": "base64url 32-byte file key" }],
  "next_sentence": "optional new sentence for the next message",
  "kill": "optional base64url kill token of the paired real or decoy slot"
}
```

No timestamps, time zones, device details or language settings go in the plaintext.

### 6.4 Padding and encryption

1. Prefix the plaintext with its length as 4 bytes, big-endian.
2. Pad with zero bytes to the smallest of these sizes that fits: 4 KiB, 16 KiB, 64 KiB.
3. Encrypt with XChaCha20-Poly1305 using `key_a` and a random 24-byte nonce.
4. Encrypt the result with AES-256-GCM using `key_b` and a random 12-byte nonce.
5. Use the 2-byte header as additional authenticated data in both steps.

The envelope is:

```
version (1 byte, 0x01) | kind (1 byte: 0x01 message, 0x02 decoy) | nonce_a (24) | nonce_b (12) | ciphertext
```

Encode it in base64url for transport.

### 6.5 What the server stores

The client sends `locator` in the request path. The server never stores it. The Worker computes:

```
slot_id = HMAC-SHA-256(key = LOCATOR_PEPPER, data = locator), as lowercase hex
```

and routes to the Durable Object `idFromName(slot_id)`. `LOCATOR_PEPPER` is a Worker secret. An attacker who steals the stored data without the pepper cannot test a guessed sentence against it.

Before storing an envelope, the Durable Object wraps it with AES-256-GCM under a server key, `WRAP_KEYS[current]`, read from a Worker secret. It stores `{ kid, iv, wrapped }`. Wrap keys are rotated every 30 days, and a retired key is deleted 31 days after rotation, so that any copy of stored data older than that becomes unreadable even with every secret. `docs/SECURITY.md` documents the rotation procedure step by step.

Each slot record holds only:

- the wrapped envelope;
- `burn_hash` = SHA-256(burn);
- `kill_hash` = SHA-256(kill token), where a kill token is 32 random bytes generated by the sender for each slot;
- the list of blob ids;
- `expires_at`;
- `opened_at`, which is empty until the first collection.

### 6.6 Memory hygiene in the browser

- Keep keys as non-extractable `CryptoKey` objects wherever Web Crypto allows it.
- Overwrite `Uint8Array` buffers holding the master key, keys, sentences and plaintext with zeros as soon as they are no longer needed.
- Never put a sentence, key or plaintext in the URL, the page title, the console, an error report or any storage.

## 7. API

All endpoints are under `/v1/`. Bodies are JSON. The `{locator}` path parameter is the 32-byte locator in base64url.

| Method and path | Body | Result |
|---|---|---|
| `POST /v1/slots/{locator}` | `envelope`, `burn_hash`, `kill_hash`, `ttl`, `blobs` | `201` if stored. `409` if the slot is already occupied. |
| `GET /v1/slots/{locator}` | none | `200` with `envelope` on the first collection. `404` in every other case. |
| `POST /v1/slots/{locator}/burn` | `burn` | `204` always. Destroys the slot and its blobs if the token matches. |
| `POST /v1/slots/{locator}/kill` | `kill` | `204` always. Destroys the slot and its blobs if the token matches. |
| `POST /v1/blobs` | encrypted chunk, raw bytes | `201` with `blob` id (128 random bits, base64url). |
| `GET /v1/blobs/{blob}` | none | `200` with the bytes, or `404`. |

### 7.1 Rules

- `ttl` must be one of 600, 3600, 86400, 604800 or 2592000 seconds. Reject anything else.
- **First collection locks the slot.** On the first `GET`, the Durable Object sets `opened_at` and schedules destruction 10 minutes later. Every later `GET` returns `404`. A `burn` destroys it at once. This lets a reader on a weak connection finish downloading files, and stops anyone else collecting the same message.
- **Expiry.** A Durable Object alarm at `expires_at` destroys the slot and deletes its R2 objects.
- **Destruction** deletes the SQLite rows, clears the Durable Object's storage with `deleteAll()`, and deletes every listed R2 object.
- **Uniform failure.** A `404` from a slot endpoint must not reveal whether the slot was empty, opened, expired or never existed. Add 50 to 150 ms of random delay to every slot response, success or failure.
- **CORS.** Allow `*` on `/v1/` for `GET` and `POST` with `Content-Type`, so that the offline client works from a local file. The API uses no cookies or credentials, so this is safe.
- **Size limits.** Envelopes up to 64 KiB plus encoding overhead. Blob chunks up to 1 MiB. Up to 10 chunks per message.

### 7.2 Rate limits

- Use the Workers Rate Limiting binding keyed on the connecting IP address, which is used only in memory by Cloudflare's counter and never stored by our code.
- `GET /v1/slots/*`: 5 requests per 60 seconds per IP. Return `429`, and the client shows "Please wait a few minutes before trying again."
- `POST` endpoints: 20 requests per 60 seconds per IP.
- Turn off Bot Fight Mode and challenge pages for this zone, because they block Tor users and people on shared mobile connections.

### 7.3 Logging

- Our code never calls `console.log` or any other logging with request data.
- `wrangler.toml` turns observability and logs off.
- No Web Analytics, no Zaraz, no third-party integrations.
- `docs/TRANSPARENCY.md` states plainly what Cloudflare itself can see (IP addresses at the edge, request volumes) and what our code keeps (nothing that identifies anyone).

### 7.4 Security headers on every response

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
X-Content-Type-Options: nosniff
Cache-Control: no-store
```

Static assets may be cached, with immutable hashed file names. `index.html` is never cached.

### 7.5 Subresource integrity

Every script and stylesheet in `index.html` carries an `integrity` attribute.

### 7.6 Sentence strength

- **Generated sentence (default):** 7 words chosen with `crypto.getRandomValues` from a list of 7,776 words, giving about 90 bits. Use the EFF large word list for English. For each other language, a list of 7,776 common, unambiguous words is compiled and checked by native speakers, and stored at `/client/wordlists/<code>.txt`. Until a language has a checked list, the sentence screen offers a generated sentence in English and states plainly that it is in English.
- **Typed sentence:** may be in any language and must have at least 6 words. For English, it must also reach an estimated strength of at least 2^60 guesses, using `@zxcvbn-ts/core` with its English dictionaries, loaded only on the sentence screen. Reject any sentence that matches a bundled list of common quotations, proverbs, song lines and religious verses, compiled for every live language.
- The meter shows Weak, Fair or Strong in words, together with a filled bar.

## 8. Decoy sentence

The sender may add a decoy sentence and a harmless note.

1. The client creates two slots: the real slot under the real sentence, and a decoy slot under the decoy sentence.
2. Each slot has its own random kill token. The real plaintext carries the decoy's kill token, and the decoy plaintext (kind `0x02`) carries the real slot's kill token.
3. Collecting with the decoy sentence shows only the harmless note. In the background, it sends `kill` for the real slot, then `burn` for the decoy. Nothing on screen differs from an ordinary collection.
4. Collecting with the real sentence shows the real message and kills the decoy slot.
5. Both slots use the same `ttl`.

## 9. Files

- Up to 10 MiB in total per message. Allowed types at launch: JPEG, PNG, WebP, PDF, plain text, DOCX, XLSX and ODT.
- **Hidden details are removed in the browser before encryption:**
  - images are redrawn onto a canvas and re-encoded, which removes EXIF, GPS and camera data;
  - PDFs have their Info dictionary and XMP metadata cleared with `pdf-lib`;
  - DOCX, XLSX and ODT have their core, app and custom properties replaced with empty values, and comments and tracked-change author names removed;
  - other types are refused.
- The Write screen tells the user that names, places and device details are removed. Where removal cannot be guaranteed, for example text inside the document that names people, the screen says so.
- Each file gets its own random 32-byte key, stored in the encrypted plaintext. Files are split into 1 MiB chunks. Each chunk is encrypted with the same two-layer scheme as the message, with the file key expanded by HKDF into two layer keys and the chunk index in the additional authenticated data.
- Blobs are uploaded before the slot is posted, and their ids are listed in the slot record so that destruction deletes them.
- On the Read screen, saving a file to the device is a deliberate action, with a warning that the saved copy stays after the page closes. Files are handed to the browser with a `blob:` URL that is revoked immediately afterwards.

## 10. Client behaviour

### Safety features on every screen

- **Leave now** is always visible. It clears every in-memory value, replaces the current history entry, and navigates the tab with `location.replace` to `https://www.bbc.com/weather`. Pressing the Escape key twice within one second does the same.
- **Neutral identity in the browser:** the page title is "Notes" on every screen, the favicon is a plain neutral shape, and the address bar shows only the domain. All screens live in one page at `/` with no path, query or hash changes, so history holds a single entry.
- **Hide on switch:** on `visibilitychange` to hidden, the message and any typed text are hidden behind a plain cover. They return when the page is visible again.
- **No help from the browser:** every text field has `autocomplete="off"`, `autocorrect="off"`, `autocapitalize="off"` and `spellcheck="false"`. Spell-check services can send typed text to the cloud.
- **Copying:** the Copy the text button warns that clipboard history apps may keep a copy.
- **No storage:** if the page is reloaded, everything is gone. This is intended.

### Offline client

The `/offline` build produces a single self-contained `moshi.html` file with all code, fonts and word lists inlined, which calls the API at the production domain. It is published with each release, alongside its SHA-256 hash. The Safety screen and `docs/RELEASES.md` explain how to save it, check its hash once, and use it instead of the website.

### Languages

- Every string lives in `/client/i18n/<code>.json`. No text is hard-coded in markup or scripts. `en.json` is the source.
- English source text uses plain vocabulary and short sentences, with no idioms, irony or metaphor that the meaning depends on, so that it translates cleanly.
- Strings whose keys begin with `safety.` are safety-critical: the Safety screen, every warning, the decoy explanation and the Leave now label.
- **Languages and order of release:**
  1. At launch: English, Kiswahili, French, Spanish, Portuguese and Arabic.
  2. Second wave: Amharic, Tigrinya, Hausa, Yoruba, Igbo, Somali, Oromo, Zulu, Xhosa, Shona, Luganda, Kinyarwanda, Lingala, Wolof, Twi and Malagasy, in the order the owner sets.
  3. Third wave: Quechua, Guarani, Aymara and Dutch.
- Portuguese reviewers must check every string for readers in Brazil, Mozambique and Angola. Where wording must differ, ship `pt-BR` and `pt` as separate files.
- Arabic gets a full right-to-left layout, with `dir="rtl"` on the document and mirrored spacing, alignment and progress direction. The smoke rises in the same direction in every layout.
- The language selector lists each language in its own name and script.
- The default language comes from `navigator.languages`, read in the browser only. It falls back to English when the phone's language is not live yet. The choice is held in memory only and is not remembered.

### Translation workflow

1. `scripts/translate.ts` reads `en.json` and sends its strings, and nothing else, to the Google Cloud Translation API, one target language at a time. It writes the results to `/client/i18n/drafts/<code>.json` with `"status": "machine-draft"`.
2. `scripts/translate.ts` runs only on a developer's machine at build time, with the key in the environment variable `GOOGLE_TRANSLATE_API_KEY`. It is never part of the client or the Worker, and no user content can ever reach it.
3. A native-speaker reviewer from the communities Moshi serves corrects the draft. A digital-safety organisation then checks every `safety.` string a second time. The reviewed file goes to `/client/i18n/<code>.json` with `"status": "reviewed"`, the review date and the reviewing organisation's role. No individual reviewer's name appears.
4. `/client/i18n/glossary.md` fixes the translation of the product's own terms (sentence, check word, decoy sentence, Leave now, sent up, collect) with a short explanation of each for translators.
5. The build fails if any language offered in the selector is not `"reviewed"`, or if any key in `en.json` is missing from it.
6. The live site never uses any translation service, widget or script.

### Browser translation is switched off

Built-in browser translators may send the page's text, including a decrypted message, to their maker's servers. Moshi offers its own languages and blocks browser translation entirely:

- `<html translate="no">` on the document;
- `<meta name="google" content="notranslate">` in the head;
- `translate="no"` and `class="notranslate"` repeated on the message display, every text field and every file name, as a second layer.

The Safety screen tells readers, in their own language, which languages Moshi offers and that they should not translate Moshi with their browser or a translation app. Confirm by hand, at each release, that Chrome for Android, Chrome for desktop, Edge, Samsung Internet and Safari for iOS offer no translation on any screen, and record the result in `docs/RELEASES.md`.

### Accessibility and performance

- WCAG 2.2 AA. Real buttons, links, labels and inputs. Visible focus. Touch targets at least 44 px. Text contrast at least 4.5:1.
- Works on Chrome for Android 100 and newer, Samsung Internet, Firefox, Safari for iOS 16 and newer, and Tor Browser in its Safer mode where WebAssembly is allowed. If WebAssembly is blocked, show a clear message explaining that Moshi needs it and how to allow it for this site.
- First load under 400 KB in total, including fonts and the Argon2 WebAssembly, over a 3G connection.

## 11. Tor onion service

A Tor onion address is required before public launch.

- Run it on a small separate server rented with the project identity, in a jurisdiction chosen with legal advice.
- The server runs Tor and a minimal reverse proxy. It serves the same release build of the static client and forwards `/v1/` to the Worker's public address.
- The proxy keeps no access logs.
- The onion address is shown on the Safety screen and in the repository.
- `docs/ONION.md` holds the configuration and a step-by-step setup, so that the service can be rebuilt from scratch.

## 12. Design

The approved screen designs are in `design-reference/`. There is one HTML file per screen for phones (390 px wide) and one per screen for computers (files beginning `Desk`). They are a visual reference only: rebuild them in the client's own HTML and CSS. Do not copy their markup, and do not use their Google Fonts links.

### Screens

| Screen | Purpose |
|---|---|
| Home | Post or collect. Language selector. Link to the safety page. |
| Read this first if you are at risk | What Moshi protects and what it does not hide. Three safe habits. Onion address. |
| Write the message | Message, files, time before destruction. |
| Choose the sentence | Generated or typed sentence, strength meter, two rules, link to the decoy. |
| Add a decoy sentence | Decoy sentence and harmless note. |
| Sent up | Destruction time, instruction to share the sentence face to face, warning not to collect one's own message. |
| Collect a message | Sentence field and an explanation that it can be opened only once. |
| Read once | The message, files, reply, close and forget. |
| Reply | Reply, time, new sentence for next time. |
| No message waiting | The same screen for every failure case. |

### Visual identity

- **Fonts**, all self-hosted as WOFF2 and subset to the characters each language needs:
  - Latin-script languages: Fraunces, weights 500 and 600, for headings and the brand name; Figtree, weights 400, 500 and 700, for body text and controls; Spline Sans Mono, weights 400 and 500, for sentences;
  - Arabic: Noto Kufi Arabic for headings and Noto Sans Arabic for body text and sentences;
  - Amharic and Tigrinya: Noto Serif Ethiopic for headings and Noto Sans Ethiopic for body text and sentences;
  - wherever a Latin font lacks a character a language needs, such as Yoruba letters with dots below and tone marks, Noto Sans or Noto Serif in the matching style supplies it.
  - A glyph-coverage test (section 14) decides which font serves which language. Do not assume coverage.
- **Colours:**

| Role | Value |
|---|---|
| Ground | `#E6EEF0` |
| Panel | `#FFFFFF` |
| Text | `#1D2F3A` |
| Secondary text | `#4B6470` |
| Primary action and links | `#1F5F6B` |
| Primary action pressed | `#143F47` |
| Field border | `#6F8C94` |
| Warning text | `#8A2F3B` |
| Warning panel | `#FBE9E4` |
| Smoke, darkest to lightest | `#7FA3AC`, `#A9C3CA`, `#C4D6DB`, `#CFDEE2`, `#D6E3E6`, `#DBE6E9` |

- **Shapes:** panels have 18 px radius, fields 14 px, and buttons are fully rounded pills 56 px high. Panels have no borders.
- **Motif:** tufts of smoke made of overlapping circles, larger and darker at the bottom and smaller and paler as they rise. A small petrol-coloured tuft is the brand mark beside the word Moshi and marks each screen heading. A trail of faint puffs runs down the left edge of the content column. The home and Sent up screens carry a larger illustration. All smoke graphics are inline SVG with `aria-hidden="true"`.
- **Layout:** on phones, a single column with the trail on the left. On computers, a top bar with the brand and Leave now, and below it two columns: the smoke illustration with one line of text on the left, and the screen content on the right at a comfortable reading width of no more than 620 px. Below 900 px wide, the smoke column moves above the content.
- **Motion:** none, apart from a slow fade of the smoke as a message is sent up, which is removed when `prefers-reduced-motion` is set.

## 13. Accounts and separation from the owner's other work

The owner creates the accounts. Claude Code never creates or signs into accounts.

1. A new email address for the project, with a provider unconnected to the owner's existing domains, protected by two-factor authentication.
2. A new GitHub organisation or account for the public repository, registered with that email.
3. A new Cloudflare account registered with that email, with two-factor authentication. It holds the Worker, the Durable Objects, R2 and the domain. The domain is registered with redacted contact details and with an ordinary-looking name that does not suggest the communities Moshi serves.
4. A Google Cloud project registered with the project email, with only the Cloud Translation API switched on and an API key restricted to that API. The owner gives it to Claude Code as `GOOGLE_TRANSLATE_API_KEY` when translation drafts are needed. It is never written into any file.
5. One Cloudflare API token, scoped to this account only, with permission to edit Workers, Durable Objects, R2 and the zone's DNS and WAF settings. The owner gives it to Claude Code as the environment variable `CLOUDFLARE_API_TOKEN`. It is never written into any file.

Claude Code must:

- set the repository's local Git identity to the project's name and email (`git config user.name "Moshi"` and `git config user.email "<project email>"`), never a personal one;
- keep secrets out of the repository, and add `.dev.vars`, `.env` and similar files to `.gitignore` before the first commit;
- create the Worker secrets `LOCATOR_PEPPER` and `WRAP_KEYS` with `wrangler secret put`, generating values with a cryptographically secure generator, and never print or log them;
- write nothing about the owner, other projects or other domains anywhere in the repository.

## 14. Testing

- **Crypto test vectors.** `crypto/vectors.json` holds fixed sentences, the expected normalised forms, master keys, locators, sub-keys and envelopes for fixed nonces. Tests run them in Node and in a real browser.
- **Normalisation tests,** including mixed case, tabs, non-breaking spaces, full-width characters and Arabic and Kiswahili text.
- **API tests** with Miniflare covering posting, the single collection, the 10-minute lock, burn, kill, expiry by alarm, the occupied-slot conflict, uniform `404` responses, rate limits and blob deletion.
- **End-to-end tests** with Playwright on Chromium, Firefox and WebKit, plus an Android emulator profile, covering post, collect, reply, new sentence, decoy, files, Leave now and hide on switch.
- **Leak tests.** Intercept every network request during the end-to-end runs and fail if any request body, URL or header contains the sentence, the plaintext, any derived key, or any host other than the site's own.
- **Storage tests.** After each flow, assert that localStorage, sessionStorage, IndexedDB, cookies and Cache Storage are empty and that no service worker is registered.
- **Header tests** for every response in section 7.4.
- **Performance check** of the key derivation on a real low-cost Android phone, recorded in `DECISIONS.md`.
- **Language tests.** Every key in `en.json` exists in every live language file. Every live language is marked reviewed. Every character in every live language file and word list exists in the font assigned to it. Screenshots of every screen in Arabic confirm the right-to-left layout. The document carries `translate="no"` and the `notranslate` meta tag on every screen.
- **Translation script test.** It sends only the strings in `en.json` and fails if run without an explicit target language.

## 15. Milestones

Complete each milestone, with its tests passing, before starting the next.

1. Crypto module with test vectors.
2. Worker API, Durable Object, expiry, burn and kill, with API tests.
3. Client for messages only, phone and computer layouts, English.
4. Files with removal of hidden details.
5. Decoy sentence, Leave now, hide on switch, browser translation switched off, the translation script, and every launch language that has passed review.
6. Offline client, reproducible build, release hashes and `docs/RELEASES.md`.
7. Tor onion service and `docs/ONION.md`.
8. Hardening: dependency audit, a written self-review against this brief and the OWASP ASVS level 2 checklist, and `docs/SECURITY.md` with a contact for reporting vulnerabilities.

Public launch also requires two things outside the code, which the owner arranges: an independent security audit of the crypto module, the client and the Worker, and testing with organisations that already give digital-safety support to the communities in section 1.

## 16. Out of scope

Accounts, sign-in, notifications, contact lists, read receipts, group messages, mobile apps, browser extensions, payments, analytics of any kind, and any feature that requires the server to know who a user is.

## 17. Definition of done

- Every rule in section 2 holds and is covered by a test.
- All tests pass in continuous integration on the public repository.
- The live site and the onion address serve the same release, and its hashes are published.
- The screens match the design reference on a 390 px phone and a 1280 px computer screen.
- `docs/` contains SECURITY.md, THREAT-MODEL.md, TRANSPARENCY.md, RELEASES.md and ONION.md, all in plain English.
