// Browser code: Bun bundles and transpiles this for both the live import and
// the standalone build. Relative fetch paths only ("api/…", never "/api/…").
// No storage access (opaque-origin frame), no confirm/alert (silent in the
// sandbox) — deletion uses a two-click inline confirm.

type Received = { name: string; size: number; receivedAt: number }
type ApiError = { error?: string; maxMb?: number }

const params = new URLSearchParams(location.search)
const lang = (params.get("lang") ?? navigator.language ?? "fr")
  .toLowerCase()
  .startsWith("fr")
  ? "fr"
  : "en"

document.documentElement.lang = lang

const T =
  lang === "fr"
    ? {
        title: "Photo Drop",
        dz: "Dépose ta photo ici",
        hint: "glisse-dépose, clique ou colle (Ctrl+V)",
        sending: "Envoi en cours…",
        sent: "Photo reçue, merci !",
        passLabel: "Mot de passe (si demandé)",
        errPassword: "Mot de passe requis ou incorrect.",
        batchAll: (n: number) => `${n} photos reçues, merci !`,
        batchPartial: (ok: number, fail: number, names: string) =>
          `${ok}/${ok + fail} envoyées — échec : ${names}`,
        listError: "Impossible de charger la galerie — nouvel essai automatique en cours…",
        remaining: (done: number, total: number) => `Envoi en cours… (${done}/${total})`,
        loading: "Chargement…",
        errTooLarge: (mb: number) => `Fichier trop gros (max ${mb} Mo).`,
        errTooLargeGeneric: "Fichier trop gros.",
        errType: "Ce fichier n'est pas une image acceptée (png, jpg, gif, webp, bmp, heic, avif).",
        errInboxFull: "La boîte est pleine — demande au propriétaire de libérer de la place.",
        errContent: "Le contenu du fichier ne ressemble pas à une image.",
        errRate: "Trop d'envois d'un coup — réessaie dans une heure.",
        errNetwork: "Envoi impossible — vérifie la connexion.",
        errGeneric: "Échec de l'envoi.",
        errDelete: "Suppression impossible.",
        delLabel: "Supprimer cette photo",
        listTitle: "Photos reçues",
        guest:
          "Lien invité : dépose tes photos ci-dessus. La galerie est visible uniquement par le propriétaire.",
        empty: "Aucune photo pour l'instant.",
        confirmDelete: "Supprimer ?",
        download: "Télécharger",
        received: "reçue le",
      }
    : {
        title: "Photo Drop",
        dz: "Drop your photo here",
        hint: "drag & drop, click or paste (Ctrl+V)",
        sending: "Uploading…",
        sent: "Photo received, thanks!",
        passLabel: "Password (if required)",
        errPassword: "Password required or incorrect.",
        batchAll: (n: number) => `${n} photos received, thanks!`,
        batchPartial: (ok: number, fail: number, names: string) =>
          `${ok}/${ok + fail} uploaded — failed: ${names}`,
        listError: "Could not load the gallery — retrying automatically…",
        remaining: (done: number, total: number) => `Uploading… (${done}/${total})`,
        loading: "Loading…",
        errTooLarge: (mb: number) => `File too large (max ${mb} MB).`,
        errTooLargeGeneric: "File too large.",
        errType: "This file is not an accepted image (png, jpg, gif, webp, bmp, heic, avif).",
        errInboxFull: "The inbox is full — ask the owner to free some space.",
        errContent: "The file content does not look like an image.",
        errRate: "Too many uploads at once — try again in an hour.",
        errNetwork: "Upload failed — check your connection.",
        errGeneric: "Upload failed.",
        errDelete: "Delete failed.",
        delLabel: "Delete this photo",
        listTitle: "Received photos",
        guest: "Guest link: drop your photos above. The gallery is only visible to the owner.",
        empty: "No photos yet.",
        confirmDelete: "Delete?",
        download: "Download",
        received: "received",
      }

const $ = (id: string) => document.getElementById(id)
const dropzone = $("dropzone")
const dzText = $("dz-text")
const dzHint = $("dz-hint")
const fileInput = $("file-input") as HTMLInputElement | null
const statusEl = $("status")
const progressWrap = $("progress-wrap")
const progressBar = $("progress-bar")
const listSection = $("list-section")
const listTitle = $("list-title")
const grid = $("grid")
const passRow = $("pass-row")
const passInput = $("pass-input") as HTMLInputElement | null
const docTitle = document.querySelector("title")

if (docTitle) docTitle.textContent = T.title
if (dzText) dzText.textContent = T.dz
if (dzHint) dzHint.textContent = T.hint
if (listTitle) listTitle.textContent = T.listTitle

const queue: File[] = []
let sending = false
let owner = false
let listAsked = false
let listResolved = false
let armedDeletes = 0
let lastSignature = ""
let batchTotal = 0
let batchOk = 0
const batchFail: string[] = []
let passwordRequired = false

