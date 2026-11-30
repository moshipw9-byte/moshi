// The only network code in the client. Every request goes to the site's own origin
// (or, in the offline client, to the production origin). No cookies, no credentials.
declare const __API_ORIGIN__: string;

export type Failure = "occupied" | "rate_limited" | "network" | "server" | "not_found";
export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure };

async function request(path: string, init: RequestInit = {}): Promise<Response | null> {
  try {
    return await fetch(__API_ORIGIN__ + path, {
      ...init,
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      mode: "cors",
    });
  } catch {
    return null;
  }
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function failure(res: Response | null): Failure {
  if (!res) return "network";
  if (res.status === 409) return "occupied";
  if (res.status === 429) return "rate_limited";
  if (res.status === 404) return "not_found";
  return "server";
}

export interface SlotPost {
  envelope: string;
  burn_hash: string;
  kill_hash: string;
  ttl: number;
  blobs: string[];
}

/**
 * Store a slot. A dropped connection or a server error is retried. If a retry then finds the
 * slot occupied, the first attempt did arrive (the server stored it, but the answer was lost),
 * so that counts as success (DECISIONS.md D-061).
 */
export async function postSlot(locator: string, body: SlotPost): Promise<Result<null>> {
  let retried = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await request(`/v1/slots/${locator}`, json(body));
    if (res?.status === 201) return { ok: true, value: null };
    if (res?.status === 409 && retried) return { ok: true, value: null };
    const error = failure(res);
    if (error !== "network" && error !== "server") return { ok: false, error };
    if (attempt < 2) {
      retried = true;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    } else return { ok: false, error };
  }
  return { ok: false, error: "server" };
}

export async function getSlot(locator: string): Promise<Result<string>> {
  const res = await request(`/v1/slots/${locator}`);
  if (res?.status === 200) {
    try {
      const body = (await res.json()) as { envelope?: unknown };
      if (typeof body.envelope === "string") return { ok: true, value: body.envelope };
    } catch {
      /* fall through */
    }
    return { ok: false, error: "server" };
  }
  return { ok: false, error: failure(res) };
}

/** Fire and forget is not good enough for destruction: retry a few times. */
/** keepalive lets the request finish even when the page is being left (Leave now). */
async function destroy(path: string, body: unknown): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const res = await request(path, { ...json(body), keepalive: true });
    if (res?.status === 204) return;
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
}

export const burnSlot = (locator: string, burn: string) => destroy(`/v1/slots/${locator}/burn`, { burn });
export const killSlot = (locator: string, kill: string) => destroy(`/v1/slots/${locator}/kill`, { kill });

export async function postBlob(chunk: Uint8Array): Promise<Result<string>> {
  let res: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await request("/v1/blobs", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: chunk as BodyInit,
    });
    // A failed upload leaves at most an unlisted chunk, which the 31-day storage rule deletes.
    if (res && (res.status === 201 || (res.status < 500 && res.status !== 0))) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  if (res?.status === 201) {
    try {
      const body = (await res.json()) as { blob?: unknown };
      if (typeof body.blob === "string") return { ok: true, value: body.blob };
    } catch {
      /* fall through */
    }
    return { ok: false, error: "server" };
  }
  return { ok: false, error: failure(res) };
}

/** Downloads are retried, because a reader on a weak connection has 10 minutes to finish. */
export async function getBlob(id: string): Promise<Result<Uint8Array>> {
  let last: Failure = "network";
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await request(`/v1/blobs/${id}`);
    if (res?.status === 200) {
      try {
        return { ok: true, value: new Uint8Array(await res.arrayBuffer()) };
      } catch {
        last = "network";
      }
    } else {
      last = failure(res);
      if (last === "not_found") break;
    }
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  return { ok: false, error: last };
}
