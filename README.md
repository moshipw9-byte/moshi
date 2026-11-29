# Moshi

Moshi is a website for sending a secret message to one person. The message is locked in the browser with a long sentence that both people know, collected once, then destroyed.

- The specification is `BRIEF.md`.
- Every choice the brief does not fix is recorded in `DECISIONS.md`.
- Licence: AGPL-3.0 (`LICENSE`).

## Development

```
npm ci
npm test                      # type check, unit tests, independent vector check
npm run test:browser-crypto   # crypto vectors in real browsers
```

The independent vector check needs Python 3 with `pynacl` and `cryptography`.
