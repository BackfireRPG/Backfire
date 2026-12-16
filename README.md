# Backfire

A self-hosted virtual table for Fiasco (card edition). One computer runs the server and everyone else joins from a browser with an invite link.

Backfire lays out the cards and keeps track of them. It doesn't enforce the rules: the host decides, as at a real table.

![The table in Act One: four players with Relationships, Needs, an Object and a Location between them](docs/screenshots/table.png)

No Fiasco content comes with Backfire. Import the print-and-play PDFs you own, or type in your own playsets. The cards in these screenshots are made up for the demo.

## Features

- One invite link per table. Each player types a name and picks a seat, and two players can share a computer.
- The host deals playset cards and players place Relationships, Needs, Objects and Locations between each other.
- The host marks whose scene it is and hands out Outcomes, which stay face down until the Tilt.
- At the Tilt and the Aftermath, Backfire adds up each player's total, finds the highest positive and negative, and suggests the matching Aftermath cards.
- Cameras with video only, no sound. Each camera shows the player's name, with their character's name underneath.
- Anyone can call Let's Not. It stays on every screen until the host clears it.
- The host can undo the last action or go back to the start of the scene.

| | |
|---|---|
| ![The Tilt, seen by the host: Outcome values, totals, highest positive and negative, and two Tilt cards](docs/screenshots/tilt.png) | ![The Aftermath: each player's total and their Aftermath card](docs/screenshots/aftermath.png) |
| The Tilt, seen by the host | The Aftermath |
| ![The host page: tables with invite links and seats, and the playsets](docs/screenshots/host.png) | ![The playset creator: cards grouped by category](docs/screenshots/creator.png) |
| The host page | The playset creator |

<p align="center"><img src="docs/screenshots/join-phone.png" width="260" alt="Joining a table on a phone: type a name and pick a free seat"><br>Joining from a phone</p>

## Cards

The importer takes a print-and-play playset or Engine deck PDF. It runs in your browser, finds the cards, reads their text and cuts out their pictures, then shows a review screen where you fix what it got wrong. Imported cards are stored only in the server's data folder.

The creator is for typing cards in by hand: Relationships, Needs, Objects and Locations grouped by category for a playset, or Outcomes, Aftermath and Let's Not cards for an Engine deck. You can paste a whole list at once.

## Running it

The server needs one computer that stays on while you play. Players only need a browser.

### The program

Download `backfire-<version>-linux-x64` from the Releases page and run it:

```bash
chmod +x backfire-0.5.0-linux-x64
```

```bash
./backfire-0.5.0-linux-x64
```

It's a single file with Node.js inside, and it unpacks what it needs into `~/.cache/Backfire` on first start. On other systems, use Docker or run it from source.

### From source

With [Node.js](https://nodejs.org) 22.18 or newer:

```bash
npm install
```

```bash
npm start
```

### With Docker (Linux)

```bash
docker compose -f deploy/compose.yaml up -d --build
```

For Docker Desktop on Mac and Windows, [deploy/Dockerfile](deploy/Dockerfile) shows how to run the image with mapped ports.

### First run

Open http://localhost:30000 on the server's computer. Set your name and a host password, then pick a certificate:

- DuckDNS (recommended): a free `yourname.duckdns.org` address with a trusted certificate.
- Your own domain and certificate files.
- Self-signed: works right away, but each player's browser shows a warning once.

Browsers only allow cameras on https:// pages, so some certificate is required.

### Inviting players

Create a table on the host page and send its invite link. Players outside your network need port 30000 forwarded to the server's computer, TCP for the page and UDP for the cameras.

To build invite links, the server looks up your public IP with ipify, Amazon's checkip or icanhazip. The host page hides the address until you click Show address, so it doesn't end up on a stream.

### Options

| Option | |
|---|---|
| `--data <folder>` | Settings, tables and imported playsets. Default: `~/.local/share/Backfire` on Linux, `~/Library/Application Support/Backfire` on macOS, `%LOCALAPPDATA%\Backfire` on Windows. Also `BACKFIRE_DATA`. |
| `--port <number>` | TCP for the web page and UDP for the cameras. Default: 30000. |
| `--web <folder>` | The built web app, if it isn't next to the program. |

The single-file program unpacks into `BACKFIRE_CACHE` if it's set.

## Development

```bash
npm run dev:server
```

```bash
npm run dev:web
```

The first runs the server with its data in `.data/server-dev`. The second serves the web app with Vite and proxies `/api` and `/ws` to the server.

| Command | |
|---|---|
| `npm test` | Tests for the table logic, the web app's helpers and the server. |
| `npm run check` | Type-checks everything. |
| `npm run build` | Builds the web app into `apps/web/dist`. |
| `npm run release` | Builds `dist/backfire/` (run with Node), its `.tar.gz`, and the single-file program (Linux). |
| `npm run docker` | Builds the Docker image. |

The PDF importer's test needs real PDFs, which can't be in the repository, so it runs only on the ones you list: `BACKFIRE_TEST_PDFS=/path/to/playset.pdf:/path/to/engine-deck.pdf npm test -w @backfire/pdf-import`.

| Folder | |
|---|---|
| `packages/protocol` | Messages between browser and server, checked with zod. |
| `packages/table` | The game: zones of cards, who may see and move what, totals. |
| `packages/pdf-import` | Finds the cards in a print-and-play PDF and reads them. |
| `apps/server` | Fastify, WebSockets, SQLite, certificates, and mediasoup for the cameras. |
| `apps/web` | The Svelte app for players and the host. |
| `scripts/release.ts` | Builds the release and the single-file program. |
| `deploy` | Dockerfile and Compose file. |

## Licence

Backfire is free to use, change and share for noncommercial purposes under the [PolyForm Noncommercial License 1.0.0](LICENSE.md). Bully Pulpit Games' fan licence for Fiasco covers free fan works only, so Backfire can't be sold or used commercially either.

Releases include the licences of the libraries and fonts Backfire is built with, in `THIRD-PARTY-LICENSES.txt`.

## Fiasco

Backfire is based on Fiasco by Bully Pulpit Games. If you don't have the game, get it from [bullypulpitgames.com](https://bullypulpitgames.com).

This is an unofficial, fan-made tool for Fiasco. Bully Pulpit Games is in no way affiliated with it. For more information, see https://bullypulpitgames.com/games/fiasco/license/

FIASCO™ and the FIASCO™ logo are trademarks of Bully Pulpit Games LLC. All rights reserved.
