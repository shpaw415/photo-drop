// Isolated integration test: spawns the page server on throwaway ports with
// fresh temp data dirs, never touching the real inbox or the dashboard.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const PORT = 4793
const RATE_PORT = 4794
const DEFAULT_PORT = 4795
const PASS_PORT = 4797
const TOKEN = "test-page-token"
const OWNER = "test-owner-token"

const dataDir = mkdtempSync(join(tmpdir(), "photo-drop-test-"))
// A real 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
)

const serverPath = new URL("./server/server.ts", import.meta.url).pathname

function spawnInstance(port: number, dir: string, extra: Record<string, string> = {}): ChildProcess {
  return spawn("bun", [serverPath], {
    env: {
      ...process.env,
      OPEN_BOT_PAGE_PORT: String(port),
      OPEN_BOT_PAGE_TOKEN: TOKEN,
      OPEN_BOT_PAGE_OWNER_TOKEN: OWNER,
      OPEN_BOT_PAGE_DATA_DIR: dir,
      OPEN_BOT_DROP_MAX_MB: "1",
      ...extra,
    },
    stdio: ["ignore", "ignore", "inherit"],
  })
}

async function waitHealthy(port: number): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`)
      if (res.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`photo-drop server did not start on throwaway port ${port}`)
}

// Cleanup asserts the target is a test temp dir, never a default path.
function safeRemove(dir: string) {
  if (dir.startsWith(tmpdir()) && existsSync(dir)) rmSync(dir, { recursive: true, force: true })
}

let child: ChildProcess
const base = `http://127.0.0.1:${PORT}`
const pageHeaders = { "x-open-bot-page-token": TOKEN }
const ownerHeaders = { ...pageHeaders, "x-open-bot-owner-token": OWNER }

beforeAll(async () => {
  child = spawnInstance(PORT, dataDir)
  await waitHealthy(PORT)
})

afterAll(() => {
  child?.kill()
  safeRemove(dataDir)
})

function uploadForm(): FormData {
  const form = new FormData()
  form.append("file", new File([PNG], "p.png", { type: "image/png" }))
  return form
}

