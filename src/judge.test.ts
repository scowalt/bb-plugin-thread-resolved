import { afterEach, describe, expect, it, vi } from "vitest";
import { apiKeyFor, askVerdict, type ModelConfig } from "./judge";

describe("apiKeyFor", () => {
  it("prefers the model's own provider, and falls back to the other one", () => {
    const auth = { opencode: { key: "console" }, "opencode-go": { key: "go" } };
    expect(apiKeyFor(auth, "opencode-go")).toBe("go");
    expect(apiKeyFor(auth, "opencode")).toBe("console");
    expect(apiKeyFor({ opencode: { key: "console" } }, "opencode-go")).toBe("console");
    expect(apiKeyFor({ "opencode-go": { key: "go" } }, "opencode")).toBe("go");
    expect(apiKeyFor({}, "opencode")).toBeUndefined();
  });

  it("never selects an OpenAI key from OpenCode auth", () => {
    expect(apiKeyFor({ opencode: { key: "console" }, openai: { key: "ignored" } }, "openai")).toBeUndefined();
  });
});

describe("Decisions protocol", () => {
  const model = "gpt-6-luna";
  const config: ModelConfig = { provider: "openai", model, apiKey: "private-key", organization: "org-example" };
  const signal = new AbortController().signal;
  const resolved = { name: "resolved", type: "predicate", probability: 0.5 };
  const probabilities = [0.1, 0.4, 0.4, 0.1].map((probability, value) => ({ value, probability }));
  const progress = { name: "progress", type: "score", probabilities, score: 1.5 };
  afterEach(() => vi.unstubAllGlobals());

  it("asks the same two questions with the same criteria and breaks progress ties at the lower level", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ answers: { resolved: { noul: 0.5 }, progress: { probabilities: { 1: 1 } } } }))
      .mockResolvedValueOnce(Response.json({ model, answers: [resolved, progress] }));
    vi.stubGlobal("fetch", request);
    await askVerdict({ provider: "opencode-go", model: "jev-1.14", apiKey: "go" }, "thread", signal, vi.fn());
    expect(await askVerdict(config, "thread", signal, vi.fn())).toEqual({ confidence: 0.5, progress: 1 / 3 });
    const [go, openAI] = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    const { instructions, criteria } = go.questions.resolved;
    expect(openAI).toEqual({
      model,
      input: "thread",
      questions: [
        { name: "resolved", type: "predicate", instructions: expect.stringContaining(instructions) },
        {
          name: "progress",
          type: "score",
          instructions: go.questions.progress.instructions,
          levels: go.questions.progress.criteria.map((label: string) => ({ label })),
        },
      ],
    });
    expect(openAI.questions[0].instructions).toContain(criteria.true);
    expect(openAI.questions[0].instructions).toContain(criteria.false);
  });

  it.each([
    { answers: [resolved, progress] },
    { model: "private-key", answers: [resolved, progress] },
    { model, answers: [{ name: "resolved", type: "refusal" }, progress] },
    { model, answers: [resolved, { name: "progress", type: "refusal" }] },
    { model, answers: [{ ...resolved, name: "other" }, progress] },
    { model, answers: [{ ...resolved, probability: 1.1 }, progress] },
    { model, answers: [resolved, { ...progress, name: "other" }] },
    ...[
      probabilities.slice(1),
      [...probabilities.slice(1), probabilities[1]],
      [...probabilities.slice(1), { value: 4, probability: 0.1 }],
      [...probabilities.slice(1), { value: 0, probability: -1 }],
    ].map((entries) => ({ model, answers: [resolved, { ...progress, probabilities: entries }] })),
  ])("counts but never uses invalid or refused 2xx answer %#", async (body) => {
    const counted = vi.fn();
    const info = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
    await expect(askVerdict(config, "thread", signal, counted, info)).rejects.toThrow(/OpenAI Decisions refused/);
    expect(counted).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("counts a 2xx before parsing and does not echo unreadable content or transport errors", async () => {
    const counted = vi.fn();
    const response = new Response("private-key is not JSON");
    const read = vi.spyOn(response, "json");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response).mockRejectedValueOnce(new Error("private-key")));
    await expect(askVerdict(config, "thread", signal, counted)).rejects.toThrow(/invalid response/);
    expect(counted).toHaveBeenCalledBefore(read);
    await expect(askVerdict(config, "thread", signal, counted)).rejects.toThrow(/^OpenAI Decisions request failed\.$/);
    expect(counted).toHaveBeenCalledOnce();
  });

  it.each([[400, "context_length_exceeded", true], [429, "rate_limit_exceeded", false]] as const)(
    "preserves retry information without exposing the %i error body", async (status, code, tooLong) => {
      const counted = vi.fn();
      const response = Response.json({ error: { code, message: "private-key or thread" } }, { status, headers: { "retry-after": "42" } });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(askVerdict(config, "thread", signal, counted)).rejects.toMatchObject({
        status, tooLong, retryAfterMs: 42_000, message: expect.not.stringMatching(/private-key|thread/),
      });
      expect(counted).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledOnce();
    },
  );
});
