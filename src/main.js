import '@fontsource-variable/inter'
import './style.css'
import { icon } from './icons.js'
// Heavy libraries load on first use (faster startup). See the 'lazy libraries' block below.

// public/ files must be relative so they load both on a website and from file:// in Electron
const LOGO = import.meta.env.BASE_URL + 'folio-logo.png'

// apply the saved theme before anything renders (light by default)
if (window.pdfStation) document.documentElement.classList.add('desktop')
try { document.documentElement.dataset.theme = localStorage.getItem('pdfstation.theme') || 'light' } catch { document.documentElement.dataset.theme = 'light' }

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
  r.onblocked = () => rej(new Error('Your library is open in another Folio window. Close it and try again.'))
})
// ask the browser not to clear the library when disk space runs low
navigator.storage?.persist?.().catch(() => {})

async function run(mode, fn) {
  const db = await opened
  return new Promise((res, rej) => {
    const t = db.transaction('documents', mode)
    const q = fn(t.objectStore('documents'))
    t.oncomplete = () => res(q && q.result)
    t.onerror = () => rej(t.error)
    t.onabort = () => rej(t.error || new Error('Saving was cancelled.'))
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

// ---------- lazy libraries ----------
// pdf-lib: these stand-ins load it on the first PDFDocument.load/create; degrees/rgb/StandardFonts
// are only ever used after that, inside the same async job.
let PL
const usePdfLib = async () => (PL ??= await import('pdf-lib'))
const PDFDocument = {
  load: async (...a) => (await usePdfLib()).PDFDocument.load(...a),
  create: async (...a) => (await usePdfLib()).PDFDocument.create(...a)
}
const degrees = a => PL.degrees(a)
const rgb = (...a) => PL.rgb(...a)
const StandardFonts = { get Helvetica() { return PL.StandardFonts.Helvetica }, get HelveticaBold() { return PL.StandardFonts.HelveticaBold } }

// pdf.js (+ its worker)
let pdfjsReady
const getPdfjs = () => (pdfjsReady ??= Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')])
  .then(([p, w]) => { p.GlobalWorkerOptions.workerSrc = w.default; return p }))

// ---------- helpers ----------
const base = f => f.name.replace(/\.[^.]+$/, '')
const loadLib = async f => {
  const d = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true })
  // pdf-lib cannot decrypt: changing a locked PDF would produce a broken file
  if (d.isEncrypted) throw new Error(`"${f.name}" is password-protected. Folio can open it, but cannot change it.`)
  return d
}
const asPdf = async d => new Blob([await d.save()], { type: 'application/pdf' })
const toBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q))

// interactive: ask for the password of a locked PDF (false for background work like thumbnails)
const openPdf = async (f, interactive = true) => {
  const task = (await getPdfjs()).getDocument({ data: new Uint8Array(await f.arrayBuffer()) })
  let gaveUp = false
  task.onPassword = async (setPw, reason) => {
    const pw = interactive && await ask(reason === 2 ? 'Wrong password. Try again:' : `"${f.name}" is password-protected. Password:`, '', true)
    if (pw) setPw(pw)
    else { gaveUp = true; task.destroy() }
  }
  try { return await task.promise }
  catch (e) {
    if (gaveUp || e?.name === 'PasswordException') throw new Error('This PDF is password-protected.')
    if (e?.name === 'InvalidPDFException') throw new Error('This file is damaged or is not a valid PDF.')
    throw e
  }
}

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

// ---------- any file -> PDF ----------
// Desktop: real formatted PDF via Chromium's print engine. Web: text-only fallback.
const DOC_CSS = 'body{font:11pt/1.5 Calibri,Arial,sans-serif;color:#111;margin:0}img{max-width:100%}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #bbb;padding:3px 6px;font-size:9pt}pre{white-space:pre-wrap;font:10pt Consolas,monospace}h3{margin:16px 0 6px}'
const htmlEsc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))

async function textToPdf(text) {
  const d = await PDFDocument.create(), font = await d.embedFont(StandardFonts.Helvetica)
  const size = 11, lh = 15, W = 595, H = 842, M = 56
  let page = d.addPage([W, H]), y = H - M, line = ''
  const flush = () => { if (y < M) { page = d.addPage([W, H]); y = H - M } page.drawText(line, { x: M, y, size, font }); y -= lh; line = '' }
  for (const para of text.split(/\r?\n/)) {
    for (const w of para.replace(/\t/g, '    ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?').split(' ')) {
      const t = line ? line + ' ' + w : w
      if (line && font.widthOfTextAtSize(t, size) > W - 2 * M) { flush(); line = w } else line = t
    }
    flush()
  }
  return asPdf(d)
}

async function toPdf(f) {
  const e = ext(f.name), done = blob => new File([blob], base(f) + '.pdf', { type: 'application/pdf' })
  const desktop = window.pdfStation
  if (e === 'pdf') return f
  if (['jpg', 'jpeg', 'png', 'webp'].includes(e)) return done((await tools.find(t => t.id === 'img2pdf').run([f]))[0].blob)
  if (['doc', 'ppt', 'pptx'].includes(e)) {
    if (!desktop?.convertOfficeToPdf) throw new Error(`.${e} files can only be converted in the desktop app (with LibreOffice installed).`)
    try { const r = await desktop.convertOfficeToPdf(f.name, new Uint8Array(await f.arrayBuffer())); return done(new Blob([r.bytes], { type: 'application/pdf' })) }
    catch { throw new Error(`Converting .${e} files needs LibreOffice (free from libreoffice.org). Install it, then try again.`) }
  }
  let html, text
  if (e === 'docx') {
    const m = (await import('mammoth')).default, ab = await f.arrayBuffer()
    if (desktop?.htmlToPdf) html = (await m.convertToHtml({ arrayBuffer: ab })).value
    else text = (await m.extractRawText({ arrayBuffer: ab })).value
  } else if (['xlsx', 'xls', 'csv'].includes(e)) {
    const X = await import('xlsx'), wb = X.read(await f.arrayBuffer(), { type: 'array' })
    html = wb.SheetNames.map(s => `<h3>${htmlEsc(s)}</h3>` + X.utils.sheet_to_html(wb.Sheets[s])).join('')
    text = wb.SheetNames.map(s => s + '\n' + X.utils.sheet_to_csv(wb.Sheets[s])).join('\n\n')
  } else if (e === 'txt') {
    text = await f.text(); html = `<pre>${htmlEsc(text)}</pre>`
  } else throw new Error(`Can't convert .${e} files to PDF.`)
  if (desktop?.htmlToPdf) return done(new Blob([await desktop.htmlToPdf(`<!doctype html><meta charset="utf-8"><style>${DOC_CSS}</style>${html}`)], { type: 'application/pdf' }))
  return done(await textToPdf(text))
}

// ---------- tool registry ----------
// To add a tool: push an object here. The UI builds itself from it.
const tools = [
  {
    id: 'fill', icon: 'form', tone: 3, name: 'Fill PDF form', desc: 'Type into fields, tick boxes and sign',
    accept: '.pdf', fields: [], form: true
  },
  {
    id: 'topdf', icon: 'filePlus', tone: 1, name: 'Convert to PDF', desc: 'Word, Excel, images or text → PDF',
    accept: '.docx,.doc,.xlsx,.xls,.csv,.txt,.jpg,.jpeg,.png,.webp,.ppt,.pptx', multiple: true, fields: [],
    async run(files) {
      const out = []
      for (const f of files) { const p = await toPdf(f); out.push({ name: p.name, blob: p }) }
      return out
    }
  },
  {
    id: 'merge', icon: 'merge', tone: 0, name: 'Merge PDF', desc: 'Combine several PDFs into one',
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
    id: 'split', icon: 'scissors', tone: 1, name: 'Split PDF', desc: 'Split by ranges or into single pages',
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
    id: 'extract', icon: 'fileOut', tone: 2, name: 'Extract Pages', desc: 'Keep only the pages you choose',
    accept: '.pdf', fields: [text('pages', 'Pages to keep', '1-3', '1-3, 5')],
    async run([f], o) {
      const src = await loadLib(f)
      return [{ name: `${base(f)}-extracted.pdf`, blob: await asPdf(await subset(src, parsePages(o.pages, src.getPageCount()))) }]
    }
  },
  {
    id: 'delete', icon: 'fileX', tone: 1, name: 'Delete Pages', desc: 'Remove unwanted pages',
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
    id: 'reorder', icon: 'reorder', tone: 4, name: 'Reorder Pages', desc: 'Rearrange or reverse pages',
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
    id: 'rotate', icon: 'rotate', tone: 4, name: 'Rotate PDF', desc: 'Rotate all or selected pages',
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
    id: 'watermark', icon: 'droplet', tone: 3, name: 'Watermark', desc: 'Stamp diagonal text on every page',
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
    id: 'numbers', icon: 'hash', tone: 5, name: 'Page Numbers', desc: 'Add "Page X of Y" to every page',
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
    id: 'metadata', icon: 'tag', tone: 5, name: 'Edit Metadata', desc: 'Set title, author and keywords',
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
    id: 'img2pdf', icon: 'images', tone: 3, name: 'Images to PDF', desc: 'JPG, PNG, WEBP → one PDF',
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
    id: 'pdf2img', icon: 'fileImage', tone: 2, name: 'PDF to Images', desc: 'Export pages as PNG or JPG (zipped)',
    accept: '.pdf', fields: [select('format', 'Format', ['png', 'jpeg']), num('scale', 'Quality (scale 1-4)', 2)],
    async run([f], o) {
      const { default: JSZip } = await import('jszip')
      const pdf = await openPdf(f), zip = new JSZip(), ext = o.format === 'jpeg' ? 'jpg' : 'png'
      for (let i = 1; i <= pdf.numPages; i++) {
        const c = await renderPage(pdf, i, Number(o.scale))
        zip.file(`${base(f)}-${i}.${ext}`, await toBlob(c, `image/${o.format}`, 0.92))
      }
      return [{ name: `${base(f)}-images.zip`, blob: await zip.generateAsync({ type: 'blob' }) }]
    }
  },
  {
    id: 'compress', icon: 'archive', tone: 0, name: 'Compress PDF', desc: 'Shrink size (pages become images)',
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
    id: 'pdf2text', icon: 'fileText', tone: 5, name: 'PDF to Text', desc: 'Extract all selectable text',
    accept: '.pdf', fields: [],
    async run([f]) {
      const pdf = await openPdf(f), out = []
      for (let i = 1; i <= pdf.numPages; i++)
        out.push((await (await pdf.getPage(i)).getTextContent()).items.map(t => t.str).join(' '))
      return [{ name: `${base(f)}.txt`, blob: new Blob([out.join('\n\n')], { type: 'text/plain' }) }]
    }
  },
  {
    id: 'pdf2word', icon: 'fileType', tone: 4, name: 'PDF to Word', desc: 'Text-only .docx (layout is not kept)',
    accept: '.pdf', fields: [],
    async run([f]) {
      const { Document, Packer, Paragraph } = await import('docx')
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
const TYPE_ICON = { PDF: 'fileText', WORD: 'fileType', EXCEL: 'fileSheet', CSV: 'fileSheet', POWERPOINT: 'slides', IMAGE: 'fileImage', TEXT: 'fileText', FILE: 'file' }
const cat = n => CATS[ext(n)] || 'FILE'
const size = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(1) + ' KB' : (b / 1048576).toFixed(2) + ' MB'
const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
// icon button: ib('star', 'Add to starred', 'data-act="fav"')
const ib = (name, tip, attrs = '', cls = '') => `<button class="ibtn ${cls}" ${attrs} data-tip="${esc(tip)}" aria-label="${esc(tip)}">${icon(name)}</button>`
const toolTile = (t, sz = 20) => `<span class="tile c${t.tone ?? 0}">${icon(t.icon, sz)}</span>`

function when(iso) {
  if (!iso) return '—'
  const d = new Date(iso), now = new Date(), days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return days === 0 ? 'Today, ' + time : days === 1 ? 'Yesterday' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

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

// ---------- theme ----------
function setTheme(t) {
  document.documentElement.dataset.theme = t
  try { localStorage.setItem('pdfstation.theme', t) } catch {}
  window.pdfStation?.setTitleBarColor?.(getComputedStyle(document.documentElement).getPropertyValue('--dark').trim())
  const b = $('#themeBtn'); if (!b) return
  const tip = t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
  b.innerHTML = icon(t === 'dark' ? 'sun' : 'moon'); b.dataset.tip = tip; b.setAttribute('aria-label', tip)
}

// ---------- toasts (instead of alert) ----------
function toast(msg, type = 'ok') {
  let box = $('.toasts')
  if (!box) { box = h('div', 'toasts'); box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.append(box) }
  const t = h('div', 'toast ' + type, icon(type === 'error' ? 'alert' : type === 'info' ? 'info' : 'check') + `<span>${esc(msg)}</span>`)
  box.append(t)
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300) }, type === 'error' ? 6000 : 3500)
}

// ---------- tooltips (dark, for every [data-tip]) ----------
let tipEl = null
const hideTip = () => { tipEl?.remove(); tipEl = null }
document.addEventListener('mouseover', e => {
  const t = e.target.closest?.('[data-tip]')
  if (!t) return hideTip()
  if (tipEl && tipEl._for === t) return
  hideTip(); tipEl = h('div', 'tip'); tipEl.textContent = t.dataset.tip; tipEl._for = t; document.body.append(tipEl)
  const r = t.getBoundingClientRect(), w = tipEl.offsetWidth, ht = tipEl.offsetHeight
  let x = r.left + r.width / 2 - w / 2, y = r.bottom + 8
  if (t.closest('.vrail')) { x = r.right + 8; y = r.top + r.height / 2 - ht / 2 }
  else if (y + ht > innerHeight - 4 || t.closest('.vfloat')) y = r.top - ht - 8
  tipEl.style.left = Math.max(4, Math.min(innerWidth - w - 4, x)) + 'px'; tipEl.style.top = y + 'px'
})
document.addEventListener('mousedown', hideTip)

// ---------- context menu ----------
const closeCtx = () => document.querySelectorAll('.ctx').forEach(m => m.remove())
function contextMenu(x, y, items) { // items: [label, icon, fn, danger?] or '-'
  closeCtx(); hideTip()
  const m = h('div', 'ctx'); m.setAttribute('role', 'menu')
  for (const it of items) {
    if (it === '-') { m.append(h('hr')); continue }
    const b = h('button', it[3] ? 'danger' : '', icon(it[1], 16) + `<span>${esc(it[0])}</span>`)
    b.setAttribute('role', 'menuitem'); b.onclick = () => { closeCtx(); it[2]() }; m.append(b)
  }
  document.body.append(m)
  const r = m.getBoundingClientRect()
  m.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 8)) + 'px'; m.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 8)) + 'px'
  const btns = [...m.querySelectorAll('button')]; btns[0]?.focus()
  m.onkeydown = e => {
    const i = btns.indexOf(document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length].focus() }
    if (e.key === 'ArrowUp') { e.preventDefault(); btns[(i - 1 + btns.length) % btns.length].focus() }
    if (e.key === 'Escape') closeCtx()
  }
}
addEventListener('mousedown', e => { if (!e.target.closest?.('.ctx')) closeCtx() })
addEventListener('blur', closeCtx)
addEventListener('resize', closeCtx)

