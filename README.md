# Fantasy and Bravery

The novel by Ethan, at **fantasyandbravery.com**. Written by a human, no AI.

One Cloudflare Worker with one D1 database. No WordPress, no plugins, nothing else to keep up to date.

| Address | What it is |
|---|---|
| `/` | Contents: the published chapters |
| `/chapter/1` | A chapter (published only) |
| `/write/` | The writing page (password) |

## Writing

Open **fantasyandbravery.com/write/** and log in.

| Key | Does |
|---|---|
| Esc | Chapters |
| ⌘S | Save (always kept in the writing history) |
| ⌘P | Publish, update, or take a chapter down |

In the chapters window: ↑↓ choose, Enter open, **N** new chapter, **H** writing history, **E** download everything, **L** log out.

- **Saving** happens by itself: about 1.5 seconds after you stop typing, and every 50 keystrokes. If the connection drops, the words stay in the browser and go up when it's back.
- **Drafts are private.** Readers only see a chapter after Publish. Later edits stay private until you publish again (the chapter list shows *Edits not live*).
- **Writing history** is private. A dated copy of the chapter at least once a minute while you write, every ⌘S, and every publish, each with a SHA-256 fingerprint. The site never changes or deletes these. It's your proof the book was written by hand, over time.
- **Saved somewhere else**: if the Palma (or another window) saved a chapter after you opened it, you choose which words to keep. The other words go into the writing history, so nothing is lost.
- **Download everything** (E) gives one file with every chapter and the whole history. Keep a copy now and then.

## One-time setup on Cloudflare

Same Cloudflare account as thepewpew.com.

1. **Database**: Storage & databases → D1 → Create → name it `fantasyandbravery`. Copy its **Database ID** into `wrangler.toml` (`database_id`).
2. **Old site records**: Domains → fantasyandbravery.com → DNS. Delete the old `A`, `AAAA` or `CNAME` records for `fantasyandbravery.com` and `www`. Leave the email records (`MX`, `TXT`) alone.
3. **The Worker**: Workers & Pages → Create → Import a repository → `ethanchiazy/fantasyandbravery.com` → Deploy. Leave the build settings as they are.
4. **Password**: Worker `fantasyandbravery` → Settings → Variables and Secrets → Add → type **Secret**, name `WRITER_PASSWORD`, value: your password (8 characters or more).

After that, every push to `main` goes live by itself.

Changing the password logs out every device.

## Settings

In `wrangler.toml` under `[vars]`: `SITE_TITLE`, `SITE_AUTHOR`, `SITE_BLURB` (a line under the title on the contents page; empty for none).

## Trying it on a computer

Needs Node 22 or later. Nothing to install.

```
npm test                          # the checks
node --no-warnings test/serve.js  # the site at http://localhost:8787 (password: try-it-locally)
```

## For the Palma app (later)

The Palma app uses the same API with `Authorization: Bearer <token>` (from `POST /api/login`) and `"source": "palma"`. See the list at the top of `src/worker.js`.
