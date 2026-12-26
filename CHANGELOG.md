# Changelog

This is the list of changes to **Moonshot**, one entry per release, newest first. Each entry says what a player will notice.

The version number is shown in the menu, in help and in the settings. It reads like "0.1.00": the last two digits count the releases.

## 0.1.00 · 13 December 2026

**New**
- The end of a round is now one short show. First the winner: the view goes to the winner, whose name stands large in their colour under a crown, with the round's number under it. In teams it is the team's last player standing, with the team-mates named. A round that ends shared says DRAW.
- Then the highlights: up to 15 seconds of the round's best moments, replayed from where they happened. Hits, ring shots, jump shots, catches, close calls (a rock that passed within a hand's width) and the hit that decided the round are chosen, and moments between people come first. The last half second before each moment plays slowly. Thin bars at the top and bottom show it is a replay, and a caption shows who did what to whom. Hit sounds play softly.
- Then the standings, built up in front of you: the rows in the order before the round, the winner's row lights up and the new round win pops in, the rows slide to their new order with a mark for who went up or down, and the leader gets the crown. A player one win from the match has the last empty mark pulsing. In teams each team has a block with its members under it.
- You can skip your own highlights with the SKIP button, Enter or Escape. You then see the standings while the others finish. The next round starts once everyone has seen the highlights and the standings have been up for 5 seconds, and never later than the full length, so someone who is away never holds the room up. Playing alone, skipping goes straight on to the next round once the standings are built (a second press skips the build-up too).
- A setting "Highlights" (on by default). Off, you go from the winner straight to the standings.
- After the last round the standings become the final table: MATCH WON or MATCH LOST, the winner crowned, the awards under it, and AGAIN or LOBBY. In Respawn, which has no rounds, the same show plays once at the end of the match, and the points count up before the rows settle.
- The top bar shows which round it is and what wins the match: "R2" and one mark per round win needed, filled for the leader's wins.
- In Last One Standing, once only computer players are left in a round, the host (playing alone, you) can skip to its end: a SKIP button beside "OUT · WATCHING", or Enter. The round is worked out at once exactly as it would have been played. Other players see a small mark that the host can skip.
- Names float over the other players, with their colour, team mark and lives, but only while you can really see them: never for someone behind the horizon, a mountain, a boulder or a wall. The setting "Player names" turns them off.
- Lives show on every player: the coloured ring at each player's feet is split into one part per life, dark for a life lost, blinking white as it is lost.
- On a computer every button that has a key shows it in a small corner mark, and help lists every key in one table. Comma and full stop turn the view too, and a "watch the next player" button (V) appears while you are out.

**Better**
- The round-end and match-end panels are replaced by the standings above, which fit a phone held sideways with eight players.
- After a match in a room, everyone goes back to the lobby 10 seconds after all have seen the highlights, not 10 seconds after the last hit.
- If the host leaves during the end of a round, the new host carries on with the standings and the next round.

- Added on 26 December 2026: online games between players who cannot reach each other directly, as often on the same wifi, answer much faster. They now go through a relay close to the players; the relay used until now stays as a spare.

**Fixed**
- The buttons that turn the view looked like the restart button. They now show the planet under a curved arrow.

## Before 0.1.00

One release per push of game code. Everything below 0.1.00 was the initial build; 0.1.00 is the
version in which all of the initial work in `PLAN.md` was complete.