function enqueue(files: FileList | File[] | null) {
  if (!files) return
  const list = Array.from(files)
  if (!sending && queue.length === 0) {
    // New upload batch: reset the per-batch outcome summary.
    batchTotal = list.length
    batchOk = 0
    batchFail.length = 0
  } else {
    batchTotal += list.length
  }
  for (const f of list) queue.push(f)
  drain()
}

function drain() {
  if (sending) return
  const file = queue.shift()
  if (!file) return
  sending = true
  uploadOne(file)
}

function errorText(status: number, data: ApiError): string {
  if (data.error === "inbox_full") return T.errInboxFull
  if (data.error === "password_required") return T.errPassword
  if (data.error === "too_large") return data.maxMb ? T.errTooLarge(data.maxMb) : T.errTooLargeGeneric
  if (data.error === "bad_type") return T.errType
  if (data.error === "bad_content") return T.errContent
  if (data.error === "rate_limited") return T.errRate
  if (status === 413) return T.errTooLargeGeneric
  if (status === 415) return T.errType
  return T.errGeneric
}

function showStatus(text: string, kind: "" | "ok" | "err") {
  if (!statusEl) return
  statusEl.textContent = text
  statusEl.className = kind
}

// One file of the batch finished. While more files wait, show interim
// progress; when the batch ends, show a summary that keeps failures visible
// instead of letting the last success erase them.
function finishBatchItem(ok: boolean, singleError: string | null) {
  if (queue.length > 0) {
    showStatus(T.remaining(batchOk + batchFail.length + 1, batchTotal), "")
    return
  }
  if (batchTotal === 1) {
    if (ok) showStatus(T.sent, "ok")
    else showStatus(singleError ?? T.errGeneric, "err")
    return
  }
  if (batchFail.length === 0) {
    showStatus(T.batchAll(batchOk), "ok")
    return
  }
  const names = batchFail.slice(0, 3).join(", ")
  const more = batchFail.length > 3 ? "…" : ""
  showStatus(T.batchPartial(batchOk, batchFail.length, names) + more, "err")
}

// Before the first successful list there is no gallery view to keep: show an
// explicit error state. The poll keeps retrying and recovers it.
function firstListFailed() {
  if (!listResolved && grid) {
    grid.replaceChildren(el("p", { class: "muted", text: T.listError }))
  }
}

function uploadOne(file: File) {
  showStatus(T.sending, "")
  if (progressWrap && progressBar) {
    progressWrap.hidden = false
    progressBar.style.width = "0%"
  }
  const form = new FormData()
  form.append("file", file)
  const xhr = new XMLHttpRequest()
  xhr.open("POST", "api/upload")
  if (passwordRequired && passInput && passInput.value !== "") {
    xhr.setRequestHeader("x-drop-password", passInput.value)
  }
  xhr.upload.onprogress = (e) => {
    if (e.lengthComputable && progressBar) {
      progressBar.style.width = `${Math.round((e.loaded / e.total) * 100)}%`
    }
  }
  xhr.onload = () => {
    let data: ApiError = {}
    try {
      data = JSON.parse(xhr.responseText) as ApiError
    } catch {
      /* non-JSON body: fall through to the generic error */
    }
    if (progressWrap) progressWrap.hidden = true
    const ok = xhr.status === 200 && data.error === undefined
    if (ok) batchOk++
    else {
      batchFail.push(file.name)
      if (data.error === "password_required" && passRow) {
        passRow.hidden = false
        if (passInput) passInput.placeholder = T.passLabel
        passInput?.focus()
      }
    }
    finishBatchItem(ok, ok ? null : errorText(xhr.status, data))
    sending = false
    void loadList()
    drain()
  }
  xhr.onerror = () => {
    if (progressWrap) progressWrap.hidden = true
    batchFail.push(file.name)
    finishBatchItem(false, T.errNetwork)
    sending = false
    void loadList()
    drain()
  }
  xhr.send(form)
}

if (dropzone) {
  dropzone.addEventListener("click", () => fileInput?.click())
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      fileInput?.click()
    }
  })
  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault()
    dropzone.classList.add("drag")
  })
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"))
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault()
    dropzone.classList.remove("drag")
    enqueue(e.dataTransfer?.files ?? null)
  })
}
if (fileInput) {
  fileInput.addEventListener("change", () => {
    enqueue(fileInput.files)
    fileInput.value = ""
  })
}
document.addEventListener("paste", (e) => {
  const files = Array.from(e.clipboardData?.items ?? [])
    .filter((i) => i.kind === "file")
    .map((i) => i.getAsFile())
    .filter((f): f is File => f !== null)
  if (files.length) {
    e.preventDefault()
    enqueue(files)
  }
})

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: { class?: string; text?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs.class) node.className = attrs.class
  if (attrs.text !== undefined) node.textContent = attrs.text
  return node
}

