<h1 align="center">Hydrabase - Beta</h1>
<p align="center">Hydrabase is web-of-trust inspired consensus-less distributed relational database. Hydrabase is a P2P network that acts as a unified source of music metadata.
</p>
<p align="center">
  <img src="./public/logo-black.svg">
</p>
<p align="center">
  <img src="https://github.com/QuixThe2nd/Hydrabase/actions/workflows/docker-build-prod.yaml/badge.svg" />
  <img src="https://github.com/QuixThe2nd/Hydrabase/actions/workflows/checks.yaml/badge.svg" />
</p>
<a href="#install">Skip To Install</a>

## Why Hydrabase?

The core problem that Hydrabase aims to solve is making music metadata available to the masses. Currently, music metadata is gatekept and paywalled by certain greedy music companies. Hydrabase solves this by allowing users to distribute information they have access to that others might not. Hydrabase's entire purpose is to estimate the accuracy of metadata you wouldn't normally have access to.

## What is Hydrabase?

Hydrabase is a peer to peer (p2p) network of computers that continuously vote on things, letting applications read from shared state with probabilistic certainty instead of chain-style finality.

Hydrabase aims to source and organise music metadata across all peers in the network similar to how BitTorrent's DHT indexes torrent metadata. What makes Hydrabase powerful is that anyone can create a plugin and make new types of metadata available to the entire network.

## How does it work?

