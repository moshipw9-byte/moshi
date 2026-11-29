"""Independent check of crypto/vectors.json using libsodium (PyNaCl) and pyca/cryptography.
Run: python3 -I tests/unit/verify_vectors.py crypto/vectors.json
Shares no code with the TypeScript implementation."""
import base64, hashlib, json, struct, sys, unicodedata, re
import nacl.pwhash, nacl.bindings as sodium
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def unb64u(s): return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
def hkdf(ikm, info): return HKDF(hashes.SHA256(), 32, b"", info.encode()).derive(ikm)
def normalise(s):
    s = unicodedata.normalize("NFKC", s).lower()
    return re.sub(r"\s+", " ", s).strip()
def pad(pt, buckets, prefix=b""):
    head = len(prefix) + 4
    size = next(b for b in buckets if b >= len(pt) + head)
    return prefix + struct.pack(">I", len(pt)) + pt + b"\0" * (size - len(pt) - head)
def seal(key_a, key_b, header, aad, padded, na, nb):
    inner = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(padded, aad, na, key_a)
    return header + na + nb + AESGCM(key_b).encrypt(nb, inner, aad)

v = json.load(open(sys.argv[1], encoding="utf-8"))
salt = hashlib.sha256(b"moshi/v1/argon2id").digest()[:16]
assert v["protocol"] == 2
assert salt.hex() == v["salt"]
n = 0
for c in v["sentences"]:
    norm = normalise(c["input"]); assert norm == c["normalised"], (norm, c["normalised"])
    master = nacl.pwhash.argon2id.kdf(32, norm.encode(), salt, opslimit=3, memlimit=65536 * 1024)
    assert master.hex() == c["master"]
    loc = hkdf(master, "moshi/v1/locator"); assert b64u(loc) == c["locator"]
    ka = hkdf(master, "moshi/v1/xchacha"); assert ka.hex() == c["key_a"]
    kb = hkdf(master, "moshi/v1/aesgcm"); assert kb.hex() == c["key_b"]
    burn = hkdf(master, "moshi/v1/burn"); assert burn.hex() == c["burn"]
    assert b64u(hashlib.sha256(burn).digest()) == c["burn_hash"]
    # v2: clear header is the version byte only; the kind is the first padded byte.
    header = bytes([2]); aad = bytes([2, 0])
    padded = pad(c["plaintext"].encode(), [4096, 16384, 65536], bytes([c["kind"]])); assert len(padded) == c["padded_length"]
    env = seal(ka, kb, header, aad, padded, bytes.fromhex(c["nonce_a"]), bytes.fromhex(c["nonce_b"]))
    assert b64u(env) == c["envelope"], "envelope mismatch"
    n += 1
for c in v["chunks"]:
    fk = bytes.fromhex(c["file_key"])
    ka = hkdf(fk, "moshi/v1/file/xchacha"); assert ka.hex() == c["key_a"]
    kb = hkdf(fk, "moshi/v1/file/aesgcm"); assert kb.hex() == c["key_b"]
    header = bytes([2]); aad = bytes([2, 3]) + struct.pack(">I", c["index"])
    padded = pad(bytes.fromhex(c["data"]), [4096, 16384, 65536, 262144, 1048576])
    env = seal(ka, kb, header, aad, padded, bytes.fromhex(c["nonce_a"]), bytes.fromhex(c["nonce_b"]))
    assert b64u(env) == c["envelope"], "chunk mismatch"
    n += 1
print(f"OK: {n} vectors verified independently")