describe("photo-drop server", () => {
  test("rejects upload without the page token", async () => {
    const res = await fetch(`${base}/api/upload`, { method: "POST", body: new FormData() })
    expect(res.status).toBe(401)
  })

  test("accepts a real PNG and stores it under the temp inbox", async () => {
    const form = new FormData()
    form.append("file", new File([PNG], "capture écran.png", { type: "image/png" }))
    const res = await fetch(`${base}/api/upload`, { method: "POST", headers: pageHeaders, body: form })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; name: string }
    expect(data.ok).toBe(true)
    const stored = readdirSync(dataDir)
    expect(stored.length).toBe(1)
    expect(readFileSync(join(dataDir, stored[0])).equals(PNG)).toBe(true)
  })

  test("rejects a non-image file", async () => {
    const form = new FormData()
    form.append(
      "file",
      new File([new TextEncoder().encode("hello")], "note.txt", { type: "text/plain" }),
    )
    const res = await fetch(`${base}/api/upload`, { method: "POST", headers: pageHeaders, body: form })
    expect(res.status).toBe(415)
  })

  test("rejects image extension with non-image bytes", async () => {
    const form = new FormData()
    form.append(
      "file",
      new File([new TextEncoder().encode("<svg onload=alert(1)>")], "x.png", { type: "image/png" }),
    )
    const res = await fetch(`${base}/api/upload`, { method: "POST", headers: pageHeaders, body: form })
    expect(res.status).toBe(415)
  })

  test("rejects a non-multipart upload body", async () => {
    const res = await fetch(`${base}/api/upload`, {
      method: "POST",
      headers: { ...pageHeaders, "content-type": "text/plain" },
      body: "hello",
    })
    expect(res.status).toBe(400)
  })

  test("list and delete are owner-only; list shows the stored file", async () => {
    expect((await fetch(`${base}/api/list`, { headers: pageHeaders })).status).toBe(401)
    expect(
      (
        await fetch(`${base}/api/file?name=whatever.png`, {
          method: "DELETE",
          headers: pageHeaders,
        })
      ).status,
    ).toBe(401)
    const res = await fetch(`${base}/api/list`, { headers: ownerHeaders })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { files: { name: string }[] }
    expect(data.files.length).toBe(1)
  })

  test("serves the file for the owner, refuses traversal, deletes it", async () => {
    const listed = (await (
      await fetch(`${base}/api/list`, { headers: ownerHeaders })
    ).json()) as { files: { name: string }[] }
    const name = listed.files[0].name!
    const res = await fetch(`${base}/api/file?name=${encodeURIComponent(name)}`, { headers: ownerHeaders })
    expect(res.status).toBe(200)
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    const traversal = await fetch(`${base}/api/file?name=..%2Fescape.png`, { headers: ownerHeaders })
    expect(traversal.status).not.toBe(200)
    const del = await fetch(`${base}/api/file?name=${encodeURIComponent(name)}`, {
      method: "DELETE",
      headers: ownerHeaders,
    })
    expect(del.status).toBe(200)
    expect(readdirSync(dataDir).length).toBe(0)
  })

  test("collapses dot runs so stored files stay deletable from the gallery", async () => {
    const form = new FormData()
    form.append("file", new File([PNG], "a..b..png", { type: "image/png" }))
    const res = await fetch(`${base}/api/upload`, { method: "POST", headers: pageHeaders, body: form })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { ok: boolean; name: string }
    expect(data.name.includes("..")).toBe(false)
    const get = await fetch(`${base}/api/file?name=${encodeURIComponent(data.name)}`, {
      headers: ownerHeaders,
    })
    expect(get.status).toBe(200)
    const del = await fetch(`${base}/api/file?name=${encodeURIComponent(data.name)}`, {
      method: "DELETE",
      headers: ownerHeaders,
    })
    expect(del.status).toBe(200)
  })

  test("status reports an open link when no password is configured", async () => {
    const res = await fetch(`${base}/api/status`, { headers: pageHeaders })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { passwordRequired: boolean }).passwordRequired).toBe(false)
  })

  test("optional upload password gates the public endpoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "photo-drop-pass-"))
    const child = spawnInstance(PASS_PORT, dir, { OPEN_BOT_DROP_PASSWORD: "mot-de-passe-test" })
    try {
      await waitHealthy(PASS_PORT)
      const url = `http://127.0.0.1:${PASS_PORT}/api/upload`
      const no = await fetch(url, { method: "POST", headers: pageHeaders, body: uploadForm() })
      expect(no.status).toBe(401)
      expect(((await no.json()) as { error: string }).error).toBe("password_required")
      const wrong = await fetch(url, {
        method: "POST",
        headers: { ...pageHeaders, "x-drop-password": "nope" },
        body: uploadForm(),
      })
      expect(wrong.status).toBe(401)
      const good = await fetch(url, {
        method: "POST",
        headers: { ...pageHeaders, "x-drop-password": "mot-de-passe-test" },
        body: uploadForm(),
      })
      expect(good.status).toBe(200)
      const st = await fetch(`http://127.0.0.1:${PASS_PORT}/api/status`, { headers: pageHeaders })
      expect(st.status).toBe(200)
      expect(((await st.json()) as { passwordRequired: boolean }).passwordRequired).toBe(true)
    } finally {
      child.kill()
      safeRemove(dir)
    }
  })

  test("rate-limits uploads to 30 per hour", async () => {
    const dir = mkdtempSync(join(tmpdir(), "photo-drop-rate-"))
    const rateChild = spawnInstance(RATE_PORT, dir)
    try {
      await waitHealthy(RATE_PORT)
      const url = `http://127.0.0.1:${RATE_PORT}/api/upload`
      let last = 0
      for (let i = 0; i < 30; i++) {
        last = (await fetch(url, { method: "POST", headers: pageHeaders, body: uploadForm() })).status
      }
      expect(last).toBe(200)
      expect((await fetch(url, { method: "POST", headers: pageHeaders, body: uploadForm() })).status).toBe(429)
    } finally {
      rateChild.kill()
      safeRemove(dir)
    }
  })

  test("refuses uploads with inbox_full once the total quota is reached", async () => {
    const dir = mkdtempSync(join(tmpdir(), "photo-drop-quota-"))
    const child = spawn("bun", [serverPath], {
      env: {
        ...process.env,
        OPEN_BOT_PAGE_PORT: "4796",
        OPEN_BOT_PAGE_TOKEN: TOKEN,
        OPEN_BOT_PAGE_OWNER_TOKEN: OWNER,
        OPEN_BOT_PAGE_DATA_DIR: dir,
        OPEN_BOT_DROP_MAX_MB: "1",
        OPEN_BOT_DROP_MAX_TOTAL_MB: "1",
      },
      stdio: ["ignore", "ignore", "inherit"],
    })
    try {
      await waitHealthy(4796)
      // Seed the inbox above the 1 MB quota with an existing photo.
      const oldName = "1700000000000-aaaa-old-photo.png"
      writeFileSync(join(dir, oldName), Buffer.alloc(1200 * 1024, 7))
      const url = `http://127.0.0.1:4796/api/upload`
      const res = await fetch(url, { method: "POST", headers: pageHeaders, body: uploadForm() })
      expect(res.status).toBe(413)
      const data = (await res.json()) as { error: string }
      expect(data.error).toBe("inbox_full")
      // Nothing was auto-deleted: the existing photo is still there.
      expect(readdirSync(dir)).toContain(oldName)
      // Owner deletion frees space and unblocks the endpoint.
      const del = await fetch(`http://127.0.0.1:4796/api/file?name=${encodeURIComponent(oldName)}`, {
        method: "DELETE",
        headers: ownerHeaders,
      })
      expect(del.status).toBe(200)
      const res2 = await fetch(url, { method: "POST", headers: pageHeaders, body: uploadForm() })
      expect(res2.status).toBe(200)
    } finally {
      child.kill()
      safeRemove(dir)
    }
  })

  test("falls back to the 25 MB default when no config exists", async () => {
    const home = mkdtempSync(join(tmpdir(), "photo-drop-home-"))
    const dir = mkdtempSync(join(tmpdir(), "photo-drop-default-"))
    // HOME pointed at an empty temp dir: no plugin-photo-drop.json exists and
    // the env override is omitted, so the server must use the default cap.
    const env: Record<string, string | undefined> = { ...process.env }
    delete env.OPEN_BOT_DROP_MAX_MB
    env.HOME = home
    env.OPEN_BOT_PAGE_PORT = String(DEFAULT_PORT)
    env.OPEN_BOT_PAGE_TOKEN = TOKEN
    env.OPEN_BOT_PAGE_OWNER_TOKEN = OWNER
    env.OPEN_BOT_PAGE_DATA_DIR = dir
    const defaultChild = spawn("bun", [serverPath], {
      env: env as Record<string, string>,
      stdio: ["ignore", "ignore", "inherit"],
    })
    try {
      await waitHealthy(DEFAULT_PORT)
      const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/upload`, {
        method: "POST",
        headers: pageHeaders,
        body: uploadForm(),
      })
      expect(res.status).toBe(200)
    } finally {
      defaultChild.kill()
      safeRemove(home)
      safeRemove(dir)
    }
  })
})

describe("photo-drop mentions", () => {
  test("mention list needs the page token, respects the caps, resolves the alias", async () => {
    expect((await fetch(`${base}/api/mentions`)).status).toBe(401)
    const form = new FormData()
    form.append("file", new File([PNG], "sample_photo.png", { type: "image/png" }))
    const up = await fetch(`${base}/api/upload`, { method: "POST", headers: pageHeaders, body: form })
    expect(up.status).toBe(200)
    const res = await fetch(`${base}/api/mentions`, { headers: pageHeaders })
    expect(res.status).toBe(200)
    const data = (await res.json()) as {
      items: { name: string; description: string; hint: string; aliases?: string[] }[]
    }
    expect(data.items.length).toBe(1)
    const item = data.items[0]!
    expect(item.name.endsWith("sample_photo.png")).toBe(true)
    expect(item.name.length).toBeLessThanOrEqual(80)
    expect(item.description.length).toBeLessThanOrEqual(200)
    expect(item.hint.length).toBeLessThanOrEqual(200)
    expect((item.aliases ?? []).length).toBeLessThanOrEqual(5)
    expect(item.aliases?.[0]).toBe("sample_photo.png")
    // Clean up for the rest of the suite.
    const del = await fetch(`${base}/api/file?name=${encodeURIComponent(item.name)}`, {
      method: "DELETE",
      headers: ownerHeaders,
    })
    expect(del.status).toBe(200)
  })
})
