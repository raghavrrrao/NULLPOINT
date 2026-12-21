/**
 * Display-name validation (SEC-8).
 *
 * A display name is text another player typed, shown to everyone else. Two
 * rules make that safe, and this module is the first:
 *
 * 1. **Validate it here.** Strip what is invisible or reorders text — control
 *    characters, zero-width characters, bidirectional overrides — so a name can
 *    neither hide nor impersonate, collapse whitespace, and cap it at the wire's
 *    32 UTF-8 bytes without splitting a character. The server applies this to
 *    every name it issues; the client applies it again to every name it
 *    receives, because a client must not depend on a server's goodwill.
 * 2. **Render it as text.** Every place a name is drawn uses `textContent` or
 *    canvas `fillText`, never HTML. That rule is the client's, not this file's.
 *
 * Markup characters such as `<` and `&` are deliberately *kept*. Stripping them
 * would only hide whether rule 2 holds; with rule 2 they are harmless.
 */

import { LIMITS } from "../protocol/constants.ts";

/**
 * Code points removed from a name: C0/C1 controls, soft hyphen, zero-width and
 * joiner characters, bidi marks, embeddings, overrides and isolates, line and
 * paragraph separators, the BOM, interlinear annotation and object
 * replacement characters, and the invisible tag block.
 */
const INVISIBLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\ufff9-\ufffc\u{e0000}-\u{e007f}]/gu;

/** Any run of Unicode whitespace becomes one space. */
const WHITESPACE = /\s+/gu;

const encoder = new TextEncoder();

/** Truncates to at most `maxBytes` of UTF-8 without splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (encoder.encode(text).length <= maxBytes) return text;
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}

/**
 * A safe display name for `raw`, or `fallback` if nothing printable is left.
 * The fallback is used as given, so it must already be safe.
 */
export function sanitizeDisplayName(raw: string, fallback: string): string {
  // NFC first, so a name is not longer in bytes for having arrived decomposed.
  const visible = raw.normalize("NFC").replace(INVISIBLE, "").replace(WHITESPACE, " ").trim();
  const capped = truncateUtf8(visible, LIMITS.displayNameMaxBytes).trim();
  return capped.length > 0 ? capped : fallback;
}

/** The name shown for a player whose name is unknown or empty. */
export function fallbackDisplayName(playerId: number): string {
  return `player-${playerId}`;
}
