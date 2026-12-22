/** Step 2: one Clef Flash call picks today's term among the candidates. */

import { choiceOf, runDecision } from "../ai/gateway.ts";
import { pickQuestion } from "../ai/prompts.ts";
import { isBlocked } from "../lib/kv.ts";
import { slugify } from "../lib/slug.ts";
import type { Candidate } from "./harvest.ts";

export interface Pick {
  term: string;
  reason: string;
  source: string;
}

/** Clef Flash takes up to 255 options; "none" is one of them. */
const MAX_OFFERED = 120;

/**
 * The candidates the model may choose from: not blocked, not published, one
 * per slug. Policy is code, not model. Exported for tests.
 */
export function offerable(
  candidates: Candidate[],
  published: { slug: string; term: string }[],
  blocklist: string[],
): Candidate[] {
  const seen = new Set(published.map((p) => p.slug));
  const out: Candidate[] = [];
  for (const c of candidates) {
    const slug = slugify(c.term);
    if (
      !slug || c.term.length > 60 || seen.has(slug) ||
      isBlocked(c.term, blocklist)
    ) continue;
    seen.add(slug);
    out.push(c);
    if (out.length === MAX_OFFERED) break;
  }
  return out;
}

export async function pickTerm(
  ai: Ai,
  candidates: Candidate[],
  published: { slug: string; term: string }[],
  blocklist: string[],
): Promise<Pick> {
  const offered = offerable(candidates, published, blocklist);
  if (offered.length === 0) {
    throw new Error("no usable candidates (all blocked or published)");
  }
  try {
    const answers = await runDecision(ai, {
      state: {
        task: "Pick today's term",
        already_published: published.slice(0, 400).map((p) => p.term),
      },
      questions: {
        term: pickQuestion(offered.map((c) => `${c.term} (${c.source})`)),
      },
    });
    const ids = offered.map((_, i) => `t${i}`);
    const { choice, probability } = choiceOf(answers, "term", [
      ...ids,
      "none",
    ]);
    if (choice !== "none") {
      const c = offered[Number(choice.slice(1))];
      return {
        term: c.term,
        reason: `Clef Flash pick, p=${probability.toFixed(3)}`,
        source: c.source,
      };
    }
  } catch (e) {
    console.warn("pick: Clef Flash unavailable, using the first candidate:", e);
  }
  // Deterministic fallback: the first offerable candidate.
  return {
    term: offered[0].term,
    reason: "fallback: no pick from Clef Flash",
    source: offered[0].source,
  };
}
