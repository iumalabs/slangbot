/** Workers AI helpers. Pipeline-only — never import from route handlers. */

import {
  AI_GATEWAY,
  DECISION_MODEL,
  FALLBACK_IMAGE_MODEL,
  IMAGE_MODEL,
  REASONING_EFFORT,
  TEXT_MODEL,
} from "./models.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * Run a model through the AI Gateway; if the gateway is missing or broken
 * (e.g. AiGatewayError 2001 before the owner creates "slangbot-gw" in the
 * dashboard), fall back to a direct Workers AI call so the daily issue still
 * ships. The gateway is observability, not a functional dependency.
 */
async function runWithGatewayFallback(
  ai: Ai,
  model: string,
  inputs: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await ai.run(model, inputs, { gateway: AI_GATEWAY });
  } catch (e) {
    if (String(e).includes("AiGatewayError")) {
      console.warn(
        `AI Gateway "${AI_GATEWAY.id}" unavailable, calling Workers AI directly:`,
        e,
      );
      return await ai.run(model, inputs);
    }
    throw e;
  }
}

/**
 * Pull the generated text out of the model response. Workers AI text models
 * answer with `{response}`; via AI Gateway or newer runtimes the payload may
 * be nested (`{result: {response}}`) or OpenAI-shaped
 * (`{choices: [{message: {content}}]}`). Exported for tests.
 */
export function extractTextResponse(res: unknown): string {
  if (typeof res === "string") return res;
  if (res && typeof res === "object") {
    const r = res as Record<string, unknown>;
    if (typeof r.response === "string") return r.response;
    // LLaVA-style vision responses.
    if (typeof r.description === "string") return r.description;
    const result = r.result as Record<string, unknown> | undefined;
    if (result && typeof result.response === "string") return result.response;
    const choices = r.choices as
      | { message?: { content?: unknown } }[]
      | undefined;
    const content = choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
  }
  throw new Error(
    `unexpected text model response shape: ${
      JSON.stringify(res)?.slice(0, 300)
    }`,
  );
}

/** Run a text call with an explicit max_tokens cap. Returns the raw response text. */
export async function runText(
  ai: Ai,
  messages: ChatMessage[],
  maxTokens: number,
): Promise<string> {
  const res = await runWithGatewayFallback(ai, TEXT_MODEL, {
    messages,
    max_tokens: maxTokens,
    temperature: 0.7,
    reasoning_effort: REASONING_EFFORT,
  });
  return extractTextResponse(res);
}

/** Run the Flux image model; returns PNG/JPEG bytes. */
/** Side of the square illustration, in pixels. */
export const IMAGE_SIZE = 1024;

/**
 * FLUX.2 takes its inputs as a multipart form, passed to Workers AI as a
 * stream with its content type. Exported for tests.
 */
export function flux2Inputs(
  prompt: string,
): { multipart: { body: ReadableStream | null; contentType: string } } {
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("width", String(IMAGE_SIZE));
  form.append("height", String(IMAGE_SIZE));
  const encoded = new Response(form);
  return {
    multipart: {
      body: encoded.body,
      contentType: encoded.headers.get("content-type") ?? "",
    },
  };
}

/**
 * Draw with FLUX.2 [dev]; if that call fails, draw with flux-1-schnell so the
 * day still gets a picture. Returns PNG/JPEG bytes.
 */
export async function runImage(ai: Ai, prompt: string): Promise<Uint8Array> {
  try {
    return await imageBytes(
      await runWithGatewayFallback(ai, IMAGE_MODEL, flux2Inputs(prompt)),
    );
  } catch (e) {
    console.warn(
      `${IMAGE_MODEL} failed, drawing with ${FALLBACK_IMAGE_MODEL}:`,
      e,
    );
    return imageBytes(
      await runWithGatewayFallback(ai, FALLBACK_IMAGE_MODEL, {
        prompt,
        steps: 6,
      }),
    );
  }
}

/** Image bytes from a base64 `{image}` answer or a raw stream. Exported for tests. */
export async function imageBytes(raw: unknown): Promise<Uint8Array> {
  const res = raw as { image?: string } | ReadableStream;
  if (
    res && typeof res === "object" && "image" in res &&
    typeof res.image === "string"
  ) {
    const bin = atob(res.image);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  if (res instanceof ReadableStream) {
    const buf = await new Response(res).arrayBuffer();
    return new Uint8Array(buf);
  }
  throw new Error("unexpected image model response shape");
}

/** A Clef Flash question: yes/no, or a choice between described options. */
export type Question =
  | { type: "noul"; instructions: string }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };

/**
 * One Clef Flash call: typed questions about a state (and up to 4 images, as
 * data URLs), answered with probabilities. Throws on any failure; every
 * caller decides its own fallback.
 */
export async function runDecision(
  ai: Ai,
  input: {
    state: unknown;
    questions: Record<string, Question>;
    images?: string[];
  },
): Promise<Record<string, unknown>> {
  const res = await runWithGatewayFallback(ai, DECISION_MODEL, {
    model: "clef-flash",
    ...input,
  });
  const answers = (res as { answers?: unknown } | null)?.answers;
  if (!answers || typeof answers !== "object") {
    throw new Error("no answers from the decision model");
  }
  return answers as Record<string, unknown>;
}

/** Probability of "yes" for a noul question. Throws on a malformed answer. */
export function noulOf(answers: Record<string, unknown>, id: string): number {
  const p = (answers[id] as { noul?: unknown } | undefined)?.noul;
  if (typeof p !== "number" || !(p >= 0 && p <= 1)) {
    throw new Error(`no probability for ${id}`);
  }
  return p;
}

/** The chosen option and its probability. Throws unless it is one we offered. */
export function choiceOf(
  answers: Record<string, unknown>,
  id: string,
  allowed: readonly string[],
): { choice: string; probability: number } {
  const a = answers[id] as
    | { choice?: unknown; probabilities?: Record<string, unknown> }
    | undefined;
  const choice = a?.choice;
  if (typeof choice !== "string" || !allowed.includes(choice)) {
    throw new Error(`unexpected choice for ${id}: ${String(choice)}`);
  }
  const p = a?.probabilities?.[choice];
  return { choice, probability: typeof p === "number" ? p : 0 };
}

/** Image bytes as a data URL, the form Clef Flash accepts. */
export function imageDataUrl(bytes: Uint8Array): string {
  const mime = bytes[0] === 0xff && bytes[1] === 0xd8
    ? "image/jpeg"
    : bytes[0] === 0x52 && bytes[1] === 0x49
    ? "image/webp"
    : "image/png";
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

/**
 * Extract the first JSON object from a model response that may be wrapped in
 * code fences or prose. Throws if nothing parseable is found.
 */
export function extractJson<T>(raw: string): T {
  const cleaned = raw.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("no JSON object found in model output");
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}
