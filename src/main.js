import mammoth from 'mammoth'
import './style.css'
import * as XLSX from 'xlsx'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist'
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import JSZip from 'jszip'
import { Document, Packer, Paragraph } from 'docx'

// public/ files must be relative so they load both on a website and from file:// in Electron
const LOGO = import.meta.env.BASE_URL + 'pdf-station-logo.png'

// =====================================================================
// 1. DATABASE (same IndexedDB name/version as before - your library carries over)
// =====================================================================
const db = (() => {
const opened = new Promise((res, rej) => {
  const r = indexedDB.open('PDFStationDB', 1)
  r.onupgradeneeded = () => {
    if (!r.result.objectStoreNames.contains('documents'))
      r.result.createObjectStore('documents', { keyPath: 'id', autoIncrement: true })
  }
  r.onsuccess = () => res(r.result)
  r.onerror = () => rej(r.error)
})

async function run(mode, fn) {
  const db = await opened
  return new Promise((res, rej) => {
    const t = db.transaction('documents', mode)
    const q = fn(t.objectStore('documents'))
    t.oncomplete = () => res(q && q.result)
    t.onerror = () => rej(t.error)
  })
}
const all = () => run('readonly', s => s.getAll())
const get = id => run('readonly', s => s.get(id))
const put = d => run('readwrite', s => s.put(d))
const add = d => run('readwrite', s => s.add(d))
const del = id => run('readwrite', s => s.delete(id))

return { all, get, put, add, del }
})()

// =====================================================================
// 2. PDF TOOLS  (add a tool = add one object to the `tools` array)
// =====================================================================

pdfjs.GlobalWorkerOptions.workerSrc = worker

// ---------- helpers ----------
const base = f => f.name.replace(/\.[^.]+$/, '')
const loadLib = async f => PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true })
const asPdf = async d => new Blob([await d.save()], { type: 'application/pdf' })
const toBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q))

const openPdf = async f =>
  pdfjs.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise

async function renderPage(pdf, n, scale, rotation = 0) {
  const page = await pdf.getPage(n)
  const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 })
  const canvas = document.createElement('canvas')
  canvas.width = viewport.width
  canvas.height = viewport.height
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise
  return canvas
}

// "1-3,5" -> [0,1,2,4]; empty or "all" -> every page
function parsePages(text, n) {
  const t = (text || '').trim().toLowerCase()
  if (!t || t === 'all') return [...Array(n).keys()]
  const out = []
  for (const part of t.split(',')) {
    const [a, b] = part.split('-').map(s => parseInt(s))
    if (isNaN(a)) continue
    for (let i = Math.max(1, a); i <= Math.min(n, isNaN(b) ? a : b); i++) out.push(i - 1)
  }
  if (!out.length) throw new Error(`No valid pages in "${text}"`)
  return out
}

async function subset(src, idx) {
  const d = await PDFDocument.create()
  ;(await d.copyPages(src, idx)).forEach(p => d.addPage(p))
  return d
}

const text = (id, label, def = '', ph = '') => ({ id, label, type: 'text', def, ph })
const num = (id, label, def) => ({ id, label, type: 'number', def })
const select = (id, label, options, def) => ({ id, label, type: 'select', options, def: def ?? options[0] })

