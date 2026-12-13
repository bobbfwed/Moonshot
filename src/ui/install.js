// Installing the game as an app on a phone or a computer. The browser offers it on its own terms
// (Chrome and Edge fire `beforeinstallprompt` once the page has a manifest, icons and a service
// worker); this keeps that offer so the menu can show an Install button only while it stands, and
// registers the do-nothing service worker (sw.js) that some browsers need before they offer it.
// Ported from "Factory Spaghetti" src/app/pwa.ts (watchInstall), by hand, the types dropped, and
// "No Receipt No Mercy" src/main.js (the service worker registered only on https).

/**
 * Reports when the browser offers to install the app. `offer` receives a function that shows the
 * browser's install dialog, or null once installing is no longer offered (installed, or used).
 */
export function watchInstall(offer) {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    offer(() => {
      // The browser's dialog can be shown once per offer.
      offer(null);
      try { const p = ev.prompt(); if (p && p.catch) p.catch(() => {}); } catch { /* not offered after all */ }
    });
  });
  window.addEventListener('appinstalled', () => offer(null));
}

/**
 * Registers the do-nothing service worker, only on a real web address (https): it is what lets
 * phones offer "Install app" / "Add to Home screen". It stores nothing (see sw.js).
 */
export function registerServiceWorker() {
  try {
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  } catch { /* no service workers here: the game works the same, it just cannot be installed */ }
}