| Release | What it added | Pushed as |
|---|---|---|
| 0.0.11 | Four changes the owner asked for after playing. In Last One Standing, once only computer players are left in a round, the host (in solo play, you) can skip straight to its end: a SKIP button beside "OUT · WATCHING", or Enter; the round is worked out at once exactly as it would have been played (same winner, scores and awards), every page shows a moment of "skipped" and then the round's end, and nobody races across the screen afterwards; guests see a small mark that the host can skip. Turning the view: comma and full stop now turn it too (Z and X still do; the arrow keys still walk), the two buttons show the planet under a curved arrow, and on a device with a keyboard every button shows its key in a small cap; help lists every key in one table. Names float over the other players, with their colour, team mark and (Last One Standing) lives, only while most of the player is truly in sight: never for someone behind the horizon, a mountain, a boulder or a wall, nor off screen (setting: Player names). Lives show on every pawn: the coloured ring at its feet is split into one arc per life, lit for a life left, dark for one lost, blinking white as a life is lost. A "watch the next player" button while you are out. | 0.0.11 |
| 0.0.10 | Polish from a test of the published game: Rejoin is still offered after pressing Leave (for the same 10 minutes, with no reload; it is forgotten when you were removed by the host, the room closed, a host left a room with nobody else in it, or Rejoin finds no such room). The end panel's table has each name beside its colour mark, the score on the right. On a phone held sideways the menu's settings gear no longer touches the Rejoin button or the NAME label, and the settings panel has tighter rows, room above its first heading and, from 700 px wide, two columns. | 0.0.10 |
| 0.0.09 | Feel and feedback, with almost no text: being hit shakes the view a little, flashes the screen's edge red and vibrates a phone (both settings); your rock hitting someone shows a mark at the centre. A hit feed by the scoreboard (thrower, a picture of how, victim; no words). Ring shots: a rock that hits someone on its first pass round the world, after three quarters of the way round (270 to 450 degrees since the throw), is recognised by the host, has its own sound and a ring drawn round the world for the thrower, and scores 2 in Respawn. Knocked out (or waiting to come back), the camera follows whoever hit you; tap a chip or press V to watch someone else (an eye marks him). Awards on the end panel (ring shots, best aim, most catches, longest shot). In a first solo game a coach shows the throw, the walk and the ring-speed throw as moving pictures. | 0.0.09 |
| 0.0.08 | The room survives its host: the guest on the lowest seat takes over when the host leaves (at once) or his connection dies (about 10 s), from checkpoints the host sends him; everyone reconnects by themselves to the address their host announced, a running match resumes after a 3-second NEW HOST countdown with lives and scores as they were, and the old host can come back as a player and gets his seat back. The new host takes over the room's code, so joining by code works as before. A host only ever sees a token made for his room, never a player's own, and a player coming back tells nothing to a page that cannot first prove it is his room. After a reload the menu offers Rejoin for 10 minutes. Sounds are placed by the size of the world being played, not the standard one. | 0.0.08 |
| 0.0.07 | Moves and rocks: a jump (hold to charge, a dotted arc shows where you will land; hop over a ring shot, out of a crater, over a wall; throw from the top), a catch (a quarter-second window: a rock that would hit you goes into your hand; a miss roots you for a moment), and three special rocks found on the ground: heavy (slower, knocks back), splitter (three parts after 1.2 s) and mine (arms where it lands, goes off near anyone). Computer players use all of it by strength. Two control schemes: a joystick on the screen (the default on a phone) or tap to walk, with the joystick on either side; Jump and Catch buttons. A host setting turns the special rocks off. Fixed: after being knocked out, the restart button gave a match in which you moved extremely fast (the client kept the old match's clock). | 0.0.07 |
| 0.0.06 | The host chooses: the world (seven, with a map on each card, or random; a new layout), the mode (Last One Standing or Respawn: back after 3 s, points for hits, a clock or a score to reach, sudden death on a tie), free-for-all or two teams (ring and diamond marks, even out), up to 8 seats, and each computer player's strength (easy, normal, hard, calibrated so an idle player is not hunted down). A solo panel with the same choices. Fixes from the first test: the lobby fits a 320 px phone, a larger, centred player on a phone held sideways, no PAUSED label behind help, rocks in hand counted at once after a quick second throw, a hurried tap walks. | 0.0.06 |
| 0.0.05 | Seven worlds with terrain: heights, cover, lava, ice, dust and a moon; walkers find paths; computer players cope with all of it. A solo match takes `?world=<id>`. | 0.1.02, then relabelled |
| 0.0.04 | Sound effects made in code, a settings panel, keeping the screen awake, installing as an app. | 0.1.01 |
| 0.0.03 | Online play by room code: connections between browsers, menu, lobby, chat, rejoining, handling of failed and lost connections. | 0.1.00 |
| 0.0.02 | The game rebuilt as a host part and client parts, 2 to 4 seats, rounds and matches; solo play through the same path. | 0.0.02 |
| 0.0.01 | The single-device preview: you against three computer players. | 0.0.01 |

### A note on the numbers

Releases 0.0.03, 0.0.04 and 0.0.05 were first pushed under the numbers 0.1.00, 0.1.01 and 0.1.02.
The owner then decided that all of the initial work stays below 0.1.00. The game's version and the
local release tags were renumbered; the commit messages of that time still end with the old numbers
in brackets, because history is never rewritten.