// ---------- tool registry ----------
// To add a tool: push an object here. The UI builds itself from it.
const tools = [
  {
    id: 'merge', icon: '📚', name: 'Merge PDF', desc: 'Combine several PDFs into one',
    accept: '.pdf', multiple: true, fields: [],
    async run(files) {
      const out = await PDFDocument.create()
      for (const f of files) {
        const src = await loadLib(f)
        ;(await out.copyPages(src, src.getPageIndices())).forEach(p => out.addPage(p))
      }
      return [{ name: 'merged.pdf', blob: await asPdf(out) }]
    }
  },
  {
    id: 'split', icon: '✂️', name: 'Split PDF', desc: 'Split by ranges or into single pages',
    accept: '.pdf', fields: [text('ranges', 'Ranges ("each" = every page)', 'each', '1-3, 4-6, 7')],
    async run([f], o) {
      const src = await loadLib(f), n = src.getPageCount()
      const groups = o.ranges.trim().toLowerCase() === 'each'
        ? [...Array(n).keys()].map(i => [i])
        : o.ranges.split(',').map(r => parsePages(r, n))
      const res = []
      for (const [i, g] of groups.entries())
        res.push({ name: `${base(f)}-part${i + 1}.pdf`, blob: await asPdf(await subset(src, g)) })
      return res
    }
  },
  {
    id: 'extract', icon: '📑', name: 'Extract Pages', desc: 'Keep only the pages you choose',
    accept: '.pdf', fields: [text('pages', 'Pages to keep', '1-3', '1-3, 5')],
    async run([f], o) {
      const src = await loadLib(f)
      return [{ name: `${base(f)}-extracted.pdf`, blob: await asPdf(await subset(src, parsePages(o.pages, src.getPageCount()))) }]
    }
  },
  {
    id: 'delete', icon: '🗑️', name: 'Delete Pages', desc: 'Remove unwanted pages',
    accept: '.pdf', fields: [text('pages', 'Pages to delete', '', '2, 5-7')],
    async run([f], o) {
      const src = await loadLib(f), n = src.getPageCount()
      const drop = new Set(parsePages(o.pages, n))
      const keep = src.getPageIndices().filter(i => !drop.has(i))
      if (!keep.length) throw new Error('That would delete every page.')
      return [{ name: `${base(f)}-trimmed.pdf`, blob: await asPdf(await subset(src, keep)) }]
    }
  },
  {
    id: 'reorder', icon: '🔀', name: 'Reorder Pages', desc: 'Rearrange or reverse pages',
    accept: '.pdf', fields: [text('order', 'New order ("reverse" works too)', 'reverse', '3,1,2')],
    async run([f], o) {
      const src = await loadLib(f), n = src.getPageCount()
      const order = o.order.trim().toLowerCase() === 'reverse'
        ? [...Array(n).keys()].reverse()
        : o.order.split(',').map(s => parseInt(s) - 1).filter(i => i >= 0 && i < n)
      if (!order.length) throw new Error('Enter a valid page order.')
      return [{ name: `${base(f)}-reordered.pdf`, blob: await asPdf(await subset(src, order)) }]
    }
  },
  {
    id: 'rotate', icon: '🔄', name: 'Rotate PDF', desc: 'Rotate all or selected pages',
    accept: '.pdf', fields: [select('angle', 'Rotate clockwise', ['90', '180', '270']), text('pages', 'Pages', 'all')],
    async run([f], o) {
      const src = await loadLib(f)
      const pages = src.getPages()
      parsePages(o.pages, pages.length).forEach(i =>
        pages[i].setRotation(degrees((pages[i].getRotation().angle + Number(o.angle)) % 360)))
      return [{ name: `${base(f)}-rotated.pdf`, blob: await asPdf(src) }]
    }
  },
  {
    id: 'watermark', icon: '💧', name: 'Watermark', desc: 'Stamp diagonal text on every page',
    accept: '.pdf', fields: [text('text', 'Watermark text', 'CONFIDENTIAL'), num('size', 'Font size', 60), num('opacity', 'Opacity (0-1)', 0.25)],
    async run([f], o) {
      const d = await loadLib(f)
      const font = await d.embedFont(StandardFonts.HelveticaBold)
      const size = Number(o.size), tw = font.widthOfTextAtSize(o.text, size), a = Math.PI / 4
      d.getPages().forEach(p => {
        const { width: w, height: h } = p.getSize()
        p.drawText(o.text, {
          x: w / 2 - (tw / 2) * Math.cos(a), y: h / 2 - (tw / 2) * Math.sin(a),
          size, font, rotate: degrees(45), color: rgb(0.5, 0.5, 0.5), opacity: Number(o.opacity)
        })
      })
      return [{ name: `${base(f)}-watermarked.pdf`, blob: await asPdf(d) }]
    }
  },
  {
    id: 'numbers', icon: '🔢', name: 'Page Numbers', desc: 'Add "Page X of Y" to every page',
    accept: '.pdf', fields: [select('pos', 'Position', ['bottom-center', 'bottom-right', 'bottom-left']), num('start', 'Start at', 1)],
    async run([f], o) {
      const d = await loadLib(f), font = await d.embedFont(StandardFonts.Helvetica), pages = d.getPages()
      pages.forEach((p, i) => {
        const label = `Page ${i + Number(o.start)} of ${pages.length + Number(o.start) - 1}`
        const w = p.getWidth(), tw = font.widthOfTextAtSize(label, 10)
        const x = o.pos === 'bottom-left' ? 36 : o.pos === 'bottom-right' ? w - 36 - tw : (w - tw) / 2
        p.drawText(label, { x, y: 24, size: 10, font, color: rgb(0.3, 0.3, 0.3) })
      })
      return [{ name: `${base(f)}-numbered.pdf`, blob: await asPdf(d) }]
    }
  },
  {
    id: 'metadata', icon: '🏷️', name: 'Edit Metadata', desc: 'Set title, author and keywords',
    accept: '.pdf', fields: [text('title', 'Title'), text('author', 'Author'), text('subject', 'Subject'), text('keywords', 'Keywords (comma separated)')],
    async run([f], o) {
      const d = await loadLib(f)
      if (o.title) d.setTitle(o.title)
      if (o.author) d.setAuthor(o.author)
      if (o.subject) d.setSubject(o.subject)
      if (o.keywords) d.setKeywords(o.keywords.split(',').map(s => s.trim()))
      return [{ name: `${base(f)}-meta.pdf`, blob: await asPdf(d) }]
    }
  },
  {
    id: 'img2pdf', icon: '🖼️', name: 'Images to PDF', desc: 'JPG, PNG, WEBP → one PDF',
    accept: '.jpg,.jpeg,.png,.webp', multiple: true, fields: [],
    async run(files) {
      const d = await PDFDocument.create()
      for (const f of files) {
        const bmp = await createImageBitmap(f)
        const c = document.createElement('canvas')
        c.width = bmp.width; c.height = bmp.height
        c.getContext('2d').drawImage(bmp, 0, 0)
        const img = await d.embedJpg(await (await toBlob(c, 'image/jpeg', 0.92)).arrayBuffer())
        d.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height })
      }
      return [{ name: 'images.pdf', blob: await asPdf(d) }]
    }
  },
  {
    id: 'pdf2img', icon: '🔁', name: 'PDF to Images', desc: 'Export pages as PNG or JPG (zipped)',
    accept: '.pdf', fields: [select('format', 'Format', ['png', 'jpeg']), num('scale', 'Quality (scale 1-4)', 2)],
    async run([f], o) {
      const pdf = await openPdf(f), zip = new JSZip(), ext = o.format === 'jpeg' ? 'jpg' : 'png'
      for (let i = 1; i <= pdf.numPages; i++) {
        const c = await renderPage(pdf, i, Number(o.scale))
        zip.file(`${base(f)}-${i}.${ext}`, await toBlob(c, `image/${o.format}`, 0.92))
      }
      return [{ name: `${base(f)}-images.zip`, blob: await zip.generateAsync({ type: 'blob' }) }]
    }
  },
  {
    id: 'compress', icon: '📦', name: 'Compress PDF', desc: 'Shrink size (pages become images)',
    accept: '.pdf', fields: [num('scale', 'Resolution (1 = small, 2 = sharp)', 1.4), num('quality', 'JPEG quality (0.3-0.9)', 0.6)],
    async run([f], o) {
      const pdf = await openPdf(f), d = await PDFDocument.create(), s = Number(o.scale)
      for (let i = 1; i <= pdf.numPages; i++) {
        const c = await renderPage(pdf, i, s)
        const img = await d.embedJpg(await (await toBlob(c, 'image/jpeg', Number(o.quality))).arrayBuffer())
        d.addPage([c.width / s, c.height / s]).drawImage(img, { x: 0, y: 0, width: c.width / s, height: c.height / s })
      }
      return [{ name: `${base(f)}-compressed.pdf`, blob: await asPdf(d) }]
    }
  },
  {
    id: 'pdf2text', icon: '📄', name: 'PDF to Text', desc: 'Extract all selectable text',
    accept: '.pdf', fields: [],
    async run([f]) {
      const pdf = await openPdf(f), out = []
      for (let i = 1; i <= pdf.numPages; i++)
        out.push((await (await pdf.getPage(i)).getTextContent()).items.map(t => t.str).join(' '))
      return [{ name: `${base(f)}.txt`, blob: new Blob([out.join('\n\n')], { type: 'text/plain' }) }]
    }
  },
  {
    id: 'pdf2word', icon: '📝', name: 'PDF to Word', desc: 'Text-only .docx (layout is not kept)',
    accept: '.pdf', fields: [],
    async run([f]) {
      const pdf = await openPdf(f), paras = []
      for (let i = 1; i <= pdf.numPages; i++) {
        const items = (await (await pdf.getPage(i)).getTextContent()).items
        paras.push(new Paragraph({ text: items.map(t => t.str).join(' '), pageBreakBefore: i > 1 }))
      }
      return [{ name: `${base(f)}.docx`, blob: await Packer.toBlob(new Document({ sections: [{ children: paras }] })) }]
    }
  }
]


