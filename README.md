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

All config is listed in the docker compose file. Hydrabase works out of the box with 0 config. Though consider setting a username and enabling Spotify, and TMDB if you want films and TV shows.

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

Manually forward port 4545 (TCP & UDP) if you can. Without port forwarding, you won't be able to connect to connect to other peers who don't port forward.

When setting `PREFER_TRANSPORT`, you only change the transport for connections you initiate, not on ones initiated by other peers. Available transports are TCP and UTP.

The select port must be between 4000-5000. This limitation is not permanent, it is simply so we can reduce the number of non Hydrabase nodes we try to connect (DHT crawlers).

Unverified incoming peers share a one-minute budget for checking claimed hosts and connecting back to older peers. The node checks each host and port at most once and reuses the answer. It allows up to 8 new destinations per source (an IPv4 address or IPv6 /64), 16 ports per destination host, and 64 destinations total. Connections the node initiates independently do not count.

Equivalent spellings of an IP address or hostname share a limit. Different DNS names are not resolved and grouped by IP.

When the node asks a peer for its identity or for the reason of a refused connection, it follows up to 3 HTTP(S) redirects. They must stay on the same hostname and port, except that a redirect may switch between the default ports of HTTP (80) and HTTPS (443). Redirects with credentials are refused. The whole chain must finish within 10 seconds.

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

Hydrabase connections are made via either a WebSocket connection (TCP) or UTP. TCP is the default, and Hydrabase can fallback between TCP and UTP when needed.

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
