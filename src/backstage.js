// "File" page (like Word's backstage): Home, New, Open, Info, Save, Save as, Print, Export, Close.
// Shared by the document view and the editor; each passes its own actions.
import { icon } from './icons.js'
import { CONTENT_CSS } from './editor.js'

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const today = () => new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

export const TEMPLATES = [
  ['Blank document', '', ''],
  ['Letter', 'Letter', () => `<p>Your name<br>Street and number<br>Postcode, City</p><p><br></p><p>Recipient name<br>Company<br>Street and number<br>Postcode, City</p><p><br></p><p style="text-align:right">${today()}</p><p><b>Subject: </b>Write the subject here</p><p>Dear Sir or Madam,</p><p>Write your letter here.</p><p>Kind regards,</p><p><br></p><p>Your name</p>`],
  ['Report', 'Report', () => `<h1>Report title</h1><p><i>Prepared by Your name · ${today()}</i></p><h2>Summary</h2><p>Give the main points in two or three sentences.</p><h2>Background</h2><p>Explain the situation.</p><h2>Findings</h2><ul><li>First finding</li><li>Second finding</li></ul><h2>Next steps</h2><ol><li>First step</li><li>Second step</li></ol>`],
  ['Meeting notes', 'Meeting notes', () => `<h1>Meeting notes</h1><p><b>Date:</b> ${today()}<br><b>Attendees:</b> </p><h2>Agenda</h2><ol><li>Topic one</li><li>Topic two</li></ol><h2>Decisions</h2><ul><li> </li></ul><h2>Action items</h2><table><tbody><tr><td><b>Task</b></td><td><b>Owner</b></td><td><b>Due</b></td></tr><tr><td><br></td><td><br></td><td><br></td></tr><tr><td><br></td><td><br></td><td><br></td></tr></tbody></table>`],
  ['CV', 'CV', () => `<h1>Your Name</h1><p>Job title · email@example.com · +00 000 000 000 · City</p><hr><h2>Profile</h2><p>Two or three lines about you and what you are looking for.</p><h2>Experience</h2><h3>Job title, Company</h3><p><i>2023 – today</i></p><ul><li>What you did and achieved</li></ul><h2>Education</h2><h3>Degree, School</h3><p><i>2019 – 2023</i></p><h2>Skills</h2><ul><li>Skill one</li><li>Skill two</li></ul>`],
  ['Invoice', 'Invoice', () => `<h1>INVOICE</h1><p><b>Invoice no.:</b> 001<br><b>Date:</b> ${today()}</p><table><tbody><tr><td><b>From</b><br>Your company<br>Address</td><td><b>Bill to</b><br>Customer<br>Address</td></tr></tbody></table><p><br></p><table><tbody><tr><td><b>Description</b></td><td><b>Qty</b></td><td><b>Price</b></td><td><b>Total</b></td></tr><tr><td>Item</td><td>1</td><td>0.00</td><td>0.00</td></tr><tr><td><br></td><td><br></td><td><br></td><td><br></td></tr><tr><td colspan="3" style="text-align:right"><b>Total</b></td><td><b>0.00</b></td></tr></tbody></table><p><br></p><p>Thank you for your business.</p>`]
]

// template previews use the document's own styles, scoped to .tpage
export const templateCss = () => CONTENT_CSS.replace(/(^|\})\s*([^{}]+)\{/g, (m, x, sel) => x + sel.split(',').map(s => s.trim() === 'body' ? '.tpage' : '.tpage ' + s.trim()).join(', ') + ' {')
export const templateCards = (list = TEMPLATES) => list.map(([n, , html], i) => `<button class="tcard" data-tpl="${i}"><div class="tthumb"><div class="tpage">${typeof html === 'function' ? html() : ''}</div></div><span>${n}</span></button>`).join('')

/**
 * ctx: { title, kind ('PDF', 'Document'…), info: [[label, value]], start,
 *        save?: { label, desc, run }, saveAs: [{ label, desc, icon, run }], print?, exports: [{ label, desc, icon, run }], close }
 * deps: { h, db, when, size, openDoc(id), newDoc(name, html), browse() }
 */
