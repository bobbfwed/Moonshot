# Release history

One release per push of game code. Everything below 0.1.00 is the initial build; 0.1.00 will be the
version in which all of the initial work in `PLAN.md` is complete.

| Release | What it added | Pushed as |
|---|---|---|
| 0.0.06 | The host chooses: the world (seven, with a map on each card, or random; a new layout), the mode (Last One Standing or Respawn: back after 3 s, points for hits, a clock or a score to reach, sudden death on a tie), free-for-all or two teams (ring and diamond marks, even out), up to 8 seats, and each computer player's strength (easy, normal, hard, calibrated so an idle player is not hunted down). A solo panel with the same choices. Fixes from the first test: the lobby fits a 320 px phone, a larger, centred player on a phone held sideways, no PAUSED label behind help, rocks in hand counted at once after a quick second throw, a hurried tap walks. | 0.0.06 |
| 0.0.05 | Seven worlds with terrain: heights, cover, lava, ice, dust and a moon; walkers find paths; computer players cope with all of it. A solo match takes `?world=<id>`. | 0.1.02, then relabelled |
| 0.0.04 | Sound effects made in code, a settings panel, keeping the screen awake, installing as an app. | 0.1.01 |
| 0.0.03 | Online play by room code: connections between browsers, menu, lobby, chat, rejoining, handling of failed and lost connections. | 0.1.00 |
| 0.0.02 | The game rebuilt as a host part and client parts, 2 to 4 seats, rounds and matches; solo play through the same path. | 0.0.02 |
| 0.0.01 | The single-device preview: you against three computer players. | 0.0.01 |

## A note on the numbers

Releases 0.0.03, 0.0.04 and 0.0.05 were first pushed under the numbers 0.1.00, 0.1.01 and 0.1.02.
The owner then decided that all of the initial work stays below 0.1.00. The game's version and the
local release tags were renumbered; the commit messages of that time still end with the old numbers
in brackets, because history is never rewritten.
