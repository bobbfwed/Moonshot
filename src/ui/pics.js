// The small pictures the HUD draws in markup (this file's own SVG, never a player's text): how a hit was
// made (the hit feed, 0.0.09; the highlights' caption, 0.1.00), the awards', and the end of a round's own
// marks (0.1.00): the leader's crown, a close call, a jump shot, the skip's fast-forward.
// Moved out of src/ui/hud.js in 0.1.00 so the end-of-round panels share them.

/**
 * 16 units square: the rock kinds as on the chips' rock marks (plain a diamond, heavy an amber square, a
 * splitter a teal triangle and its parts three small ones, a mine a disc with a red light), a meteor,
 * lava; the awards' (best aim, longest shot, a catch); a close call (a rock's path bending round a body)
 * and a jump (an arc rising from the ground).
 */
export const PICS = {
  plain: '<path d="M8 3.2l4.6 4.8L8 12.8 3.4 8z" class="i-plain"></path>',
  heavy: '<rect x="4" y="4" width="8" height="8" rx="1" class="i-heavy"></rect>',
  split: '<path d="M8 3.5l5 8.5H3z" class="i-split"></path>',
  part: '<path d="M5 3.5l2.6 4.3H2.4zM11 3.5l2.6 4.3H8.4zM8 8.7l2.6 4.3H5.4z" class="i-split"></path>',
  mine: '<circle cx="8" cy="8" r="4.6" class="i-mine"></circle><circle cx="8" cy="8" r="1.6" class="i-mine-l"></circle>',
  meteor: '<path d="M7.6 7.6L2.8 2.8M9.6 6.4L6.6 2.4M6.4 9.6L2.4 6.6" class="i-trail"></path><circle cx="10.2" cy="10.2" r="3.4" class="i-meteor"></circle>',
  lava: '<path d="M2 13c1.6-2.6 2.6-.6 3.8-3.2C7 7 7.6 3.2 9.4 6.4c.9 1.6 2.6.8 2.9 3.2.3 1.6 1.2 2.2 1.7 3.4z" class="i-lava"></path>',
  aim: '<circle cx="8" cy="8" r="4.8" class="i-line"></circle><circle cx="8" cy="8" r="1.3" class="i-dot"></circle><path d="M8 1v3M8 12v3M1 8h3M12 8h3" class="i-line"></path>',
  long: '<path d="M1.8 13.2Q8 -1.6 14.2 13.2" class="i-line"></path><path d="M14.2 13.2l-3-0.9M14.2 13.2l.4-3.1" class="i-line"></path>',
  catch: '<path d="M2.2 7.6a5.8 5.8 0 0 0 11.6 0" class="i-line"></path><path d="M8 1.6l2.6 2.8L8 7.2 5.4 4.4z" class="i-plain"></path>',
  // 0.1.00: a close call: a small body (a capsule) and a rock's path curving past it, close.
  near: '<rect x="3" y="5.2" width="3.4" height="8" rx="1.7" class="i-line"></rect><path d="M14.6 2.4Q7.4 5.6 9.4 14" class="i-dash"></path><path d="M12.2 3.2l2.4-.8-1 2.3" class="i-line"></path>',
  // 0.1.00: in the air: an arc leaving the ground and coming back.
  jump: '<path d="M1.6 13.6h12.8" class="i-line"></path><path d="M3.2 13.2Q8 0.8 12.8 13.2" class="i-line"></path><path d="M8 4.2v-2.4M6.6 3l1.4-1.4L9.4 3" class="i-line"></path>',
};

/** A picture as markup; `ring`: inside a circle (a ring shot). */
export const pic = (name, ring = false) => `<svg viewBox="0 0 16 16" class="fico">${ring
  ? `<circle cx="8" cy="8" r="7" class="i-ring"></circle><g transform="translate(8 8) scale(0.62) translate(-8 -8)">${PICS[name]}</g>`
  : PICS[name]}</svg>`;

/**
 * The end of a round's own marks (0.1.00), 24 units square: the leader's crown (three points on a band,
 * this game's thin-line look) and the skip (fast-forward to a bar, as the round skip's).
 */
export const MARKS = {
  crown: '<svg viewBox="0 0 24 24" class="ico crown"><path d="M3.5 17.5L2.5 7.5l5.2 4.3L12 4.5l4.3 7.3 5.2-4.3-1 10z" class="join fill-soft"></path><path d="M4 20.2h16"></path></svg>',
  skip: '<svg viewBox="0 0 24 24" class="ico"><path d="M3.5 6.5l7 5.5-7 5.5zM11 6.5l7 5.5-7 5.5z" class="fill"></path><path d="M20.2 6.5v11"></path></svg>',
  up: '<svg viewBox="0 0 10 10" class="mv-ico"><path d="M5 2l3.6 5H1.4z"></path></svg>',
  down: '<svg viewBox="0 0 10 10" class="mv-ico"><path d="M5 8L1.4 3h7.2z"></path></svg>',
};
