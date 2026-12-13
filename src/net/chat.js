// Names and chat text, cleaned the same way on the host and in the page, and the chat rate limit.
// Pure: no page, no clock (time is passed in). The host is the one that matters: it cleans every
// name and line it accepts, so a hostile client gains nothing by skipping the cleaning on its side.
// Ported from "Factory Spaghetti" src/session/chat.ts (cleanChatText, ChatRateLimit; types
// dropped); names use the same cleaning, cut shorter.

/** Longest name, in characters (code points). */
export const NAME_LEN = 14;
/** Longest chat line, in characters (code points). */
export const CHAT_LEN = 200;
/** Longest text a `chat` message may carry before cleaning (UTF-16 units); longer is refused. */
export const CHAT_RAW_MAX = 1000;
/** Lines the host keeps and sends to someone who joins. */
export const CHAT_KEEP = 50;
/** At most this many lines from one connection in any CHAT_RATE_WINDOW_MS. */
export const CHAT_RATE_COUNT = 5;
export const CHAT_RATE_WINDOW_MS = 10000;

// Control characters (C0, DEL, C1) and the line and paragraph separators become spaces.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
// Bidirectional embeddings, overrides and isolates go (one could reorder the text around it), and
// so do the zero-width space, the word joiner and the byte-order mark. The zero-width non-joiner
// and joiner (U+200C, U+200D: needed in some scripts and in emoji) stay.
const INVISIBLE = /[\u202a-\u202e\u2066-\u2069\u200b\u2060\ufeff]/g;
// A visible character: anything but white space and invisible format characters.
const VISIBLE = /[^\s\p{Cf}]/u;
// Half of a surrogate pair on its own (not text) becomes the replacement character.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * Text as it is shown and stored: control characters and line breaks become spaces; direction
 * controls and zero-width characters are removed; runs of whitespace become one space; trimmed;
 * cut to `max` characters (by code point, so a character outside the basic plane is never split).
 * A text with no visible character left counts as empty ('').
 */
export function cleanText(raw, max) {
  if (typeof raw !== 'string') return '';
  const text = raw
    .slice(0, CHAT_RAW_MAX)
    .replace(LONE_SURROGATE, '�')
    .replace(CONTROL, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!VISIBLE.test(text)) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : text;
}

/** A chat line, cleaned (at most CHAT_LEN characters). '' means "nothing to send". */
export const cleanChatText = (raw) => cleanText(raw, CHAT_LEN);

/** A player name, cleaned (at most NAME_LEN characters), or `fallback` when nothing is left. */
export const cleanName = (raw, fallback = '') => cleanText(raw, NAME_LEN) || fallback;

/** The name a seat shows when its player gave none: "Player 2" for the second seat. */
export const defaultName = (seat) => (seat >= 0 ? `Player ${seat + 1}` : 'Guest');

/**
 * At most CHAT_RATE_COUNT lines in any CHAT_RATE_WINDOW_MS. The host keeps one per connection;
 * the window slides (each line counts for exactly the window's length after it was sent).
 */
export class ChatRateLimit {
  constructor(windowMs = CHAT_RATE_WINDOW_MS, count = CHAT_RATE_COUNT) {
    this.windowMs = windowMs;
    this.count = count;
    this.times = [];
  }

  /** Whether a line may go at time `now` (ms); when it may, it is counted. */
  take(now) {
    this.times = this.times.filter((t) => now - t < this.windowMs && t <= now);
    if (this.times.length >= this.count) return false;
    this.times.push(now);
    return true;
  }
}
