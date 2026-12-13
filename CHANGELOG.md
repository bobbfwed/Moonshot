# Release history

One release per push of game code. Everything below 0.1.00 is the initial build; 0.1.00 will be the
version in which all of the initial work in `PLAN.md` is complete.

| Release | What it added | Pushed as |
|---|---|---|
| 0.0.09 | Feel and feedback, with almost no text: being hit shakes the view a little, flashes the screen's edge red and vibrates a phone (both settings); your rock hitting someone shows a mark at the centre. A hit feed by the scoreboard (thrower, a picture of how, victim; no words). Ring shots: a rock that hits someone on its first pass round the world, after three quarters of the way round (270 to 450 degrees since the throw), is recognised by the host, has its own sound and a ring drawn round the world for the thrower, and scores 2 in Respawn. Knocked out (or waiting to come back), the camera follows whoever hit you; tap a chip or press V to watch someone else (an eye marks him). Awards on the end panel (ring shots, best aim, most catches, longest shot). In a first solo game a coach shows the throw, the walk and the ring-speed throw as moving pictures. | |
| 0.0.08 | The room survives its host: the guest on the lowest seat takes over when the host leaves (at once) or his connection dies (about 10 s), from checkpoints the host sends him; everyone reconnects by themselves to the address their host announced, a running match resumes after a 3-second NEW HOST countdown with lives and scores as they were, and the old host can come back as a player and gets his seat back. The new host takes over the room's code, so joining by code works as before. A host only ever sees a token made for his room, never a player's own, and a player coming back tells nothing to a page that cannot first prove it is his room. After a reload the menu offers Rejoin for 10 minutes. Sounds are placed by the size of the world being played, not the standard one. | |
| 0.0.07 | Moves and rocks: a jump (hold to charge, a dotted arc shows where you will land; hop over a ring shot, out of a crater, over a wall; throw from the top), a catch (a quarter-second window: a rock that would hit you goes into your hand; a miss roots you for a moment), and three special rocks found on the ground: heavy (slower, knocks back), splitter (three parts after 1.2 s) and mine (arms where it lands, goes off near anyone). Computer players use all of it by strength. Two control schemes: a joystick on the screen (the default on a phone) or tap to walk, with the joystick on either side; Jump and Catch buttons. A host setting turns the special rocks off. Fixed: after being knocked out, the restart button gave a match in which you moved extremely fast (the client kept the old match's clock). | 0.0.07 |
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