// ---------- modals (Electron has no window.prompt(), so we use our own) ----------
function modal(html, onDismiss) {
  const overlay = h('div', 'overlay'), box = h('div', 'modal', html)
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true')
  overlay.append(box); document.body.append(overlay)
  // Esc closes the top-most dialog wherever the focus is
  const onKey = e => {
    if (e.key === 'Escape' && [...document.querySelectorAll('.overlay')].pop() === overlay) { e.stopImmediatePropagation(); e.preventDefault(); dismiss() }
  }
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey, true) }
  const dismiss = () => { close(); onDismiss && onDismiss() }
  overlay.addEventListener('mousedown', e => { if (e.target === overlay) dismiss() })
  document.addEventListener('keydown', onKey, true)
  box.querySelector('input:not([type=hidden]), select, button')?.focus()
  return { box, close }
}

function ask(title, value, secret = false) {
  return new Promise(res => {
    const m = modal(`<h3>${esc(title)}</h3><input type="${secret ? 'password' : 'text'}" id="askIn" value="${esc(value)}" aria-label="${esc(title)}">
      <div class="row"><button class="btn" id="askNo">Cancel</button><button class="btn primary" id="askOk">OK</button></div>`, () => res(null))
    const input = m.box.querySelector('#askIn'); input.focus(); input.select()
    const done = v => { m.close(); res(v) }
    m.box.querySelector('#askOk').onclick = () => done(input.value.trim() || null)
    m.box.querySelector('#askNo').onclick = () => done(null)
    input.onkeydown = e => { if (e.key === 'Enter') done(input.value.trim() || null) }
  })
}

function confirmBox(title, okLabel = 'OK', danger = false) {
  return new Promise(res => {
    const m = modal(`<h3>${esc(title)}</h3>
      <div class="row"><button class="btn" data-r="0">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-r="1">${esc(okLabel)}</button></div>`, () => res(false))
    m.box.querySelector('[data-r="1"]').focus()
    m.box.onclick = e => { const r = e.target.closest('[data-r]'); if (r) { m.close(); res(r.dataset.r === '1') } }
  })
}

// open editors register a check here, so closing the window can warn about unsaved work
const unsaved = new Set()
addEventListener('beforeunload', e => { if ([...unsaved].some(f => f())) { e.preventDefault(); e.returnValue = '' } })

async function saveFile(file) {
  try {
    const { quota, usage } = await navigator.storage?.estimate?.() || {}
    if (quota && usage + file.size * 1.2 > quota) throw new Error('not enough space')
  } catch (e) { if (e.message === 'not enough space') throw new Error(`Not enough disk space to store "${file.name}" (${size(file.size)}).`) }
  await db.add({ name: file.name, type: file.type, category: cat(file.name), size: file.size, file,
    isFavorite: false, addedAt: new Date().toISOString(), lastOpened: null })
}

// Save, replacing a library file with the same name (Save in the editor works like Word's Save)
async function saveDoc(file) {
  const same = (await db.all()).find(d => d.name === file.name)
  if (same) await db.put({ ...same, file, size: file.size, type: file.type, category: cat(file.name) })
  else await saveFile(file)
  refresh()
}

