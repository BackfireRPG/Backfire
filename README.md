# Backfire

A self-hosted virtual table for Fiasco (card edition). One computer runs the server and everyone else joins from a browser with an invite link.

![The table in Act One: four players with Relationships, Needs, an Object and a Location between them](docs/screenshots/table.png)

No Fiasco content comes with Backfire. Import the print-and-play PDFs you own, or type in your own playsets.

## Features

- PDF import for print-and-play playsets and Engine decks. It runs in the browser, finds the cards, reads their text and cuts out their pictures, then shows a review screen for fixing mistakes. Imported cards are stored only in the server's data folder.
- A creator for typing in your own playsets and Engine decks, with cards grouped by category. You can paste a whole list at once.
- The whole game on one table: dealing, Relationships and details on the tiles between players, scenes in turn order, Outcomes from the pool, the Tilt and the Aftermath.
- Hidden hands. Each player sees only their own cards, and Outcomes stay face down until they're turned up.
- Totals, the highest positive and negative, and the matching Aftermath cards, worked out at the Tilt and the Aftermath.
- Cameras routed through the host's computer, with a low-bandwidth mode. Each camera shows the player's name and their character's name.
- Let's Not, and undo for the last action or back to the start of the scene.
- HTTPS with a free DuckDNS address and a Let's Encrypt certificate, your own certificate, or a self-signed one.

| | |
|---|---|
| ![The Tilt, seen by the host: Outcome values, totals, highest positive and negative, and two Tilt cards](docs/screenshots/tilt.png) | ![The Aftermath: each player's total and their Aftermath card](docs/screenshots/aftermath.png) |
| The Tilt, seen by the host | The Aftermath |
| ![The host page: tables with invite links and seats, and the playsets](docs/screenshots/host.png) | ![The playset creator: cards grouped by category](docs/screenshots/creator.png) |
| The host page | The playset creator |

<p align="center"><img src="docs/screenshots/join-phone.png" width="260" alt="Joining a table on a phone: type a name and pick a free seat"><br>Joining from a phone</p>

## Running it

The server needs one computer that stays on while you play. Players only need a browser.

### The program

The Releases page has a single-file program for Windows and Linux (x64), with Node.js inside. It unpacks what it needs into a cache folder on first start.

On Windows, run `backfire-0.5.0-windows-x64.exe`. It opens a console window with the address and the setup code. The program isn't signed, so SmartScreen may warn about it (More info, then Run anyway), and Windows Firewall asks whether to let it accept connections: allow it, or players can't join. Cameras need the [Microsoft Visual C++ Redistributable (x64)](https://aka.ms/vs/17/release/vc_redist.x64.exe), which many computers already have; Backfire says so when it starts if it's missing.

On Linux (glibc 2.34 or newer, so Ubuntu 22.04, Debian 12 or later):

```bash
chmod +x backfire-0.5.0-linux-x64
```

```bash
./backfire-0.5.0-linux-x64
```

The `.zip` and `.tar.gz` downloads hold the same server as a folder to run with Node.js 22.18 or newer (`node main.js`). On macOS, use Docker or run it from source.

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
| `npm run release` | Builds `dist/backfire/` (run with Node), plus an archive and a single-file program each for Linux and Windows. Runs on Linux x64. |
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