// =====================================================================
// 3. APP UI
// =====================================================================

// ==========================================
// helpers
// ==========================================
const $ = s => document.querySelector(s)
const ext = n => n.split('.').pop().toLowerCase()
const CATS = { pdf: 'PDF', docx: 'WORD', doc: 'WORD', xlsx: 'EXCEL', xls: 'EXCEL', csv: 'CSV',
  pptx: 'POWERPOINT', ppt: 'POWERPOINT', jpg: 'IMAGE', jpeg: 'IMAGE', png: 'IMAGE', webp: 'IMAGE', txt: 'TEXT' }
const ICONS = { PDF: '📕', WORD: '📝', EXCEL: '📊', CSV: '📊', POWERPOINT: '📽️', IMAGE: '🖼️', TEXT: '📄', FILE: '📁' }
const cat = n => CATS[ext(n)] || 'FILE'
const size = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB'
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function download(blob, name) {
  const a = h('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

function pickFiles(accept, multiple) {
  return new Promise(res => {
    const i = h('input'); i.type = 'file'; i.accept = accept; i.multiple = !!multiple
    i.onchange = () => res([...i.files]); i.click()
  })
}

// Electron has no window.prompt(), so we use our own modal
function modal(html) {
  const overlay = h('div', 'overlay'), box = h('div', 'modal', html)
  overlay.append(box); document.body.append(overlay)
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) overlay.remove() })
  return { box, close: () => overlay.remove() }
}

function ask(title, value) {
  return new Promise(res => {
    const m = modal(`<h3>${esc(title)}</h3><input type="text" id="askIn" value="${esc(value)}">
      <div class="row"><button class="btn" id="askNo">Cancel</button><button class="btn primary" id="askOk">OK</button></div>`)
    const input = m.box.querySelector('#askIn'); input.focus(); input.select()
    const done = v => { m.close(); res(v) }
    m.box.querySelector('#askOk').onclick = () => done(input.value.trim() || null)
    m.box.querySelector('#askNo').onclick = () => done(null)
    input.onkeydown = e => { if (e.key === 'Enter') done(input.value.trim() || null); if (e.key === 'Escape') done(null) }
  })
}

async function saveFile(file) {
  await db.add({ name: file.name, type: file.type, category: cat(file.name), size: file.size, file,
    isFavorite: false, addedAt: new Date().toISOString(), lastOpened: null })
}

// ==========================================
// layout
// ==========================================
$('#app').innerHTML = `
<div class="app">
 <aside class="sidebar">
  <div class="sidebar-brand">
    <img src="${LOGO}" alt="PDF Station">
  </div>
    <nav>
      <a href="#" data-view="dashboard">🏠 Dashboard</a>
      <a href="#" data-view="tools">🧰 All Tools</a>
      <a href="#" data-view="documents">📁 My Documents</a>
      <a href="#" data-view="favorites">⭐ Favorites</a>
      <a href="#" data-view="recent">🕒 Recent</a>
    </nav>
  </aside>
    <main class="content">
    <header>
      <div class="hero-text">
       <h1 id="pageTitle"></h1>
      <p id="pageDescription"></p>
      </div>

     <div class="header-actions">
      <button id="accountButton" title="Sign in or manage account">👤</button>
      <button id="importBtn">+ Import Files</button>
     </div>
      </header>
    <section class="stats">
      <div class="card"><p>Documents Stored</p><h2 id="totalDocuments">0</h2></div>
      <div class="card"><p>Favorite Documents</p><h2 id="totalFavorites">0</h2></div>
      <div class="card"><p>Recently Accessed</p><h2 id="totalRecent">0</h2></div>
    </section>
    <section class="popular-tools" id="toolsSection">
      <h2 id="toolsTitle">Popular PDF Tools</h2>
      <p>Pick a tool, choose your files, done.</p>
      <div class="tools-grid" id="toolsGrid"></div>
    </section>
    <section class="documents" id="docsSection">
      <div class="section-heading"><h2 id="sectionTitle"></h2><p id="sectionDescription"></p></div>
      <input type="text" id="searchInput" placeholder="Search by document name...">
      <div id="documentList"></div>
    </section>
  </main>
</div>`
$('#accountButton').onclick = () => {
  if (window.openAuthModal) window.openAuthModal()
}

if (window.refreshAccountButton) window.refreshAccountButton()

const PAGES = {
  dashboard: ['Your documents. Simplified.', 'View, edit, convert and organize every file in one workspace.', 'Your Document Library', 'Everything you need, organized in one place.'],
  tools: ['All PDF Tools', 'Merge, split, convert, compress, stamp and more.', '', ''],
  documents: ['Your Documents', 'Your entire collection, always within reach.', 'All Documents', 'Browse and manage your files.'],
  favorites: ['Your Favorites', 'Your most important documents.', 'Favorite Documents', 'Your selected documents.'],
  recent: ['Pick Up Where You Left Off', 'Documents you opened recently.', 'Recently Accessed', 'Your latest activity.']
}
let view = 'dashboard', query = ''

// ==========================================
// library
// ==========================================
async function refresh() {
  const docs = await db.all()
  $('#totalDocuments').textContent = docs.length
  $('#totalFavorites').textContent = docs.filter(d => d.isFavorite).length
  $('#totalRecent').textContent = docs.filter(d => d.lastOpened).length

  let list = docs
  if (view === 'favorites') list = docs.filter(d => d.isFavorite)
  if (view === 'recent') list = docs.filter(d => d.lastOpened).sort((a, b) => new Date(b.lastOpened) - new Date(a.lastOpened))
  list = list.filter(d => d.name.toLowerCase().includes(query))

  const box = $('#documentList'); box.innerHTML = ''
  if (!list.length) return void (box.innerHTML = '<p>No documents found.</p>')
  for (const d of list) {
    const c = d.category || cat(d.name), item = h('div', 'document-item')
    item.dataset.id = d.id
    item.innerHTML = `<span>${ICONS[c]} ${esc(d.name)}</span><small style="color:#999;min-width:110px">${c} · ${size(d.size)}</small>
      <button class="favorite-btn" data-act="fav">${d.isFavorite ? '⭐' : '☆'}</button>
      <button class="open-btn" data-act="open">Open</button>
      ${ext(d.name) === 'pdf' ? '<button class="rename-btn" data-act="org">Pages</button>' : ''}
      <button class="rename-btn" data-act="rename">Rename</button>
      <button class="delete-btn" data-act="del">Delete</button>`
    box.append(item)
  }
}

