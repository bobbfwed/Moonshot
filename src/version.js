// The game's version, shown in the menu and the help panel so players can tell which build they are looking at
// (and whether the published site has caught up with the latest push).
//   VERSION  changes when the game changes in a big way. The owner decides when.
//            '0.0' while the first build is under way; it becomes 0.1.00 when all the initial
//            work in PLAN.md's build order is complete (the owner's decision).
//   RELEASE  goes up by one at most once per push to main, and only when the game's code has
//            changed since the last push; commits in between leave it alone. Shown after the
//            version with two digits: version 0.0, release 2 reads "0.0.02". It starts again
//            at 0 when VERSION changes.
// The full rules are in CLAUDE.md, section "Versioning".
export const VERSION = '0.0';
export const RELEASE = 10;

/** The whole thing as text, e.g. "0.0.02". */
export const versionText = () => `${VERSION}.${String(RELEASE).padStart(2, '0')}`;