// ---------- document editor (loaded on first use) ----------
const EDITABLE = ['docx', 'txt', 'pdf']
async function editorHtml(name, file) {
  const e = ext(name)
  if (e === 'docx') return (await (await import('mammoth')).default.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value
  if (e === 'txt') return (await file.text()).split(/\r?\n/).map(l => `<p>${esc(l) || '<br>'}</p>`).join('')
  if (e === 'pdf') { // text only: a PDF's layout cannot be turned back into a document
    const pdf = await openPdf(file), pages = []
    for (let i = 1; i <= pdf.numPages; i++) {
      let text = ''
      for (const it of (await (await pdf.getPage(i)).getTextContent()).items) text += it.str + (it.hasEOL ? '\n' : '')
      pages.push(text.split('\n').map(l => l.trim() ? `<p>${esc(l.trim())}</p>` : '').join(''))
    }
    pdf.destroy()
    return pages.join('<div class="pb" contenteditable="false"></div>')
  }
  return ''
}
// File page (Word-style backstage), shared by the document view and the editor
async function openFileMenu(ctx) {
  try {
    const { openBackstage } = await import('./backstage.js')
    openBackstage(ctx, {
      h, db, when, size,
      openDoc: id => docAction('open', id),
      newDoc: (name, html) => openDocEditor(name, null, html),
      browse: async () => {
        const files = await pickFiles(Object.keys(CATS).map(e => '.' + e).join(','), true)
        if (!files.length) return
        await importFiles(files); openViewer(files[0].name, files[0])
      }
    })
  } catch (e) { console.error(e); toast('Could not open the File menu: ' + e.message, 'error') }
}

async function openDocEditor(name, file, template) {
  try {
    const html = file ? (await editorHtml(name, file)) || '<p><br></p>' : template || ''
    const { openEditor } = await import('./editor.js')
    openEditor({ name, html }, { h, toast, modal, ask, confirmBox, contextMenu, saveDoc, unsaved, LOGO, download, fileMenu: openFileMenu, onClose: refresh })
    if (file && ext(name) === 'pdf') toast('The text of this PDF is now editable. Its original layout is not kept.')
  } catch (e) { console.error(e); toast('Could not open the editor: ' + e.message, 'error') }
}

// ==========================================
// layout
// ==========================================
$('#app').innerHTML = `
<div class="app">
  <header class="topbar">
    <div class="brand"><img src="${LOGO}" alt=""><span>Folio</span></div>
    <nav class="toptabs" aria-label="Main">
      <button data-view="dashboard">Home</button>
      <button data-view="tools">Tools</button>
    </nav>
    <div class="topsearch">${icon('search', 16)}<input type="search" id="searchInput" placeholder="Search files and tools" aria-label="Search files and tools"></div>
    <div class="top-actions">
      ${ib('moon', 'Switch to dark theme', 'id="themeBtn"')}
      ${ib('user', 'Sign in', 'id="accountButton"')}
      <button class="btn" id="newDocBtn">${icon('filePlus', 16)}New document</button>
      <button class="btn primary" id="importBtn">${icon('open', 16)}Open file</button>
    </div>
  </header>
  <div class="shell">
    <aside class="sidebar">
      <nav aria-label="Library">
        <a href="#" data-view="dashboard">${icon('home')}<span>Home</span></a>
        <div class="nav-label">Files</div>
        <a href="#" data-view="recent">${icon('clock')}<span>Recent</span><b class="count" id="totalRecent">0</b></a>
        <a href="#" data-view="favorites">${icon('star')}<span>Starred</span><b class="count" id="totalFavorites">0</b></a>
        <a href="#" data-view="documents">${icon('files')}<span>Your files</span><b class="count" id="totalDocuments">0</b></a>
        <div class="nav-label">Work</div>
        <a href="#" id="newDocLink">${icon('edit')}<span>New document</span></a>
        <a href="#" data-view="tools">${icon('tools')}<span>All tools</span></a>
      </nav>
      <div class="side-foot">${icon('info', 16)}<span>Your files stay on this computer.</span></div>
    </aside>
    <main class="content" id="main">
      <div class="page-head"><h1 id="pageTitle"></h1><p id="pageDescription"></p></div>
      <section id="homeHero" class="home" aria-label="Get started">
        <div class="hero">
          <div class="hero-text">
            <span class="hero-kicker">${icon('sparkles', 14)}Free · Private · Works offline</span>
            <h1>Your documents,<br><em>all in one place.</em></h1>
            <p>Read, sign and annotate PDFs, write documents like in Word, and turn anything into a PDF. Your files never leave this computer.</p>
            <div class="hero-actions">
              <button class="btn primary big" data-home="new">${icon('filePlus', 18)}New document</button>
              <button class="btn ghost big" data-home="open">${icon('open', 18)}Open a file</button>
            </div>
          </div>
          <div class="hero-art" aria-hidden="true">
            <div class="hp p1"><i></i><i></i><i class="s"></i><i></i><i class="s"></i></div>
            <div class="hp p2"><b>PDF</b><i></i><i class="s"></i><i></i><i></i><i class="s"></i></div>
            <div class="hp p3"><i class="h"></i><i></i><i class="s"></i><i></i>
              <svg class="sig" viewBox="0 0 120 40"><path d="M4 30c10-18 18-24 22-14s-6 18 2 10 14-22 18-12-4 14 4 8 10-10 16-6 6 6 14 2 14-6 22-4" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>
            </div>
          </div>
        </div>
        <div id="homeContinue"></div>
        <div class="section-head"><div><h2>Start something new</h2><p>Pick a template, then just type.</p></div><a href="#" class="more" data-home="templates">More templates ${icon('arrow', 14)}</a></div>
        <div class="tgrid home-tpl" id="homeTemplates"></div>
        <div class="feats">
          <div class="feat">${icon('shield', 22)}<div><b>Private by design</b><small>Everything happens on your computer. No uploads, no tracking.</small></div></div>
          <div class="feat">${icon('edit', 22)}<div><b>Write like in Word</b><small>Headings, tables, pictures, headers and page numbers. Save as Word or PDF.</small></div></div>
          <div class="feat">${icon('signature', 22)}<div><b>Sign and annotate</b><small>Highlight, draw, add notes and your signature to any PDF.</small></div></div>
        </div>
      </section>
      <section id="toolsSection" aria-labelledby="toolsTitle">
        <div class="section-head"><div><h2 id="toolsTitle"></h2></div><a href="#" class="more" data-view="tools" id="allToolsLink">See all tools ${icon('arrow', 14)}</a></div>
        <div class="tools-grid" id="toolsGrid"></div>
      </section>
      <section id="docsSection" aria-labelledby="sectionTitle">
        <div class="section-head"><div><h2 id="sectionTitle"></h2><p id="sectionDescription"></p></div></div>
        <div class="dropzone" id="dropzone">${icon('cloudUpload', 32)}<div><b>Drop files here to add them</b>PDF, Word, Excel, PowerPoint, images and text</div><button class="btn" id="browseBtn">${icon('plus', 16)}Choose files</button></div>
        <div id="documentList"></div>
      </section>
    </main>
  </div>
  <div class="drop-veil"><div>${icon('cloudUpload', 48)}Drop to add to your library</div></div>
</div>`

setTheme(document.documentElement.dataset.theme || 'light')
$('#themeBtn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
// Sign-in is optional: nothing in the app needs an account.
$('#accountButton').onclick = e => {
  const user = window.authUser && window.authUser()
  if (user) {
    const r = e.currentTarget.getBoundingClientRect()
    return contextMenu(r.right - 200, r.bottom + 8, [
      ['Signed in as ' + user.email, 'user', () => {}],
      '-',
      ['Sign out', 'left', async () => {
        try { await window.signOut(); toast('Signed out') } catch (err) { toast('Could not sign out: ' + err.message, 'error') }
      }]
    ])
  }
  if (window.openAuthModal) window.openAuthModal()
  else toast('Sign-in is not available right now. Everything else works without an account.', 'info')
}

if (window.refreshAccountButton) window.refreshAccountButton()

const PAGES = {
  dashboard: ['Welcome back', 'Open, sign, organise and convert your documents.', 'Your files', 'Most recent first. Right-click a file for more options.'],
  tools: ['All tools', 'Merge, split, convert, compress, stamp and more.', '', ''],
  documents: ['Your files', 'Every document in your library.', 'All documents', ''],
  favorites: ['Starred', 'The documents you starred.', 'Starred documents', ''],
  recent: ['Recent', 'Documents you opened recently.', 'Recently opened', '']
}
let view = 'dashboard', query = ''

// ==========================================
// library
// ==========================================
const thumbCache = new Map()
let thumbQueue = Promise.resolve()
function loadThumb(d, el) {
  const k = d.id + ':' + d.size
  const set = src => { el.classList.add('has-img'); el.innerHTML = `<img src="${src}" alt="">` }
  if (thumbCache.has(k)) return set(thumbCache.get(k))
  thumbQueue = thumbQueue.then(async () => {
    if (!el.isConnected) return
    try {
      const pdf = await openPdf(d.file, false), p = await pdf.getPage(1)
      const c = await renderPage(pdf, 1, 96 / p.getViewport({ scale: 1 }).width)
      thumbCache.set(k, c.toDataURL('image/jpeg', .75)); pdf.destroy()
      if (el.isConnected) set(thumbCache.get(k))
    } catch { /* keep the type icon */ }
  })
}

async function refresh() {
  const docs = await db.all()
  if (view === 'dashboard') renderHome()
  $('#totalDocuments').textContent = docs.length
  $('#totalFavorites').textContent = docs.filter(d => d.isFavorite).length
  $('#totalRecent').textContent = docs.filter(d => d.lastOpened).length

  const recency = d => new Date(d.lastOpened || d.addedAt || 0)
  let list = docs
  if (view === 'dashboard') list = [...docs].sort((a, b) => recency(b) - recency(a))
  if (view === 'documents') list = [...docs].sort((a, b) => new Date(b.addedAt || 0) - new Date(a.addedAt || 0))
  if (view === 'favorites') list = docs.filter(d => d.isFavorite)
  if (view === 'recent') list = docs.filter(d => d.lastOpened).sort((a, b) => new Date(b.lastOpened) - new Date(a.lastOpened))
  list = list.filter(d => d.name.toLowerCase().includes(query))

  const box = $('#documentList'); box.innerHTML = ''
  if (!list.length) {
    const msg = query ? `No files match "${esc(query)}".` : view === 'favorites' ? 'Star a file to see it here.' : view === 'recent' ? 'Files you open will show up here.' : 'No files yet. Open or drop a file to get started.'
    return void (box.innerHTML = `<div class="empty">${icon(view === 'favorites' ? 'star' : 'files', 40)}<span>${msg}</span></div>`)
  }
  box.innerHTML = `<div class="list-head"><span></span><span>Name</span><span>Size</span><span class="col-date">${view === 'documents' ? 'Added' : 'Opened'}</span><span></span></div>`
  for (const d of list) {
    const c = d.category || cat(d.name), item = h('div', 'document-item')
    item.dataset.id = d.id; item.tabIndex = 0; item.setAttribute('aria-label', d.name)
    item.innerHTML = `<div class="thumb t-${c}">${icon(TYPE_ICON[c], 20)}</div>
      <div class="doc-name"><b title="${esc(d.name)}">${esc(d.name)}</b><small>${c}</small></div>
      <div class="doc-meta">${size(d.size)}</div>
      <div class="doc-meta doc-date">${when(view === 'documents' ? d.addedAt : d.lastOpened || d.addedAt)}</div>
      <div class="doc-actions">
        ${ib('star', d.isFavorite ? 'Remove from starred' : 'Add to starred', 'data-act="fav"', d.isFavorite ? 'starred' : '')}
        ${ib('open', 'Open', 'data-act="open"')}
        ${ext(d.name) === 'pdf' ? ib('layers', 'Organize pages', 'data-act="org"') : ''}
        ${ib('rename', 'Rename', 'data-act="rename"')}
        ${ib('trash', 'Delete', 'data-act="del"', 'danger')}
      </div>`
    box.append(item)
    if (c === 'PDF') loadThumb(d, item.querySelector('.thumb'))
  }
}

async function docAction(act, id) {
  const doc = await db.get(id)
  if (!doc) return
  if (act === 'fav') { doc.isFavorite = !doc.isFavorite; await db.put(doc) }
  if (act === 'del') {
    if (!(await confirmBox(`Delete "${doc.name}" from your library?`, 'Delete', true))) return
    await db.del(doc.id); toast('File deleted')
  }
  if (act === 'org') return openOrganizer(doc.name, doc.file)
  if (act === 'download') return download(doc.file, doc.name)
  if (act === 'rename') {
    const name = await ask('Rename document', doc.name)
    if (name) { doc.name = name; await db.put(doc); toast('Renamed') }
  }
  if (act === 'open') { doc.lastOpened = new Date().toISOString(); await db.put(doc); openViewer(doc.name, doc.file) }
  refresh()
}

const list = $('#documentList')
list.addEventListener('click', e => {
  const btn = e.target.closest('[data-act]'), item = e.target.closest('.document-item')
  if (btn && item) docAction(btn.dataset.act, Number(item.dataset.id))
})
list.addEventListener('dblclick', e => {
  const item = e.target.closest('.document-item')
  if (item && !e.target.closest('[data-act]')) docAction('open', Number(item.dataset.id))
})
list.addEventListener('keydown', e => {
  const item = e.target.closest('.document-item'); if (!item || e.target !== item) return
  if (e.key === 'Enter') docAction('open', Number(item.dataset.id))
  if (e.key === 'Delete') docAction('del', Number(item.dataset.id))
  if (e.key === 'ArrowDown') { e.preventDefault(); item.nextElementSibling?.focus() }
  if (e.key === 'ArrowUp') { e.preventDefault(); item.previousElementSibling?.classList.contains('document-item') && item.previousElementSibling.focus() }
})
list.addEventListener('contextmenu', async e => {
  const item = e.target.closest('.document-item'); if (!item) return
  e.preventDefault()
  const id = Number(item.dataset.id), d = await db.get(id); if (!d) return
  contextMenu(e.clientX, e.clientY, [
    ['Open', 'open', () => docAction('open', id)],
    ...(EDITABLE.includes(ext(d.name)) ? [[ext(d.name) === 'pdf' ? 'Edit as document' : 'Edit', 'edit', () => openDocEditor(d.name, d.file)]] : []),
    ...(ext(d.name) === 'pdf' ? [['Organize pages', 'layers', () => docAction('org', id)]] : []),
    [d.isFavorite ? 'Remove from starred' : 'Add to starred', 'star', () => docAction('fav', id)],
    ['Download', 'download', () => docAction('download', id)],
    ['Rename', 'rename', () => docAction('rename', id)],
    '-',
    ['Delete', 'trash', () => docAction('del', id), true]
  ])
})

async function importFiles(files) {
  if (!files.length) return
  let ok = 0, bad = 0
  for (const f of files) {
    if (!CATS[ext(f.name)]) { bad++; continue }
    try { await saveFile(f); ok++ } catch (e) {
      bad++; if (e?.name === 'QuotaExceededError' || /space/.test(e?.message)) toast(e.name === 'QuotaExceededError' ? 'Not enough disk space for ' + f.name : e.message, 'error')
    }
  }
  await refresh()
  if (ok) toast(ok === 1 ? `Added ${files.find(f => CATS[ext(f.name)]).name}` : `Added ${ok} files`)
  if (bad) toast(`${bad} file${bad > 1 ? 's' : ''} could not be added (unsupported type?)`, 'error')
}
const pickAny = async () => importFiles(await pickFiles(Object.keys(CATS).map(e => '.' + e).join(','), true))
$('#importBtn').onclick = pickAny
$('#newDocBtn').onclick = () => openDocEditor()
$('#newDocLink').onclick = e => { e.preventDefault(); openDocEditor() }
$('#browseBtn').onclick = pickAny
$('#searchInput').oninput = e => { query = e.target.value.toLowerCase().trim(); renderTools(); refresh() }

// drag & drop anywhere
let dragDepth = 0
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files')
addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragging') } })
addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging') } })
addEventListener('dragover', e => e.preventDefault())
addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging')
  if (e.target.closest?.('.pgrid, .editor')) return // page reordering in the organizer / pictures in the editor
  importFiles([...e.dataTransfer.files])
})

// ==========================================
// viewer: zoom/fit, search, thumbnails, outline, night mode, resume page,
// annotations (highlight, draw, box, text, signature, erase) + export
// ==========================================
const ANN_TOOLS = [['hand', 'hand', 'Scroll'], ['hl', 'highlight', 'Highlight'], ['ink', 'pencil', 'Draw'], ['rect', 'square', 'Box'], ['text', 'type', 'Add text'], ['sign', 'signature', 'Place signature'], ['erase', 'eraser', 'Erase'], ['edit', 'editText', 'Edit text']]
// Fonts for edited PDF text: the closest standard PDF font (h = sans, t = serif, c = mono)
const FAM = { h: 'Helvetica,Arial,sans-serif', t: '"Times New Roman",Times,serif', c: '"Courier New",Courier,monospace' }
const STDF = { h: ['Helvetica', 'HelveticaOblique', 'HelveticaBold', 'HelveticaBoldOblique'], t: ['TimesRoman', 'TimesRomanItalic', 'TimesRomanBold', 'TimesRomanBoldItalic'], c: ['Courier', 'CourierOblique', 'CourierBold', 'CourierBoldOblique'] }
const TCOL = { hl: '#ffe135', ink: '#e11d48', rect: '#e11d48', text: '#111111' }
let annSeq = 0

