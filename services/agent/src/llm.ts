// Minimal OpenAI-compatible chat call: text in, JSON out. No tools are ever offered to the model.

export type LlmFn = (system: string, user: string) => Promise<unknown>;

export type LlmOptions = { baseUrl: string; apiKey: string; model: string; timeoutMs?: number; fetchFn?: typeof fetch };

export function openAiCompatible(o: LlmOptions): LlmFn {
  const url = `${o.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  return async (system, user) => {
    const res = await (o.fetchFn ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` },
      body: JSON.stringify({
        model: o.model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
    });
    // The response body is not echoed: it can repeat the request, including merchant text.
    if (!res.ok) throw new Error(`LLM request failed with HTTP ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("LLM response has no text content");
    try {
      return JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch {
      throw new Error("LLM response is not valid JSON");
    }
  };
}
