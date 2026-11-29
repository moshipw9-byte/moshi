declare module "cloudflare:test" {
  interface ProvidedEnv extends import("../../worker/index.ts").Env {}
}
declare namespace Cloudflare {
  interface Env extends import("../../worker/index.ts").Env {}
}