$('#documentList').addEventListener('click', async e => {
  const act = e.target.dataset.act, item = e.target.closest('.document-item')
  if (!act || !item) return
  const doc = await db.get(Number(item.dataset.id))
  if (!doc) return
  if (act === 'fav') { doc.isFavorite = !doc.isFavorite; await db.put(doc) }
  if (act === 'del') await db.del(doc.id)
  if (act === 'org') return openOrganizer(doc.name, doc.file)
  if (act === 'rename') {
    const name = await ask('Rename document', doc.name)
    if (name) { doc.name = name; await db.put(doc) }
  }
  if (act === 'open') { doc.lastOpened = new Date().toISOString(); await db.put(doc); openViewer(doc.name, doc.file) }
  refresh()
})

async function importFiles(files) {
  let ok = 0, bad = 0
  for (const f of files) {
    if (!CATS[ext(f.name)]) { bad++; continue }
    try { await saveFile(f); ok++ } catch { bad++ }
  }
  await refresh()
  if (bad) alert(`${ok} imported, ${bad} could not be imported.`)
}
$('#importBtn').onclick = async () => importFiles(await pickFiles(Object.keys(CATS).map(e => '.' + e).join(','), true))
$('#searchInput').oninput = e => { query = e.target.value.toLowerCase().trim(); refresh() }

// drag & drop anywhere
addEventListener('dragover', e => e.preventDefault())
addEventListener('drop', e => { e.preventDefault(); importFiles([...e.dataTransfer.files]) })

// ==========================================
// viewer: zoom/fit, search, thumbnails, outline, dark mode, resume page,
// annotations (highlight, draw, box, text, signature, erase) + export
// ==========================================
const ANN_TOOLS = [['hand', '✋', 'Scroll'], ['hl', '🖍', 'Highlight'], ['ink', '✏️', 'Draw'], ['rect', '▭', 'Box'], ['text', 'T', 'Text'], ['sign', '✍', 'Place signature'], ['erase', '🧽', 'Erase']]
const TCOL = { hl: '#ffe135', ink: '#e11d48', rect: '#e11d48', text: '#111111' }
let annSeq = 0

function toSvg(a) {
  const id = `data-id="${a.id}"`
  if (a.t === 'hl') return `<rect ${id} x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="${a.c}" fill-opacity=".4" style="mix-blend-mode:multiply"/>`
  if (a.t === 'rect') return `<rect ${id} x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="none" stroke="${a.c}" stroke-width="2"/>`
  if (a.t === 'ink') return `<polyline ${id} points="${a.pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${a.c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
  if (a.t === 'text') return `<text ${id} fill="${a.c}" font-size="${a.sz}" font-family="Helvetica,Arial,sans-serif">${a.s.split('\n').map((l, i) => `<tspan x="${a.x}" y="${a.y + a.sz * (1 + 1.2 * i)}">${esc(l)}</tspan>`).join('')}</text>`
  if (a.t === 'sig') return `<image ${id} href="${a.d}" x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}"/>`
  return ''
}

const rgbOf = c => rgb(parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255)
const getSig = () => { try { return JSON.parse(localStorage.getItem('pdfstation.sig')) } catch { return null } }

function trimCanvas(c) {
  const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height)
  let x0 = width, y0 = height, x1 = 0, y1 = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3]) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  const t = document.createElement('canvas'); t.width = x1 - x0 + 8; t.height = y1 - y0 + 8
  t.getContext('2d').drawImage(c, x0 - 4, y0 - 4, t.width, t.height, 0, 0, t.width, t.height)
  return t
}

function sigPad() {
  return new Promise(res => {
    const m = modal(`<h3>Draw your signature</h3><div class="sub">It is saved on this computer for next time.</div>
      <canvas id="sc" width="480" height="160" style="border:1px dashed #bbb;border-radius:8px;width:100%;touch-action:none"></canvas>
      <div class="row"><button class="btn" id="sx">Clear</button><button class="btn" id="sn_">Cancel</button><button class="btn primary" id="so">Use signature</button></div>`)
    const c = m.box.querySelector('#sc'), g = c.getContext('2d')
    g.lineWidth = 3; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#111'
    let down = false, inked = false
    const pos = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height] }
    c.onpointerdown = e => { down = inked = true; c.setPointerCapture(e.pointerId); const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); g.lineTo(x + .1, y); g.stroke() }
    c.onpointermove = e => { if (!down) return; const [x, y] = pos(e); g.lineTo(x, y); g.stroke() }
    c.onpointerup = () => down = false
    m.box.querySelector('#sx').onclick = () => { g.clearRect(0, 0, c.width, c.height); inked = false }
    m.box.querySelector('#sn_').onclick = () => { m.close(); res(null) }
    m.box.querySelector('#so').onclick = () => {
      if (!inked) return
      const t = trimCanvas(c), s = { d: t.toDataURL('image/png'), r: t.height / t.width }
      localStorage.setItem('pdfstation.sig', JSON.stringify(s)); m.close(); res(s)
    }
  })
}

