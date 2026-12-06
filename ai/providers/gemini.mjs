import { postJson, ProviderError, redact } from "./base.mjs";

// Gemini عبر REST. أسماء الموديلات قابلة للتغيير من البيئة، ويتم التحقق منها عبر listModels قبل التشغيل.
export function geminiProvider({ apiKey, model = "gemini-2.5-flash", fetchImpl = fetch, baseUrl = "https://generativelanguage.googleapis.com/v1beta", timeoutMs = 45_000 } = {}) {
  const secrets = [apiKey];
  return {
    name: "gemini",
    model,
    configured: Boolean(apiKey),
    async complete({ system = "", prompt, maxTokens = 1024, temperature = 0.2, model: override }) {
      if (!apiKey) throw new ProviderError("مفتاح Gemini غير مضبوط", { provider: "gemini", kind: "not_configured" });
      const useModel = override || model;
      const url = `${baseUrl}/models/${encodeURIComponent(useModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: maxTokens, temperature },
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      const json = await postJson(url, { body, timeoutMs, fetchImpl, provider: "gemini", secrets });
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p.text || "").join("").trim();
      if (!text) throw new ProviderError("رد Gemini فارغ أو محجوب: " + JSON.stringify(json?.promptFeedback || {}).slice(0, 200), { provider: "gemini", kind: "empty" });
      const u = json.usageMetadata || {};
      return {
        text,
        model: useModel,
        usage: { inputTokens: u.promptTokenCount || 0, outputTokens: u.candidatesTokenCount || 0 },
        raw: { finishReason: json?.candidates?.[0]?.finishReason, modelVersion: json?.modelVersion },
      };
    },
    async listModels() {
      if (!apiKey) throw new ProviderError("مفتاح Gemini غير مضبوط", { provider: "gemini", kind: "not_configured" });
      const res = await fetchImpl(`${baseUrl}/models?key=${encodeURIComponent(apiKey)}&pageSize=100`, { signal: AbortSignal.timeout(timeoutMs) });
      const txt = await res.text();
      if (!res.ok) throw new ProviderError(`تعذر جلب موديلات Gemini: ${res.status} ${redact(txt.slice(0, 200), secrets)}`, { provider: "gemini", status: res.status });
      const json = JSON.parse(txt);
      return (json.models || []).map((m) => (m.name || "").replace(/^models\//, "")).filter(Boolean);
    },
  };
}
