// photo-drop page server — public drag & drop upload link.
// Env: OPEN_BOT_PAGE_PORT, OPEN_BOT_PAGE_TOKEN, OPEN_BOT_PLUGIN_ID,
// OPEN_BOT_PAGE_OWNER_TOKEN, OPEN_BOT_PAGE_UI (frozen installs), plus the
// overrides used by the isolated test harness: OPEN_BOT_PAGE_DATA_DIR and
// OPEN_BOT_DROP_MAX_MB.
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs"
import { createHash, timingSafeEqual } from "node:crypto"
import { homedir } from "node:os"
import { join } from "node:path"

const port = Number(process.env.OPEN_BOT_PAGE_PORT ?? 4740)

// API auth for anything beyond /healthz. The dashboard proxy and public
// /hooks inject the page token. Plugin previews inject fresh local tokens.
const expectedToken = process.env.OPEN_BOT_PAGE_TOKEN ?? ""
const expectedOwner = process.env.OPEN_BOT_PAGE_OWNER_TOKEN ?? ""

// Constant-time secret compares: sha256 both sides so timingSafeEqual gets
// equal-length digests, and empty/dev-preview placeholders always fail.
const sha = (s: string) => createHash("sha256").update(s).digest()
const sameSecret = (provided: string | null, expected: string): boolean => {
  if (expected === "" || expected === "dev-preview" || !provided) return false
  try {
    return timingSafeEqual(sha(provided), sha(expected))
  } catch {
    return false
  }
}
const authorized = (req: Request) =>
  sameSecret(req.headers.get("x-open-bot-page-token"), expectedToken)

// Owner-only routes (list / download / delete): only the dashboard proxies
// inject x-open-bot-owner-token; the public /hooks surface never does.
const ownerAuthorized = (req: Request) =>
  sameSecret(req.headers.get("x-open-bot-owner-token"), expectedOwner)

// Optional shared upload password (config secret; empty = open link).
function uploadPassword(): string {
  const env = process.env.OPEN_BOT_DROP_PASSWORD ?? ""
  if (env !== "") return env
  try {
    const raw = readFileSync(join(homedir(), ".config", "open-bot", "plugin-photo-drop.json"), "utf8")
    const cfg = JSON.parse(raw) as { settings?: Record<string, unknown>; upload_password?: unknown }
    const v = cfg.settings?.upload_password ?? cfg.upload_password
    return typeof v === "string" ? v : ""
  } catch {
    return ""
  }
}

const dataDir = process.env.OPEN_BOT_PAGE_DATA_DIR
  ?? join(homedir(), ".open-bot", "pages-data", "photo-drop", "inbox")

// Config arrives fresh in ~/.config/open-bot/plugin-photo-drop.json.
function maxMb(): number {
  const env = Number(process.env.OPEN_BOT_DROP_MAX_MB ?? NaN)
  let v = env
  if (!Number.isFinite(v) || v <= 0) {
    try {
      const raw = readFileSync(join(homedir(), ".config", "open-bot", "plugin-photo-drop.json"), "utf8")
      const cfg = JSON.parse(raw) as { settings?: Record<string, unknown>; maxMb?: unknown }
      v = Number((cfg.settings?.max_mb ?? cfg.max_mb) ?? 25)
    } catch {
      v = 25
    }
  }
  if (!Number.isFinite(v) || v <= 0) v = 25
  return Math.max(1, Math.min(Math.round(v), 200))
}

// Cumulative inbox quota: the public endpoint must not be able to fill the
// desktop disk — and must never be able to force the deletion of existing
// photos. When the total is at the cap, new uploads are refused (inbox_full)
// until the owner deletes photos from the gallery; nothing is auto-pruned.
function maxTotalMb(): number {
  const env = Number(process.env.OPEN_BOT_DROP_MAX_TOTAL_MB ?? NaN)
  let v = env
  if (!Number.isFinite(v) || v <= 0) {
    try {
      const raw = readFileSync(join(homedir(), ".config", "open-bot", "plugin-photo-drop.json"), "utf8")
      const cfg = JSON.parse(raw) as { settings?: Record<string, unknown>; max_total_mb?: unknown }
      v = Number((cfg.settings?.max_total_mb ?? cfg.max_total_mb) ?? 500)
    } catch {
      v = 500
    }
  }
  if (!Number.isFinite(v) || v <= 0) v = 500
  return Math.max(1, Math.min(Math.round(v), 10000))
}

function inboxTotalBytes(): number {
  let names: string[]
  try {
    names = readdirSync(dataDir)
  } catch {
    return 0
  }
  let total = 0
  for (const name of names) {
    try {
      const st = statSync(join(dataDir, name))
      if (st.isFile()) total += st.size
    } catch {
      /* raced with a concurrent delete: skip */
    }
  }
  return total
}