Peers that consistently vote in line with what you observe first-hand earn higher trust. Trust amplifies their future votes, where confidence in a value increases as more peers independently confirm it. Real data enters the system through real software ([SoulSync](https://github.com/Nezreka/SoulSync)) used by real people.

Hydrabase creates a shared knowledge base that doesn't need finality. Without finality, we don't need to rely on proof of work or proof of stake limitations. Proof of vote, creates a whole new paradigm where consensus isn't required and instead your confidence in a value is probabilistic. The most obvious benefit of this is no-fees.

## Install

The Docker Compose file lists common settings. Hydrabase works out of the box with 0 config. Though consider setting a username and enabling Spotify, and TMDB if you want films and TV shows.

### Opt 1: Docker

The compose file is available [here](https://raw.githubusercontent.com/QuixThe2nd/Hydrabase/refs/heads/main/compose.yaml).

Docker installs do not self-update from inside the container. Update them by pulling a newer image and recreating the container.

### Opt 2: Manual

To install:

```bash
git clone https://github.com/QuixThe2nd/Hydrabase
cd Hydrabase
# Install CMake with your system package manager
bun install
```

To run:

```bash
bun start
```

`bun start` serves the production web UI without changing the backend's `NODE_ENV`. `bun run dev` serves the development UI by default.

Manual installs started with `bun start` will automatically check for updates when Hydrabase starts and periodically while it is running. Auto-update only applies to clean git checkouts outside Docker.

To disable this behavior:

```bash
HYDRABASE_AUTO_UPDATE=false bun start
```

To keep the startup check but disable periodic polling, set `HYDRABASE_AUTO_UPDATE_INTERVAL_MS=0`.

If UPnP/automatic port forwarding says the `node-portmapping` native addon is unavailable, run:

```bash
bun pm trust node-portmapping
bun install
```

## Networking

Manually forward port 4545 (TCP & UDP) if you can. If neither peer can accept inbound connections, you can opt into WebRTC through a mutual peer.

When setting `PREFER_TRANSPORT`, you only change the transport for connections you initiate, not on ones initiated by other peers. Available transports are TCP and UTP.

The select port must be between 4000-5000. This limitation is not permanent, it is simply so we can reduce the number of non Hydrabase nodes we try to connect (DHT crawlers).

Unverified incoming peers share a one-minute budget for checking claimed hosts and connecting back to older peers. The node checks each host and port at most once and reuses the answer. It allows up to 8 new destinations per source (an IPv4 address or IPv6 /64), 16 ports per destination host, and 64 destinations total. Connections the node initiates independently do not count.

Equivalent spellings of an IP address or hostname share a limit. Different DNS names are not resolved and grouped by IP.

When the node asks a peer for its identity or for the reason of a refused connection, it follows up to 3 HTTP(S) redirects. They must stay on the same hostname and port, except that a redirect may switch between the default ports of HTTP (80) and HTTPS (443). Redirects with credentials are refused. The whole chain must finish within 10 seconds.

### WebRTC for two outbound-only nodes

Use three upgraded nodes. C must be reachable over TCP at its advertised Hydrabase address. A and B need outbound WebSocket access to C and UDP for ICE, not incoming Hydrabase ports. Exchange A's and B's **public account addresses** out of band; never share private keys. Use persistent accounts. Set these environment variables at startup (or under `services.hydrabase.environment` in Compose), then restart:

```sh
# On C only:
HYDRABASE_RTC_BROKER=true

# On A and B: replace with C's actual hostname:port (4000–5000).
HYDRABASE_RTC_VIA=broker.example:4545
# On A use B's address; on B use A's. Replace this example.
HYDRABASE_RTC_PEERS=0x0123456789abcdef0123456789abcdef01234567

# On A and B behind NAT: supply your own STUN server.
HYDRABASE_RTC_STUN=stun.example:3478
# For restrictive NAT optionally also configure TURN over UDP:
HYDRABASE_RTC_TURN=turn.example:3478
```

For TURN, inject `HYDRABASE_RTC_TURN_USER` and `HYDRABASE_RTC_TURN_PASSWORD` from a private `.env` into each endpoint. Use dedicated short-lived credentials. There are no default ICE servers. Without one, each side needs a usable public IPv4 host candidate. Endpoints need the `node-datachannel` native package for their platform; don't omit optional platform packages on install. C needs no ICE service or WebRTC listener.

Each endpoint dials C automatically, proves its account without a callback, and subscribes to up to four comma-separated lowercase addresses (no spaces). C only introduces reciprocal subscribers. The lower address starts negotiation unless already connected; this is not a DHT-wide or per-failed-host retry. Check **Peers** for `RTC` alongside the WebSocket connection to C. `address:0` identifies an account, not a dialable host. If a negotiation times out or a direct link drops, reconnect to C or restart an endpoint to trigger a new introduction. Unset the RTC variables and restart to disable. Ordinary WebSocket/uTP login and fallback remain separate; an old node cannot serve as C.

The endpoint recognises C by the account that answers at `HYDRABASE_RTC_VIA`, whatever hostname C goes by. If C advertises a different hostname that leads to the same account, **Peers** shows that one, or possibly the configured address if that is a loopback or private one. After its first broker login, the endpoint saves the configured address. While it is not logged in to C, it retries the login up to 10 times with growing delays: after a failed first login, whenever its connection to C is lost, and while it only has an ordinary connection to C. Losing a connection to C starts a new set of retries, unless that happens during a login attempt. The login replaces an ordinary connection only once both sides know that it is complete. If C refuses RTC logins or the link is too slow for them, the ordinary connection stays, or the first retry opens one. Each broker login renews its subscriptions, which an ordinary connection does not.

C sees subscriptions, timing and ordinary peer traffic on its own connections. WebSocket signalling is not a private tunnel: use a trusted network to protect this metadata. Signed ephemeral keys encrypt ICE details end to end. Both accounts sign the session and DTLS fingerprints on the ordered, reliable data channel. C cannot substitute a peer, but can prevent a connection. C never relays the data channel and can leave once it opens. TURN can relay encrypted packets; it does not hide public addresses from the other endpoint. Only allow peers and ICE servers you trust.

Limits: 32 simultaneous broker logins (5 seconds each), 256 subscriptions by connection, 32 control frames per connection per minute, 6 KiB per frame, 4 pending sessions per endpoint, 20 seconds for each step of an attempt and so at most 2 minutes for all of them. Keep clocks within 30 seconds; nodes remember up to 64 session IDs for 61 seconds. Each side shares at most 8 public IPv4 UDP candidates on ports 1024–65535, never LAN addresses, related addresses or DNS names. IPv6-only and UDP-blocked networks are unsupported. `HYDRABASE_RTC_LOOPBACK_ONLY=true` is for isolated tests only: both endpoints use only 127.0.0.1, C must be at 127.0.0.1 and no ICE servers may be configured. Oversized messages (over 4 MiB) or more than 8 MiB queued close the channel.

**Optional Linux check** (separate from `bun test`): from the repo root with dependencies installed, Bun on `PATH`, Python 3.12+, `iproute2`, `nftables` and unprivileged user/network namespaces enabled, run:

```sh
unshare -rn /usr/bin/python3 -u scripts/check-webrtc.py
```

The harness creates an unrouted bridge and three fresh namespaces. It uses virtual IPv4 host candidates with production ICE filtering, loopback dashboard control and fake TMDB. Before launching nodes it drops non-loopback TCP and UDP to A and B on 4545. It checks the listeners and drop counters, then verifies a B-only search over RTC after C exits. Append `--no-firewall` for the negative control: the namespaces remain isolated but all four inbound paths should work and the check must fail. This does not test NAT traversal or TURN.

## Browser Library

A website can search Hydrabase from the page itself, without a backend. You supply the metadata plugins, and every open page is a peer that also answers the other pages in its room.

Hydrabase is not on npm. Run `bun install` and `bun run build-browser` in a checkout of this repository. That writes one ES module, `dist/browser/index.js`, with its types next to it. Serve that file, or add the checkout as a dependency and import `hydrabase/browser`:

```js
import { createHydrabase, TMDB } from 'hydrabase/browser'

const db = await createHydrabase({
  plugins: [new TMDB()], // Better: new TMDB('your TMDB key')
  room: 'example-site',
  trackers: ['wss://tracker.example'],
  relays: ['wss://relay.example'],
  brokers: ['wss://broker.example'],
  iceServers: [{ urls: 'stun:stun.example:3478' }],
})
const films = await db.search('movies', 'dune')
await db.close()
```

Importing the library does nothing until you call `createHydrabase`. Only `plugins` is required. Without `trackers`, `relays` and `brokers`, a search covers just this page.

- `db.search(type, query)` returns the results of your plugins, merged with those of connected pages. It waits up to 5 seconds for a page that does not answer. `type` is `movies`, `shows`, `tracks`, `artists`, `albums`, `artist.albums`, `artist.tracks` or `album.tracks`.
- `db.peerCount` is the number of pages this one is connected to. It starts at 0, because `createHydrabase` does not wait for other pages.
- `db.status()` returns what the page measures right now: its address, its connected pages with their plugins, traffic and uptime, and the types of search that your plugins answer. What a page says about itself, such as its name, can be anything.
- `onWarning: message => {}` is an option that receives everything that goes wrong without failing a search, such as a server that is down or a plugin that fails. It also recommends a TMDB key if you set none. By default, warnings go to the console.

**Set your own TMDB key** before you rely on this. `new TMDB()` works without one by using the public keys that [freekeys](https://github.com/rickylawson/freekeys) collected. Those belong to others. They may be rate limited or withdrawn at any time, and nobody promises that they work. Each page starts with a random one. If TMDB refuses or limits that, the page moves on to another, at most twice per search. [Get a key from TMDB](https://www.themoviedb.org/settings/api) and pass it as `new TMDB('your TMDB key')`. The page then uses only that one, never a shared one.

**Anything else from TMDB**, such as people or trending films, comes from the plugin itself: `await tmdb.request('search/multi', { query: 'dune' })`. Keep the plugin in a variable for that, `const tmdb = new TMDB()`. It takes any path of the [TMDB API](https://developer.themoviedb.org/reference) that only reads, and returns the JSON as TMDB sends it. It uses the same key as a search. Other pages are not asked.

**Your own plugins** are objects with an `id` and the methods that your service offers, such as `searchTracks(query)` or `searchMovies(query)`. See `MetadataPlugin` in the types. Pages exchange music from any plugin, but films and TV shows only from TMDB, and only if both pages use the TMDB plugin. What your own plugin returns for films and TV shows stays on the page.

**Pages find each other** if they name the same `room` and share at least one server. They then connect directly, and keep searching each other when the server goes down. Use any mix of these three kinds, and leave out those that you do not want. All of them work at the same time, and two pages that meet through several still connect once. Give every page the same list, with more than one server.

| Option | What it takes | Who runs it |
|---|---|---|
| `trackers` | WebTorrent trackers | Strangers, for anybody to use |
| `relays` | Nostr relays that accept events from anybody | Strangers, for anybody to use |
| `brokers` | Hydrabase nodes | You, or somebody you know |

There is no default list, because public servers come and go. `bun scripts/check-public.ts` tries some of them, or those that you name with `--tracker` and `--relay`, and says through which ones two pages find each other. A page connects to at most 8 others. Anybody who knows the name of a room can join it.

**A broker** is a Hydrabase node newer than 0.1.11 that runs with `HYDRABASE_RTC_BROKER=true`. Pages served over HTTPS can only use `wss://`, so put a reverse proxy with TLS in front of the node. A broker holds up to 256 pages per room and 1024 in total.

**ICE servers** are needed in practice, because browsers hide their local addresses. There is no default. STUN is enough for most visitors. Some networks need TURN, and so may visitors who share a router. Only public IPv4 addresses are used.

**The dashboard of a node** is there for a page too, as a second module, `dist/browser/ui.js`. It brings its own copy of React, and only websites that import it load that:

```js
import { openHydrabaseUI } from 'hydrabase/browser/ui'

const ui = openHydrabaseUI(document.querySelector('#hydrabase'), db)
ui.log('Sharing is on')
ui.close()
```

- `openHydrabaseUI(element, db)` adds the dashboard to `element` and fills it, so give that a height. It shows an overview, a search and the connected pages, and leaves out what only a node has. It adapts to the width of the element, down to that of a phone.
- `ui.log(text)` adds a short line to the activity feed, as text and never as HTML.
- `ui.show(db)` shows another Hydrabase object from now on, for example after the visitor changed a setting and you called `createHydrabase` again. The open screen and the activity feed stay.
- `ui.close()` removes everything that was added. The Hydrabase object stays connected until you close it yourself.

The dashboard shares no styles with your website, and changes neither the address, the history nor the storage of the page. While somebody types in it, your website only receives Tab, Escape and keys pressed with Ctrl, Alt or Meta. A Content-Security-Policy needs no exception for its styles, but pictures need their servers in `img-src`, which is `https://image.tmdb.org` for films. Without that, films appear without pictures.

Before you put this on a website, know that:

- **Your TMDB key is public.** Every visitor can read any key that you pass to the library. Searches by other visitors also use it, at most 60 a minute per page.
- **Visitors can see each other's IP address** when their pages connect directly, as well as each other's searches. Tell them if your privacy rules require it.
- **The servers learn something too**, but never the searches. All of them see the IP address of each visitor and, from the browser, the address of your website. A broker also sees the name of the room. Trackers and relays only see a code for it, and so which visitors are in the same room. What pages say there is encrypted with a key made from the name, so a name that is hard to guess keeps strangers out. Nobody but the two pages can read how to connect to them, whoever knows the name.
- **Results come from strangers.** Each one is checked for its format, and its links can only be `http` or `https`, but the text can be anything. Insert it as text, never as HTML.
- Each page gets a new account, and keeps results in memory only. Both are gone when it closes.

**Optional Linux check** (separate from `bun test`): with Chromium, `iproute2`, `nftables` and unprivileged user/network namespaces, run:

```sh
unshare -rn bun scripts/check-browser.ts
```

It opens the built library in three Chromium browsers, each behind its own NAT router, in a network that is not connected to any other. They meet through nothing but a local tracker, then nothing but a local relay, and then a real broker, each with a small STUN server and fake TMDB answers. It checks searches between pages with and without each server, and that pages in different rooms, or without STUN, do not connect. It also checks that a page without a TMDB key moves past keys that TMDB refuses, and that the dashboard shows another page and one of its films, works with the keyboard and in a narrow element, and leaves the website as it was. It does not cover TURN, `wss://`, other browsers or stricter kinds of NAT.

**Optional check between two networks:** `scripts/check-internet.ts` is one of two sides that meet through real public servers, each in its own Chromium. Each side passes once it has a film that only the other one knows, and then stays for up to a minute until the other one has its film too. Run both with the same room, method and servers, within the `--timeout` of whichever starts first. It prints no IP addresses. If it fails, it says whether the sides were never introduced, or were introduced but could not connect directly.

The workflow `browser-internet.yaml` runs side `b` on GitHub, once with trackers and once with relays. A push to `test/browser-internet` starts it, in a room named after the full hash of the pushed commit. So start side `a` first, then push:

```sh
ROOM=$(git rev-parse HEAD)
bun scripts/check-internet.ts --room "$ROOM" --side a --method trackers --timeout 600 & TRACKERS=$!
bun scripts/check-internet.ts --room "$ROOM" --side a --method relays --timeout 600 & RELAYS=$!
git push origin HEAD:test/browser-internet
wait $TRACKERS; echo "Side a with trackers: exit $?"
wait $RELAYS; echo "Side a with relays: exit $?"
gh run list --workflow browser-internet.yaml --commit "$ROOM"
```

The check has passed when all four sides have. To try the same commit again, start side `a` again and then use `gh run rerun`. Once the workflow is on the default branch, `gh workflow run browser-internet.yaml --ref BRANCH -f room=NAME` starts it in a room of your choice. Anybody can read the name of the room on GitHub, and whoever joins it learns the IP address of both sides.

## API Documentation

### 1. Connection & Authentication

To make an API request, you need to connect to a Hydrabase node via WebSocket. Connect to `ws://ip_address:4545` with the `x-api-key` header set to the node's `API_KEY`. The node refuses a wrong key with HTTP status 401. A node without an API key refuses all API connections the same way.

### 2. Requests

Once connected to a node, you can trigger searches by sending a message structured like so:

```jsonc
{
  "request": {
    "type": "artists", // "artists" | "tracks" | "albums" | "movies" | "shows"
    "query": "black eyed peas"
  },
  "nonce": 0
}
```

Nonces are optional but recommended, they can be any number, but should be unique to that request. That way when the server responds, you know which request it's for:

```jsonc
{
  "response": [
    {
      "name": "Black Eyed Peas",
      "soul_id": "soul_202144721720576658",
      "id": "360391",
      "plugin_id": "iTunes",
      "confidence": 1
      // ...
    },
    {
      "name": "Black Eyed Peas",
      "soul_id": "soul_2038199553408899024",
      "id": "1yxSLGMDHlW21z4YXirZDS",
      "plugin_id": "Spotify",
      "confidence": 0.83
      // ...
    }
  ],
  "nonce": 0
}
```

An empty `response: []` means no results. There is no separate search error reply. The web UI reports an unavailable WebSocket when it cannot send a search, and times out a sent search after 30 seconds without a matching reply.

Searches for `movies` and `shows` need a node with a TMDB key (see [Films and TV Shows](#films-and-tv-shows)). Without one, they only find results that the node saved earlier.

### 3. Lookups

To lookup items, the query must be the Soul ID:

```jsonc
{
  "request": {
    "type": "artist.tracks", // "artist.albums" | "artist.tracks" | "album.tracks"
    "query": "soul_202144721720576658"
  },
  "nonce": 1
}
```

## How it Works

As Hydrabase is under active development, this section will be incomplete. Here is what is currently functional (might be outdated):

### Peer Discovery

#### DHT

Hydrabase nodes connect to BitTorrent's DHT network and query it for an infohash of a torrent that doesn't exist, then announce that they're seeding it. This infohash can be anything, as long as all peers use the same one. This allows for peers to find each other without a centralised tracker or signalling server.

The search repeats every 15 minutes (`dht.reannounce`). While a node has no peers it searches sooner: after 30 seconds, then doubling the wait each time up to the normal interval. An address that could not be reached is tried again when a later search finds it, at most once a minute.

The infohash changes every hour, at half past. Other nodes only move to the new one at their next announce, so for the first 20 minutes a node without peers also searches the previous infohash.

#### Gossip Network

Each time 2 Hydrabase nodes create a connection, they announce each other to all known peers and also announce all known peers to the new peer. This acts as a more reliable peer discovery network, using DHT as a bootstrap network. After your first connection, you'll rapidly connect to all other peers.

### Local Metadata Lookups

Hydrabase nodes can run plugins. For now, only iTunes, Spotify & TMDB plugins exist. These plugins expose search functions which are used to search external metadata providers directly, iTunes & Spotify for music and TMDB for films and TV shows.

#### Films and TV Shows

Set `TMDB_API_KEY` to search [TMDB](https://www.themoviedb.org) for films and TV shows. It takes either of the two credentials in the [API settings](https://www.themoviedb.org/settings/api) of a TMDB account: the API key (v3) or the API Read Access Token (v4).

- A search returns at most the first 3 pages of TMDB's results, which is 60 films or TV shows, plus matching ones that the node saved earlier.
- TMDB forbids keeping its data for more than 6 months, so nodes delete saved films and TV shows 180 days after they were last fetched.
- Nodes exchange films and TV shows only if both run the TMDB plugin. A search then also asks the connected peers that announce it, and a peer gets only what the node fetched from TMDB itself. A peer without TMDB that asks for films or TV shows gets an empty response.
- Each film or TV show that a peer sends carries the time it was fetched from TMDB. It is saved with that time, so it is deleted 180 days after it was fetched, however late it arrived. Those without a usable time are dropped.

This product uses the TMDB API but is not endorsed or certified by TMDB.

### Remote Metadata Lookups

Hydrabase nodes can query their peers to lookup metadata for them. This will trigger a local lookup on the peer's end with the results relayed.

Responses to peers omit rows that fail the HIP2 schema for the requested result type. For example, tracks and albums need artwork URLs, but artists may have an empty artwork string. If no rows pass, the peer receives an empty response. This filter does not apply to the local API or web UI.

### Identities

Each Hydrabase node has its own public key used to identify itself. This is used both for reputation and to de-duplicate connections and avoid connecting to itself.

### Peer Reputation

Historic peer responses are kept track of, like a ledger of votes. The confidence we have in a peer is calculated as a score between 0-1, 0 meaning "I've only ever seen them lie" and 1 meaning "I've only ever seen them tell the truth." Only responses we can check count: those for items our own plugins have returned too. A peer without any starts at 0. This score is used to weigh votes when deciding on the "correct" response. Aka, peers that we have a longer history with are more trustworthy that newer peers.

### Result Confidence

Each API response includes a confidence score. This score represents how trustworthy that individual result is. That confidence score is derived from a series of sub-confidence scores such as peer scores.

To break this down, lets say a peer with a confidence score of 0.8 votes that the track id of a song is xxxxx with 0.9 certainty, the confidence in that id is 0.72. If a later lookup that involves that ID, and that lookup from a peer with a 0.95 reputation and 0.4 confidence (0.38 score) relies on that id, the confidence in the lookup will be 0.2736.

The formulas used to derive these numbers are configurable. A threshold can then be set by applications integrating Hydrabase defining minimum scores allowed for different types of information, to avoid trusting results with a 0.2736 score.

### Cache Layer

Metadata discovered via API lookups and other peers is stored in a database. When queried, Hydrabase will query your local cache, any configured plugins, and peers. When a peer receives a request, they will only search their local cache and plugins, they won't relay to other peers.

### Transport Layer

TCP (WebSocket) is the default, with fallback between TCP and uTP. [WebRTC](#webrtc-for-two-outbound-only-nodes) is a separate, opt-in data channel for mutually selected accounts.

### Future Plans

While everything listed above is working, Hydrabase is incomplete. I scatter `TODO`s throughout the code, so if you're super curious, I've listed technical next-steps.

The major flaws I currently need to address include:
- Time is not taken into account when calculating reputation
- Soul ID implementation is incomplete
- Human feedback not yet possible

## Versioning

### Protocol Versioning

A Hydrabase Improvement Proposals (HIP) defines hows peers communicate with each other, they're essentially API specifications/capabilities. Each new type of communication uses a new HIP number (HIP1, HIP2, etc). For example, HIP2 defines how request/response messages are structured, and HIP3 defines how peers authenticate each other. Currently, I am rapidly iterating on Hydrabase, so HIPs are changing, however, once ready for production, HIPs will be immutable. Once immutable, if the authentication protocol needs updating, HIP3v2 will be created.

### Application Versioning

v**MAJOR.MINOR.PATCH**:

- MAJOR = Protocol breaking (wire-incompatible, peers must upgrade)
- MINOR = Protocol additive OR app breaking (with clear changelog)
- PATCH = App-level fixes/updates

<!-- ![Star History Chart](https://api.star-history.com/image?repos=QuixThe2nd/Hydrabase&type=date&legend=top-left) -->
