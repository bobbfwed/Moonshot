// Short notices at the top centre ("Link copied", "That colour is taken") and standing ones that
// stay until taken down ("Host's screen is off"). They never take a tap (style.css), so one can
// never stand between a finger and a button. No timers: tick(now) once a frame takes away those
// whose time is up.
// Ported from "No Receipt No Mercy" src/ui/toasts.js (createToastList and the notices; the
// customer reviews are that game's own).
import { h } from './dom.js';

export const NOTICE_MS = 3500;
const MAX_NOTICES = 3;

/**
 * The timing of the toasts on screen, without the page: which are up, until when, and which go when.
 * Items are any objects; the list only adds `until` and `group` to its own records.
 */
export function createToastList() {
  const live = []; // { item, group, until }
  const dueOut = []; // reused by due(), which runs every frame
  return {
    /** Adds an item for `ms`; returns the items pushed out because its group holds more than `max`. */
    add(item, group, now, ms, max = 0) {
      live.push({ item, group, until: now + ms });
      const mine = live.filter((x) => x.group === group);
      const out = [];
      while (max && mine.length > max) { const x = mine.shift(); live.splice(live.indexOf(x), 1); out.push(x.item); }
      return out;
    },
    /** Takes an item away at once (a click). True if it was up. */
    dismiss(item) {
      const i = live.findIndex((x) => x.item === item);
      if (i < 0) return false;
      live.splice(i, 1);
      return true;
    },
    /**
     * Takes away whatever has had its time; returns them (in a list reused by the next call, so
     * the frame loop makes nothing new while no notice is up).
     */
    due(now) {
      dueOut.length = 0;
      for (let i = live.length - 1; i >= 0; i--) if (now >= live[i].until) dueOut.unshift(live.splice(i, 1)[0].item);
      return dueOut;
    },
    count: (group) => live.filter((x) => group === undefined || x.group === group).length,
  };
}

/** The notices, in `root`. */
export function createToasts(root) {
  const el = h('div', { class: 'notices', 'aria-live': 'polite' });
  root.append(el);
  const list = createToastList();

  /** A notice for a few seconds. kind: 'info' | 'warn' | 'good'. */
  function notice(text, kind = 'info') {
    const node = h('div', { class: `notice ${kind}` }, String(text ?? ''));
    el.prepend(node);
    for (const out of list.add(node, 'notice', performance.now(), NOTICE_MS, MAX_NOTICES)) out.remove();
  }

  /** A notice that stays until the returned function takes it down. */
  function standing(text, kind = 'warn') {
    const node = h('div', { class: `notice standing ${kind}`, role: 'status' }, String(text ?? ''));
    el.append(node);
    return () => node.remove();
  }

  /** Once a frame: notices whose time is up go. */
  function tick(now) {
    for (const node of list.due(now)) node.remove();
  }

  return { el, notice, standing, tick };
}
