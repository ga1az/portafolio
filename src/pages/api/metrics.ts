import type { APIRoute } from "astro";
import {
  checkAndTrackIpSession,
  extractClientIp,
  extractCountry,
  getMetricsSalt,
  getMetricsStore,
  hashVisitorIp,
  isAllowedOrigin,
  isBotUserAgent,
  MAX_BODY_BYTES,
  parseMetricsPostBody,
  releaseIpSession,
  SESSION_ID_REGEX,
  type DisabledMetricsSnapshot,
} from "../../libs/metrics";

export const prerender = false;

const DISABLED_PAYLOAD: DisabledMetricsSnapshot = { enabled: false };
const UNAVAILABLE_PAYLOAD = { error: "Metrics temporarily unavailable" };

function jsonResponse(
  body: unknown,
  status: number,
  cacheControl: string,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isDevRuntime(): boolean {
  return process.env.NODE_ENV !== "production";
}

/**
 * Reads a request body as UTF-8 text while enforcing a strict byte limit so
 * oversized chunked bodies cannot exhaust memory before validation.
 */
async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { ok: false, error: "Payload exceeds maximum allowed size" };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, error: "Payload exceeds maximum allowed size" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    ok: true,
    text: new TextDecoder("utf-8").decode(merged),
  };
}

export const GET: APIRoute = async ({ request, url }) => {
  const store = getMetricsStore();
  if (!store) {
    return jsonResponse(DISABLED_PAYLOAD, 200, "no-store");
  }

  const searchParams = url?.searchParams ?? new URL(request.url).searchParams;
  const rawSessionId = searchParams.get("sessionId");
  const selfSessionId =
    rawSessionId && SESSION_ID_REGEX.test(rawSessionId) ? rawSessionId : null;

  try {
    const snapshot = await store.snapshot(selfSessionId);
    const cacheControl =
      selfSessionId === null
        ? "public, max-age=5, s-maxage=5, stale-while-revalidate=10"
        : "private, max-age=5";
    return jsonResponse(snapshot, 200, cacheControl);
  } catch (err) {
    console.error(
      "[metrics] GET failed:",
      err instanceof Error ? err.message : String(err),
    );
    return jsonResponse(UNAVAILABLE_PAYLOAD, 503, "no-store");
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!isAllowedOrigin(request, isDevRuntime())) {
    return jsonResponse({ error: "Forbidden origin" }, 403, "no-store");
  }

  const bodyRead = await readBoundedText(request, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return jsonResponse({ error: bodyRead.error }, 400, "no-store");
  }

  const parsed = parseMetricsPostBody(bodyRead.text);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, 400, "no-store");
  }

  const store = getMetricsStore();
  if (!store) {
    return jsonResponse(DISABLED_PAYLOAD, 200, "no-store");
  }

  const isBot = isBotUserAgent(request.headers.get("user-agent"));

  try {
    if (parsed.value.action === "leave") {
      if (!isBot) {
        const ip = extractClientIp(request, clientAddress);
        releaseIpSession(ip, parsed.value.sessionId);
        await store.leave(parsed.value.sessionId);
      }
      return new Response(null, {
        status: 204,
        headers: {
          "Cache-Control": "no-store",
        },
      });
    }

    if (isBot) {
      const snapshot = await store.snapshot(null);
      return jsonResponse(snapshot, 200, "no-store");
    }

    const ip = extractClientIp(request, clientAddress);
    if (!checkAndTrackIpSession(ip, parsed.value.sessionId)) {
      return jsonResponse({ error: "Too many active sessions" }, 429, "no-store");
    }

    const visitorHash = hashVisitorIp(ip, getMetricsSalt());
    const country = extractCountry(request);

    const snapshot = await store.heartbeat({
      visitorHash,
      sessionId: parsed.value.sessionId,
      path: parsed.value.path,
      country,
    });

    return jsonResponse(snapshot, 200, "no-store");
  } catch (err) {
    console.error(
      "[metrics] POST failed:",
      err instanceof Error ? err.message : String(err),
    );
    return jsonResponse(UNAVAILABLE_PAYLOAD, 503, "no-store");
  }
};
