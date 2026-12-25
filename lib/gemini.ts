// Server-only Gemini API wrapper using @google/genai.
// Reads GEMINI_API_KEY, GEMINI_MODEL, and GEMINI_EMBEDDING_MODEL from env vars.
// Never hard-codes model names and never prints keys or environment values.

import { GoogleGenAI } from "@google/genai";
import { z } from "zod";

if (typeof window !== "undefined") {
  throw new Error("lib/gemini.ts is server-only and must not run in the browser.");
}

export const DEFAULT_EMBEDDING_DIMENSIONS = 768;

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI {
  if (cachedClient) {
    return cachedClient;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new Error("Missing GEMINI_API_KEY in environment.");
  }

  cachedClient = new GoogleGenAI({ apiKey });
  return cachedClient;
}

export function getGeminiModel(): string {
  const model = process.env.GEMINI_MODEL?.trim();
  if (!model) {
    throw new Error("Missing GEMINI_MODEL in environment.");
  }
  return model;
}

export function getGeminiEmbeddingModel(): string {
  const model = process.env.GEMINI_EMBEDDING_MODEL?.trim();
  if (!model) {
    throw new Error("Missing GEMINI_EMBEDDING_MODEL in environment.");
  }
  return model;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Detect free-tier rate limits (HTTP 429 / RESOURCE_EXHAUSTED) and brief 503 overload errors.
export function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }

  const record = err as { status?: unknown; code?: unknown; message?: unknown };
  const status = Number(record.status ?? record.code);
  if (status === 429 || status === 503) {
    return true;
  }

  const message = typeof record.message === "string" ? record.message : String(err);
  return /429|resource_exhausted|rate[\s_-]?limit|quota|too many requests|unavailable|overloaded/i.test(
    message
  );
}

// Parse a server-provided retry delay (e.g. "retryDelay":"12s" or "retry in 12.5s") if present.
function extractRetryDelayMs(err: unknown): number | null {
  const message =
    err instanceof Error ? err.message : typeof err === "string" ? err : "";

  const jsonMatch = message.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonMatch) {
    return Math.ceil(parseFloat(jsonMatch[1]) * 1000);
  }

  const textMatch = message.match(/retry(?:\s+in|\s+after)?\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    return Math.ceil(parseFloat(textMatch[1]) * 1000);
  }

  return null;
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

/**
 * Runs a Gemini API call and waits/retries automatically on rate-limit errors.
 */
export async function withRateLimitRetry<T>(
  operation: () => Promise<T>,
  label: string,
  options: RetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 2000;
  const maxDelayMs = options.maxDelayMs ?? 60_000;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;

      if (!isRateLimitError(err) || attempt === maxRetries) {
        throw err;
      }

      const hintedMs = extractRetryDelayMs(err);
      const exponentialMs = baseDelayMs * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 500);
      const waitMs = Math.min(maxDelayMs, (hintedMs ?? exponentialMs) + jitterMs);

      console.warn(
        `[gemini] ${label} hit rate limit (attempt ${attempt + 1}/${maxRetries}). Waiting ${Math.round(
          waitMs / 1000
        )}s before retry...`
      );
      await sleep(waitMs);
    }
  }

  throw lastError;
}

// Remove accidental ```json ... ``` markdown fences if a model adds them.
function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

// Convert a Zod v4 schema into a clean JSON Schema object for Gemini responseJsonSchema.
export function zodToCleanJsonSchema(
  schema: z.ZodType
): Record<string, unknown> {
  const raw = z.toJSONSchema(schema) as Record<string, unknown>;
  delete raw.$schema;
  return raw;
}

export interface GenerateStructuredJsonParams<TSchema extends z.ZodType> {
  systemInstruction?: string;
  prompt: string;
  schema: TSchema;
  jsonSchema?: Record<string, unknown>;
  temperature?: number;
  retry?: RetryOptions;
}

export interface GenerateStructuredJsonResult<TData> {
  data: TData;
  model: string;
}

/**
 * Generates structured JSON using GEMINI_MODEL and validates it with Zod.
 */
export async function generateStructuredJson<TSchema extends z.ZodType>(
  params: GenerateStructuredJsonParams<TSchema>
): Promise<GenerateStructuredJsonResult<z.infer<TSchema>>> {
  const client = getGeminiClient();
  const model = getGeminiModel();
  const responseJsonSchema =
    params.jsonSchema ?? zodToCleanJsonSchema(params.schema);

  const response = await withRateLimitRetry(
    () =>
      client.models.generateContent({
        model,
        contents: params.prompt,
        config: {
          ...(params.systemInstruction
            ? { systemInstruction: params.systemInstruction }
            : {}),
          responseMimeType: "application/json",
          responseJsonSchema,
          temperature: params.temperature ?? 0.1,
        },
      }),
    "generateContent",
    params.retry
  );

  const rawText = response.text;
  if (!rawText || rawText.trim().length === 0) {
    throw new Error("Gemini returned an empty JSON response.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFences(rawText));
  } catch {
    throw new Error("Gemini returned invalid JSON that could not be parsed.");
  }

  const validated = params.schema.safeParse(parsed);
  if (!validated.success) {
    throw new Error(
      `Gemini JSON failed schema validation: ${validated.error.issues
        .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
        .join("; ")}`
    );
  }

  return { data: validated.data, model };
}

export interface EmbedOptions {
  outputDimensionality?: number;
  taskType?: string;
  retry?: RetryOptions;
}

/**
 * Embeds multiple texts in one API call using GEMINI_EMBEDDING_MODEL.
 * Defaults to 768 dimensions to match the pgvector column in Supabase.
 */
export async function embedTexts(
  texts: string[],
  options: EmbedOptions = {}
): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const client = getGeminiClient();
  const model = getGeminiEmbeddingModel();
  const outputDimensionality =
    options.outputDimensionality ?? DEFAULT_EMBEDDING_DIMENSIONS;

  const response = await withRateLimitRetry(
    () =>
      client.models.embedContent({
        model,
        contents: texts,
        config: {
          outputDimensionality,
          ...(options.taskType ? { taskType: options.taskType } : {}),
        },
      }),
    "embedContent",
    options.retry
  );

  const embeddings = response.embeddings ?? [];
  if (embeddings.length !== texts.length) {
    throw new Error(
      `Expected ${texts.length} embeddings from Gemini, received ${embeddings.length}.`
    );
  }

  return embeddings.map((item, index) => {
    const values = item.values;
    if (!Array.isArray(values) || values.length !== outputDimensionality) {
      throw new Error(
        `Embedding at index ${index} has invalid dimension (expected ${outputDimensionality}, got ${
          values?.length ?? 0
        }).`
      );
    }
    return values;
  });
}

/**
 * Embeds a single text string into a 768-dimensional vector.
 */
export async function embedText(
  text: string,
  options: EmbedOptions = {}
): Promise<number[]> {
  const [vector] = await embedTexts([text], options);
  return vector;
}

/**
 * Formats a numeric embedding array as a pgvector literal string: "[0.1,0.2,...]".
 */
export function toPgVector(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
