// أساس مشترك لمزودي الذكاء الاصطناعي: أخطاء مصنفة + مهلة + تنقية الأسرار من الرسائل.
export class ProviderError extends Error {
  constructor(message, { provider, status = 0, retryable = false, kind = "error" } = {}) {
    super(message);
    this.name = "ProviderError";
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
    this.kind = kind;
  }
}

export function redact(text, secrets = []) {
  let out = String(text ?? "");
  for (const s of secrets) if (s && s.length > 6) out = out.split(s).join("[REDACTED]");
  return out.replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED]").replace(/sk-[0-9A-Za-z]{16,}/g, "[REDACTED]");
}

export function classifyStatus(status) {
  if (status === 429) return { retryable: true, kind: "rate_limit" };
  if (status === 401 || status === 403) return { retryable: false, kind: "auth" };
  if (status === 400 || status === 404) return { retryable: false, kind: "bad_request" };
  if (status >= 500) return { retryable: true, kind: "server" };
  return { retryable: false, kind: "error" };
}

export async function postJson(url, { headers = {}, body, timeoutMs = 30_000, fetchImpl = fetch, provider, secrets = [] } = {}) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(`تعذر الاتصال بمزود ${provider}: ${redact(e.message, secrets)}`, { provider, retryable: true, kind: "network" });
  }
  const text = await res.text();
  if (!res.ok) {
    const c = classifyStatus(res.status);
    throw new ProviderError(`مزود ${provider} رد ${res.status}: ${redact(text.slice(0, 400), secrets)}`, { provider, status: res.status, ...c });
  }
  try { return JSON.parse(text); }
  catch { throw new ProviderError(`رد ${provider} ليس JSON صالحًا`, { provider, status: res.status, kind: "bad_response" }); }
}
