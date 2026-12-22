/**
 * Step 4: Flux illustration with a Clef Flash quality gate.
 *
 * Flux models have three recurring defects (flux-1-schnell especially): it renders the term as
 * typography (despite "no text" in the prompt), mangles human anatomy (hands
 * especially), and — when fed the guessing-game's deliberately vague
 * definition — drifts into generic mood-board scenes with no real connection
 * to the term. The prompt is built from a dedicated `illustration_brief_en`
 * field instead (see ai/prompts.ts) and bans humans outright; after
 * generating we ask Clef Flash whether text, humans, or an unrelated scene
 * came out, and regenerate once with a stricter prompt if so. The second attempt
 * is stored either way — a slightly flawed image beats a missing one, and the
 * admin can always regenerate the illustration alone.
 */

import { imageDataUrl, noulOf, runDecision, runImage } from "../ai/gateway.ts";
import { illustrationQuestions, imagePrompt } from "../ai/prompts.ts";

export interface IllustrationVerdict {
  ok: boolean;
  reason: string;
}

/** Above these probabilities the image has text or humans. */
export const TEXT_MAX = 0.5;
export const HUMANS_MAX = 0.5;
/**
 * Below this the image is about something else. Low on purpose: a loose,
 * metaphorical reading of the brief scored 0.14 in tests and must pass.
 */
export const DEPICTS_MIN = 0.05;

/**
 * Turns Clef Flash's answers into a verdict. Fail-open: a malformed answer
 * accepts the image — validation must never block publishing. Exported for
 * tests.
 */
export function illustrationVerdict(
  answers: Record<string, unknown>,
): IllustrationVerdict {
  try {
    const problems: string[] = [];
    if (noulOf(answers, "has_text") > TEXT_MAX) problems.push("text");
    if (noulOf(answers, "has_humans") > HUMANS_MAX) problems.push("humans");
    if (noulOf(answers, "depicts_brief") < DEPICTS_MIN) {
      problems.push("unrelated to the term");
    }
    return problems.length > 0
      ? { ok: false, reason: `image check flagged: ${problems.join(", ")}` }
      : { ok: true, reason: "image check passed" };
  } catch {
    return {
      ok: true,
      reason: "image check answer malformed, accepting image",
    };
  }
}

async function validate(
  ai: Ai,
  bytes: Uint8Array,
  illustrationBrief: string,
): Promise<IllustrationVerdict> {
  try {
    const answers = await runDecision(ai, {
      images: [imageDataUrl(bytes)],
      state: `Illustration brief: ${illustrationBrief.slice(0, 500)}`,
      questions: illustrationQuestions(),
    });
    return illustrationVerdict(answers);
  } catch (e) {
    // The check being down must not block the daily issue.
    return { ok: true, reason: `image check unavailable (${e})` };
  }
}

export async function illustrate(
  ai: Ai,
  images: R2Bucket,
  slug: string,
  illustrationBrief: string,
): Promise<{ key: string; note: string }> {
  let bytes = await runImage(ai, imagePrompt(illustrationBrief));
  let verdict = await validate(ai, bytes, illustrationBrief);
  let note = verdict.reason;

  if (!verdict.ok) {
    bytes = await runImage(ai, imagePrompt(illustrationBrief, 1));
    verdict = await validate(ai, bytes, illustrationBrief);
    note = `first attempt rejected (${note}); retry: ${verdict.reason}`;
  }

  const key = `terms/${slug}.png`;
  await images.put(key, bytes.buffer as ArrayBuffer, {
    httpMetadata: {
      contentType: "image/png",
      cacheControl: "public, max-age=31536000, immutable",
    },
  });
  return { key, note };
}
