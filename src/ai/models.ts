/**
 * Model ids and gateway config.
 *
 * COST GUARANTEE: Workers AI may ONLY be called from src/pipeline/ and
 * src/ai/ (daily cron + explicit admin actions). No user-facing request path
 * ever calls a model.
 */

/**
 * The entry writer. Of the models open to the Workers AI free allocation,
 * gpt-oss-120b wrote the best entries in a side-by-side test (2026-12-22) and
 * costs less per call than the Llama 3.3 70B it replaced.
 */
export const TEXT_MODEL = "@cf/openai/gpt-oss-120b";
/** gpt-oss requires a reasoning effort; "low" keeps the hidden reasoning short. */
export const REASONING_EFFORT = "low";
/**
 * The illustrator: FLUX.2 [dev], ~150 neurons a 1024x1024 image. It takes a
 * multipart form, not JSON (see runImage).
 */
export const IMAGE_MODEL = "@cf/black-forest-labs/flux-2-dev";
/** Used when an IMAGE_MODEL call fails, so the day still gets a picture. */
export const FALLBACK_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
/**
 * Typed decisions: today's term among the candidates, and the illustration
 * check (it reads images). Replaces LLaVA 1.5, removed from Workers AI on
 * 2026-11-20.
 */
export const DECISION_MODEL = "@cf/cloudflare/clef-flash";

/** All calls are routed through this AI Gateway (create it once, see README). */
export const AI_GATEWAY = { id: "slangbot-gw" };