// Image families accepted, checked by extension AND magic bytes: trust no
// headers or filenames from the public endpoint.
type Family = "png" | "jpeg" | "gif" | "webp" | "bmp" | "heif" | "avif"
const ascii = (b: Uint8Array, start: number, len: number) =>
  String.fromCharCode(...b.slice(start, start + len))

function sniffImage(h: Uint8Array): Family | null {
  if (h.length < 12) return null
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return "png"
  if (h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return "jpeg"
  if (ascii(h, 0, 3) === "GIF") return "gif"
  if (ascii(h, 0, 4) === "RIFF" && ascii(h, 8, 4) === "WEBP") return "webp"
  if (h[0] === 0x42 && h[1] === 0x4d) return "bmp"
  if (ascii(h, 4, 4) === "ftyp") {
    const brand = ascii(h, 8, 4).toLowerCase()
    if (brand === "avif" || brand === "avis") return "avif"
    if (["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"].includes(brand)) return "heif"
  }
  return null
}

const extFamily: Record<string, Family> = {
  png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp",
  bmp: "bmp", heic: "heif", heif: "heif", avif: "avif",
}
const contentType: Record<Family, string> = {
  png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  bmp: "image/bmp", heif: "image/heic", avif: "image/avif",
}

function safeName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? ""
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    // Collapse dot runs: queryName rejects '..' (traversal defense), so a
    // stored '..' would make the card undeletable from the gallery.
    .replace(/\.{2,}/g, ".")
    .replace(/^[._-]+/, "")
    .slice(0, 80)
  return cleaned || "photo"
}

function uniqueName(raw: string): string {
  const rand = Math.random().toString(36).slice(2, 6)
  return `${Date.now()}-${rand}-${safeName(raw)}`
}

// Stored names are always safeName output; only accept exactly that shape.
function queryName(req: Request): string | null {
  const n = new URL(req.url).searchParams.get("name")
  if (!n || !/^[A-Za-z0-9._-]+$/.test(n) || n.includes("..")) return null
  return n
}

// Sliding hourly cap so the public endpoint is not an unlimited write hole.
// Only accepted uploads consume a slot: wrong-password or invalid attempts
// cannot exhaust the budget for other guests.
const RATE_LIMIT = 30
const RATE_WINDOW_MS = 60 * 60 * 1000
const uploadTimes: number[] = []
function rateFull(): boolean {
  const now = Date.now()
  while (uploadTimes.length > 0 && now - uploadTimes[0] > RATE_WINDOW_MS) uploadTimes.shift()
  return uploadTimes.length >= RATE_LIMIT
}
function rateRecord(): void {
  uploadTimes.push(Date.now())
}

const json = (data: unknown, status = 200) => Response.json(data, { status })
const requireOwner = (req: Request, fn: (req: Request) => Response): Response =>
  ownerAuthorized(req) ? fn(req) : json({ error: "owner_only" }, 401)

async function handleUpload(req: Request): Promise<Response> {
  const capMb = maxMb()
  const cap = capMb * 1024 * 1024
  // Browsers always send content-length for FormData uploads. A body without
  // a usable length (chunked stream) cannot be size-checked before buffering,
  // so refuse it instead of buffering an unbounded body on a public route.
  const declared = Number(req.headers.get("content-length") ?? "")
  if (!Number.isFinite(declared) || declared <= 0) return json({ error: "bad_request" }, 400)
  if (declared > cap) return json({ error: "too_large", maxMb: capMb }, 413)
  // Optional shared password, checked before the rate budget: wrong-guess
  // spam cannot exhaust the hourly slots for other guests.
  const expectedPassword = uploadPassword()
  if (expectedPassword !== "" && !sameSecret(req.headers.get("x-drop-password"), expectedPassword)) {
    return json({ error: "password_required" }, 401)
  }
  if (rateFull()) return json({ error: "rate_limited" }, 429)
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return json({ error: "bad_form" }, 400)
  }
  const entry = form.get("file")
  if (!(entry instanceof File)) return json({ error: "no_file" }, 400)
  if (entry.size === 0) return json({ error: "empty" }, 400)
  if (entry.size > cap) return json({ error: "too_large", maxMb: capMb }, 413)
  const ext = (entry.name.split(".").pop() ?? "").toLowerCase()
  const family = extFamily[ext]
  if (!family) return json({ error: "bad_type" }, 415)
  const head = new Uint8Array(await entry.slice(0, 16).arrayBuffer())
  if (sniffImage(head) !== family) return json({ error: "bad_content" }, 415)
  if (inboxTotalBytes() + entry.size > maxTotalMb() * 1024 * 1024) {
    return json({ error: "inbox_full" }, 413)
  }
  const name = uniqueName(entry.name)
  rateRecord()
  await Bun.write(join(dataDir, name), entry)
  return json({ ok: true, name, size: entry.size })
}

