// The relay servers ("TURN servers"), for when two players cannot reach each other directly.
// Copied from "No Receipt No Mercy" src/net/relay.js (of 26 December 2026) with its settings unchanged: by the
// owner's decision Moonshot uses the same relay accounts as his other games.
//
// Why: browsers in two houses usually find each other with the free public helper servers listed
// in transports.js. Two players on the SAME wifi (an in-person game night), or behind strict routers,
// office or mobile networks, need a relay to pass their traffic along. A direct link is always
// preferred: a relay carries traffic only where there is none.
//
//   RELAY        our relay, near the players. While it answers it is the only one in use.
//   SPARE_RELAY  free, but its servers are far away (five times slower). It is used, with the public
//                relays in transports.js, only while ours gives no answer (relaycheck.js finds that out).
//
// Our relay is a free account with Metered (metered.ca), made by the owner on 2026-12-26 and shared by
// all his games. Its free amount is small, probably 500 MB a month, and both directions count. There
// is no payment card in the account, so it cannot cost anything: when the amount is used up it stops
// until the next month, and the spare takes over. How much is used: https://dashboard.metered.ca
//
// To replace it: any provider with a fixed user name and password will do. Its dashboard has a page
// "ICE servers" or "TURN credentials". Paste below ONE address that starts with turn: (UDP, the
// quickest), ONE that starts with turns: on port 443 (it gets through networks that let only web
// pages pass), the user name and the password (often called "credential"). No more addresses than that:
// from five helper servers on, browsers take longer to link. If anything is missing or malformed the game
// leaves the relay out, because a browser would refuse every other helper server along with it.
// Then open tools/net-check.html (on the dev server or the published site): it says which relay answers, and how fast.
//
// BE AWARE: anything put in this file ships to every player's browser, so anyone who plays can
// read these details. Take a plan that stops at its limit, so nobody can run up a bill. These are the
// relays' own logins; the login of the provider's account must never be put in this file.

// (Metered also lists turn:global.relay.metered.ca:80?transport=tcp and turn:global.relay.metered.ca:443: equally fast.)
export const RELAY = {
  urls: ['turn:global.relay.metered.ca:80', 'turns:global.relay.metered.ca:443?transport=tcp'],
  username: '26a4cb1f3b0d3df68b0f5686',
  credential: 'CiC6jq3fTZ5oulih',
};

// The spare, filled in for No Receipt No Mercy 0.4.02: the owner's free account with ExpressTURN (expressturn.com). Its free plan
// offers one server on port 3478 only, reached both ways a browser can try (UDP first, TCP for
// networks that block UDP). The username and password are the ones its dashboard shows for the
// relay; they are not the login to the account.
export const SPARE_RELAY = {
  urls: ['turn:free.expressturn.com:3478', 'turn:free.expressturn.com:3478?transport=tcp'],
  username: '000000002111429644',
  credential: 'QPOb5LI6ymObLx9riR6npebv3yg=',
};
