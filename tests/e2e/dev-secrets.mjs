// Throwaway secrets for local end-to-end runs only. Written to a git-ignored file.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const r = () => randomBytes(32).toString("base64url");
writeFileSync(".dev.vars.e2e", `LOCATOR_PEPPER=${r()}\nWRAP_KEY_20261101=${r()}\nSTATS_KEY=${r()}\n`);