function fmtSize(n: number): string {
  const unitB = lang === "fr" ? ["o", "Ko", "Mo"] : ["B", "KB", "MB"]
  if (n < 1024) return `${n} ${unitB[0]}`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} ${unitB[1]}`
  return `${(n / (1024 * 1024)).toFixed(1)} ${unitB[2]}`
}

function fmtDate(ms: number): string {
  return new Date(ms).toLocaleString(lang === "fr" ? "fr-CA" : "en-CA", {
    dateStyle: "medium",
    timeStyle: "short",
  })
}

function card(f: Received): HTMLElement {
  const wrap = el("div", { class: "card" })
  const img = document.createElement("img")
  img.loading = "lazy"
  img.alt = f.name
  img.src = `api/file?name=${encodeURIComponent(f.name)}`
  wrap.appendChild(img)
  const meta = el("div", { class: "meta" })
  meta.appendChild(el("div", { class: "name", text: f.name }))
  meta.appendChild(
    el("div", { class: "muted", text: `${fmtSize(f.size)} · ${T.received} ${fmtDate(f.receivedAt)}` }),
  )
  wrap.appendChild(meta)
  const row = el("div", { class: "row" })
  const dl = document.createElement("a")
  dl.className = "btn"
  dl.href = `api/file?name=${encodeURIComponent(f.name)}`
  dl.download = f.name
  dl.textContent = T.download
  const del = document.createElement("button")
  del.type = "button"
  del.className = "danger"
  del.textContent = "✕"
  del.setAttribute("aria-label", T.delLabel)
  let armed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const disarm = () => {
    if (!armed) return
    armed = false
    armedDeletes--
    del.textContent = "✕"
    del.disabled = false
  }
  del.addEventListener("click", async () => {
    if (!armed) {
      armed = true
      armedDeletes++
      del.textContent = T.confirmDelete
      timer = setTimeout(disarm, 3000)
      return
    }
    if (timer !== undefined) clearTimeout(timer)
    del.disabled = true
    try {
      const res = await fetch(`api/file?name=${encodeURIComponent(f.name)}`, { method: "DELETE" })
      if (!res.ok) {
        disarm()
        showStatus(T.errDelete, "err")
        return
      }
      armed = false
      armedDeletes--
      void loadList()
    } catch {
      disarm()
      showStatus(T.errNetwork, "err")
    }
  })
  row.append(dl, del)
  wrap.appendChild(row)
  return wrap
}

function renderGrid(files: Received[]) {
  if (!grid) return
  const signature = files.map((f) => `${f.name}:${f.size}:${f.receivedAt}`).join("|")
  // A re-render would silently reset an in-flight two-click delete confirm:
  // keep the current grid until the confirm resolves or the list changes.
  if (armedDeletes > 0 && signature === lastSignature) return
  lastSignature = signature
  if (!files.length) {
    grid.replaceChildren(el("p", { class: "muted", text: T.empty }))
    return
  }
  const frag = document.createDocumentFragment()
  for (const f of files) frag.appendChild(card(f))
  grid.replaceChildren(frag)
}

async function loadList() {
  if (!grid || !listSection) return
  if (!listAsked) {
    listAsked = true
    listSection.hidden = false
    grid.replaceChildren(el("p", { class: "muted", text: T.loading }))
  }
  let res: Response
  try {
    res = await fetch("api/list")
  } catch {
    firstListFailed()
    return
  }
  if (res.status === 401) {
    listResolved = true
    owner = false
    if (listTitle) listTitle.hidden = true
    grid.replaceChildren(el("p", { class: "muted", text: T.guest }))
    return
  }
  if (res.status !== 200) {
    // Once resolved, a transient failure keeps the current view and the next
    // tick retries; before that, show the explicit error state.
    firstListFailed()
    return
  }
  listResolved = true
  owner = true
  if (listTitle) listTitle.hidden = false
  const data = (await res.json()) as { files: Received[] }
  renderGrid(data.files)
}

void loadList()

// Ask whether the owner set an upload password so guests see the field up
// front instead of discovering it on a failed upload.
async function probeStatus() {
  let res: Response
  try {
    res = await fetch("api/status")
  } catch {
    return
  }
  if (res.status !== 200) return
  const data = (await res.json()) as { passwordRequired?: boolean }
  passwordRequired = data.passwordRequired === true
  if (passwordRequired && passRow) {
    passRow.hidden = false
    if (passInput) passInput.placeholder = T.passLabel
  }
}

void probeStatus()
setInterval(() => {
  // Poll regardless of owner until the first successful list resolves the
  // view; afterwards this keeps the owner gallery fresh (guest polls 401).
  if (!document.hidden) void loadList()
}, 10000)
