// مزود وهمي للاختبارات: يرد نصًا محددًا ويسجل الطلبات، بدون أي شبكة أو مفتاح.
import { ProviderError } from "../ai/providers/base.mjs";

export function fakeProvider({ name = "gemini", model = "gemini-2.5-flash", reply = "نتيجة تجريبية", fail = false, failTimes = 0 } = {}) {
  const calls = [];
  let failsLeft = failTimes;
  return {
    name, model, configured: true, calls,
    async complete({ prompt, system, maxTokens, temperature, model: override }) {
      calls.push({ prompt, system, maxTokens, temperature, model: override || model });
      if (fail || failsLeft > 0) {
        failsLeft--;
        throw new ProviderError("فشل تجريبي", { provider: name, status: 503, retryable: true, kind: "server" });
      }
      const text = typeof reply === "function" ? reply({ prompt, system }) : reply;
      return { text, model: override || model, usage: { inputTokens: 100, outputTokens: 50 } };
    },
  };
}