function toSvg(a) {
  const id = `data-id="${a.id}"`
  if (a.t === 'hl') return `<rect ${id} x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="${a.c}" fill-opacity=".4" style="mix-blend-mode:multiply"/>`
  if (a.t === 'rect') return `<rect ${id} x="${a.x}" y="${a.y}" width="${a.w}" height="${a.h}" fill="none" stroke="${a.c}" stroke-width="2"/>`
  if (a.t === 'ink') return `<polyline ${id} points="${a.pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${a.c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
  if (a.t === 'text') return `<text ${id} fill="${a.c}" font-size="${a.sz}" font-family="Helvetica,Arial,sans-serif">${a.s.split('\n').map((l, i) => `<tspan x="${a.x}" y="${a.y + a.sz * (1 + 1.2 * i)}">${esc(l)}</tspan>`).join('')}</text>`
  if (a.t === 'edit') return `<g ${id}><rect x="${a.bx}" y="${a.by}" width="${a.bw}" height="${a.bh}" fill="${a.bg}"/><text x="${a.x}" y="${a.y}" font-size="${a.sz}" fill="${a.c}" font-family='${FAM[a.f]}' font-weight="${a.b ? 700 : 400}" font-style="${a.i ? 'italic' : 'normal'}" style="white-space:pre">${esc(a.s)}</text></g>`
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
    const m = modal(`<h3>${icon('signature', 20)}Draw your signature</h3><div class="sub">It is saved on this computer for next time.</div>
      <canvas id="sc" width="480" height="160" style="border:1px dashed var(--line-2);border-radius:8px;width:100%;touch-action:none;background:#fff"></canvas>
      <div class="row"><button class="btn" id="sx">Clear</button><button class="btn" id="sn_">Cancel</button><button class="btn primary" id="so">Use signature</button></div>`, () => res(null))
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
      if (!inked) return toast('Draw your signature first.', 'info')
      const t = trimCanvas(c), s = { d: t.toDataURL('image/png'), r: t.height / t.width }
      localStorage.setItem('pdfstation.sig', JSON.stringify(s)); m.close(); res(s)
    }
  })
}

// burn annotations into the PDF (handles rotated pages)
async function annotatePdf(file, anns) {
  const d = await loadLib(file), font = await d.embedFont(StandardFonts.Helvetica), pages = d.getPages(), imgs = {}, fonts = {}
  const safe = (f, s) => [...s].map(ch => { try { f.encodeText(ch); return ch } catch { return '?' } }).join('')
  for (const a of anns) {
    if (a.t === 'edit') {
      const pg = pages[a.p - 1], [rx, ry, rw, rh] = a.ur
      pg.drawRectangle({ x: rx, y: ry, width: rw, height: rh, color: rgbOf(a.bg) })
      const fk = STDF[a.f][(a.b ? 2 : 0) + (a.i ? 1 : 0)]
      if (a.s.trim()) { const f = fonts[fk] = fonts[fk] || await d.embedFont(StandardFonts[fk]); pg.drawText(safe(f, a.s), { x: a.ux, y: a.uy, size: a.sz, font: f, color: rgbOf(a.c) }) }
      continue
    }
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

// ---------- ribbon (document view toolbar) ----------
const P = 'pdf-only'
const rb = (name, label, attrs = '', cls = '') => `<button class="rbtn ${cls}" ${attrs} aria-label="${esc(label)}">${icon(name, 22)}<span>${esc(label)}</span></button>`
const rt = (id, label) => { const t = tools.find(x => x.id === id); return rb(t.icon, label || t.name, `data-tool="${id}"`) }
const rsep = '<span class="rsep"></span>'
const SZ = `<label class="rbtn pdf-only" data-tip="Size of new text"><select class="vSz" aria-label="Text size">${[8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48].map(s => `<option${s === 14 ? ' selected' : ''}>${s}</option>`).join('')}</select><span>Text size</span></label>`
const annBtn = ([t, i, n], label = n) => rb(i, label, `data-t="${t}" aria-pressed="${t === 'hand'}"`, (t === 'hand' ? 'on ' : '') + P)
const RIBBON = [
  ['home', 'Home', '', () => [
    rb('edit', 'Edit', 'data-v="edit"', 'editable'), annBtn(ANN_TOOLS[0]), annBtn(ANN_TOOLS[7]), annBtn(ANN_TOOLS[1]), annBtn(ANN_TOOLS[4], 'Typewriter'), SZ, annBtn(ANN_TOOLS[5], 'Signature'), rsep,
    rb('zoomOut', 'Zoom out', 'data-v="out"', P), rb('zoomIn', 'Zoom in', 'data-v="in"', P), rb('fit', 'Fit width', 'data-v="fit"', P), rsep,
    rb('layers', 'Organize', 'data-v="pages"', P), rb('print', 'Print', 'data-v="print"', P), rb('search', 'Find', 'data-v="find"', P), rsep,
    rb('tools', 'All tools', 'data-v="tools"')]],
  ['forms', 'Forms', P, () => [
    `<button class="rbtn on" data-v="formtoggle" aria-pressed="true" data-tip="Show or hide the form fields">${icon('form', 22)}<span>Fill form</span></button>`,
    rb('up', 'Previous field', 'data-v="ffprev"'), rb('down', 'Next field', 'data-v="ffnext"'), rb('eraser', 'Clear form', 'data-v="ffclear"'), rsep,
    `<label class="rbtn" data-tip="Make the filled values permanent in the exported copy"><input type="checkbox" id="vFlat" checked><span>Flatten form</span></label>`, rsep,
    rb('download', 'Download filled', 'data-v="ffdl"'), rb('save', 'Save to library', 'data-v="ffsave"')]],
  ['annotate', 'Annotate', P, () => [
    ...ANN_TOOLS.map(a => annBtn(a)), rsep,
    SZ, `<label class="rbtn">${''}<input type="color" id="vC" value="#e11d48" aria-label="Annotation colour"><span>Colour</span></label>`,
    rb('undo', 'Undo', 'data-v="undo"'), rb('penTool', 'New signature', 'data-v="sigpad"')]],
  ['page', 'Page', P, () => [
    rb('layers', 'Organize pages', 'data-v="pages"'), rsep,
    rt('rotate', 'Rotate'), rt('extract', 'Extract'), rt('delete', 'Delete pages'), rt('reorder', 'Reorder'), rt('split', 'Split'), rt('merge', 'Combine'), rsep,
    rt('numbers', 'Page numbers')]],
  ['convert', 'Convert', '', () => [
    rt('topdf'), rb('edit', 'Edit as document', 'data-v="edit"', 'editable'), rt('pdf2word', 'To Word'), rt('pdf2text', 'To text'), rt('pdf2img', 'To images'), rsep, rt('compress', 'Compress')]],
  ['protect', 'Protect', '', () => [
    rt('watermark'), rt('metadata', 'Properties'), rb('download', 'Flatten & export', 'data-v="export"', P)]]
]
function ribbon() {
  let tab = localStorage.getItem('pdfstation.rtab') || 'home'
  // Forms is revealed only when the open PDF actually has form fields.
  if (tab === 'forms' || !RIBBON.some(r => r[0] === tab)) tab = 'home'
  return `<div class="ribbon">
    <div class="rtabs" role="tablist"><button class="rfile" data-v="file" aria-haspopup="dialog">File</button>${RIBBON.map(([id, label, cls]) => `<button role="tab" class="${cls} ${id === tab ? 'on' : ''}" data-rtab="${id}" aria-selected="${id === tab}"${id === 'forms' ? ' data-forms-tab hidden' : ''}>${label}</button>`).join('')}</div>
    ${RIBBON.map(([id, , cls, items]) => `<div class="rpanel" data-panel="${id}" ${cls ? 'data-pdfonly' : ''} role="toolbar" ${id === 'forms' || id !== tab ? 'hidden' : ''}${id === 'forms' ? ' data-forms-panel' : ''}>${items().join('')}</div>`).join('')}
  </div>`
}

async function openViewer(name, file, opts = {}) {
  const isPdf = ext(name) === 'pdf', key = 'pdfstation.pos.' + name + '.' + file.size
  const v = h('div', 'viewer')
  v.setAttribute('role', 'dialog'); v.setAttribute('aria-label', name)
  v.innerHTML = `
  <div class="vhead">
    ${ib('left', 'Back to Home (Esc)', 'data-v="close"')}
    <div class="brand"><img src="${LOGO}" alt=""></div>
    <span class="title" title="${esc(name)}">${esc(name)}</span>
    <button class="fbadge" id="vFormBadge" data-v="showforms" hidden></button>
    <div class="vsearch pdf-only" hidden>${icon('search', 15, 'lead')}<input id="vQ" type="search" placeholder="Find in document (Ctrl+F)" aria-label="Find in document"><span id="vHits"></span>${ib('up', 'Previous match', 'data-v="sp"')}${ib('down', 'Next match (Enter)', 'data-v="sn"')}</div>
    <span class="sep pdf-only" hidden></span>
    ${ib('download', 'Download original', 'data-v="save"')}
    <button class="btn pdf-only" data-v="export" data-tip="Download a copy with your annotations" hidden>${icon('download', 16)}<span class="lbl">Export annotated</span></button>
    <button class="btn primary pdf-only" data-v="savecopy" data-tip="Save an annotated copy to your library" hidden>${icon('save', 16)}<span class="lbl">Save copy</span></button>
  </div>
  ${ribbon()}
  <div class="vmain">
    <div class="vrail pdf-only" role="toolbar" aria-label="Side panels" aria-orientation="vertical" hidden>
      ${ib('panel', 'Page thumbnails', 'data-v="side"', 'on')}
      ${ib('bookmark', 'Bookmarks', 'data-v="bm"')}
    </div>
    <aside class="vside pdf-only" hidden>
      <div class="vtabs" role="tablist"><button class="on" data-v="tpages" role="tab">Pages</button><button data-v="toutline" role="tab">Bookmarks</button></div>
      <div id="vThumbs"></div><div id="vOutline" hidden></div>
    </aside>
    <div class="vbody" tabindex="-1"></div>
    <div class="vfloat pdf-only" role="toolbar" aria-label="Page navigation and zoom" hidden>
      ${ib('left', 'Previous page', 'data-v="prev"')}<input id="vPage" value="1" aria-label="Page number"><span id="vOf"></span>${ib('right', 'Next page', 'data-v="next"')}
      <span class="sep"></span>
      ${ib('zoomOut', 'Zoom out (Ctrl+-)', 'data-v="out"')}<span id="vZoom"></span>${ib('zoomIn', 'Zoom in (Ctrl++)', 'data-v="in"')}${ib('fit', 'Fit width', 'data-v="fit"')}
      <span class="sep"></span>
      ${ib('contrast', 'Night reading', 'data-v="dark"')}
    </div>
  </div>`
  document.body.append(v)
  // Edit: in Home for Word/text files, under Convert ("Edit as document") for PDFs
  v.querySelectorAll('.editable').forEach(b => { if (!EDITABLE.includes(ext(name)) || (isPdf ? !b.closest('[data-panel=convert]') : !b.closest('[data-panel=home]'))) b.remove() })
  const q = s => v.querySelector(s), body = q('.vbody')
  let convPdf = null // this file converted to PDF (non-PDF files), made on first use
  let pdf, zoom = 1.25, cur = 1, obs, tool = 'hand', color = '#e11d48', anns = [], hits = [], hi = -1, lastQ = '', sideInit = false
  const hasUnsaved = () => anns.length > 0; unsaved.add(hasUnsaved)
  const dims = [], texts = {}, tcs = {}
  let tsz = 14
  const drawing = t => t !== 'hand' && t !== 'edit'
  // fillable forms (AcroForm): scanned after the first page renders so opening stays fast
  const fieldsByPage = new Map(), formNames = new Set(), formDefaults = new Map(), formValues = new Map(), formViewports = new Map()
  let formMode = true, formDirty = false, formsFound = false, formsScanned = false, formScanPromise = null, formBusy = false
  const hasFormUnsaved = () => formDirty; unsaved.add(hasFormUnsaved)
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
        const c = await renderPage(pdf, Number(el.dataset.n), Math.min(zoom * (devicePixelRatio || 1), 4)).catch(() => { delete el.dataset.done })
        if (c) { c.className = 'pc'; el.prepend(c); if (tool === 'edit') textLayer(Number(el.dataset.n)) }
      }
    }), { root: body, rootMargin: '800px' })
    dims.forEach((d, i) => {
      const el = h('div', 'vpage', `<svg class="ann${drawing(tool) ? ' on' : ''}" viewBox="0 0 ${d.w} ${d.h}"></svg>`)
      el.dataset.n = i + 1; el.style.width = d.w * zoom + 'px'; el.style.height = d.h * zoom + 'px'
      body.append(el); obs.observe(el); paint(i + 1)
    })
    q('#vZoom').textContent = Math.round(zoom * 100) + '%'
    renderFormLayers()
  }
  const setZoom = z => { const r = body.scrollTop / (body.scrollHeight || 1); zoom = Math.min(4, Math.max(.4, z)); build(); body.scrollTop = r * body.scrollHeight }

  const markThumb = n => {
    q('#vThumbs .th.cur')?.classList.remove('cur')
    const t = q(`#vThumbs .th[data-n="${n}"]`); if (!t) return
    t.classList.add('cur')
    const box = q('#vThumbs'); if (t.offsetTop < box.scrollTop || t.offsetTop > box.scrollTop + box.clientHeight - 60) box.scrollTop = t.offsetTop - 40
  }
  let raf = 0
  body.onscroll = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(() => {
      const mid = body.scrollTop + body.clientHeight / 3; let n = 1
      for (const el of body.children) { if (el.offsetTop <= mid) n = Number(el.dataset.n); else break }
      if (n !== cur) markThumb(n)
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
        const c = await renderPage(pdf, n, 150 / dims[n - 1].w).catch(() => { delete el.dataset.done })
        if (c) el.prepend(c)
      }
    }), { root: box, rootMargin: '300px' })
    dims.forEach((d, i) => {
      const t = h('div', 'th', `<small>${i + 1}</small>`)
      t.dataset.n = i + 1; t.style.minHeight = d.h * 150 / d.w + 22 + 'px'; t.onclick = () => goto(i + 1)
      box.append(t); so.observe(t)
    })
    markThumb(cur)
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
    const o = q('#vOutline'); if (ol && ol.length) o.append(mk(ol)); else o.innerHTML = '<p class="muted-note">No bookmarks in this PDF.</p>'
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
    if (!hits.length) { hi = -1; paintAll(); label.textContent = text ? '0/0' : ''; return }
    hi = hi < 0 ? 0 : (hi + d + hits.length) % hits.length
    paintAll(); label.textContent = `${hi + 1}/${hits.length}`
    const t = hits[hi], el = pageEl(t.p); if (el) body.scrollTop = el.offsetTop + t.y * zoom - 120
  }

  // ----- fillable forms (AcroForm) -----
  const normOptions = options => (options || []).map(o => typeof o === 'string'
    ? { value: o, label: o }
    : { value: String(o.exportValue ?? o.displayValue ?? ''), label: String(o.displayValue ?? o.exportValue ?? '') })
    .filter(o => o.value !== '')

  function defaultFormValue(f, a) {
    const raw = a.fieldValue !== undefined && a.fieldValue !== null ? a.fieldValue : a.defaultFieldValue
    if (f.type === 'signature') return null
    if (f.type === 'checkbox') {
      // pdf.js reports a checked box as fieldValue === exportValue ("Off" when unchecked)
      if (a.exportValue !== undefined && a.exportValue !== null) return String(raw) === String(a.exportValue)
      const s = typeof raw === 'string' ? raw.toLowerCase() : raw
      return !(raw === undefined || raw === null || raw === false || raw === '' || s === 'off')
    }
    if (f.type === 'list') return Array.isArray(raw) ? raw.map(String) : (raw == null || raw === '' ? [] : [String(raw)])
    if (f.type === 'dropdown') return Array.isArray(raw) ? String(raw[0] ?? '') : raw == null ? '' : String(raw)
    return raw == null ? '' : String(raw)
  }

  function updateFormBadge() {
    const b = q('#vFormBadge'); if (!b) return
    const n = formNames.size
    b.textContent = `${n} field${n === 1 ? '' : 's'}`
    b.hidden = !n
  }

  function revealForms() {
    if (!formsFound) return
    const tab = v.querySelector('[data-forms-tab]')
    if (!tab) return
    tab.hidden = false
    updateFormBadge()
    if (!tab.dataset.revealed && opts.fill) {
      tab.dataset.revealed = '1'
      tab.click()
    }
  }

  function setFormMode(on) {
    formMode = !!on
    const b = v.querySelector('[data-v="formtoggle"]')
    if (b) { b.classList.toggle('on', formMode); b.setAttribute('aria-pressed', formMode) }
    renderFormLayers()
  }

  function syncField(name, except) {
    const val = formValues.get(name)
    v.querySelectorAll('.ff').forEach(w => {
      if (w.dataset.field !== name) return
      const el = w.querySelector('[data-ff]')
      if (!el || el === except) return
      if (el.type === 'checkbox') el.checked = !!val
      else if (el.type === 'radio') el.checked = String(val) === String(el.dataset.rv)
      else if (el.tagName === 'SELECT') {
        if (el.multiple) {
          const arr = Array.isArray(val) ? val.map(String) : (val == null || val === '' ? [] : [String(val)])
          ;[...el.options].forEach(o => o.selected = arr.includes(o.value))
        } else {
          const sv = val == null ? '' : String(val)
          if ([...el.options].some(o => o.value === sv)) el.value = sv
        }
      } else if (el.classList.contains('ffsig')) el._paintSig?.()
      else if (document.activeElement !== el) el.value = val == null ? '' : String(val)
    })
  }

  function makeFormField(f) {
    const wrap = h('div', 'ff' + (f.readOnly ? ' ro' : '') + (f.required ? ' req' : ''))
    wrap.style.left = f.xp + '%'; wrap.style.top = f.yp + '%'
    wrap.style.width = f.wp + '%'; wrap.style.height = f.hp + '%'
    wrap.dataset.field = f.name; wrap.dataset.type = f.type
    wrap.title = f.name + (f.required ? ' (required)' : '')
    const val = formValues.get(f.name)
    const pageH = dims[f.page - 1]?.h || 0
    wrap.style.fontSize = Math.max(9, Math.min(18, pageH * (f.hp / 100) * zoom * .55)) + 'px'

    // Tab jumps between fields instead of leaving the page; Esc leaves the field (not the viewer).
    const navKeys = e => {
      if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); focusField(e.shiftKey ? -1 : 1) }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.currentTarget.blur() }
    }

    if (f.type === 'text') {
      const el = f.multiline ? h('textarea') : h('input')
      if (!f.multiline) el.type = 'text'
      el.value = val == null ? '' : String(val)
      el.readOnly = f.readOnly
      if (f.maxLen > 0) el.maxLength = f.maxLen
      el.style.textAlign = ['left', 'center', 'right'][f.align] || 'left'
      el.dataset.ff = '1'; el.setAttribute('aria-label', f.name)
      el.oninput = () => { formValues.set(f.name, el.value); formDirty = true; syncField(f.name, el) }
      el.onkeydown = e => {
        navKeys(e)
        if (!e.defaultPrevented && e.key === 'Enter' && !f.multiline) { e.preventDefault(); focusField(1) }
      }
      wrap.append(el)
    } else if (f.type === 'checkbox') {
      wrap.classList.add('cbx')
      const el = h('input'); el.type = 'checkbox'; el.checked = !!val
      el.disabled = f.readOnly; el.dataset.ff = '1'; el.setAttribute('aria-label', f.name)
      el.onchange = () => { formValues.set(f.name, el.checked); formDirty = true; syncField(f.name, el) }
      el.onkeydown = navKeys
      wrap.append(el)
    } else if (f.type === 'radio') {
      wrap.classList.add('rdo')
      const el = h('input'); el.type = 'radio'; el.name = 'ffr-' + f.name
      el.checked = String(val) === String(f.radioValue)
      el.disabled = f.readOnly; el.dataset.ff = '1'; el.dataset.rv = f.radioValue
      el.setAttribute('aria-label', f.name + ': ' + f.radioValue)
      el.onchange = () => { formValues.set(f.name, f.radioValue); formDirty = true; syncField(f.name, el) }
      el.onkeydown = navKeys
      wrap.append(el)
    } else if (f.type === 'dropdown' || f.type === 'list') {
      const el = h('select')
      if (f.type === 'list') {
        el.multiple = !!f.multi
        el.size = Math.min(6, Math.max(2, f.options.length || 2))
      }
      f.options.forEach(o => { const opt = h('option'); opt.value = o.value; opt.textContent = o.label; el.append(opt) })
      if (f.type === 'list') {
        const arr = Array.isArray(val) ? val.map(String) : (val == null || val === '' ? [] : [String(val)])
        ;[...el.options].forEach(o => o.selected = arr.includes(o.value))
      } else {
        const sv = val == null ? '' : String(val)
        el.value = sv
        if (el.selectedIndex < 0 && sv) { const opt = h('option'); opt.value = sv; opt.textContent = sv; el.append(opt); el.value = sv }
      }
      el.disabled = f.readOnly; el.dataset.ff = '1'; el.setAttribute('aria-label', f.name)
      el.onchange = () => {
        const next = f.type === 'list' && el.multiple ? [...el.selectedOptions].map(o => o.value) : el.value
        formValues.set(f.name, next); formDirty = true; syncField(f.name, el)
      }
      el.onkeydown = navKeys
      wrap.append(el)
    } else if (f.type === 'signature') {
      wrap.classList.add('sig')
      const btn = h('button', 'ffsig'); btn.type = 'button'; btn.disabled = f.readOnly
      btn.dataset.ff = '1'; btn.onkeydown = navKeys
      const paint = () => {
        const sg = formValues.get(f.name)
        btn.innerHTML = sg?.d ? `<img src="${sg.d}" alt="Visual signature">` : esc(f.readOnly ? 'Signature' : 'Sign')
        btn.setAttribute('aria-label', (sg?.d ? 'Change' : 'Add') + ' visual signature for ' + f.name)
      }
      btn._paintSig = paint; paint()
      btn.onclick = async () => {
        const sg = await sigPad(); if (!sg) return
        formValues.set(f.name, sg); formDirty = true; syncField(f.name, btn)
      }
      wrap.append(btn)
    }
    return wrap
  }

  function renderFormLayer(n) {
    const page = pageEl(n); if (!page) return
    page.querySelector('.flayer')?.remove()
    if (!formMode) return
    const fields = fieldsByPage.get(n); if (!fields || !fields.length) return
    const layer = h('div', 'flayer')
    fields.forEach(f => layer.append(makeFormField(f)))
    page.append(layer)
  }
  function renderFormLayers() { dims.forEach((_, i) => renderFormLayer(i + 1)) }

  function focusField(dir = 1) {
    const els = [...v.querySelectorAll('.ff [data-ff]')].filter(el => !el.disabled)
    if (!els.length) return
    const i = els.indexOf(document.activeElement)
    const n = i < 0 ? (dir > 0 ? 0 : els.length - 1) : (i + dir + els.length) % els.length
    els[n].focus(); els[n].scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function clearForm() {
    if (!formNames.size) return
    formValues.clear()
    formDefaults.forEach((val, fieldName) => formValues.set(fieldName, Array.isArray(val) ? [...val] : val))
    formDirty = false
    renderFormLayers()
    toast('Form cleared', 'info')
  }

  async function scanForms() {
    for (let n = 1; n <= pdf.numPages; n++) {
      if (!v.isConnected) return formNames.size
      let page, anns = []
      try {
        page = await pdf.getPage(n)
        anns = await page.getAnnotations({ intent: 'display' })
      } catch (err) { console.warn('Could not read annotations on page', n, err); continue }
      const vp = page.getViewport({ scale: 1 }), list = []
      formViewports.set(n, vp)
      for (const a of anns) {
        if (a.subtype !== 'Widget' || !a.fieldName || a.pushButton) continue
        const flags = a.annotationFlags || 0
        if ((flags & 2) || (flags & 32)) continue // Hidden, NoView
        let type = a.fieldType === 'Tx' ? 'text'
          : a.fieldType === 'Btn' ? (a.radioButton ? 'radio' : a.checkBox ? 'checkbox' : null)
          : a.fieldType === 'Ch' ? (a.combo ? 'dropdown' : 'list')
          : a.fieldType === 'Sig' ? 'signature' : null
        if (!type && a.checkBox) type = 'checkbox'
        if (!type && a.radioButton) type = 'radio'
        if (!type) continue
        const rect = a.rect
        if (!rect || rect.length < 4) continue
        const [x1, y1] = vp.convertToViewportPoint(rect[0], rect[1])
        const [x2, y2] = vp.convertToViewportPoint(rect[2], rect[3])
        const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), h = Math.abs(y2 - y1)
        if (w < .5 || h < .5) continue
        const f = {
          name: a.fieldName, page: n, type,
          xp: x / vp.width * 100, yp: y / vp.height * 100, wp: w / vp.width * 100, hp: h / vp.height * 100,
          vx: x, vy: y, vw: w, vh: h,
          readOnly: !!a.readOnly, required: !!a.required,
          multiline: !!a.multiLine, maxLen: Number(a.maxLen) || 0, multi: !!a.multiSelect,
          align: Number(a.textAlignment) || 0,
          radioValue: a.buttonValue == null ? String(a.exportValue ?? '') : String(a.buttonValue),
          options: normOptions(a.options)
        }
        list.push(f); formNames.add(f.name)
        if (!formDefaults.has(f.name)) {
          const d = defaultFormValue(f, a)
          formDefaults.set(f.name, d)
          formValues.set(f.name, Array.isArray(d) ? [...d] : d)
        }
      }
      if (list.length) {
        fieldsByPage.set(n, list)
        if (!formsFound) { formsFound = true; revealForms() }
        updateFormBadge(); renderFormLayer(n)
      }
    }
    formsScanned = true
    if (!formsFound) {
      // No widgets: explain the most likely reasons instead of just showing an empty Forms tab.
      let xfa = false, locked = ''
      try {
        const d = await loadLib(curFile())
        const { PDFName } = await usePdfLib()
        const acro = d.catalog.AcroForm()
        xfa = !!(acro && acro.has(PDFName.of('XFA')))
      } catch (err) { if (/password-protected/i.test(err.message)) locked = err.message }
      if (opts.fill) toast(xfa
        ? 'This PDF has an XFA form. Folio can display it, but cannot fill XFA forms — ask the sender for a standard PDF form.'
        : locked || 'No fillable fields found. This PDF may be a scan — use Annotate instead.', 'info')
    }
    return formNames.size
  }

  async function drawFormSignatures(d) {
    const pages = d.getPages()
    for (const fs of fieldsByPage.values()) for (const f of fs) {
      if (f.type !== 'signature') continue
      const sig = formValues.get(f.name); if (!sig?.d) continue
      const pg = pages[f.page - 1], vp = formViewports.get(f.page); if (!pg || !vp) continue
      const rot = ((pg.getRotation().angle % 360) + 360) % 360
      const ratio = sig.r || 1 / 3
      let iw = f.vw, ih = iw * ratio
      if (ih > f.vh) { ih = f.vh; iw = ih / ratio }
      if (iw < .5 || ih < .5) continue
      // Convert the widget's on-screen bottom-left corner to PDF space, then pre-rotate the
      // image so it reads upright after the viewer applies the page's /Rotate.
      const ix = f.vx + (f.vw - iw) / 2, iy = f.vy + (f.vh - ih) / 2
      const [x, y] = vp.convertToPdfPoint(ix, iy + ih)
      try {
        const img = await d.embedPng(sig.d)
        pg.drawImage(img, { x, y, width: iw, height: ih, rotate: degrees(rot) })
      } catch (err) { console.warn('Could not draw a signature on page', f.page, err) }
    }
  }

  async function filledBlob() {
    const d = await loadLib(curFile())
    const { PDFName, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFSignature } = await usePdfLib()
    const acro = d.catalog.AcroForm()
    if (acro && acro.has(PDFName.of('XFA'))) throw new Error('This PDF uses an XFA form, which Folio cannot save. Ask the sender for a normal AcroForm or a flattened PDF.')
    const form = d.getForm()
    const flatEl = q('#vFlat')
    let flatten = !flatEl || flatEl.checked
    const sigFilled = [...fieldsByPage.values()].some(fs => fs.some(f => f.type === 'signature' && formValues.get(f.name)?.d))
    if (sigFilled && !flatten) {
      flatten = true
      toast('Signatures are flattened so they show in any PDF viewer.', 'info')
    }
    for (const [fieldName, value] of formValues) {
      const field = form.getFieldMaybe(fieldName); if (!field) continue
      try {
        if (field instanceof PDFTextField) field.setText(value == null ? '' : String(value))
        else if (field instanceof PDFCheckBox) value ? field.check() : field.uncheck()
        else if (field instanceof PDFRadioGroup) {
          if (value != null && value !== '') {
            const val = String(value), opts = field.getOptions()
            if (opts.includes(val)) field.select(val)
            else {
              // pdf.js reports a radio widget's on-state ("0", "1", ...) while pdf-lib's
              // select() wants the export option (/Opt) at the same position.
              const on = field.acroField.getOnValues?.().map(n => n.decodeText()) || []
              const i = on.indexOf(val)
              if (i >= 0 && opts[i] !== undefined) field.select(opts[i])
              else throw new Error(`Unknown radio option "${val}"`)
            }
          }
        }
        else if (field instanceof PDFDropdown) { if (value != null && value !== '') field.select(String(value)) }
        else if (field instanceof PDFOptionList) {
          const arr = Array.isArray(value) ? value.map(String).filter(Boolean) : (value == null || value === '' ? [] : [String(value)])
          if (arr.length) field.select(arr)
        }
      } catch (err) { console.warn('Could not fill form field', fieldName, err) }
    }
    // Make sure the typed values are visible even in viewers that ignore NeedAppearances.
    try { form.updateFieldAppearances() } catch (err) { console.warn('Could not update field appearances', err) }
    if (flatten) {
      // A visual signature is an image, not a digital signature: drop the field, flatten the
      // rest, then draw the saved signature image over the widget area.
      for (const field of form.getFields()) {
        if (field instanceof PDFSignature) {
          try { form.removeField(field) } catch (err) { console.warn('Could not remove signature field', err) }
        }
      }
      try { form.flatten() } catch (err) { console.warn('Could not flatten every form field', err) }
      await drawFormSignatures(d)
    }
    return asPdf(d)
  }

  async function exportForm(save) {
    if (formBusy) return
    formBusy = true
    try {
      if (formScanPromise) await formScanPromise
      if (!formNames.size) return toast('No fillable fields found in this PDF.', 'info')
      const blob = await filledBlob()
      const outName = name.replace(/\.pdf$/i, '') + '-filled.pdf'
      if (save) {
        await saveDoc(new File([blob], outName, { type: 'application/pdf' }))
        formDirty = false
        toast('Saved a filled copy to your library')
      } else {
        download(blob, outName)
        formDirty = false
        toast('Filled PDF downloaded')
      }
    } catch (err) {
      console.error(err)
      toast(err.message || 'Could not save the filled PDF.', 'error')
    } finally { formBusy = false }
  }

  // ----- annotation tools -----
  const setTool = t => {
    tool = t; if (TCOL[t]) { color = TCOL[t]; q('#vC').value = color }
    v.querySelectorAll('[data-t]').forEach(b => { b.classList.toggle('on', b.dataset.t === t); b.setAttribute('aria-pressed', b.dataset.t === t) })
    body.querySelectorAll('svg.ann').forEach(s => s.classList.toggle('on', drawing(t)))
    v.classList.toggle('editing', t === 'edit')
    if (t === 'edit') { body.querySelectorAll('.vpage').forEach(el => el.querySelector('canvas.pc') && textLayer(Number(el.dataset.n))); toast('Click any text on the page to change it. Press Enter when done.', 'info') }
    else body.querySelectorAll('.tlayer').forEach(l => l.remove())
  }
  v.querySelectorAll('.vSz').forEach(s => s.onchange = e => { tsz = Number(e.target.value); v.querySelectorAll('.vSz').forEach(o => o.value = tsz) })

  // ----- Edit text: the PDF's own text, line by line -----
  async function lines(n) {
    if (tcs[n]) return tcs[n]
    const p = await pdf.getPage(n), vp = p.getViewport({ scale: 1 }), out = []
    if (p.rotate % 360) return (tcs[n] = Object.assign(out, { rotated: true }))
    const tc = await p.getTextContent(), real = id => { try { return p.commonObjs.has(id) ? p.commonObjs.get(id) : null } catch { return null } }
    let L = null
    for (const it of tc.items) {
      if (!('str' in it)) continue
      const [a, b, c, dd, x, y] = it.transform, fh = Math.abs(dd) || it.height
      if (Math.abs(b) > .01 || Math.abs(c) > .01 || a <= 0 || !fh) { L = null; continue }
      if (!it.str) { if (it.hasEOL) L = null; continue }
      if (L && Math.abs(y - L.y) < fh * .3 && x >= L.x1 - fh * .5 && x - L.x1 < fh * 1.2) {
        if (x - L.x1 > fh * .15 && !/\s$/.test(L.s) && !/^\s/.test(it.str)) L.s += ' '
        L.s += it.str; L.x1 = Math.max(L.x1, x + it.width); L.fh = Math.max(L.fh, fh)
      } else {
        const st = tc.styles[it.fontName] || {}, fo = real(it.fontName) || {}, nm = (fo.name || '') + ' ' + (st.fontFamily || '')
        L = { s: it.str, x, y, x1: x + it.width, fh, asc: st.ascent > 0 ? st.ascent : .8, desc: st.descent < 0 ? st.descent : -.2,
          f: /mono|courier|consol/i.test(nm) ? 'c' : /times|serif|georgia|garamond|cambria|roman|minion/i.test(nm) && !/sans/i.test(nm) ? 't' : 'h',
          b: !!fo.bold || !!fo.black || /bold|black|heavy|semibold/i.test(fo.name || ''), i: !!fo.italic || /italic|oblique/i.test(fo.name || '') }
        out.push(L)
      }
      if (it.hasEOL) L = null
    }
    for (const l of out) {
      l.s = l.s.replace(/\s+$/, ''); l.orig = l.s
      const [vx, vy] = vp.convertToViewportPoint(l.x, l.y)
      Object.assign(l, { vx, vy, vt: vy - l.asc * l.fh, vw: l.x1 - l.x, vh: (l.asc - l.desc) * l.fh })
    }
    return (tcs[n] = out)
  }
  // background and text colour of a line, read from the rendered page
  function colours(n, L) {
    const cv = pageEl(n)?.querySelector('canvas.pc'), hex = p => '#' + p.map(x => x.toString(16).padStart(2, '0')).join('')
    if (!cv) return { bg: '#ffffff', c: '#000000' }
    const k = cv.width / dims[n - 1].w, x0 = Math.max(0, Math.floor(L.vx * k) - 3), y0 = Math.max(0, Math.floor(L.vt * k) - 3)
    const w = Math.max(1, Math.min(cv.width - x0, Math.ceil(L.vw * k) + 6)), hh = Math.max(1, Math.min(cv.height - y0, Math.ceil(L.vh * k) + 6))
    const px = cv.getContext('2d').getImageData(x0, y0, w, hh).data, at = (x, y) => { const i = (y * w + x) * 4; return [px[i], px[i + 1], px[i + 2]] }
    const cnt = new Map(), ring = []
    for (let x = 0; x < w; x++) ring.push(at(x, 0), at(x, hh - 1))
    for (let y = 0; y < hh; y++) ring.push(at(0, y), at(w - 1, y))
    for (const p of ring) { const key = p.map(v => v >> 4).join(); const e = cnt.get(key) || { n: 0, p }; e.n++; cnt.set(key, e) }
    const bg = [...cnt.values()].sort((a, b) => b.n - a.n)[0].p
    let far = 0, tc = [0, 0, 0]
    for (let y = 2; y < hh - 2; y++) for (let x = 2; x < w - 2; x++) { const p = at(x, y), dd = Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]); if (dd > far) { far = dd; tc = p } }
    return { bg: hex(bg), c: far > 60 ? hex(tc) : '#000000' }
  }
  async function textLayer(n) {
    const el = pageEl(n); if (!el || el.querySelector('.tlayer')) return
    const ls = await lines(n)
    if (tool !== 'edit' || !el.isConnected || el.querySelector('.tlayer')) return
    if (ls.rotated) return toast('Text on rotated pages cannot be edited yet.', 'info')
    const d = dims[n - 1], lay = h('div', 'tlayer')
    lay.style.cssText = `width:${d.w}px;height:${d.h}px;transform:scale(${zoom})`
    ls.forEach((L, k) => {
      const s = h('span', 'tl'), ed = anns.find(a => a.t === 'edit' && a.p === n && a.k === k)
      s.dataset.k = k; s.dataset.n = n; s.textContent = ed ? ed.s : L.s; s.spellcheck = false
      s.contentEditable = 'plaintext-only'; s.setAttribute('role', 'textbox'); s.setAttribute('aria-label', 'Edit text: ' + L.s)
      s.style.cssText = `left:${L.vx}px;top:${L.vt}px;min-width:${L.vw}px;height:${L.vh}px;line-height:${L.vh}px;font-size:${L.fh}px;font-family:${FAM[L.f]};font-weight:${L.b ? 700 : 400};font-style:${L.i ? 'italic' : 'normal'}`
      lay.append(s)
    })
    el.append(lay)
  }
  body.addEventListener('focusin', e => {
    const s = e.target.closest?.('.tl'); if (!s) return
    const n = Number(s.dataset.n), L = tcs[n][s.dataset.k]
    if (!L.bg) Object.assign(L, colours(n, L))
    s.classList.add('act'); s.style.background = L.bg; s.style.color = L.c
  })
  body.addEventListener('focusout', e => {
    const s = e.target.closest?.('.tl'); if (!s) return
    s.classList.remove('act'); s.style.background = s.style.color = ''
    const n = Number(s.dataset.n), k = Number(s.dataset.k), L = tcs[n][k], txt = s.textContent.replace(/\n/g, ' ')
    const old = anns.find(a => a.t === 'edit' && a.p === n && a.k === k)
    if (old) anns = anns.filter(a => a !== old)
    if (txt !== L.orig) anns.push({ id: old ? old.id : ++annSeq, t: 'edit', p: n, k, s: txt, f: L.f, b: L.b, i: L.i, sz: L.fh, bg: L.bg, c: L.c,
      x: L.vx, y: L.vy, bx: L.vx - 1, by: L.vt - 1, bw: L.vw + 2, bh: L.vh + 2, ux: L.x, uy: L.y, ur: [L.x - 1, L.y + L.desc * L.fh - 1, L.vw + 2, L.vh + 2] })
    paint(n)
  })
  body.addEventListener('keydown', e => {
    const s = e.target.closest?.('.tl'); if (!s) return
    e.stopPropagation()
    if (e.key === 'Enter') { e.preventDefault(); s.blur() }
    if (e.key === 'Escape') { e.preventDefault(); const n = Number(s.dataset.n), k = Number(s.dataset.k); s.textContent = anns.find(a => a.t === 'edit' && a.p === n && a.k === k)?.s ?? tcs[n][k].orig; s.blur() }
  })

  // ----- Typewriter: type straight on the page -----
  function typeAt(n, x, y, old) {
    const el = pageEl(n); if (!el) return
    const sz = old ? old.sz : tsz, col = old ? old.c : color
    const box = h('div', 'tbox'); box.contentEditable = 'plaintext-only'; box.setAttribute('role', 'textbox'); box.setAttribute('aria-label', 'Type text')
    box.style.cssText = `left:${x * zoom}px;top:${y * zoom}px;font-size:${sz * zoom}px;color:${col}`
    box.textContent = old ? old.s : ''
    if (old) { anns = anns.filter(a => a !== old); paint(n) }
    el.append(box)
    requestAnimationFrame(() => { box.focus(); const r = document.createRange(); r.selectNodeContents(box); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r) })
    const done = keep => {
      if (!box.isConnected) return
      const s = box.innerText.replace(/\n+$/, ''); box.remove()
      if (!keep) { if (old) anns.push(old) } else if (s.trim()) anns.push({ id: old ? old.id : ++annSeq, t: 'text', p: n, x, y, s, c: col, sz })
      paint(n)
    }
    box.addEventListener('blur', () => done(true))
    box.addEventListener('keydown', k => {
      k.stopPropagation()
      if (k.key === 'Escape') { k.preventDefault(); if (old) done(false); else box.blur() }
    })
  }
  // existing typed text: drag to move, click to change
  function grabText(e, svg, n, a, pt) {
    const [sx, sy] = pt(e), ox = a.x, oy = a.y; let moved = false
    svg.setPointerCapture(e.pointerId)
    const move = ev => { const [px, py] = pt(ev); if (Math.abs(px - sx) + Math.abs(py - sy) > 3) moved = true; if (moved) { a.x = ox + px - sx; a.y = oy + py - sy; paint(n) } }
    const up = () => { svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); if (!moved) typeAt(n, a.x, a.y, a) }
    svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up)
  }
  q('#vC').oninput = e => color = e.target.value
  const undo = () => {
    const a = anns.pop(); if (!a) return
    paint(a.p)
    if (a.t === 'edit') { const s = pageEl(a.p)?.querySelector(`.tl[data-k="${a.k}"]`); if (s) s.textContent = tcs[a.p][a.k].orig }
  }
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
    if (tool === 'text') {
      e.preventDefault() // keep the focus in the new text box
      const hit = e.target.closest('[data-id]'), old = hit && anns.find(a => String(a.id) === hit.dataset.id && a.t === 'text')
      return old ? grabText(e, svg, n, old, pt) : typeAt(n, x, y)
    }
    if (tool === 'sign') {
      const sg = getSig() || await sigPad(); if (!sg) return
      const w = 150, hgt = w * sg.r
      anns.push({ id: ++annSeq, t: 'sig', p: n, x: x - w / 2, y: y - hgt / 2, w, h: hgt, d: sg.d }); paint(n); return
    }
    const a = tool === 'ink' ? { id: ++annSeq, t: 'ink', p: n, pts: [[x, y]], c: color } : { id: ++annSeq, t: tool, p: n, x, y, w: 0, h: 0, c: color }
    anns.push(a); svg.setPointerCapture(e.pointerId)
    const move = ev => {
      if (ev.buttons === 0) return up() // button released somewhere we didn't see: stop growing
      const [px, py] = pt(ev)
      if (a.t === 'ink') a.pts.push([+px.toFixed(1), +py.toFixed(1)])
      else Object.assign(a, { x: Math.min(x, px), y: Math.min(y, py), w: Math.abs(px - x), h: Math.abs(py - y) })
      paint(n)
    }
    const up = () => {
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.removeEventListener(t, up)
      svg.removeEventListener('pointermove', move)
      if ((a.t !== 'ink' && (a.w < 3 || a.h < 3)) || (a.t === 'ink' && a.pts.length < 2)) { anns = anns.filter(z => z !== a); paint(n) }
    }
    svg.addEventListener('pointermove', move)
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) svg.addEventListener(t, up)
  })

  // ----- toolbar & keyboard -----
  const onKey = k => {
    if (!v.isConnected) return removeEventListener('keydown', onKey)
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) || document.activeElement.isContentEditable, mod = k.ctrlKey || k.metaKey
    if (document.activeElement.isContentEditable) return
    if (k.key === 'Escape' && !document.querySelector('.org,.overlay,.ctx,.bstage')) q('[data-v=close]').click()
    if (!isPdf) return
    if (mod && k.key === 'f') { k.preventDefault(); q('#vQ').focus(); q('#vQ').select() }
    if (mod && k.key === 'z' && !typing) undo()
    if (mod && (k.key === '=' || k.key === '+')) { k.preventDefault(); setZoom(zoom + .25) }
    if (mod && k.key === '-') { k.preventDefault(); setZoom(zoom - .25) }
    if (!typing && !mod && (k.key === 'PageDown' || k.key === 'ArrowRight')) { k.preventDefault(); goto(cur + 1) }
    if (!typing && !mod && (k.key === 'PageUp' || k.key === 'ArrowLeft')) { k.preventDefault(); goto(cur - 1) }
  }
  addEventListener('keydown', onKey)

  // ----- run a tool on this file (non-PDF files are converted once, first) -----
  const curFile = () => new File([file], name, { type: file.type })
  const asPdfFile = async () => {
    if (isPdf) return curFile()
    if (!convPdf) { toast('Converting to PDF…', 'info'); convPdf = await toPdf(curFile()) }
    return convPdf
  }
  const runTool = async id => {
    try {
      const t = tools.find(x => x.id === id)
      if (id === 'fill') return openFormPicker()
      if (id === 'topdf') {
        if (isPdf) return toast('This file is already a PDF.', 'info')
        const p = await asPdfFile(); await saveFile(p); refresh()
        toast(`Saved ${p.name} to your library`); return openViewer(p.name, p)
      }
      openTool(t, await asPdfFile())
    } catch (e) { console.error(e); toast(e.message, 'error') }
  }

  v.onclick = async ev => {
    const tab = ev.target.closest('[data-rtab]')
    if (tab) {
      v.querySelectorAll('[data-rtab]').forEach(b => { b.classList.toggle('on', b === tab); b.setAttribute('aria-selected', b === tab) })
      v.querySelectorAll('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== tab.dataset.rtab)
      try { localStorage.setItem('pdfstation.rtab', tab.dataset.rtab) } catch {}
      return
    }
    const tb = ev.target.closest('[data-tool]'); if (tb) return runTool(tb.dataset.tool)
    const t = ev.target.closest('[data-t]'); if (t) return setTool(t.dataset.t)
    const a = ev.target.closest('[data-v]')?.dataset.v; if (!a) return
    if (a === 'formtoggle') return setFormMode(!formMode)
    if (a === 'ffprev') return focusField(-1)
    if (a === 'ffnext') return focusField(1)
    if (a === 'ffclear') return clearForm()
    if (a === 'ffdl' || a === 'ffsave') return exportForm(a === 'ffsave')
    if (a === 'showforms') { setFormMode(true); v.querySelector('[data-forms-tab]')?.click(); return }
    if (a === 'close') {
      const what = anns.length && formDirty ? 'changes and form entries' : anns.length ? 'changes' : formDirty ? 'form entries' : ''
      if (what && !(await confirmBox(`Close and discard your ${what}?`, 'Discard', true))) return
      unsaved.delete(hasUnsaved); unsaved.delete(hasFormUnsaved); obs && obs.disconnect(); pdf && pdf.destroy(); v.remove(); hideTip(); refresh()
    }
    if (a === 'save') download(file, name)
    if (a === 'edit') openDocEditor(name, file)
    if (a === 'file') {
      const vAct = x => { const b = h('button'); b.dataset.v = x; b.hidden = true; v.append(b); b.click(); b.remove() }
      const conv = ['pdf2word', 'pdf2text', 'pdf2img', 'compress', 'watermark', 'numbers'].map(id => tools.find(t => t.id === id))
      openFileMenu({
        title: name, kind: isPdf ? 'PDF document' : (CATS[ext(name)] || 'File').toLowerCase().replace(/^./, c => c.toUpperCase()) + ' file', start: 'info',
        info: [['Type', CATS[ext(name)] || ext(name).toUpperCase()], ['Size', size(file.size)], ['Pages', isPdf && pdf ? pdf.numPages : null],
          ['Annotations', isPdf ? String(anns.length) : null], ['Location', 'Your Folio library']],
        save: isPdf ? { label: 'Save a copy', run: () => vAct('savecopy') } : null,
        saveAs: [
          ...(isPdf ? [{ label: 'Save annotated copy', desc: 'Your annotations become part of a new PDF in your library', icon: 'save', run: () => vAct('savecopy') },
            { label: 'Download annotated PDF', desc: 'Save it on this computer with the annotations', icon: 'fileOut', run: () => vAct('export') }]
            : [{ label: 'Convert to PDF', desc: 'Make a PDF of this file in your library', icon: 'filePlus', run: () => runTool('topdf') }]),
          { label: 'Download original', desc: 'Save the file as it is on this computer', icon: 'download', run: () => download(file, name) },
          ...(EDITABLE.includes(ext(name)) ? [{ label: 'Edit as document', desc: isPdf ? 'Make the text editable (layout is not kept)' : 'Open in the editor', icon: 'edit', run: () => openDocEditor(name, file) }] : [])],
        print: isPdf ? () => vAct('print') : null,
        exports: conv.map(t => ({ label: t.name, desc: t.desc, icon: t.icon, run: () => runTool(t.id) })),
        close: () => vAct('close')
      })
    }
    if (a === 'tools') {
      const r = ev.target.closest('[data-v]').getBoundingClientRect()
      const pdfTools = tools.filter(t => t.accept.split(',').includes('.pdf') && !t.form)
      contextMenu(r.left, r.bottom + 6, [
        ...(isPdf ? [] : [['Convert to PDF', 'filePlus', () => runTool('topdf')], '-']),
        ...pdfTools.map(t => [t.name, t.icon, () => runTool(t.id)])
      ])
    }
    if (a === 'find') { q('#vQ').focus(); q('#vQ').select() }
    if (a === 'bm') {
      const s = q('.vside'); s.hidden = false; q('[data-v=side]').classList.add('on'); initSide()
      q('[data-v=toutline]').click()
    }
    if (a === 'next') goto(cur + 1)
    if (a === 'prev') goto(cur - 1)
    if (a === 'in') setZoom(zoom + .25)
    if (a === 'out') setZoom(zoom - .25)
    if (a === 'fit') setZoom((body.clientWidth - 60) / dims[0].w)
    if (a === 'sp') step(-1, lastQ)
    if (a === 'sn') step(1, lastQ)
    if (a === 'dark') { v.classList.toggle('night'); q('[data-v=dark]').classList.toggle('on', v.classList.contains('night')) }
    if (a === 'print') window.print()
    if (a === 'pages') openOrganizer(name, file)
    if (a === 'undo') undo()
    if (a === 'sigpad') { if (await sigPad()) { setTool('sign'); toast('Signature saved. Click on a page to place it.', 'info') } }
    if (a === 'side') { const s = q('.vside'); s.hidden = !s.hidden; q('[data-v=side]').classList.toggle('on', !s.hidden); initSide() }
    if (a === 'tpages' || a === 'toutline') {
      q('#vThumbs').hidden = a !== 'tpages'; q('#vOutline').hidden = a !== 'toutline'
      v.querySelectorAll('.vtabs button').forEach(b => b.classList.toggle('on', b.dataset.v === a))
    }
    if (a === 'export' || a === 'savecopy') {
      if (!anns.length) return toast('Nothing to save yet. Edit some text, or add a highlight, drawing, text or signature first.', 'info')
      const sfx = anns.some(x => x.t === 'edit') ? '-edited' : '-annotated'
      try {
        const blob = await annotatePdf(file, anns)
        if (a === 'export') { download(blob, outName(sfx)); toast('PDF with your changes downloaded') }
        else { await saveDoc(new File([blob], outName(sfx), { type: 'application/pdf' })); toast(`Saved ${outName(sfx)} to your library`) }
      } catch (e) { console.error(e); toast('Could not export: ' + e.message, 'error') }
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
      v.querySelectorAll('.pdf-only').forEach(el => { if (!el.hasAttribute('data-forms-tab') && !el.hasAttribute('data-forms-panel')) el.hidden = false })
      q('#vOf').textContent = '/ ' + pdf.numPages
      build(); initSide()
      const saved = Number(localStorage.getItem(key)) || 1
      if (saved > 1) goto(saved)
      body.focus()
      // Scan after the first page is on screen: form controls appear as pages are read.
      formScanPromise = scanForms().catch(err => { console.warn('Form scan failed:', err); return 0 })
      return
    }
    v.querySelectorAll('.pdf-only, [data-pdfonly]').forEach(el => el.remove())
    if (!v.querySelector('.rpanel:not([hidden])')) v.querySelector('[data-rtab=home]').click()
    const doc = h('div', 'vdoc'); body.append(doc)
    const e = ext(name)
    if (['jpg', 'jpeg', 'png', 'webp'].includes(e)) { const i = h('img'); i.src = URL.createObjectURL(file); doc.append(i) }
    else if (e === 'txt' || e === 'csv') doc.append(Object.assign(h('pre'), { textContent: await file.text() }))
    else if (e === 'docx') doc.innerHTML = (await (await import('mammoth')).default.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value
    else if (e === 'xlsx' || e === 'xls') {
      const XLSX = await import('xlsx'), wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      wb.SheetNames.forEach(s => { doc.append(Object.assign(h('h3'), { textContent: s })); doc.append(h('div', '', XLSX.utils.sheet_to_html(wb.Sheets[s]))) })
    } else doc.textContent = 'Preview is not available for this file type yet.'
  } catch (err) {
    console.error(err)
    body.innerHTML = `<div class="empty">${icon('alert', 40)}<span>Unable to preview this document.</span><small>${esc(err.message || '')}</small></div>`
  }
}

// ==========================================
// page organizer: thumbnails, drag to reorder, rotate, duplicate, delete, insert PDF / blank
// ==========================================
async function openOrganizer(name, file) {
  const o = h('div', 'viewer org'); o.style.zIndex = 450
  o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Organize pages: ' + name)
  o.innerHTML = `<div class="vhead">
    ${ib('left', 'Back (Esc)', 'data-o="close"')}
    <div class="brand">${icon('layers', 20)}</div><span class="title">Organize pages · ${esc(name)}</span>
    <span style="flex:1"></span>
    <button class="btn" data-o="insert">${icon('filePlus', 16)}<span class="lbl">Insert PDF</span></button>
    <button class="btn" data-o="blank">${icon('plus', 16)}<span class="lbl">Blank page</span></button>
    ${ib('undo', 'Undo', 'data-o="undo"')}
    <span class="sep"></span>
    ${ib('download', 'Download', 'data-o="dl"')}
    <button class="btn primary" data-o="save">${icon('save', 16)}<span class="lbl">Save to library</span></button></div>
    <div class="vbody"><div class="pgrid"></div></div>`
  document.body.append(o)
  const grid = o.querySelector('.pgrid'), thumbs = {}, libs = []
  const srcs = [{ file, pdf: await openPdf(file) }]
  let items = Array.from({ length: srcs[0].pdf.numPages }, (_, i) => ({ s: 0, i, rot: 0 })), hist = [], drag = -1, busy = false, dirty = false
  const hasUnsaved = () => dirty; unsaved.add(hasUnsaved)
  const snap = () => { hist.push(items.map(x => ({ ...x }))); dirty = true }

  async function loadThumbs() {
    if (busy) return; busy = true
    for (;;) {
      const it = items.find(x => !x.blank && !thumbs[x.s + ':' + x.i]); if (!it) break
      const k = it.s + ':' + it.i, p = await srcs[it.s].pdf.getPage(it.i + 1)
      const c = await renderPage(srcs[it.s].pdf, it.i + 1, 180 / p.getViewport({ scale: 1 }).width)
      thumbs[k] = c.toDataURL('image/jpeg', .75)
      grid.querySelectorAll(`img[data-key="${k}"]`).forEach(im => im.src = thumbs[k])
    }
    busy = false
  }
  function draw() {
    grid.innerHTML = ''
    items.forEach((it, k) => {
      const c = h('div', 'pcard'), key = it.s + ':' + it.i; c.draggable = true; c.dataset.k = k
      c.innerHTML = `<div class="pimg">${it.blank ? '<div class="blank"></div>' : `<img data-key="${key}" alt="Page ${k + 1}" style="transform:rotate(${it.rot}deg)">`}</div>
        <div class="pnum">${k + 1}</div><div class="pact">
        <button data-a="rot" data-tip="Rotate" aria-label="Rotate page ${k + 1}">${icon('rotate', 15)}</button>
        <button data-a="dup" data-tip="Duplicate" aria-label="Duplicate page ${k + 1}">${icon('copy', 15)}</button>
        <button data-a="del" data-tip="Delete" aria-label="Delete page ${k + 1}">${icon('trash', 15)}</button></div>`
      grid.append(c); const im = c.querySelector('img'); if (im && thumbs[key]) im.src = thumbs[key]
    })
    loadThumbs()
  }
  grid.onclick = e => {
    const btn = e.target.closest('[data-a]'), c = e.target.closest('.pcard'); if (!btn || !c) return
    const a = btn.dataset.a, k = Number(c.dataset.k); snap()
    if (a === 'rot') items[k].rot = (items[k].rot + 90) % 360
    if (a === 'dup') items.splice(k + 1, 0, { ...items[k] })
    if (a === 'del') { if (items.length > 1) items.splice(k, 1); else { hist.pop(); toast('A PDF needs at least one page.', 'info') } }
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

  const onKey = k => {
    if (!o.isConnected) return removeEventListener('keydown', onKey)
    if (k.key === 'Escape' && !document.querySelector('.overlay,.ctx')) { k.stopImmediatePropagation(); o.querySelector('[data-o=close]').click() }
    if ((k.ctrlKey || k.metaKey) && k.key === 'z' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) o.querySelector('[data-o=undo]').click()
  }
  addEventListener('keydown', onKey, true)

  o.onclick = async e => {
    const a = e.target.closest('[data-o]')?.dataset.o; if (!a) return
    if (a === 'close') {
      if (dirty && !(await confirmBox('Close without saving your page changes?', 'Discard', true))) return
      unsaved.delete(hasUnsaved); o.remove(); hideTip()
    }
    if (a === 'undo') { if (hist.length) { items = hist.pop(); draw() } }
    if (a === 'blank') { snap(); items.push({ blank: true, s: 0, i: 0, rot: 0 }); draw() }
    if (a === 'insert') {
      const [f] = await pickFiles('.pdf', false); if (!f) return
      try {
        const pdf = await openPdf(f); srcs.push({ file: f, pdf }); snap()
        for (let i = 0; i < pdf.numPages; i++) items.push({ s: srcs.length - 1, i, rot: 0 })
        draw(); toast(`Inserted ${pdf.numPages} page${pdf.numPages > 1 ? 's' : ''}`)
      } catch (err) { toast('Could not read that PDF: ' + err.message, 'error') }
    }
    if (a === 'dl' || a === 'save') {
      try {
        const blob = await build()
        if (a === 'dl') download(blob, outName)
        else { await saveFile(new File([blob], outName, { type: 'application/pdf' })); refresh(); dirty = false; toast('Saved to your library') }
      } catch (err) { console.error(err); toast('Could not build the PDF: ' + err.message, 'error') }
    }
  }
  draw()
}

// ==========================================
// tools
// ==========================================
// Fill PDF form: pick a PDF from the library (like the other tools) or from the computer
async function openFormPicker() {
  const t = tools.find(x => x.id === 'fill'), lib = (await db.all()).filter(d => ext(d.name) === 'pdf')
  const m = modal(`<h3>${toolTile(t, 18)}${t.name}</h3><div class="sub">Open a PDF that has fields to fill in.</div>
    <button class="btn" id="fpUp">${icon('upload', 16)}Choose file from computer</button>
    ${lib.length ? `<label>Or pick from your library</label><div class="picklist">${lib.map(d => `<label><input type="radio" name="fp" value="${d.id}"> ${esc(d.name)}</label>`).join('')}</div>` : ''}
    <div class="error" id="fpErr" role="alert"></div>
    <div class="row"><button class="btn" id="fpNo">Close</button><button class="btn primary" id="fpOk">Open</button></div>`)
  const $ = s => m.box.querySelector(s)
  $('#fpNo').onclick = m.close
  $('#fpUp').onclick = async () => {
    const files = await pickFiles('.pdf', false)
    if (files.length) { m.close(); openViewer(files[0].name, files[0], { fill: true }) }
  }
  const open = async () => {
    const id = Number(m.box.querySelector('[name=fp]:checked')?.value)
    if (!id) return void ($('#fpErr').textContent = 'Pick a PDF first.')
    const d = await db.get(id); m.close()
    d.lastOpened = new Date().toISOString(); await db.put(d); refresh()
    openViewer(d.name, d.file, { fill: true })
  }
  $('#fpOk').onclick = open
  m.box.querySelectorAll('[name=fp]').forEach(i => i.ondblclick = open)
}

async function openTool(t, preset) {
  if (t.form) return openFormPicker()
  const lib = (await db.all()).filter(d => t.accept.split(',').includes('.' + ext(d.name)))
  let files = []
  const m = modal(`<h3>${toolTile(t, 18)}${t.name}</h3><div class="sub">${t.desc}</div>
    <button class="btn" id="tUpload">${icon('upload', 16)}Choose ${t.multiple ? 'files' : 'file'} from computer</button>
    ${lib.length ? `<label>Or pick from your library</label><div class="picklist">${lib.map(d => `<label><input type="${t.multiple ? 'checkbox' : 'radio'}" name="lib" value="${d.id}"> ${esc(d.name)}</label>`).join('')}</div>` : ''}
    <div class="chosen" id="tChosen">Nothing selected yet.</div>
    ${t.fields.map(f => `<label for="f_${f.id}">${f.label}</label>${f.type === 'select'
      ? `<select id="f_${f.id}" data-f="${f.id}">${f.options.map(o => `<option>${o}</option>`).join('')}</select>`
      : `<input id="f_${f.id}" type="${f.type}" step="any" data-f="${f.id}" value="${esc(f.def)}" placeholder="${esc(f.ph || '')}">`}`).join('')}
    <div class="error" id="tErr" role="alert"></div><div id="tOut"></div>
    <div class="row"><button class="btn" id="tClose">Close</button><button class="btn primary" id="tRun">Run</button></div>`)
  const $$ = s => m.box.querySelector(s), show = () => $$('#tChosen').textContent = files.length ? files.map(f => f.name).join(', ') : 'Nothing selected yet.'

  if (preset) { // opened from the viewer: use the open document, and tick it in the list
    files = [preset]; show()
    const i = lib.findIndex(d => d.name === preset.name)
    if (i >= 0) m.box.querySelectorAll('[name=lib]')[i].checked = true
  }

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
        const row = h('div', 'result', `<span>${icon('file', 16)}${esc(r.name)} · ${size(r.blob.size)}</span>
          <button class="btn" data-a="dl">${icon('download', 15)}Download</button><button class="btn" data-a="sv">${icon('save', 15)}Save to library</button>`)
        row.onclick = async ev => {
          const b = ev.target.closest('[data-a]'); if (!b) return
          if (b.dataset.a === 'dl') download(r.blob, r.name)
          if (b.dataset.a === 'sv') { await saveFile(new File([r.blob], r.name, { type: r.blob.type })); b.innerHTML = icon('check', 15) + 'Saved'; b.disabled = true; refresh() }
        }
        out.append(row)
      })
      if (results.length > 1) {
        const all = h('button', 'btn primary', icon('download', 15) + 'Download all'); all.style.marginTop = '12px'
        all.onclick = () => results.forEach(r => download(r.blob, r.name)); out.append(all)
      }
      toast(`${t.name}: done`)
    } catch (e) { console.error(e); err.textContent = e.message || 'Something went wrong.' }
    run.disabled = false; run.textContent = 'Run again'
  }
}

