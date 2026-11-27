# Aktar for Logseq

Paste or drop a screenshot or any file into a block and get a link from **your own** S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces or MinIO bucket. Your graph stays small, files live in your bucket, and every link is a plain `https://` URL that works without the plugin.

![A screenshot pasted into a Logseq block, uploaded to the bucket and shown from its link](docs/paste.png)

![The Aktar panel in Logseq: where uploads go, and three ways to add a destination](docs/panel.png)

## Features

- **Paste and drop:** files pasted into a block, or dropped on one, go to your bucket. A marker (`` `Uploading Shot.png… [aktar:3f9c2a1b]` ``) holds their place and becomes `![name](https://…)` for images, `[name](https://…)` for other files.
- **Upload from disk:** the `/Upload a file with Aktar` slash command, or **Aktar: Upload a file** in the command palette, puts the files you pick at the cursor.
- **Nothing is lost:** when an upload fails (offline, wrong keys), the file is kept on this computer and the marker says so. **Aktar: Retry failed uploads** sends it again, also after a restart.
- **Privacy:** the location is removed from photos before they leave the computer. Text files are sent as UTF-8, so browsers show them correctly.
- **Same rules as the Aktar apps:** path templates, `{short}` codes that never replace another file, and destinations moved over with a transfer code.
- **Aktar app on desktop:** connect to Aktar for Mac or Windows and uploads go through it, with its keys, history and hooks. Logseq never sees the keys.

Works with DB graphs (Logseq 2.0) and file graphs.

## Setup

Open **Aktar** from the toolbar icon or **Aktar: Destinations and settings** in the command palette, then pick one:

1. **Add from transfer link:** in Aktar on your Mac, PC or phone, open a destination and choose **Share**. Paste the link and type the 12-character code.
2. **Add manually:** endpoint (or the account ID for Cloudflare R2), bucket, region, public URL and keys. The plugin uploads a small test file before saving.
3. **Aktar app:** with Aktar for Mac 0.18 or Windows 0.11 and later running, paste the token from Aktar's **Settings > Integrations**. The app's destinations show up in the plugin.

## Keys and network use

Logseq has no secret store for plugins. Destinations and keys are kept in the plugin's own storage on this computer (`~/.logseq/storages/aktar/`), not in Logseq's settings and not in your graph, so they don't travel with it or with Logseq Sync. They are plain files there, readable by programs running as your user. Destinations used through the Aktar app have no keys in Logseq at all.

The plugin connects only to the storage endpoints and public URLs of the destinations you add, and to the Aktar app on `127.0.0.1` when you connect it. It collects no data and sends no telemetry.

On Logseq 2.0 and later, requests go through Logseq's own request proxy (`logseq.Net`), so the bucket needs no CORS rule. On Logseq 0.10 the plugin has to send them from its own window: the bucket then needs a CORS rule that allows it, and the Aktar app connection isn't available.

## Why it asks for `effect`

Logseq's plugin API has no paste or drop hook. To catch files pasted or dropped into the editor, the plugin listens for those events in Logseq's own window, which needs `effect: true`. It only acts on events that carry files, inside the block editor or on a block, and only when a destination is ready; everything else is left to Logseq. Without that access, paste and drop stay Logseq's own and the upload command still works.

## Settings

| Setting | Default | |
|---|---|---|
| Upload pasted files | on | Off: Logseq keeps pasted files in the graph as usual. |
| Upload dropped files | on | |
| Path template | empty | Where uploads with keys on this computer go, for example `logseq/{graph}/{year}/{short}.{ext}`. Empty uses the destination's own path. |
| Remove location from photos | on | |

Template variables: `{graph}` `{page}` (a namespaced page becomes folders) `{year}` `{month}` `{day}` `{date}` `{time}` `{short}` `{filename}` `{ext}` `{uuid}` `{random}` `{sha256}`.

## About Aktar

[Aktar](https://getaktar.com) is a free uploader for your own bucket on macOS, Windows, Linux, iOS and Android, with a CLI, an MCP server, a Raycast extension, a VS Code extension and an Obsidian plugin.

## Development

```bash
pnpm install
pnpm dev       # watch build into dist/
pnpm check     # typecheck, production build, tests, shared-code check
pnpm package   # aktar-logseq-<version>.zip, the release file
```

To try it, turn on developer mode in Logseq, then **Plugins > Load unpacked plugin** and pick this folder (after `pnpm build`). The S3 tests start a throwaway MinIO server when the `minio` binary is installed, and are skipped otherwise.

Some code (`src/s3`, parts of `src/core`) is shared with the other Aktar apps and has to stay the same as theirs. `pnpm check:ported` compares it with their source when it's available, and is skipped otherwise. `test/transferVectors.ts` holds the transfer test vectors shared by all the apps.

Releases: pushing a tag like `v0.1.0` builds the zip and publishes a GitHub release (`.github/workflows/publish.yml`). `marketplace/aktar/` is the entry for a pull request to [logseq/marketplace](https://github.com/logseq/marketplace) (`packages/aktar/`).