export function openBackstage(ctx, deps) {
  const { h, db, when } = deps
  const b = h('div', 'bstage')
  b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'File')
  const items = ctx.minimal ? [['home', 'Home', 'home'], ['new', 'New', 'filePlus'], ['open', 'Open', 'open']] : [
    ['home', 'Home', 'home'], ['new', 'New', 'filePlus'], ['open', 'Open', 'open'], '-',
    ['info', 'Info', 'info'],
    ...(ctx.save ? [['save', ctx.save.label || 'Save', 'save']] : []),
    ['saveas', 'Save as', 'download'],
    ...(ctx.print ? [['print', 'Print', 'print']] : []),
    ...(ctx.exports?.length ? [['export', 'Export', 'fileOut']] : []), '-',
    ['close', 'Close', 'x']
  ]
  if (ctx.minimal) ctx = { saveAs: [], exports: [], close() {}, ...ctx }
  b.innerHTML = `<nav class="brail" aria-label="File menu">
      <button class="bback" data-b="back" aria-label="Back to the document" data-tip="Back (Esc)">${icon('left', 22)}</button>
      ${items.map(i => i === '-' ? '<hr>' : `<button data-b="${i[0]}">${icon(i[2], 18)}<span>${i[1]}</span></button>`).join('')}
    </nav><main class="bmain" tabindex="-1"></main>`
  document.body.append(b)
  const main = b.querySelector('.bmain')
  // template previews use the document's own styles
  const css = h('style'); css.textContent = templateCss(); b.append(css)

  const close = () => { b.remove(); document.removeEventListener('keydown', onKey, true) }
  const onKey = e => {
    if (e.key !== 'Escape' || document.querySelector('.overlay, .ctx')) return
    e.stopImmediatePropagation(); e.preventDefault(); close()
  }
  document.addEventListener('keydown', onKey, true)

  const card = (it, i, attr) => `<button class="bcard" ${attr}="${i}">${icon(it.icon || 'file', 26)}<span><b>${esc(it.label)}</b><small>${esc(it.desc || '')}</small></span></button>`
  const templates = list => `<div class="tgrid">${templateCards(list)}</div>`
  async function recent(limit = 8) {
    const docs = (await db.all()).sort((a, c) => (c.lastOpened || c.addedAt).localeCompare(a.lastOpened || a.addedAt)).slice(0, limit)
    if (!docs.length) return '<p class="bempty">No files yet. Open one to see it here.</p>'
    return `<div class="brecent"><div class="brow bhead"><span></span><span>Name</span><span>Opened</span></div>${docs.map(d =>
      `<button class="brow" data-doc="${d.id}"><span class="thumb t-${esc(d.category)}">${icon(d.category === 'PDF' ? 'fileText' : d.category === 'IMAGE' ? 'fileImage' : d.category === 'EXCEL' || d.category === 'CSV' ? 'fileSheet' : 'file', 16)}</span>
        <span><b>${esc(d.name)}</b><small>${esc(d.category)} · ${deps.size(d.size)}</small></span><span>${when(d.lastOpened || d.addedAt)}</span></button>`).join('')}</div>`
  }
  const hour = new Date().getHours()
  const hello = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening'

  async function show(id) {
    b.querySelectorAll('.brail [data-b]').forEach(x => x.classList.toggle('on', x.dataset.b === id))
    if (id === 'home') main.innerHTML = `<h1>${hello}</h1><h2>New</h2>${templates(TEMPLATES.slice(0, 5))}
      <button class="blink" data-b="new">More templates ${icon('arrow', 15)}</button><h2>Recent</h2>${await recent()}`
    if (id === 'new') main.innerHTML = `<h1>New</h1>${templates(TEMPLATES)}`
    if (id === 'open') main.innerHTML = `<h1>Open</h1><div class="bcards">${card({ label: 'Browse this PC', desc: 'PDF, Word, Excel, PowerPoint, images or text', icon: 'open' }, 0, 'data-browse')}</div><h2>Recent</h2>${await recent(20)}`
    if (id === 'info') main.innerHTML = `<h1>Info</h1><div class="binfo"><div class="bdoc">${icon('fileText', 40)}<b>${esc(ctx.title)}</b><small>${esc(ctx.kind || '')}</small></div>
      <dl>${(ctx.info || []).filter(r => r[1] != null && r[1] !== '').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`
    if (id === 'saveas') main.innerHTML = `<h1>Save as</h1><div class="bcards">${ctx.saveAs.map((it, i) => card(it, i, 'data-sa')).join('')}</div>`
    if (id === 'export') main.innerHTML = `<h1>Export</h1><div class="bcards">${ctx.exports.map((it, i) => card(it, i, 'data-ex')).join('')}</div>`
    if (id === 'print') main.innerHTML = `<h1>Print</h1><div class="bcards">${card({ label: 'Print', desc: 'Choose a printer, or "Save as PDF"', icon: 'print' }, 0, 'data-print')}</div>`
    main.focus()
  }

  b.addEventListener('click', async e => {
    const t = e.target.closest('[data-b], [data-tpl], [data-doc], [data-browse], [data-sa], [data-ex], [data-print]'); if (!t) return
    const go = t.dataset.b
    if (go === 'back') return close()
    if (go === 'close') { close(); return ctx.close() }
    if (go === 'save') { close(); return ctx.save.run() }
    if (go) return show(go)
    if (t.dataset.tpl) { const [, name, html] = TEMPLATES[+t.dataset.tpl]; close(); return deps.newDoc(name || undefined, typeof html === 'function' ? html() : '') }
    if (t.dataset.doc) { close(); return deps.openDoc(+t.dataset.doc) }
    if (t.hasAttribute('data-browse')) { close(); return deps.browse() }
    if (t.dataset.sa) { close(); return ctx.saveAs[+t.dataset.sa].run() }
    if (t.dataset.ex) { close(); return ctx.exports[+t.dataset.ex].run() }
    if (t.hasAttribute('data-print')) { close(); return ctx.print() }
  })
  show(ctx.start || 'home')
  return { close }
}