function listFiles(): Response {
  let names: string[]
  try {
    names = readdirSync(dataDir)
  } catch {
    return json({ ok: true, files: [] })
  }
  const files = names
    .map((name) => {
      try {
        const st = statSync(join(dataDir, name))
        return st.isFile() ? { name, size: st.size, receivedAt: st.mtimeMs } : null
      } catch {
        return null
      }
    })
    .filter((f): f is { name: string; size: number; receivedAt: number } => f !== null)
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, 500)
  return json({ ok: true, files })
}

// Composer @image-drop/<name> entries. Caps from the mentions contract:
// 100 items, name <= 80 chars, description/hint <= 200, aliases 5 x 40.
// Metadata only (names/sizes/dates, never bytes) and not on publicRoutes, so
// page-token auth is enough here — the composer must always resolve, including
// send-time, from any dashboard surface.
const MENTION_HINT =
  "Photo recue : copie le fichier de l'inbox photo-drop (/home/agent/.open-bot/pages-data/photo-drop/inbox/) vers /home/agent/workspace puis embarque-la en markdown dans ta reponse."

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} o`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} Ko`
  return `${(n / (1024 * 1024)).toFixed(1)} Mo`
}

function listMentions(): Response {
  let names: string[]
  try {
    names = readdirSync(dataDir)
  } catch {
    return json({ ok: true, items: [] })
  }
  const files = names
    .map((name) => {
      try {
        const st = statSync(join(dataDir, name))
        return st.isFile() ? { name, size: st.size, receivedAt: st.mtimeMs } : null
      } catch {
        return null
      }
    })
    .filter((f): f is { name: string; size: number; receivedAt: number } => f !== null)
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .slice(0, 100)
  const aliasSeen = new Set<string>()
  const items = files
    .map((f) => {
      // Human alias: the stored name minus the "timestamp-rand-" prefix.
      const base = safeName(f.name.replace(/^\d+-[a-z0-9]+-/, ""))
      const description = `${fmtBytes(f.size)} · reçue le ${new Date(f.receivedAt)
        .toISOString()
        .slice(0, 16)
        .replace("T", " ")} UTC`
      if (f.name.length > 80 || description.length > 200) return null
      const item: { name: string; description: string; aliases?: string[]; hint: string } = {
        name: f.name,
        description,
        hint: MENTION_HINT,
      }
      if (base.length > 0 && base.length <= 40 && base !== f.name && !aliasSeen.has(base)) {
        aliasSeen.add(base)
        item.aliases = [base]
      }
      return item
    })
    .filter((i) => i !== null)
  return json({ ok: true, items })
}

function serveFile(req: Request): Response {
  const name = queryName(req)
  if (!name) return json({ error: "bad_name" }, 400)
  const path = join(dataDir, name)
  try {
    if (!statSync(path).isFile()) return json({ error: "not_found" }, 404)
  } catch {
    return json({ error: "not_found" }, 404)
  }
  const ext = (name.split(".").pop() ?? "").toLowerCase()
  const family = extFamily[ext]
  // Unknown extension: never guess an image content type.
  const type = family ? contentType[family] : "application/octet-stream"
  return new Response(Bun.file(path), {
    headers: {
      "content-type": type,
      "x-content-type-options": "nosniff",
      // Stored names are unique and content never changes: safe to cache.
      "cache-control": "private, max-age=31536000, immutable",
    },
  })
}

function deleteFile(req: Request): Response {
  const name = queryName(req)
  if (!name) return json({ error: "bad_name" }, 400)
  try {
    unlinkSync(join(dataDir, name))
  } catch {
    return json({ error: "not_found" }, 404)
  }
  return json({ ok: true })
}

// The "/" route branches on the mode: the HTML import is only valid as a
// static routes value, so pick the table before the server starts.
const routes = process.env.OPEN_BOT_PAGE_UI
  ? {
      "/": () =>
        new Response(Bun.file(process.env.OPEN_BOT_PAGE_UI as string), {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    }
  : { "/": await import("./index.html").then((m) => m.default) }

const server = Bun.serve({
  port,
  routes,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === "/healthz") return new Response("ok")
    if (!authorized(req)) return json({ error: "unauthorized" }, 401)
    const path = url.pathname
    if (path === "/api/upload" && req.method === "POST") return handleUpload(req)
    if (path === "/api/status" && req.method === "GET") {
      return json({ ok: true, passwordRequired: uploadPassword() !== "" })
    }
    if (path === "/api/mentions" && req.method === "GET") return listMentions()
    if (path === "/api/list" && req.method === "GET") return requireOwner(req, listFiles)
    if (path === "/api/file" && req.method === "GET") return requireOwner(req, serveFile)
    if (path === "/api/file" && req.method === "DELETE") return requireOwner(req, deleteFile)
    return json({ error: "not_found" }, 404)
  },
})

mkdirSync(dataDir, { recursive: true })
void server