// burn annotations into the PDF (handles rotated pages)
async function annotatePdf(file, anns) {
  const d = await loadLib(file), font = await d.embedFont(StandardFonts.Helvetica), pages = d.getPages(), imgs = {}
  for (const a of anns) {
    const pg = pages[a.p - 1], { width: W, height: H } = pg.getSize(), rot = ((pg.getRotation().angle % 360) + 360) % 360
    const m = (x, y) => rot === 90 ? [y, x] : rot === 180 ? [W - x, y] : rot === 270 ? [W - y, H - x] : [x, H - y]
    const col = a.c && rgbOf(a.c)
    if (a.t === 'hl' || a.t === 'rect') {
      const [x1, y1] = m(a.x, a.y), [x2, y2] = m(a.x + a.w, a.y + a.h)
      const o = { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }
      if (a.t === 'hl') pg.drawRectangle({ ...o, color: col, opacity: .4 })
      else pg.drawRectangle({ ...o, borderColor: col, borderWidth: 2 })
    }
    if (a.t === 'ink') for (let i = 1; i < a.pts.length; i++) {
      const s = m(...a.pts[i - 1]), e = m(...a.pts[i])
      pg.drawLine({ start: { x: s[0], y: s[1] }, end: { x: e[0], y: e[1] }, thickness: 2.2, color: col })
    }
    if (a.t === 'text') a.s.split('\n').forEach((l, i) => {
      const [x, y] = m(a.x, a.y + a.sz * (1 + 1.2 * i))
      pg.drawText(l.replace(/[^\x20-\xFF]/g, '?'), { x, y, size: a.sz, font, color: col, rotate: degrees(rot) })
    })
    if (a.t === 'sig') {
      imgs[a.d] = imgs[a.d] || await d.embedPng(a.d)
      const [x, y] = m(a.x, a.y + a.h)
      pg.drawImage(imgs[a.d], { x, y, width: a.w, height: a.h, rotate: degrees(rot) })
    }
  }
  return asPdf(d)
}

