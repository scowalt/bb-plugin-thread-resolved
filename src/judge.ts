import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const QUESTION =
  "Is all of the work for this thread either resolved or picked up by another thread?";

const ENDPOINTS = {
  openai: "https://api.openai.com/v1/decisions",
  "opencode-go": "https://opencode.ai/inference/go/systemone/v1/systemone",
  opencode: "https://opencode.ai/inference/systemone/v1/systemone",
} as const;
export type Provider = keyof typeof ENDPOINTS;
const OPENAI = { provider: "openai", model: "gpt-6-luna" } as const;
type OpenCodeModel = { provider: Exclude<Provider, "openai">; model: string };
export type DecisionModel = OpenCodeModel | typeof OPENAI;
export const DEFAULT_DECISION_MODEL = "opencode-go/jev-1.14";

const isProvider = (id: string): id is Provider => Object.hasOwn(ENDPOINTS, id);
const BARE_ID_PROVIDER: Provider = "opencode";

export function parseDecisionModel(id: string): DecisionModel {
  const text = id.trim();
  const slash = text.indexOf("/");
  const provider = slash === -1 ? BARE_ID_PROVIDER : text.slice(0, slash);
  const model = slash === -1 ? text : text.slice(slash + 1);
  if (provider === OPENAI.provider && model === OPENAI.model) return OPENAI;
  if (!isProvider(provider) || provider === "openai" || model === "") {
    throw new Error(
      `Unknown decision model: use provider/model, such as ${DEFAULT_DECISION_MODEL}, opencode/jev-1.13 or openai/gpt-6-luna.`,
    );
  }
  return { provider, model };
}

/** The provider's key from OpenCode's auth.json, else the other one's: one key works on both endpoints, and billing follows the endpoint. */
export function apiKeyFor(auth: Record<string, { key?: string | undefined }>, provider: Provider): string | undefined {
  if (provider === "openai") return undefined;
  return auth[provider]?.key ?? auth.opencode?.key ?? auth["opencode-go"]?.key;
}

export async function loadOpenAIConfig(): Promise<ModelConfig> {
  const directory = join(homedir(), ".config/bb-thread-resolved");
  const read = async (file: string) => (await readFile(join(directory, file), "utf8").catch(() => "")).trim();
  const [apiKey, organization] = await Promise.all([read("openai-api-key"), read("organization")]);
  if (!apiKey) throw new Error("Missing OpenAI key in ~/.config/bb-thread-resolved/openai-api-key.");
  if (!/^org-[\w-]+$/.test(organization)) {
    throw new Error("Missing or invalid OpenAI organization ID in ~/.config/bb-thread-resolved/organization.");
  }
  return { ...OPENAI, apiKey, organization };
}

export interface RelatedThread {
  id: string;
  relation: "child" | "mentioned";
  title: string;
  /** idle, active, error, … or "archived" / "deleted". */
  state: string;
  lastOutput: string | null;
}

const INSTRUCTIONS = `The state is a thread in bb, an app where a person works with AI agents on any kind of task (coding, research, writing, planning, operations, questions): one conversation between the person and an agent, plus the threads related to it. ${QUESTION}`;

const CRITERIA = {
  true: `Every request the person made in the thread meets one of these:
- It was a question, research, a review, or an explanation, the agent answered it, and the answer leaves the person nothing to do.
- It was a change (code, config, content, infrastructure, anything that ships), and the change landed in production and was verified to work there. Landed means merged to the main branch and deployed, released, published, or installed, whichever way the project ships. Verified means the agent or the person checked the live result (loaded the deployed page, ran the released version, saw the production deploy succeed and the change behave as asked).
- The person dropped it, said it is fine as is, or said not to ship it.
- It was handed to another thread (a child thread, a spawned thread, or another thread that took it over), and that thread is running or has finished. The list of related threads shows their current state.`,
  false: `Any of these holds:
- A change is written but not in production: uncommitted, committed but not pushed, on a branch, in an open or draft pull request, merged but not yet deployed or released. Passing tests, lint, or a local or preview run do not count as production.
- A change reached production but nobody checked that it works there.
- The agent's last message asks the person a question, offers options, or waits for a decision or approval.
- The agent says work remains, lists next steps it has not done, or stopped partway (an error, a limit, a blocker).
- The agent's answer gives the person things to do: suggested action items, a to-do list or unchecked checklist, tasks to file, follow-ups to send, or decisions and open questions to settle. This holds even when the person asked only for suggestions. It stays open until the person says each one is done, tracked elsewhere, or dropped, or another thread took them over.
- The agent promised to come back later and nothing else will do it.
- A request from the person has no answer yet.`,
};

const PROGRESS_INSTRUCTIONS =
  "The state is a thread in bb, where a person works with an AI agent on any kind of task: coding, research, writing, planning, operations, questions. How much of the work the person asked for in this thread is finished? Finished means the person has nothing left to do or wait for: questions answered, changes shipped and checked, or the work handed off or dropped.";

const PROGRESS_LEVELS = [
  "None of it is done",
  "Some of it is done; most of it remains",
  "Most of it is done, with a final step left: shipping, checking, a decision, or action items for the person",
  "All of it is done; the person has nothing left to do",
];

/** Changes whenever the questions do, so stored verdicts from older questions are judged again. */
export const PROMPT_VERSION = createHash("sha256")
  .update(JSON.stringify([INSTRUCTIONS, CRITERIA, PROGRESS_INSTRUCTIONS, PROGRESS_LEVELS]))
  .digest("hex")
  .slice(0, 12);

