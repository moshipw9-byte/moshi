# Security

This document explains how Moshi protects messages on the server, and how the operator looks after the server secrets. For what Moshi protects against, and what it does not, read `THREAT-MODEL.md`.

## Reporting a vulnerability

A contact address for reports will be published here before public launch (milestone 8). Until then, do not report security problems in public issues.

## The two layers of protection on the server

1. **The locator is never stored.** The browser sends a 32-byte `locator`, derived from the sentence. The Worker turns it into `slot_id = HMAC-SHA-256(LOCATOR_PEPPER, locator)` and uses that to find the slot. Someone who copies the stored data without the pepper cannot check a guessed sentence against it.
2. **The envelope is wrapped.** Before it stores an envelope, the slot's Durable Object encrypts it again with AES-256-GCM under the current wrap key. It stores the key identifier (`kid`), a random 12-byte IV and the wrapped bytes.

Neither layer replaces the encryption in the browser. They exist so that a stolen copy of storage is useless on its own.

## Secrets

| Secret | Contents | Changes |
|---|---|---|
| `LOCATOR_PEPPER` | 32 random bytes, base64url | Never. Changing it makes every waiting message unreachable. |
| `WRAP_KEY_<yyyymmdd>` | 32 random bytes, base64url. The date is the day the key was created. | A new key every 30 days. Each retired key is deleted 31 days after its replacement is created. |

The Worker treats the `WRAP_KEY_` secret with the latest date as the current key. It uses that key to wrap new messages. It uses older keys only to unwrap messages that were stored before the rotation.

**Rules for secrets**

- Secrets are created only by `scripts/secrets.mjs`. The script takes random bytes from the operating system and passes them straight to `wrangler secret put`. It never prints them, and never writes them to a file, the clipboard or the shell history.
- Nobody, including the operator, ever reads a secret's value. Cloudflare does not show secret values once they are set, and Moshi's procedures never need them.
- Secrets never appear in the repository, in `wrangler.toml`, in `.dev.vars` or in CI logs.

## The private numbers page

`/stats` shows the weekly totals (D-056) only to someone who has `STATS_KEY`. Without the key, `/v1/stats` answers exactly like an unknown address.

- The owner creates the key in their own password manager: a random password of at least 32 characters, stored only there.
- The owner adds it in the Cloudflare dashboard: Workers & Pages → moshi → Settings → Variables and Secrets → Add → type **Secret**, name `STATS_KEY`.
- To change the key, add a new value under the same name. The old key stops working at once.
- To withdraw all access, delete the secret.

The key is sent only in a request header, never in an address. The page empties the field as soon as the key has been used.

## Wrap key rotation, step by step

You need `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set in your terminal.

**Every 30 days**

1. Check the current state:
   ```
   node scripts/secrets.mjs status
   ```
   The current key shows "current; rotate on or after …".
2. On or after that date, create the new key:
   ```
   node scripts/secrets.mjs rotate
   ```
   This adds `WRAP_KEY_<today>`. Cloudflare deploys a new version of the Worker with the extra secret. The Worker wraps new messages with the new key from then on.
3. Check the result:
   ```
   node scripts/secrets.mjs status
   ```
   The new key shows as current, and the old one shows "retired; delete on or after …".

**31 days after each rotation**

4. Delete the retired key:
   ```
   node scripts/secrets.mjs retire <yyyymmdd>
   ```
   The script refuses if the date is too early, or if the key is still the current one. Wrangler asks you to confirm.

**Why 31 days.** The longest a message can stay is 30 days. A key retired 31 days ago can no longer protect any message that is still live. Once it is deleted, any copy of the stored data from before the rotation is unreadable, even to someone who holds every remaining secret.

**If a key is lost or deleted too early.** Messages wrapped under that key cannot be read. When someone tries to collect one, the slot destroys itself and returns the ordinary "No message waiting" response. Nothing else breaks.

**If a secret is exposed.** Rotate at once with `rotate`. Then retire the exposed key as soon as you accept that the messages wrapped under it will be lost; that can be straight away. If `LOCATOR_PEPPER` is exposed, every message stored so far stays protected by its sentence and the Argon2id cost. Replacing the pepper means deleting the Worker's slots and starting again. Announce this on the transparency page.

## Cloudflare setup

`scripts/provision.sh` creates the R2 bucket, adds the lifecycle rule (every object is deleted 31 days after upload), deploys the Worker and creates the secrets.

### Zone settings (in the dashboard, once the domain is added)

- Security → Bots: **Bot Fight Mode off**. Brief 7.2: it blocks Tor users and shared mobile connections.
- Security → Settings: **Browser Integrity Check off**, and **Security Level** set to "Essentially off". No challenge pages.
- Security → WAF: no rules that challenge or block `/v1/`.
- Analytics & Logs: **Web Analytics off for this site, including "automatic setup"**. Otherwise Cloudflare injects a beacon script into every page for browser visitors; `scripts/check-live.mjs` fails the deployment when that happens. No Logpush jobs.
- Zaraz: off. Apps: none.
- Rules → Transform rules: none that add visitor location or IP headers.
- Speed: **Rocket Loader off**, and **Email Address Obfuscation off**. Both inject scripts that the Content Security Policy would block, and both change the page. **Cloudflare Fonts off.**
- SSL/TLS: Full (strict). **Always Use HTTPS on.** Minimum TLS 1.2.

The Worker itself has logs, traces and observability switched off in `wrangler.toml`.

## Local development

The API tests run in Miniflare with fixed test-only secrets in `vitest.api.config.ts`. Those values are public and must never be used anywhere else.