async function openViewer(name, file) {
  const isPdf = ext(name) === 'pdf', key = 'pdfstation.pos.' + name + '.' + file.size
  const v = h('div', 'viewer')
  v.innerHTML = `
  <div class="vbar">
  <img class="viewer-brand" src="${LOGO}" alt="PDF Station">
  <span class="title">${esc(name)}</span>
    <span class="vgrp" id="vPdf" hidden>
      <button class="btn" data-v="side" title="Thumbnails & bookmarks">☰</button>
      <button class="btn" data-v="prev">◀</button><input id="vPage" value="1"><span id="vOf"></span><button class="btn" data-v="next">▶</button>
      <button class="btn" data-v="out">−</button><span id="vZoom"></span><button class="btn" data-v="in">+</button><button class="btn" data-v="fit">Fit</button>
      <input id="vQ" class="vq" placeholder="Search text…"><span id="vHits"></span><button class="btn" data-v="sp">▲</button><button class="btn" data-v="sn">▼</button>
      <button class="btn" data-v="dark" title="Dark mode">🌙</button><button class="btn" data-v="pages">Pages</button><button class="btn" data-v="print">Print</button>
    </span>
    <button class="btn" data-v="save">Download</button><button class="btn primary" data-v="close">Close</button></div>
  <div class="vbar vtools" hidden>
    ${ANN_TOOLS.map(([t, i, n]) => `<button class="btn${t === 'hand' ? ' on' : ''}" data-t="${t}" title="${n}">${i} ${n}</button>`).join('')}
    <input type="color" id="vC" value="#e11d48" title="Colour">
    <button class="btn" data-v="undo">↶ Undo</button><button class="btn" data-v="sigpad">New signature</button>
    <span style="flex:1"></span>
    <button class="btn" data-v="export">Export annotated PDF</button><button class="btn primary" data-v="savecopy">Save copy to library</button>
  </div>
  <div class="vmain">
    <aside class="vside" hidden>
      <div class="vtabs"><button class="on" data-v="tpages">Pages</button><button data-v="toutline">Bookmarks</button></div>
      <div id="vThumbs"></div><div id="vOutline" hidden></div>
    </aside>
    <div class="vbody"></div>
  </div>`
  document.body.append(v)
  const q = s => v.querySelector(s), body = q('.vbody')
  let pdf, zoom = 1.25, cur = 1, obs, tool = 'hand', color = '#e11d48', anns = [], hits = [], hi = -1, lastQ = '', sideInit = false
  const dims = [], texts = {}
  const pageEl = n => body.querySelector(`.vpage[data-n="${n}"]`)
  const goto = n => { const el = pageEl(Math.min(Math.max(1, n), dims.length)); if (el) body.scrollTop = el.offsetTop - 12 }

  const paint = n => {
    const svg = pageEl(n)?.querySelector('svg'); if (!svg) return
    svg.innerHTML = anns.filter(a => a.p === n).map(toSvg).join('') +
      hits.map((t, i) => t.p === n ? `<rect x="${t.x}" y="${t.y}" width="${t.w}" height="${t.h}" fill="${i === hi ? '#ff9800' : '#ffeb3b'}" fill-opacity=".5" pointer-events="none"/>` : '').join('')
  }
  const paintAll = () => dims.forEach((_, i) => paint(i + 1))

  const build = () => {
    obs && obs.disconnect(); body.innerHTML = ''
    obs = new IntersectionObserver(es => es.forEach(async en => {
      const el = en.target
      if (en.isIntersecting && !el.dataset.done) {
        el.dataset.done = 1
        const c = await renderPage(pdf, Number(el.dataset.n), Math.min(zoom * (devicePixelRatio || 1), 4))
        c.className = 'pc'; el.prepend(c)
      }
    }), { root: body, rootMargin: '800px' })
    dims.forEach((d, i) => {
      const el = h('div', 'vpage', `<svg class="ann${tool === 'hand' ? '' : ' on'}" viewBox="0 0 ${d.w} ${d.h}"></svg>`)
      el.dataset.n = i + 1; el.style.width = d.w * zoom + 'px'; el.style.height = d.h * zoom + 'px'
      body.append(el); obs.observe(el); paint(i + 1)
    })
    q('#vZoom').textContent = Math.round(zoom * 100) + '%'
  }
  const setZoom = z => { const r = body.scrollTop / (body.scrollHeight || 1); zoom = Math.min(4, Math.max(.4, z)); build(); body.scrollTop = r * body.scrollHeight }

  let raf = 0
  body.onscroll = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      const mid = body.scrollTop + body.clientHeight / 3; let n = 1
      for (const el of body.children) { if (el.offsetTop <= mid) n = Number(el.dataset.n); else break }
      cur = n; q('#vPage').value = n; try { localStorage.setItem(key, n) } catch {}
    })
  }

  // ----- sidebar: thumbnails + bookmarks -----
  async function initSide() {
    if (sideInit) return; sideInit = true
    const box = q('#vThumbs')
    const so = new IntersectionObserver(es => es.forEach(async en => {
      const el = en.target
      if (en.isIntersecting && !el.dataset.done) {
        el.dataset.done = 1; const n = Number(el.dataset.n)
        el.prepend(await renderPage(pdf, n, 110 / dims[n - 1].w))
      }
    }), { root: box, rootMargin: '300px' })
    dims.forEach((d, i) => {
      const t = h('div', 'th', `<small>${i + 1}</small>`)
      t.dataset.n = i + 1; t.style.minHeight = d.h * 110 / d.w + 22 + 'px'; t.onclick = () => goto(i + 1)
      box.append(t); so.observe(t)
    })
    const jump = async dest => {
      try {
        const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest; if (!d) return
        goto((typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0]) + 1)
      } catch {}
    }
    const mk = items => {
      const ul = h('ul')
      items.forEach(it => {
        const li = h('li'), a = h('a', '', esc(it.title)); a.onclick = () => it.dest && jump(it.dest)
        li.append(a); if (it.items && it.items.length) li.append(mk(it.items)); ul.append(li)
      })
      return ul
    }
    const ol = await pdf.getOutline().catch(() => null)
    const o = q('#vOutline'); if (ol && ol.length) o.append(mk(ol)); else o.innerHTML = '<p style="font-size:12px;color:#777">No bookmarks in this PDF.</p>'
  }

  // ----- search -----
  async function search(text) {
    hits = []; hi = -1; const ql = text.toLowerCase()
    if (ql) for (let n = 1; n <= pdf.numPages; n++) {
      const p = await pdf.getPage(n), vp = p.getViewport({ scale: 1 })
      texts[n] = texts[n] || (await p.getTextContent()).items.filter(i => i.str)
      for (const it of texts[n]) {
        const s = it.str.toLowerCase(); let i = s.indexOf(ql)
        while (i >= 0) {
          const fh = it.height || Math.abs(it.transform[3])
          const [x, y] = vp.convertToViewportPoint(it.transform[4] + it.width * i / s.length, it.transform[5])
          hits.push({ p: n, x, y: y - fh * .85, w: it.width * ql.length / s.length, h: fh * 1.05 })
          i = s.indexOf(ql, i + ql.length)
        }
      }
    }
    step(0, text)
  }
  function step(d, text) {
    const label = q('#vHits')
    if (!hits.length) { hi = -1; paintAll(); label.textContent = text ? ' 0/0' : ''; return }
    hi = hi < 0 ? 0 : (hi + d + hits.length) % hits.length
    paintAll(); label.textContent = ` ${hi + 1}/${hits.length}`
    const t = hits[hi], el = pageEl(t.p); if (el) body.scrollTop = el.offsetTop + t.y * zoom - 120
  }

  // ----- annotation tools -----
  const setTool = t => {
    tool = t; if (TCOL[t]) { color = TCOL[t]; q('#vC').value = color }
    v.querySelectorAll('[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === t))
    body.querySelectorAll('svg.ann').forEach(s => s.classList.toggle('on', t !== 'hand'))
  }
  q('#vC').oninput = e => color = e.target.value
  const undo = () => { const a = anns.pop(); if (a) paint(a.p) }
  const outName = suffix => name.replace(/\.pdf$/i, '') + suffix + '.pdf'

  body.addEventListener('pointerdown', async e => {
    const svg = e.target.closest && e.target.closest('svg.ann.on'); if (!svg || tool === 'hand') return
    const n = Number(svg.parentElement.dataset.n)
    const pt = ev => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; const r = p.matrixTransform(svg.getScreenCTM().inverse()); return [r.x, r.y] }
    const [x, y] = pt(e)
    if (tool === 'erase') {
      const t = e.target.closest('[data-id]'); if (t) { anns = anns.filter(a => String(a.id) !== t.dataset.id); paint(n) }
      return
    }
    if (tool === 'text') { const s = await ask('Add text', ''); if (s) { anns.push({ id: ++annSeq, t: 'text', p: n, x, y, s, c: color, sz: 14 }); paint(n) } return }
    if (tool === 'sign') {
      const sg = getSig() || await sigPad(); if (!sg) return
      const w = 150, hgt = w * sg.r
      anns.push({ id: ++annSeq, t: 'sig', p: n, x: x - w / 2, y: y - hgt / 2, w, h: hgt, d: sg.d }); paint(n); return
    }
    const a = tool === 'ink' ? { id: ++annSeq, t: 'ink', p: n, pts: [[x, y]], c: color } : { id: ++annSeq, t: tool, p: n, x, y, w: 0, h: 0, c: color }
    anns.push(a); svg.setPointerCapture(e.pointerId)
    const move = ev => {
      const [px, py] = pt(ev)
      if (a.t === 'ink') a.pts.push([+px.toFixed(1), +py.toFixed(1)])
      else Object.assign(a, { x: Math.min(x, px), y: Math.min(y, py), w: Math.abs(px - x), h: Math.abs(py - y) })
      paint(n)
    }
    const up = () => {
      svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up)
      if ((a.t !== 'ink' && (a.w < 3 || a.h < 3)) || (a.t === 'ink' && a.pts.length < 2)) { anns = anns.filter(z => z !== a); paint(n) }
    }
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up)
  })

  // ----- toolbar -----
  const onKey = k => {
    if (!v.isConnected) return removeEventListener('keydown', onKey)
    const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName)
    if (k.key === 'Escape' && !document.querySelector('.org,.overlay')) q('[data-v=close]').click()
    if ((k.ctrlKey || k.metaKey) && k.key === 'f' && isPdf) { k.preventDefault(); q('#vQ').focus() }
    if ((k.ctrlKey || k.metaKey) && k.key === 'z' && !typing) undo()
  }
  addEventListener('keydown', onKey)

  v.onclick = async ev => {
    const t = ev.target.closest('[data-t]'); if (t) return setTool(t.dataset.t)
    const a = ev.target.dataset.v; if (!a) return
    if (a === 'close') { if (anns.length && !confirm('Close and discard your annotations?')) return; obs && obs.disconnect(); v.remove() }
    if (a === 'save') download(file, name)
    if (a === 'next') goto(cur + 1)
    if (a === 'prev') goto(cur - 1)
    if (a === 'in') setZoom(zoom + .25)
    if (a === 'out') setZoom(zoom - .25)
    if (a === 'fit') setZoom((body.clientWidth - 60) / dims[0].w)
    if (a === 'sp') step(-1)
    if (a === 'sn') step(1)
    if (a === 'dark') v.classList.toggle('dark')
    if (a === 'print') window.print()
    if (a === 'pages') openOrganizer(name, file)
    if (a === 'undo') undo()
    if (a === 'sigpad') { if (await sigPad()) setTool('sign') }
    if (a === 'side') { const s = q('.vside'); s.hidden = !s.hidden; initSide() }
    if (a === 'tpages' || a === 'toutline') {
      q('#vThumbs').hidden = a !== 'tpages'; q('#vOutline').hidden = a !== 'toutline'
      v.querySelectorAll('.vtabs button').forEach(b => b.classList.toggle('on', b.dataset.v === a))
    }
    if (a === 'export' || a === 'savecopy') {
      if (!anns.length) return alert('Nothing to export yet. Add a highlight, drawing, text or signature first.')
      try {
        const blob = await annotatePdf(file, anns)
        if (a === 'export') download(blob, outName('-annotated'))
        else { await saveFile(new File([blob], outName('-annotated'), { type: 'application/pdf' })); refresh(); alert('Saved to your library.') }
      } catch (e) { console.error(e); alert('Could not export: ' + e.message) }
    }
  }
  q('#vPage').onchange = ev => goto(parseInt(ev.target.value) || 1)
  q('#vQ').onkeydown = async e => {
    if (e.key !== 'Enter') return
    const val = e.target.value.trim()
    if (val !== lastQ) { lastQ = val; await search(val) } else step(e.shiftKey ? -1 : 1, val)
  }

  try {
    if (isPdf) {
      pdf = await openPdf(file)
      for (let n = 1; n <= pdf.numPages; n++) { const vp = (await pdf.getPage(n)).getViewport({ scale: 1 }); dims.push({ w: vp.width, h: vp.height }) }
      q('#vPdf').hidden = false; q('.vtools').hidden = false; q('#vOf').textContent = '/ ' + pdf.numPages
      build()
      const saved = Number(localStorage.getItem(key)) || 1
      if (saved > 1) goto(saved)
      return
    }
    q('.vtools').remove(); q('.vside').remove()
    const doc = h('div', 'vdoc'); body.append(doc)
    const e = ext(name)
    if (['jpg', 'jpeg', 'png', 'webp'].includes(e)) { const i = h('img'); i.src = URL.createObjectURL(file); doc.append(i) }
    else if (e === 'txt' || e === 'csv') doc.append(Object.assign(h('pre'), { textContent: await file.text() }))
    else if (e === 'docx') doc.innerHTML = (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value
    else if (e === 'xlsx' || e === 'xls') {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      wb.SheetNames.forEach(s => { doc.append(Object.assign(h('h3'), { textContent: s })); doc.append(h('div', '', XLSX.utils.sheet_to_html(wb.Sheets[s]))) })
    } else doc.textContent = 'Preview is not available for this file type yet.'
  } catch (err) { console.error(err); body.textContent = 'Unable to preview this document.' }
}