/** The thread as the decision model's state. */
export function buildState(input: { title: string; transcript: string; related: readonly RelatedThread[] }): string {
  const related =
    input.related.length === 0
      ? "(none)"
      : input.related
          .map((thread) => {
            const output = thread.lastOutput ? `\n  Last reply: ${thread.lastOutput}` : "";
            return `- @thread:${thread.id} (${thread.relation}) "${thread.title}": ${thread.state}${output}`;
          })
          .join("\n");
  return `Thread title: ${input.title}\n\nRelated threads:\n${related}\n\nThe thread, oldest first:\n\n${input.transcript}`;
}

/** The decision endpoint refused the call; `status` is its HTTP status. */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly tooLong = false,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

export type ModelConfig =
  | (OpenCodeModel & { apiKey: string })
  | (typeof OPENAI & { apiKey: string; organization: string });

/** Both from 0 to 1. */
export interface Verdict {
  /** The probability that the thread's work is resolved. */
  confidence: number;
  /** The level of `PROGRESS_LEVELS` the model finds most likely, as 0, 1/3, 2/3 or 1. */
  progress: number;
}

const probability = z.number().min(0).max(1);
const openAIAnswerSchema = z.object({
  model: z.string().regex(/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/),
  answers: z.tuple([
    z.object({ type: z.literal("predicate"), name: z.literal("resolved"), probability }),
    z.object({
      type: z.literal("score"),
      name: z.literal("progress"),
      probabilities: z
        .array(z.object({ value: z.int().min(0).max(PROGRESS_LEVELS.length - 1), probability }))
        .length(PROGRESS_LEVELS.length)
        .transform((entries) => Object.fromEntries(entries.map(({ value, probability }) => [value, probability])))
        .refine((levels) => Object.keys(levels).length === PROGRESS_LEVELS.length),
    }),
  ]),
});
const contextLengthError = z.object({ error: z.object({ code: z.literal("context_length_exceeded") }) });
const answerSchema = z.object({
  answers: z.object({
    resolved: z.object({ noul: probability }),
    progress: z.object({ probabilities: z.record(z.string(), z.number()) }),
  }),
});
const errorSchema = z.union([
  z.object({ error: z.object({ message: z.string() }) }).transform((body) => body.error.message),
  z.object({ detail: z.object({ error_type: z.string() }) }).transform((body) => body.detail.error_type),
]);

function retryAfterMs(header: string | null): number | null {
  return header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) * 1000 : null;
}

function requestBody({ provider, model }: DecisionModel, state: string) {
  if (provider === "openai") {
    return {
      model,
      input: state,
      questions: [
        {
          type: "predicate",
          name: "resolved",
          instructions: `${INSTRUCTIONS}\n\nTrue: ${CRITERIA.true}\n\nFalse: ${CRITERIA.false}`,
        },
        {
          type: "score",
          name: "progress",
          instructions: PROGRESS_INSTRUCTIONS,
          levels: PROGRESS_LEVELS.map((label) => ({ label })),
        },
      ],
    };
  }
  return {
    model,
    state,
    questions: {
      resolved: { type: "noul", instructions: INSTRUCTIONS, criteria: CRITERIA },
      progress: { type: "score", instructions: PROGRESS_INSTRUCTIONS, criteria: PROGRESS_LEVELS },
    },
  };
}

function verdict(confidence: number, probabilities: Record<string, number>): Verdict {
  const likelihood = (level: number) => probabilities[String(level)] ?? 0;
  const level = [...PROGRESS_LEVELS.keys()].reduce((best, next) => (likelihood(next) > likelihood(best) ? next : best));
  return { confidence, progress: level / (PROGRESS_LEVELS.length - 1) };
}

/** Count every 2xx response before reading its body, even if a question was refused. */
export async function askVerdict(
  config: ModelConfig,
  state: string,
  signal: AbortSignal,
  onAnswered: () => void,
  info?: (message: string) => void,
): Promise<Verdict> {
  const response = await fetch(ENDPOINTS[config.provider], {
    method: "POST",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    ...(config.provider === "openai" && { redirect: "error" }),
    headers: {
      ...(config.provider === "openai" && { "OpenAI-Organization": config.organization }),
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`,
      "user-agent": "bb-plugin-thread-resolved",
    },
    body: JSON.stringify(requestBody(config, state)),
  }).catch((error: unknown) => {
    if (config.provider === "openai") throw new Error("OpenAI Decisions request failed.");
    throw error;
  });
  if (response.ok) onAnswered();
  const body: unknown = await response.json().catch(() => null);
  if (config.provider === "openai") {
    if (!response.ok) {
      throw new ModelError(
        `OpenAI Decisions answered ${response.status}.`,
        response.status,
        contextLengthError.safeParse(body).success,
        retryAfterMs(response.headers.get("retry-after")),
      );
    }
    const result = openAIAnswerSchema.safeParse(body);
    if (!result.success) throw new Error("OpenAI Decisions refused a question or returned an invalid response.");
    const { model, answers: [resolved, progress] } = result.data;
    const id = response.headers.get("x-request-id");
    const requestId = id && /^req_[\w-]+$/.test(id) && !id.includes(config.apiKey) ? id : "unknown";
    info?.(`OpenAI Decisions model=${model} requested-organization=${config.organization} x-request-id=${requestId}`);
    return verdict(resolved.probability, progress.probabilities);
  }
  if (!response.ok) {
    const error = errorSchema.safeParse(body);
    const message = error.success ? error.data : JSON.stringify(body)?.slice(0, 300);
    throw new ModelError(
      `${config.provider}/${config.model} answered ${response.status}: ${message}`,
      response.status,
      message === "max_tokens_exceeded",
      retryAfterMs(response.headers.get("retry-after")),
    );
  }
  const { answers } = answerSchema.parse(body);
  return verdict(answers.resolved.noul, answers.progress.probabilities);
}
