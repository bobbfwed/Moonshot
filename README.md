# Moonshot

A game for 2 to 8 players, people or computer players, who walk on a small world and throw rocks at each other under real gravity. A slow throw drops close by. A throw at ring speed circles the whole world and comes back to the place it left. A faster throw is lost to space. The rules are easy to understand and hard to master. It plays in a browser, on a computer or on a phone.

![Five players on a small world, rocks in flight with their trails, the power gauge on the right and the radar at the bottom left](docs/screens/desktop-match.png)

**Play it now: https://bobbfwed.github.io/Moonshot/**

## The game

Aiming a throw: drag back from your player and the dotted line shows where the rock will go. The gauge on the right shows the speed, and the red ORBIT mark is ring speed, where the rock circles the world and comes back (here the line runs all the way round).

![Aiming a throw at ring speed, with the predicted path drawn round the world](docs/screens/desktop-aim.png)

Seven worlds, each with its own ground and its own hiding places. These three are Cinder, with seas of lava that swallow rocks, Frost, with ice to slide on, and Giant, with mountain ranges to shelter behind.

<p>
<img src="docs/screens/desktop-world-cinder.png" width="32%" alt="Cinder: a dark world with orange seas of lava">
<img src="docs/screens/desktop-world-frost.png" width="32%" alt="Frost: a pale world of ice plains">
<img src="docs/screens/desktop-world-giant.png" width="32%" alt="Giant: a large world with mountains">
</p>

On a phone held sideways: the joystick in the bottom-right corner walks, the buttons in the bottom-left corner jump and catch, and a drag anywhere else throws. The host of a room chooses the world and the mode in the lobby, and the standings are shown at the end of a round.

<p>
<img src="docs/screens/phone-match.png" width="32%" alt="Phone: a match on Cinder with the joystick, the Jump button and the Catch button">
<img src="docs/screens/phone-lobby.png" width="32%" alt="Phone: the lobby, where the host picks the world and the mode">
<img src="docs/screens/phone-standings.png" width="32%" alt="Phone: the standings at the end of a round">
</p>

The end of a round. First the last player standing is shown, then a replay of the best moments of the round with a caption saying who threw at whom, then the standings, where the winner's new win lights up and the rows slide into their new order.

![A replay of a hit at the end of a round, with its caption at the bottom and a skip button](docs/screens/desktop-replay.png)

![The standings after round 1, with the winner crowned and one win lit](docs/screens/desktop-standings.png)

## How it plays

- **The throw.** Drag back from your player and let go. The longer the drag, the faster the rock goes, and a dotted line shows where it will go. A slow throw drops nearby. At the ORBIT mark on the gauge the rock goes into orbit: it circles the world and comes back to where it was thrown, so it can hit someone from behind. Above that the rock is lost to space. A hit on someone's first pass round the world, after going at least three quarters of the way round, is a **ring shot**: it has its own sound and in Respawn it scores 2.
- **Walking, jumping, catching.** Walk with the stick or tap the ground. Hold Jump to charge a leap and let go; a dotted arc shows where you will land, and a well-timed hop lets a ring shot pass under your feet. Press Catch just as a rock reaches you and it goes into your hand instead of hitting you; press too early or too late and you stand rooted for a moment.
- **Rocks are limited.** Walk over a rock to pick it up. You can carry two. About one in four is special: a **heavy** rock flies slower and knocks back whoever it hits, a **splitter** breaks into three after a short flight, and a **mine** arms where it lands and goes off when anyone comes near, its thrower included. The host can turn special rocks off.
- **Two modes.** In **Last One Standing** you have three lives; the last one standing wins the round, and the first to win the chosen number of rounds wins the match. In **Respawn** nobody is out: a hit player comes back three seconds later somewhere safe, hits score points, and the match ends on a clock or a score. Either mode can be played in **two teams**, shown by a ring or a diamond on each player, never by colour alone.
- **Seven worlds.** Standard, Pebble (a small, fast moon), Giant (a large, slow planet with mountains), Rift (deep trenches and walls), Cinder (lava), Frost (ice and slowing dust) and Twin (a moon of its own that bends the long shots). Each world's layout changes with its seed.
- **The end of a round.** The winner is shown, then a replay of the round's best moments (people hitting people first), then the standings. After the last round comes the final table with awards such as most ring shots, best aim and most catches.

| | Mouse and keyboard | Touch |
|---|---|---|
| Walk | Click the ground, or WASD or the arrow keys | Joystick, or tap the ground |
| Throw | Drag back from your player and let go | Drag anywhere off the controls and let go |
| Jump | Hold Space, let go to leap | Hold the Jump button, let go to leap |
| Catch | E | Catch button |
| Swap rocks | Q | Tap your rock marks |
| Turn the view | Z and X, or , and . | The two turn buttons |

## What it does

- **Play online with a room code.** One player hosts in their browser; the others join with a 5-letter code or an invite link. There is no game server: browsers connect to each other directly, through a relay when a network needs one.
- **The room goes on when its host leaves.** Another player's browser takes over the running match after a short countdown, and the old host can come back to their seat.
- **Chat.** Everyone in a room can send short messages in the lobby and during the match.
- **Computer players of three strengths.** Easy, normal and hard. They fill empty seats, they never aim at a team-mate, and they can play a whole match against each other.
- **Phone-friendly and installable.** A joystick or tap to walk, with Jump and Catch buttons, for either hand; it can be installed from the browser as an app.
- **Highlights and awards.** The replay at the end of each round and the awards at the end of a match.

The list of changes is in [CHANGELOG.md](CHANGELOG.md).

## Running it on your computer

The game is made of JavaScript modules, which browsers do not load from a double-clicked file, so it needs a small local server (this needs [Node.js](https://nodejs.org)):

- On Windows, double-click `play.bat`. It starts the server and opens the game; close its window to stop.
- Or run `node tools/serve.mjs` and open the address it prints (<http://localhost:5173/>). Add `--lan` to let a phone on the same Wi-Fi open it too.

There is no build step and no package to install. The tests run with `npm test`.

## License

Moonshot is free to play, study, change and share for any noncommercial purpose, as long as Brandon Nimon is credited. Selling it or using it commercially is not permitted. The terms are the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md), which also lists the third-party libraries (three.js and PeerJS, both MIT).
