# Configuring photo-drop with the user

photo-drop gives you a public link your teammates can open to drag & drop a
photo; the photo lands in the Photo Drop tab of your dashboard. It needs no
account, no API key and no vault value — one optional setting only.

## Settings

Change with `ob-plugin settings photo-drop KEY=value` (or the Plugins page).

| key   | type   | default | what to ask the user |
| ----- | ------ | ------- | -------------------- |
| max_mb | number | 25      | Largest photo accepted per upload, in MB (1–200). Keep 25 unless the teammate sends very large photos. |
| max_total_mb | number | 500 | Total inbox quota in MB (1–10000). Uploads are refused (inbox full) while the total is at the cap; only owner deletion frees space. Nothing is auto-deleted. |
| upload_password | secret | (empty) | Optional password guests must type on the upload page. Empty = the link works without a password. Share it with the link. |

## Vault keys

None. photo-drop never stores or calls any external service.

## Storage and privacy

Photos land unencrypted in `~/.open-bot/pages-data/photo-drop/inbox/` and
are capped by the `max_total_mb` quota (default 500 MB): once the total is
at the cap, new uploads are refused with « boîte pleine » until the owner
deletes photos from the gallery — nothing is ever auto-deleted.
Nothing leaves the desktop. Treat the public link as a secret: anyone who
has it can drop images into the inbox — capped at `max_mb` per photo and 30
uploads/hour.

## Language

The dashboard's language (Config page → Langue) arrives automatically — the
`language` field in `~/.config/open-bot/plugin-photo-drop.json` and the
`x-open-bot-language` header on every proxied request (`?lang=` rides the
app frame URL for client-side reads). The upload page speaks French or
English; guests' browsers pick by their own language when the link carries
no `?lang=`.

## Walkthrough

1. Nothing is missing by default — `max_mb` and `max_total_mb` have sensible
   defaults and no vault key exists. Only ask about `max_mb` if uploads of
   big photos are expected, and about `upload_password` if the link should
   not be freely usable: set it (Plugins page → Settings) and share it with
   the link.
2. Give the teammate the public link: Config page → Plugins → photo-drop →
   public endpoint (`…/hooks/<userId>/photo-drop/`).

## Verify

- Open the **Photo Drop** tab of the dashboard: the drop zone shows and a
  dropped image appears in « Photos reçues » with a thumbnail.
- From a browser outside the dashboard, open the public link, drop an
  image: the progress bar completes and the photo appears in the dashboard
  tab a few seconds later (the guest view shows no gallery).
- In the chat composer, type `@image-drop/`: the received photos appear as
  mention entries (name, size, date) and resolve to the inbox file.

## Troubleshooting

- « Fichier trop gros » on the upload page: raise `max_mb`.
- The public link refuses the route: the manifest only exposes `/` and
  `/api/upload` publicly — list/download/delete stay dashboard-only.