// Home page: templates and "continue where you left off" (tools are under Tools; they show here only when searching)
let homeTplReady = false
async function renderHome() {
  if (!homeTplReady) {
    homeTplReady = true
    try {
      const { templateCss, templateCards, TEMPLATES } = await import('./backstage.js')
      const st = h('style'); st.textContent = templateCss(); document.head.append(st)
      $('#homeTemplates').innerHTML = templateCards(TEMPLATES)
    } catch (e) { homeTplReady = false; console.error(e) }
  }
  const last = (await db.all()).filter(d => d.lastOpened).sort((a, b) => b.lastOpened.localeCompare(a.lastOpened))[0]
  const box = $('#homeContinue')
  if (!last) return void (box.innerHTML = '')
  box.innerHTML = `<div class="cont"><div class="thumb t-${esc(last.category)}">${icon('fileText', 26)}</div>
    <div class="cont-text"><small>Continue where you left off</small><b>${esc(last.name)}</b><span>Opened ${when(last.lastOpened)} · ${size(last.size)}</span></div>
    <button class="btn primary" data-home="continue" data-id="${last.id}">Continue ${icon('arrow', 16)}</button></div>`
  if (last.category === 'PDF') loadThumb(last, box.querySelector('.thumb'))
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-home], #homeTemplates [data-tpl]'); if (!b) return
  e.preventDefault()
  if (b.dataset.tpl) {
    const { TEMPLATES } = await import('./backstage.js'), [, name, html] = TEMPLATES[+b.dataset.tpl]
    return openDocEditor(name || undefined, null, typeof html === 'function' ? html() : '')
  }
  const a = b.dataset.home
  if (a === 'new') openDocEditor()
  if (a === 'open') pickAny()
  if (a === 'continue') docAction('open', Number(b.dataset.id))
  if (a === 'templates') openFileMenu({ title: 'Folio', minimal: true, start: 'new' })
})