// ==========================================
// page organizer: thumbnails, drag to reorder, rotate, duplicate, delete, insert PDF / blank
// ==========================================
async function openOrganizer(name, file) {
  const o = h('div', 'viewer org'); o.style.zIndex = 450
  o.innerHTML = `<div class="vbar"><span class="title">🗂 Organize pages · ${esc(name)}</span>
    <button class="btn" data-o="insert">+ Insert PDF</button><button class="btn" data-o="blank">+ Blank page</button>
    <button class="btn" data-o="undo">↶ Undo</button><button class="btn" data-o="dl">Download</button>
    <button class="btn" data-o="save">Save to library</button><button class="btn primary" data-o="close">Close</button></div>
    <div class="vbody"><div class="pgrid"></div></div>`
  document.body.append(o)
  const grid = o.querySelector('.pgrid'), thumbs = {}, libs = []
  const srcs = [{ file, pdf: await openPdf(file) }]
  let items = Array.from({ length: srcs[0].pdf.numPages }, (_, i) => ({ s: 0, i, rot: 0 })), hist = [], drag = -1, busy = false, dirty = false
  const snap = () => { hist.push(items.map(x => ({ ...x }))); dirty = true }

  async function loadThumbs() {
    if (busy) return; busy = true
    for (;;) {
      const it = items.find(x => !x.blank && !thumbs[x.s + ':' + x.i]); if (!it) break
      const k = it.s + ':' + it.i, p = await srcs[it.s].pdf.getPage(it.i + 1)
      const c = await renderPage(srcs[it.s].pdf, it.i + 1, 160 / p.getViewport({ scale: 1 }).width)
      thumbs[k] = c.toDataURL('image/jpeg', .7)
      grid.querySelectorAll(`img[data-key="${k}"]`).forEach(im => im.src = thumbs[k])
    }
    busy = false
  }
  function draw() {
    grid.innerHTML = ''
    items.forEach((it, k) => {
      const c = h('div', 'pcard'), key = it.s + ':' + it.i; c.draggable = true; c.dataset.k = k
      c.innerHTML = `<div class="pimg">${it.blank ? '<div class="blank"></div>' : `<img data-key="${key}" style="transform:rotate(${it.rot}deg)">`}</div>
        <div class="pnum">${k + 1}</div><div class="pact"><button data-a="rot" title="Rotate">⟳</button><button data-a="dup" title="Duplicate">⧉</button><button data-a="del" title="Delete">🗑</button></div>`
      grid.append(c); const im = c.querySelector('img'); if (im && thumbs[key]) im.src = thumbs[key]
    })
    loadThumbs()
  }
  grid.onclick = e => {
    const a = e.target.dataset.a, c = e.target.closest('.pcard'); if (!a || !c) return
    const k = Number(c.dataset.k); snap()
    if (a === 'rot') items[k].rot = (items[k].rot + 90) % 360
    if (a === 'dup') items.splice(k + 1, 0, { ...items[k] })
    if (a === 'del') { if (items.length > 1) items.splice(k, 1); else { hist.pop(); alert('A PDF needs at least one page.') } }
    draw()
  }
  grid.ondragstart = e => { drag = Number(e.target.closest('.pcard')?.dataset.k ?? -1) }
  grid.ondragover = e => e.preventDefault()
  grid.ondrop = e => {
    e.preventDefault(); const c = e.target.closest('.pcard'); if (!c || drag < 0) return
    snap(); const [m] = items.splice(drag, 1); items.splice(Number(c.dataset.k), 0, m); drag = -1; draw()
  }

  async function build() {
    const out = await PDFDocument.create(), first = (libs[0] = libs[0] || await loadLib(file)).getPage(0).getSize()
    for (const it of items) {
      if (it.blank) { out.addPage([first.width, first.height]); continue }
      const lib = libs[it.s] = libs[it.s] || await loadLib(srcs[it.s].file)
      const [pg] = await out.copyPages(lib, [it.i])
      if (it.rot) pg.setRotation(degrees((pg.getRotation().angle + it.rot) % 360))
      out.addPage(pg)
    }
    return asPdf(out)
  }
  const outName = name.replace(/\.pdf$/i, '') + '-organized.pdf'

  o.onclick = async e => {
    const a = e.target.dataset.o; if (!a) return
    if (a === 'close') { if (dirty && !confirm('Close without saving your page changes?')) return; o.remove() }
    if (a === 'undo') { if (hist.length) { items = hist.pop(); draw() } }
    if (a === 'blank') { snap(); items.push({ blank: true, s: 0, i: 0, rot: 0 }); draw() }
    if (a === 'insert') {
      const [f] = await pickFiles('.pdf', false); if (!f) return
      try {
        const pdf = await openPdf(f); srcs.push({ file: f, pdf }); snap()
        for (let i = 0; i < pdf.numPages; i++) items.push({ s: srcs.length - 1, i, rot: 0 })
        draw()
      } catch (err) { alert('Could not read that PDF: ' + err.message) }
    }
    if (a === 'dl' || a === 'save') {
      try {
        const blob = await build()
        if (a === 'dl') download(blob, outName)
        else { await saveFile(new File([blob], outName, { type: 'application/pdf' })); refresh(); dirty = false; alert('Saved to your library.') }
      } catch (err) { console.error(err); alert('Could not build the PDF: ' + err.message) }
    }
  }
  draw()
}

