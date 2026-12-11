import type { TokenUsage } from "./gemini.ts";

/**
 * Qwen3 Embedding 8B, reached through OpenRouter. Chosen on 2026-12-11 after a
 * test on the sample vault: inside the real search it found related notes as
 * well as Gemini Embedding 2 and Voyage 4 Large, at a twentieth of Gemini's
 * price ($0.01 per million tokens). The model returns 4,096 numbers; asking
 * for 768 keeps the database column and its index unchanged, and scored the
 * same as the full size in that test.
 *
 * Changing the model, the dimension or the instruction means a new
 * EMBEDDING_VERSION, a migration for the SQL functions that name it, and
 * re-embedding every note (see 20261211130000_switch_embeddings_to_qwen.sql).
 */
export const EMBEDDING_PROVIDER = "qwen";
export const EMBEDDING_MODEL = "qwen3-embedding-8b";
/** The model's name on OpenRouter. */
export const EMBEDDING_OPENROUTER_MODEL = "qwen/qwen3-embedding-8b";
export const EMBEDDING_DIMENSION = 768;
/** The model reads up to 32,768 tokens. */
export const EMBEDDING_TOKEN_LIMIT = 32_768;
export const EMBEDDING_VERSION =
  `${EMBEDDING_PROVIDER}:${EMBEDDING_MODEL}:${EMBEDDING_DIMENSION}:instruct-v1`;

/**
 * Qwen embeds what is searched for with a one-line task description in front
 * and the notes being searched as plain text. This is the instruction the
 * model comparison used.
 */
export const EMBEDDING_QUERY_INSTRUCTION =
  "Given a personal note, retrieve other notes from the same notebook that are meaningfully related to it";
const SIMILARITY_INSTRUCTION =
  "Retrieve notes that say something similar to the given note";

export type EmbeddingTaskType =
  | "RETRIEVAL_DOCUMENT"
  | "RETRIEVAL_QUERY"
  | "SEMANTIC_SIMILARITY";

interface OpenRouterEmbeddingResponse {
  data?: Array<{ embedding?: number[] }>;
  usage?: { prompt_tokens?: number; cost?: number };
  provider?: string;
}

export interface SemanticEmbeddingResult {
  values: number[];
  tokenCount: number | null;
  /** What OpenRouter billed for the call, in US dollars. */
  costUsd: number;
  /** Who served it, e.g. "Nebius". */
  provider: string | null;
}

export function prepareEmbeddingText(
  text: string,
  taskType: EmbeddingTaskType,
  // Kept for callers; a note's title is its first line, already in the text.
  _title?: string,
): string {
  const cleanText = text.trim();
  if (!cleanText) throw new Error("Cannot embed empty text");

  if (taskType === "RETRIEVAL_QUERY") {
    return `Instruct: ${EMBEDDING_QUERY_INSTRUCTION}\nQuery: ${cleanText}`;
  }
  if (taskType === "RETRIEVAL_DOCUMENT") return cleanText;
  return `Instruct: ${SIMILARITY_INSTRUCTION}\nQuery: ${cleanText}`;
}

/**
 * The OpenRouter request. The task (query or note) travels in the text itself
 * (prepareEmbeddingText), so no provider-specific setting is needed.
 */
export function buildEmbeddingRequest(
  text: string,
  taskType: EmbeddingTaskType,
  title?: string,
): Record<string, unknown> {
  return {
    model: EMBEDDING_OPENROUTER_MODEL,
    input: prepareEmbeddingText(text, taskType, title),
    dimensions: EMBEDDING_DIMENSION,
    encoding_format: "float",
  };
}

export async function generateSemanticEmbedding(
  text: string,
  apiKey: string,
  taskType: EmbeddingTaskType,
  title?: string,
): Promise<number[]> {
  return (await generateSemanticEmbeddingResult(text, apiKey, taskType, title)).values;
}

/** `apiKey` is the OpenRouter key (OPENROUTER_API_KEY). */
export async function generateSemanticEmbeddingResult(
  text: string,
  apiKey: string,
  taskType: EmbeddingTaskType,
  title?: string,
): Promise<SemanticEmbeddingResult> {
  const result = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(buildEmbeddingRequest(text, taskType, title)),
  });

  if (!result.ok) {
    const detail = (await result.text()).slice(0, 500);
    throw new Error(`Embedding API error (${result.status}): ${detail}`);
  }

  const payload = await result.json() as OpenRouterEmbeddingResponse;
  const values = payload.data?.[0]?.embedding;
  if (
    !Array.isArray(values) || values.length !== EMBEDDING_DIMENSION ||
    values.some((value) => !Number.isFinite(value))
  ) {
    throw new Error(
      `Embedding API returned an invalid ${
        values?.length ?? 0
      }-dimension vector`,
    );
  }
  const tokenCount = Number(payload.usage?.prompt_tokens);
  const knownTokens = Number.isSafeInteger(tokenCount) && tokenCount >= 0 ? tokenCount : null;
  // OpenRouter has no setting to refuse an over-long input, so a note that
  // filled the whole limit may have been cut. A complete note is
  // authoritative: fail rather than store an embedding of only its start.
  if (knownTokens !== null && knownTokens >= EMBEDDING_TOKEN_LIMIT) {
    throw new Error(`Note is too long to embed whole (${knownTokens} tokens)`);
  }
  const cost = Number(payload.usage?.cost);
  return {
    values,
    tokenCount: knownTokens,
    costUsd: Number.isFinite(cost) && cost >= 0 ? cost : 0,
    provider: typeof payload.provider === "string" && payload.provider ? payload.provider : null,
  };
}

/** One embedding call as usage, with the price OpenRouter reported for it. */
export function embeddingTokenUsage(result: SemanticEmbeddingResult): TokenUsage {
  return {
    calls: 1,
    inputTokens: result.tokenCount ?? 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedInputTokens: 0,
    costUsd: result.costUsd,
    models: { [EMBEDDING_MODEL]: 1 },
    providers: result.provider ? { [result.provider]: 1 } : {},
  };
}

export async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

export function noteTitle(rawText: string): string {
  return rawText.split("\n", 1)[0]?.trim().slice(0, 200) || "Untitled note";
}