function renderTools() {
  const grid = $('#toolsGrid'); grid.innerHTML = ''
  $('#toolsSection').hidden = !(view === 'tools' || (view === 'dashboard' && query))
  const match = t => !query || (t.name + ' ' + t.desc).toLowerCase().includes(query)
  const list = tools.filter(match)
  if (!list.length) grid.innerHTML = `<div class="empty">${icon('search', 32)}<span>No tools match "${esc(query)}".</span></div>`
  list.forEach(t => {
    const c = h('button', 'tool-card', `${toolTile(t)}<div><b>${t.name}</b><small>${t.desc}</small></div>`)
    c.onclick = () => t.form ? openFormPicker() : openTool(t); grid.append(c)
  })
}

// ==========================================
// navigation
// ==========================================
function go(name) {
  view = name
  const [t, d, s, sd] = PAGES[name]
  $('#pageTitle').textContent = t; $('#pageDescription').textContent = d
  $('#sectionTitle').textContent = s; $('#sectionDescription').textContent = sd
  $('#toolsTitle').textContent = name === 'tools' ? 'Every tool' : 'Tools'
  $('#allToolsLink').hidden = true
  $('#homeHero').hidden = name !== 'dashboard'
  document.querySelector('.page-head').hidden = name === 'dashboard'
  $('#docsSection').hidden = name === 'tools'
  $('#dropzone').hidden = !['dashboard', 'documents'].includes(name)
  document.querySelectorAll('.sidebar a[data-view]').forEach(a => { a.classList.toggle('active', a.dataset.view === name); a.toggleAttribute('aria-current', a.dataset.view === name) })
  document.querySelectorAll('.toptabs button').forEach(b => b.classList.toggle('active', b.dataset.view === (name === 'tools' ? 'tools' : 'dashboard')))
  renderTools(); refresh()
}
document.addEventListener('click', e => {
  const a = e.target.closest('[data-view]'); if (!a || a.closest('.viewer')) return
  e.preventDefault(); go(a.dataset.view)
})
go('dashboard')
// optional sign-in loads after the app is on screen
;(window.requestIdleCallback || setTimeout)(() => import('./auth.js').catch(err => console.warn('Sign-in unavailable:', err)))

// Files opened from Explorer (double-click / "Open with Folio"): keep them in the library and open the last one
window.pdfStation?.onOpenFiles?.(async files => {
  let last = null
  for (const { name, bytes } of files) {
    if (!CATS[ext(name)]) continue
    const file = new File([bytes], name, { type: name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : '' })
    try {
      let doc = (await db.all()).find(d => d.name === name && d.size === file.size)
      if (!doc) { await saveFile(file); doc = (await db.all()).filter(d => d.name === name && d.size === file.size).pop() }
      if (doc) last = doc
    } catch (e) { toast(e.message || 'Could not open ' + name, 'error') }
  }
  if (!last) return refresh()
  document.querySelectorAll('.viewer').forEach(v => v.querySelector('[data-v=close]')?.click())
  last.lastOpened = new Date().toISOString(); await db.put(last); refresh()
  if (!document.querySelector('.viewer')) openViewer(last.name, last.file)
  if (files.length > 1) toast(`Added ${files.length} files to your library`)
})