// ==========================================
// tools
// ==========================================
async function openTool(t) {
  const lib = (await db.all()).filter(d => t.accept.split(',').includes('.' + ext(d.name)))
  let files = []
  const m = modal(`<h3>${t.icon} ${t.name}</h3><div class="sub">${t.desc}</div>
    <button class="btn" id="tUpload">Choose ${t.multiple ? 'files' : 'file'}…</button>
    ${lib.length ? `<div class="picklist">${lib.map(d => `<label><input type="${t.multiple ? 'checkbox' : 'radio'}" name="lib" value="${d.id}"> ${esc(d.name)}</label>`).join('')}</div>` : ''}
    <div class="chosen" id="tChosen">Nothing selected yet.</div>
    ${t.fields.map(f => `<label>${f.label}</label>${f.type === 'select'
      ? `<select data-f="${f.id}">${f.options.map(o => `<option>${o}</option>`).join('')}</select>`
      : `<input type="${f.type}" step="any" data-f="${f.id}" value="${esc(f.def)}" placeholder="${esc(f.ph || '')}">`}`).join('')}
    <div class="error" id="tErr"></div><div id="tOut"></div>
    <div class="row"><button class="btn" id="tClose">Close</button><button class="btn primary" id="tRun">Run</button></div>`)
  const $$ = s => m.box.querySelector(s), show = () => $$('#tChosen').textContent = files.length ? files.map(f => f.name).join(', ') : 'Nothing selected yet.'

  $$('#tUpload').onclick = async () => { const f = await pickFiles(t.accept, t.multiple); if (f.length) { files = t.multiple ? [...files, ...f] : f; show() } }
  m.box.querySelectorAll('[name=lib]').forEach(i => i.onchange = async () => {
    const picked = [...m.box.querySelectorAll('[name=lib]:checked')].map(x => Number(x.value))
    files = (await Promise.all(picked.map(id => db.get(id)))).map(d => new File([d.file], d.name, { type: d.type }))
    show()
  })
  $$('#tClose').onclick = m.close
  $$('#tRun').onclick = async () => {
    const run = $$('#tRun'), err = $$('#tErr'), out = $$('#tOut')
    err.textContent = ''; out.innerHTML = ''
    if (!files.length) return void (err.textContent = 'Choose at least one file first.')
    const opts = {}; m.box.querySelectorAll('[data-f]').forEach(i => opts[i.dataset.f] = i.value)
    run.disabled = true; run.textContent = 'Working…'
    try {
      const results = await t.run(files, opts)
      results.forEach(r => {
        const row = h('div', 'result', `<span>📄 ${esc(r.name)} · ${size(r.blob.size)}</span>
          <button class="btn" data-a="dl">Download</button><button class="btn" data-a="sv">Save to library</button>`)
        row.onclick = async ev => {
          if (ev.target.dataset.a === 'dl') download(r.blob, r.name)
          if (ev.target.dataset.a === 'sv') { await saveFile(new File([r.blob], r.name, { type: r.blob.type })); ev.target.textContent = 'Saved ✓'; refresh() }
        }
        out.append(row)
      })
      if (results.length > 1) {
        const all = h('button', 'btn primary', 'Download all'); all.style.marginTop = '10px'
        all.onclick = () => results.forEach(r => download(r.blob, r.name)); out.append(all)
      }
    } catch (e) { console.error(e); err.textContent = e.message || 'Something went wrong.' }
    run.disabled = false; run.textContent = 'Run again'
  }
}

function renderTools() {
  const grid = $('#toolsGrid'); grid.innerHTML = ''
  const list = view === 'tools' ? tools : tools.slice(0, 6)
  list.forEach(t => {
    const c = h('div', 'tool-card', `${t.icon}<div><b>${t.name}</b><small>${t.desc}</small></div>→`)
    c.onclick = () => openTool(t); grid.append(c)
  })
  $('#toolsTitle').textContent = view === 'tools' ? 'All PDF Tools' : 'Popular PDF Tools'
}

// ==========================================
// navigation
// ==========================================
function go(name) {
  view = name
  const [t, d, s, sd] = PAGES[name]
  $('#pageTitle').textContent = t; $('#pageDescription').textContent = d
  $('#sectionTitle').textContent = s; $('#sectionDescription').textContent = sd
  $('#toolsSection').style.display = ['dashboard', 'tools'].includes(name) ? '' : 'none'
  $('#docsSection').style.display = name === 'tools' ? 'none' : ''
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('active', a.dataset.view === name))
  renderTools(); refresh()
}
document.querySelector('nav').addEventListener('click', e => {
  const a = e.target.closest('a[data-view]'); if (!a) return
  e.preventDefault(); go(a.dataset.view)
})
go('dashboard')
import('./auth.js').catch(err => console.warn('Sign-in unavailable:', err))
