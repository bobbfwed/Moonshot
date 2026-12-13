// Keeps the screen on while a match is shown (Screen Wake Lock API), so a phone does not dim and
// lock in the middle of a round. The browser drops the lock whenever the page is hidden, so it is
// taken again when the page comes back. An absent API or a refusal (battery saver) is fine: the game
// just behaves like any page, and nothing is shown or thrown.
// Ported from "Factory Spaghetti" src/app/wakeLock.ts (ScreenKeeper), by hand, the types dropped.
//
//   const keeper = createScreenKeeper({ request, visible })
//     request()  navigator.wakeLock.request('screen'); undefined where the browser has none
//     visible()  the page is shown
//   keeper.setWanted(on)    a match is on screen and the player wants the screen kept on (call on
//                           every change; repeated calls are cheap)
//   keeper.onVisibility()   call on `visibilitychange`
//   keeper.held             true while the screen is held on

export function createScreenKeeper({ request, visible }) {
  let wanted = false;
  let sentinel = null;
  let asking = false;

  const held = () => !!sentinel && !sentinel.released;

  async function acquire() {
    if (!request || asking || held() || !visible()) return;
    asking = true;
    try {
      const s = await request();
      if (!wanted) { try { s.release().catch(() => {}); } catch { /* gone */ } return; }
      sentinel = s;
      s.addEventListener('release', () => { if (sentinel === s) sentinel = null; });
    } catch {
      // Refused (battery saver, not visible, no permission): tried again on the next visibility change.
    } finally {
      asking = false;
    }
  }

  function release() {
    const s = sentinel;
    sentinel = null;
    if (s && !s.released) { try { s.release().catch(() => {}); } catch { /* gone */ } }
  }

  return {
    get held() { return held(); },
    setWanted(on) {
      on = !!on;
      if (on === wanted) return;
      wanted = on;
      if (on) acquire(); else release();
    },
    onVisibility() {
      if (wanted && visible() && !held()) acquire();
    },
  };
}

/** The browser's wake lock request, or undefined where there is none. */
export function browserWakeRequest() {
  try {
    const wl = typeof navigator !== 'undefined' ? navigator.wakeLock : null;
    return wl && typeof wl.request === 'function' ? () => wl.request('screen') : undefined;
  } catch {
    return undefined;
  }
}
