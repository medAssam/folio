// Word-style document editor: create a document or edit a Word/text file,
// then save it as PDF or Word. Loaded on first use.
import { icon } from './icons.js'

const PAGES = { A4: [210, 297], Letter: [215.9, 279.4], Legal: [215.9, 355.6] } // mm
const MARGINS = { Narrow: 12.7, Normal: 25.4, Wide: 38.1 } // mm
const FONTS = ['Calibri', 'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New', 'Inter Variable']
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72]
const STYLES = [['p', 'Normal'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['blockquote', 'Quote']]
const DRAFT = 'pdfstation.draft'

// Same look on screen, in the PDF and (roughly) in Word
export const CONTENT_CSS = `
  body { font: 11pt/1.5 Calibri, Arial, sans-serif; color: #111 }
  p { margin: 0 0 8pt } h1 { font-size: 20pt; margin: 12pt 0 8pt; color: #1f2d3d } h2 { font-size: 16pt; margin: 10pt 0 6pt; color: #1f2d3d }
  h3 { font-size: 13pt; margin: 8pt 0 4pt; color: #1f2d3d } blockquote { margin: 8pt 0; padding: 4pt 12pt; border-left: 3pt solid #d32f2f; color: #444; font-style: italic }
  ul, ol { margin: 0 0 8pt; padding-left: 24pt } img { max-width: 100%; height: auto }
  table { border-collapse: collapse; width: 100%; margin: 6pt 0 } td, th { border: 1px solid #999; padding: 4pt 6pt; vertical-align: top; min-width: 20px }
  a { color: #1a5fb4 } hr { border: 0; border-top: 1px solid #999; margin: 10pt 0 }
  .pb { break-after: page; height: 0; margin: 0; border: 0 }
  .toc { margin: 0 0 14pt; padding: 8pt 0; border-top: 1px solid #ccc; border-bottom: 1px solid #ccc } .toc p { margin: 0 0 3pt }
  .toc .toc-title { font-size: 14pt; font-weight: bold; margin-bottom: 6pt } .toc .toc-l2 { padding-left: 16pt } .toc .toc-l3 { padding-left: 32pt }
  .toc a { color: inherit; text-decoration: none }`

const mm2px = mm => mm * 96 / 25.4
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
const ib = (name, label, attrs = '') => `<button class="ebtn" data-tip="${esc(label)}" aria-label="${esc(label)}" ${attrs}>${icon(name, 17)}</button>`
const rb = (name, label, attrs = '') => `<button class="rbtn" aria-label="${esc(label)}" ${attrs}>${icon(name, 22)}<span>${esc(label)}</span></button>`
const group = (label, rows) => `<div class="egroup"><div class="erows">${rows.map(r => `<div class="erow">${r}</div>`).join('')}</div><span class="glabel">${label}</span></div>`

/**
 * deps: { h, toast, modal, ask, confirmBox, contextMenu, saveDoc, unsaved, LOGO }
 * opts: { name, html }
 */
export function openEditor({ name = 'Untitled document', html = '' } = {}, deps) {
  const { h, toast, modal, ask, confirmBox, contextMenu, saveDoc, unsaved, LOGO } = deps
  let layout = { size: 'A4', orient: 'portrait', margin: 'Normal' }, hf = { header: '', footer: '', pageNum: false }, dirty = false, lastStats = {}, zoom = 1, saved = null, draftTimer

  // offer to restore a document that was not saved (app closed or crashed)
  let draft = null
  try { draft = JSON.parse(localStorage.getItem(DRAFT)) } catch {}

  const v = h('div', 'viewer editor')
  v.setAttribute('role', 'dialog'); v.setAttribute('aria-label', 'Document editor')
  v.innerHTML = `
  <div class="vhead">
    <button class="ibtn" data-e="close" data-tip="Close (Esc)" aria-label="Close">${icon('left')}</button>
    <div class="brand"><img src="${LOGO}" alt=""></div>
    <input class="dtitle" id="eName" value="${esc(name.replace(/\.(docx|txt|pdf)$/i, ''))}" aria-label="Document name" spellcheck="false">
    <span class="estate" id="eState"></span>
    <span style="flex:1"></span>
    <button class="btn" data-e="save">${icon('save', 16)}Save (Word)</button>
    <button class="btn primary" data-e="pdf">${icon('fileOut', 16)}Save as PDF</button>
  </div>
  <div class="ribbon">
    <div class="rtabs" role="tablist">
      <button class="rfile" data-e="file" aria-haspopup="dialog">File</button><button role="tab" class="on" data-etab="home">Home</button><button role="tab" data-etab="insert">Insert</button><button role="tab" data-etab="layout">Layout</button>
    </div>
    <div class="rpanel" data-epanel="home" role="toolbar">
      ${group('Edit', [ib('undo', 'Undo (Ctrl+Z)', 'data-c="undo"') + ib('redo', 'Redo (Ctrl+Y)', 'data-c="redo"'), ib('clearFmt', 'Clear formatting', 'data-c="removeFormat"')])}
      ${group('Font', [
        `<select id="eStyle" aria-label="Paragraph style">${STYLES.map(([t, l]) => `<option value="${t}">${l}</option>`).join('')}</select>
         <select id="eFont" aria-label="Font">${FONTS.map(f => `<option style="font-family:'${f}'">${f}</option>`).join('')}</select>
         <select id="eSize" aria-label="Font size">${SIZES.map(s => `<option ${s === 11 ? 'selected' : ''}>${s}</option>`).join('')}</select>`,
        ib('bold', 'Bold (Ctrl+B)', 'data-c="bold"') + ib('italic', 'Italic (Ctrl+I)', 'data-c="italic"') + ib('underline', 'Underline (Ctrl+U)', 'data-c="underline"') +
        ib('strike', 'Strikethrough', 'data-c="strikeThrough"') + ib('sub', 'Subscript', 'data-c="subscript"') + ib('sup', 'Superscript', 'data-c="superscript"') +
        `<label class="ebtn ecolor" data-tip="Text colour">${icon('textColor', 17)}<input type="color" id="eColor" value="#c0392b" aria-label="Text colour"><i id="eColorBar" style="background:#c0392b"></i></label>
         <label class="ebtn ecolor" data-tip="Highlight colour">${icon('highlight', 17)}<input type="color" id="eHilite" value="#fff176" aria-label="Highlight colour"><i id="eHiliteBar" style="background:#fff176"></i></label>`])}
      ${group('Paragraph', [
        ib('ul', 'Bullets', 'data-c="insertUnorderedList"') + ib('ol', 'Numbering', 'data-c="insertOrderedList"') + ib('outdent', 'Decrease indent', 'data-c="outdent"') + ib('indent', 'Increase indent', 'data-c="indent"'),
        ib('alignL', 'Align left', 'data-c="justifyLeft"') + ib('alignC', 'Center', 'data-c="justifyCenter"') + ib('alignR', 'Align right', 'data-c="justifyRight"') + ib('alignJ', 'Justify', 'data-c="justifyFull"')])}
      ${group('Editing', [ib('search', 'Find (Ctrl+F)', 'data-e="find"'), ib('replace', 'Replace (Ctrl+H)', 'data-e="replace"')])}
    </div>
    <div class="rpanel" data-epanel="insert" role="toolbar" hidden>
      ${rb('toc', 'Contents', 'data-e="toc"')}<span class="rsep"></span>
      ${rb('image', 'Picture', 'data-e="image"')}${rb('table', 'Table', 'data-e="table"')}${rb('link', 'Link', 'data-e="link"')}<span class="rsep"></span>
      ${rb('header', 'Header', 'data-e="header"')}${rb('footer', 'Footer', 'data-e="footer"')}${rb('hash', 'Page numbers', 'data-e="pnum"')}<span class="rsep"></span>
      ${rb('pageBreak', 'Page break', 'data-e="pb"')}${rb('hr', 'Line', 'data-e="hr"')}${rb('calendar', 'Date', 'data-e="date"')}
    </div>
    <div class="rpanel" data-epanel="layout" role="toolbar" hidden>
      ${group('Page size', [`<select id="eSizeP" aria-label="Page size">${Object.keys(PAGES).map(s => `<option>${s}</option>`).join('')}</select>`])}
      ${group('Margins', [`<select id="eMargin" aria-label="Margins">${Object.keys(MARGINS).map(s => `<option ${s === 'Normal' ? 'selected' : ''}>${s}</option>`).join('')}</select>`])}
      <span class="rsep"></span>
      ${rb('portrait', 'Portrait', 'data-e="portrait"')}${rb('landscape', 'Landscape', 'data-e="landscape"')}
    </div>
  </div>
  <div class="efind" hidden role="search">
    ${icon('search', 15)}<input id="fQ" type="search" placeholder="Find in document" aria-label="Find">
    <span id="fN" class="fn"></span>
    <button class="ebtn" data-f="prev" aria-label="Previous match" data-tip="Previous (Shift+Enter)">${icon('up', 16)}</button>
    <button class="ebtn" data-f="next" aria-label="Next match" data-tip="Next (Enter)">${icon('down', 16)}</button>
    <span class="fsep"></span>
    <input id="fR" type="text" placeholder="Replace with" aria-label="Replace with">
    <button class="btn" data-f="one">Replace</button><button class="btn" data-f="all">Replace all</button>
    <label class="fcase"><input type="checkbox" id="fCase"> Match case</label>
    <button class="ebtn" data-f="close" aria-label="Close find" data-tip="Close (Esc)">${icon('x', 16)}</button>
  </div>
  <div class="ebody"><div class="paper">
    <div class="hf hdr" contenteditable="plaintext-only" data-ph="Header: same on every page" aria-label="Header" hidden></div>
    <div class="sheet" contenteditable="true" spellcheck="true" aria-label="Document"></div>
    <div class="hf ftr" contenteditable="plaintext-only" data-ph="Footer: same on every page" aria-label="Footer" hidden></div>
    <span class="pnum" hidden>Page 1 of 1</span>
  </div></div>
  <div class="estatus"><span id="eWords"></span><span style="flex:1"></span>
    <button class="ebtn" data-e="zout" aria-label="Zoom out">${icon('zoomOut', 16)}</button>
    <input type="range" id="eZoom" min="50" max="200" step="10" value="100" aria-label="Zoom"><span id="eZoomL">100%</span>
    <button class="ebtn" data-e="zin" aria-label="Zoom in">${icon('zoomIn', 16)}</button></div>`
  document.body.append(v); document.body.classList.add('editing')
  const css = document.createElement('style') // the document's own styles, only inside the page
  css.textContent = CONTENT_CSS.replace(/(^|\})\s*([^{}]+)\{/g, (m, b, sel) => b + sel.split(',').map(x => x.trim() === 'body' ? '.sheet' : '.sheet ' + x.trim()).join(', ') + ' {')
  v.append(css)

  const q = s => v.querySelector(s), sheet = q('.sheet')
  document.execCommand('defaultParagraphSeparator', false, 'p')
  document.execCommand('styleWithCSS', false, true)
  sheet.innerHTML = html || '<p><br></p>'

  // ---------- selection: keep it while using the ribbon ----------
  let range = null
  const inSheet = n => n && sheet.contains(n.nodeType === 1 ? n : n.parentNode)
  document.addEventListener('selectionchange', onSel)
  function onSel() {
    const s = getSelection()
    if (s.rangeCount && inSheet(s.anchorNode)) { range = s.getRangeAt(0).cloneRange(); syncUi() }
  }
  const restore = () => {
    sheet.focus()
    if (range) { const s = getSelection(); s.removeAllRanges(); s.addRange(range) }
  }
  const exec = (cmd, val = null) => { restore(); document.execCommand(cmd, false, val); changed(); syncUi() }
  const insertHtml = html => exec('insertHTML', html)

  // ribbon buttons must not steal the focus from the document
  v.querySelector('.ribbon').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault() })

  function syncUi() {
    v.querySelectorAll('[data-c]').forEach(b => {
      let on = false; try { on = document.queryCommandState(b.dataset.c) } catch {}
      b.classList.toggle('on', on)
    })
    const n = range && (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement)
    if (!n || !sheet.contains(n)) return
    const block = n.closest('h1,h2,h3,blockquote,p,li,td')
    const tag = block?.tagName.toLowerCase()
    q('#eStyle').value = STYLES.some(s => s[0] === tag) ? tag : 'p'
    const cs = getComputedStyle(n)
    const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()
    if (FONTS.includes(fam)) q('#eFont').value = fam
    const pt = Math.round(parseFloat(cs.fontSize) * .75)
    if (SIZES.includes(pt)) q('#eSize').value = pt
  }

  // ---------- changes, autosave of a draft, word count ----------
  const isDirty = () => dirty
  unsaved.add(isDirty)
  function changed() {
    dirty = true; q('#eState').textContent = 'Unsaved changes'
    clearTimeout(draftTimer); draftTimer = setTimeout(() => {
      try { localStorage.setItem(DRAFT, JSON.stringify({ name: docName(), html: sheet.innerHTML, layout, hf, t: Date.now() })) } catch {}
      stats()
    }, 800)
  }
  function stats() {
    const words = (sheet.innerText.match(/\S+/g) || []).length
    const [, ph] = pageMm(), m = MARGINS[layout.margin]
    const last = sheet.lastElementChild, top = sheet.getBoundingClientRect().top
    const used = last ? (last.getBoundingClientRect().bottom - top) / zoom - mm2px(m) : 0
    const pages = Math.max(1, Math.ceil(used / mm2px(ph - 2 * m))) + sheet.querySelectorAll('.pb').length
    lastStats = { words, pages }
    q('.pnum').textContent = `Page 1 of ${pages}`
    q('#eWords').textContent = `${words} word${words === 1 ? '' : 's'} · about ${pages} page${pages === 1 ? '' : 's'}`
  }
  sheet.addEventListener('input', changed)
  const hdr = q('.hdr'), ftr = q('.ftr')
  const syncHf = () => {
    hf.header = hdr.textContent.replace(/\s+/g, ' ').trim(); hf.footer = ftr.textContent.replace(/\s+/g, ' ').trim()
    hdr.hidden = !hf.header && document.activeElement !== hdr && !hdr.dataset.open
    ftr.hidden = !hf.footer && document.activeElement !== ftr && !ftr.dataset.open
    q('.pnum').hidden = !hf.pageNum
    q('[data-e=pnum]').classList.toggle('on', hf.pageNum)
    q('[data-e=header]').classList.toggle('on', !hdr.hidden); q('[data-e=footer]').classList.toggle('on', !ftr.hidden)
  }
  for (const el of [hdr, ftr]) {
    el.addEventListener('input', () => { changed(); syncHf() })
    el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sheet.focus() } })
    el.addEventListener('blur', () => { delete el.dataset.open; syncHf() })
  }
  const openHf = el => { el.dataset.open = 1; el.hidden = false; el.focus(); syncHf() }
  const docName = () => (q('#eName').value.trim() || 'Untitled document').replace(/[\\/:*?"<>|]/g, '-')
  q('#eName').addEventListener('input', changed)

  // ---------- page layout ----------
  const pageMm = () => { const [w, hh] = PAGES[layout.size]; return layout.orient === 'landscape' ? [hh, w] : [w, hh] }
  function applyLayout() {
    const [w, hh] = pageMm(), m = MARGINS[layout.margin]
    Object.assign(sheet.style, { width: w + 'mm', minHeight: hh + 'mm', padding: m + 'mm' })
    for (const el of [hdr, ftr, q('.pnum')]) Object.assign(el.style, { left: m + 'mm', right: m + 'mm' })
    hdr.style.top = (m / 2) + 'mm'; ftr.style.bottom = q('.pnum').style.bottom = (m / 2) + 'mm'
    q('#eSizeP').value = layout.size; q('#eMargin').value = layout.margin
    q('[data-e=portrait]').classList.toggle('on', layout.orient === 'portrait')
    q('[data-e=landscape]').classList.toggle('on', layout.orient === 'landscape')
    stats()
  }
  q('#eSizeP').onchange = e => { layout.size = e.target.value; applyLayout(); changed() }
  q('#eMargin').onchange = e => { layout.margin = e.target.value; applyLayout(); changed() }
  const setZoom = z => { zoom = Math.min(2, Math.max(.5, z)); q('.paper').style.zoom = zoom; q('#eZoom').value = Math.round(zoom * 100); q('#eZoomL').textContent = Math.round(zoom * 100) + '%' }
  q('#eZoom').oninput = e => setZoom(e.target.value / 100)

  // ---------- font controls ----------
  q('#eStyle').onchange = e => exec('formatBlock', `<${e.target.value}>`)
  q('#eFont').onchange = e => exec('fontName', e.target.value)
  q('#eSize').onchange = e => {
    // execCommand only knows sizes 1-7: mark with 7, then turn the marks into real point sizes
    restore(); document.execCommand('styleWithCSS', false, false); document.execCommand('fontSize', false, '7')
    document.execCommand('styleWithCSS', false, true)
    sheet.querySelectorAll('font[size="7"]').forEach(f => {
      const s = document.createElement('span'); s.style.fontSize = e.target.value + 'pt'
      s.append(...f.childNodes); f.replaceWith(s)
      s.querySelectorAll('[style*="font-size"]').forEach(x => x.style.fontSize = '')
    })
    changed()
  }
  q('#eColor').oninput = e => { q('#eColorBar').style.background = e.target.value; exec('foreColor', e.target.value) }
  q('#eHilite').oninput = e => { q('#eHiliteBar').style.background = e.target.value; exec('hiliteColor', e.target.value) }

  // ---------- inserting things ----------
  const readImage = file => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file) })
  const insertImage = async file => {
    if (!file?.type.startsWith('image/')) return
    if (file.size > 15 * 1024 * 1024) return toast('That picture is too large (max 15 MB).', 'error')
    insertHtml(`<img src="${await readImage(file)}" style="width:50%" alt="">`)
  }
  function pickImage() {
    const i = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/bmp' })
    i.onchange = () => insertImage(i.files[0]); i.click()
  }
  function insertTable() {
    const m = modal(`<h3>Insert table</h3>
      <label for="tR">Rows</label><input id="tR" type="number" min="1" max="50" value="3">
      <label for="tC">Columns</label><input id="tC" type="number" min="1" max="12" value="3">
      <div class="row"><button class="btn" id="tNo">Cancel</button><button class="btn primary" id="tOk">Insert</button></div>`)
    m.box.querySelector('#tNo').onclick = m.close
    m.box.querySelector('#tOk').onclick = () => {
      const r = Math.min(50, Math.max(1, +m.box.querySelector('#tR').value || 1)), c = Math.min(12, Math.max(1, +m.box.querySelector('#tC').value || 1))
      m.close()
      insertHtml(`<table><tbody>${`<tr>${'<td><br></td>'.repeat(c)}</tr>`.repeat(r)}</tbody></table><p><br></p>`)
    }
  }
  // ---------- table of contents (rebuilt from the headings; refreshed before every save) ----------
  function tocHtml() {
    const hs = [...sheet.querySelectorAll('h1, h2, h3')].filter(h => !h.closest('.toc'))
    hs.forEach(h => { if (!h.id) h.id = 'h-' + Math.random().toString(36).slice(2, 9) })
    return `<p class="toc-title">Contents</p>${hs.length ? hs.map(h => `<p class="toc-l${h.tagName[1]}"><a href="#${h.id}">${esc(h.textContent.trim() || 'Untitled')}</a></p>`).join('')
      : '<p><i>Add headings (Home &gt; Heading 1, 2 or 3), then update the contents.</i></p>'}`
  }
  function refreshToc() { sheet.querySelectorAll('.toc').forEach(t => t.innerHTML = tocHtml()) }
  function insertToc() {
    const old = sheet.querySelector('.toc')
    if (old) { old.innerHTML = tocHtml(); changed(); return toast('Contents updated') }
    insertHtml(`<div class="toc" contenteditable="false">${tocHtml()}</div><p><br></p>`)
  }
  sheet.addEventListener('click', e => { // links in the contents jump to the heading
    const a = e.target.closest('.toc a'); if (!a) return
    e.preventDefault(); sheet.querySelector(a.getAttribute('href'))?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  })

  // ---------- find & replace (matches are shown with the CSS Highlight API, the text is not changed) ----------
  const fbar = q('.efind'), fQ = q('#fQ'), fR = q('#fR')
  let found = [], cur = -1, findTimer
  function search(keep = false) {
    const term = fQ.value, cs = q('#fCase').checked
    found = []
    if (term) {
      const t = cs ? term : term.toLowerCase()
      const walk = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT)
      for (let n; (n = walk.nextNode());) {
        if (n.parentElement.closest('.toc')) continue
        const text = cs ? n.data : n.data.toLowerCase()
        for (let i = text.indexOf(t); i >= 0; i = text.indexOf(t, i + t.length)) {
          const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + t.length); found.push(r)
        }
      }
    }
    if (!keep || cur >= found.length) cur = found.length ? 0 : -1
    paintFind()
  }
  function paintFind() {
    if (window.CSS?.highlights) {
      CSS.highlights.set('folio-find', new Highlight(...found))
      CSS.highlights.set('folio-cur', new Highlight(...(cur >= 0 ? [found[cur]] : [])))
    }
    q('#fN').textContent = fQ.value ? (found.length ? `${cur + 1} of ${found.length}` : 'No results') : ''
    if (cur >= 0) found[cur].startContainer.parentElement.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }
  const step = d => { if (!found.length) return; cur = (cur + d + found.length) % found.length; paintFind() }
  function openFind(replace) {
    fbar.hidden = false
    const sel = getSelection().toString()
    if (sel && !sel.includes('\n') && sel.length < 80) fQ.value = sel
    ;(replace && fQ.value ? fR : fQ).focus(); fQ.select?.()
    search()
  }
  function closeFind() {
    fbar.hidden = true; found = []; cur = -1
    CSS.highlights?.delete('folio-find'); CSS.highlights?.delete('folio-cur')
    sheet.focus()
  }
  function replaceAt(r, text) {
    const s = getSelection(); s.removeAllRanges(); s.addRange(r)
    document.execCommand('insertText', false, text) // keeps Undo working
  }
  function replaceOne() {
    if (cur < 0) return
    sheet.focus(); replaceAt(found[cur], fR.value); changed(); search(true); fR.focus()
  }
  function replaceAll() {
    if (!found.length) return
    const n = found.length
    sheet.focus()
    for (let i = found.length - 1; i >= 0; i--) replaceAt(found[i], fR.value) // last first: earlier positions stay valid
    changed(); search(); fR.focus()
    toast(`Replaced ${n} ${n === 1 ? 'match' : 'matches'}`)
  }
  fQ.addEventListener('input', () => search())
  q('#fCase').addEventListener('change', () => search())
  fbar.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault() })
  fbar.addEventListener('click', e => {
    const f = e.target.closest('[data-f]')?.dataset.f
    if (f === 'next') step(1); if (f === 'prev') step(-1)
    if (f === 'one') replaceOne(); if (f === 'all') replaceAll(); if (f === 'close') closeFind()
  })
  fQ.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) } })
  fR.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.ctrlKey ? replaceAll() : replaceOne() } })
  sheet.addEventListener('input', () => { if (!fbar.hidden) { clearTimeout(findTimer); findTimer = setTimeout(() => search(true), 300) } })

  async function insertLink() {
    const text = range && !range.collapsed ? range.toString() : ''
    let url = await ask('Link address', 'https://')
    if (!url || url === 'https://') return
    if (!/^(https?:|mailto:)/i.test(url)) url = 'https://' + url
    if (text) exec('createLink', url)
    else insertHtml(`<a href="${esc(url)}">${esc(url)}</a>&nbsp;`)
  }

  // pictures and files dropped or pasted into the document
  sheet.addEventListener('paste', e => {
    const img = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'))
    if (img) { e.preventDefault(); insertImage(img) }
  })
  sheet.addEventListener('drop', e => {
    const img = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'))
    if (!e.dataTransfer?.files.length) return
    e.preventDefault(); e.stopPropagation()
    const pos = document.caretRangeFromPoint?.(e.clientX, e.clientY)
    if (pos) range = pos
    if (img) insertImage(img); else toast('Only pictures can be dropped into a document.', 'error')
  })

  // ---------- right-click: tables and pictures ----------
  sheet.addEventListener('contextmenu', e => {
    const img = e.target.closest('img'), cell = e.target.closest('td,th')
    if (!img && !cell) return
    e.preventDefault()
    if (img) {
      const w = p => () => { img.style.width = p; changed() }
      const al = a => () => { img.style.display = 'block'; img.style.marginLeft = a === 'left' ? '0' : 'auto'; img.style.marginRight = a === 'right' ? '0' : 'auto'; changed() }
      return contextMenu(e.clientX, e.clientY, [
        ['Small (25%)', 'image', w('25%')], ['Medium (50%)', 'image', w('50%')], ['Large (75%)', 'image', w('75%')], ['Full width', 'image', w('100%')], '-',
        ['Align left', 'alignL', al('left')], ['Center', 'alignC', al('center')], ['Align right', 'alignR', al('right')], '-',
        ['Delete picture', 'trash', () => { img.remove(); changed() }, true]])
    }
    const row = cell.parentElement, table = cell.closest('table'), ci = cell.cellIndex
    const newRow = () => { const r = row.cloneNode(true); r.querySelectorAll('td,th').forEach(c => c.innerHTML = '<br>'); return r }
    const col = before => () => { table.querySelectorAll('tr').forEach(r => { const ref = r.cells[ci]; if (!ref) return; const c = document.createElement(ref.tagName); c.innerHTML = '<br>'; before ? ref.before(c) : ref.after(c) }); changed() }
    contextMenu(e.clientX, e.clientY, [
      ['Insert row above', 'up', () => { row.before(newRow()); changed() }], ['Insert row below', 'down', () => { row.after(newRow()); changed() }],
      ['Insert column left', 'left', col(true)], ['Insert column right', 'right', col(false)], '-',
      ['Delete row', 'trash', () => { table.rows.length > 1 ? row.remove() : table.remove(); changed() }],
      ['Delete column', 'trash', () => { if (row.cells.length > 1) table.querySelectorAll('tr').forEach(r => r.cells[ci]?.remove()); else table.remove(); changed() }],
      ['Delete table', 'trash', () => { table.remove(); changed() }, true]])
  })

  // ---------- saving ----------
  function fullHtml() {
    refreshToc()
    const [w, hh] = pageMm()
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(docName())}</title><style>
      @page { size: ${w}mm ${hh}mm; margin: ${MARGINS[layout.margin]}mm; ${marginBoxes()} } body { margin: 0 } ${CONTENT_CSS}</style></head>
      <body>${sheet.innerHTML}</body></html>`
  }
  function marginBoxes() {
    const str = t => '"' + t.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/</g, '\\3C ') + '"', box = 'font: 9pt Calibri, Arial, sans-serif; color: #555'
    return (hf.header ? `@top-left { content: ${str(hf.header)}; ${box} }` : '') +
      (hf.footer ? `@bottom-left { content: ${str(hf.footer)}; ${box} }` : '') +
      (hf.pageNum ? `@bottom-right { content: "Page " counter(page) " of " counter(pages); ${box} }` : '')
  }
  function printDoc() {
    const fr = Object.assign(document.createElement('iframe'), { srcdoc: fullHtml() }); fr.style.cssText = 'position:fixed;width:0;height:0;border:0'
    fr.onload = () => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 1000) }
    document.body.append(fr)
  }
  const cleanSaved = () => { dirty = false; q('#eState').textContent = 'Saved'; try { localStorage.removeItem(DRAFT) } catch {} }

  async function savePdf() {
    const btn = q('[data-e=pdf]'); btn.disabled = true
    try {
      if (window.pdfStation?.htmlToPdf) {
        const [w, hh] = pageMm() // already turned for landscape; sizes in inches
        const bytes = await window.pdfStation.htmlToPdf(fullHtml(), { width: w / 25.4, height: hh / 25.4, margin: MARGINS[layout.margin] / 25.4 })
        const f = new File([bytes], docName() + '.pdf', { type: 'application/pdf' })
        await saveDoc(f); cleanSaved(); toast(`Saved "${f.name}" to your library`)
      } else {
        // browser: the print window has "Save as PDF"
        const fr = Object.assign(document.createElement('iframe'), { srcdoc: fullHtml() }); fr.style.cssText = 'position:fixed;width:0;height:0;border:0'
        fr.onload = () => { fr.contentWindow.print(); setTimeout(() => fr.remove(), 1000) }
        document.body.append(fr); toast('Choose "Save as PDF" in the print window')
      }
    } catch (e) { console.error(e); toast('Could not create the PDF: ' + e.message, 'error') }
    btn.disabled = false
  }
  async function saveWord() {
    const btn = q('[data-e=save]'); btn.disabled = true
    try {
      refreshToc()
      const blob = await toDocx(sheet, layout, pageMm(), hf, zoom)
      const f = new File([blob], docName() + '.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
      await saveDoc(f); saved = f.name; cleanSaved(); toast(`Saved "${f.name}" to your library`)
    } catch (e) { console.error(e); toast('Could not save: ' + e.message, 'error') }
    btn.disabled = false
  }

  // ---------- ribbon, keys, closing ----------
  async function close() {
    if (dirty && !(await confirmBox('Close without saving your document?', 'Discard', true))) return
    if (!dirty) try { localStorage.removeItem(DRAFT) } catch {}
    unsaved.delete(isDirty); document.removeEventListener('selectionchange', onSel); removeEventListener('keydown', onKey)
    document.body.classList.remove('editing'); v.remove(); deps.onClose?.()
  }
  v.addEventListener('click', e => {
    const tab = e.target.closest('[data-etab]')
    if (tab) {
      v.querySelectorAll('[data-etab]').forEach(b => b.classList.toggle('on', b === tab))
      v.querySelectorAll('[data-epanel]').forEach(p => p.hidden = p.dataset.epanel !== tab.dataset.etab)
      return
    }
    const c = e.target.closest('[data-c]'); if (c) return exec(c.dataset.c)
    const a = e.target.closest('[data-e]')?.dataset.e
    if (!a) return
    if (a === 'close') close()
    if (a === 'file') deps.fileMenu?.({
      title: docName(), kind: 'Document', start: 'info',
      info: [['Words', lastStats.words], ['Pages (about)', lastStats.pages], ['Page size', `${layout.size}, ${layout.orient}`], ['Margins', layout.margin],
        ['Header', hf.header || 'None'], ['Footer', hf.footer || 'None'], ['Page numbers', hf.pageNum ? 'Yes' : 'No'], ['Status', dirty ? 'Unsaved changes' : 'Saved']],
      save: { label: 'Save', run: saveWord },
      saveAs: [
        { label: 'Word document (.docx)', desc: 'In your library; you can edit it again later', icon: 'fileType', run: saveWord },
        { label: 'PDF document (.pdf)', desc: 'In your library; ready to share or print', icon: 'fileText', run: savePdf },
        { label: 'Download as Word', desc: 'Save a .docx on this computer', icon: 'download', run: async () => { refreshToc(); deps.download(await toDocx(sheet, layout, pageMm(), hf, zoom), docName() + '.docx') } },
        { label: 'Plain text (.txt)', desc: 'Text only, no formatting', icon: 'fileText', run: () => deps.download(new Blob([sheet.innerText], { type: 'text/plain' }), docName() + '.txt') }],
      print: printDoc,
      exports: [],
      close
    })
    if (a === 'pdf') savePdf()
    if (a === 'save') saveWord()
    if (a === 'image') pickImage()
    if (a === 'table') insertTable()
    if (a === 'link') insertLink()
    if (a === 'header') openHf(hdr)
    if (a === 'footer') openHf(ftr)
    if (a === 'pnum') { hf.pageNum = !hf.pageNum; syncHf(); changed() }
    if (a === 'pb') insertHtml('<div class="pb" contenteditable="false"></div><p><br></p>')
    if (a === 'hr') exec('insertHorizontalRule')
    if (a === 'toc') insertToc()
    if (a === 'find') openFind(false)
    if (a === 'replace') openFind(true)
    if (a === 'date') exec('insertText', new Date().toLocaleDateString())
    if (a === 'portrait' || a === 'landscape') { layout.orient = a; applyLayout(); changed() }
    if (a === 'zin') setZoom(zoom + .1)
    if (a === 'zout') setZoom(zoom - .1)
  })
  function onKey(k) {
    if (!v.isConnected || document.querySelector('.overlay, .bstage')) return
    const mod = k.ctrlKey || k.metaKey
    if (mod && k.key.toLowerCase() === 's') { k.preventDefault(); k.shiftKey ? savePdf() : saveWord() }
    if (mod && k.key.toLowerCase() === 'p') { k.preventDefault(); savePdf() }
    if (mod && k.key.toLowerCase() === 'y') { k.preventDefault(); exec('redo') }
    if (mod && k.key.toLowerCase() === 'f') { k.preventDefault(); return openFind(false) }
    if (mod && k.key.toLowerCase() === 'h') { k.preventDefault(); return openFind(true) }
    if (k.key === 'Escape' && !fbar.hidden) { k.preventDefault(); return closeFind() }
    if (k.key === 'Escape' && !document.querySelector('.ctx')) close()
    if (k.key === 'Tab' && document.activeElement === sheet) {
      k.preventDefault()
      const li = range && (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement).closest('li')
      li ? exec(k.shiftKey ? 'outdent' : 'indent') : exec('insertText', ' ')
    }
  }
  addEventListener('keydown', onKey)

  applyLayout(); stats(); syncHf()
  if (!html && draft?.html && Date.now() - draft.t < 30 * 864e5) {
    const when = new Date(draft.t).toLocaleString()
    confirmBox(`Restore "${draft.name}", which was not saved (${when})?`, 'Restore').then(yes => {
      if (yes) { sheet.innerHTML = draft.html; q('#eName').value = draft.name; layout = { ...layout, ...draft.layout }; applyLayout(); if (draft.hf) { hf = draft.hf; hdr.textContent = hf.header; ftr.textContent = hf.footer; syncHf() } changed() }
      else try { localStorage.removeItem(DRAFT) } catch {}
    })
  }
  sheet.focus()
  const r = document.createRange(); r.selectNodeContents(sheet); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r)
  return v
}

// ---------- HTML → .docx (formatting read from the page as shown) ----------
async function toDocx(sheet, layout, [wMm, hMm], hf, zoom = 1) {
  const D = await import('docx')
  const tw = mm => Math.round(mm * 1440 / 25.4) // twips
  const contentPx = mm2px(wMm - 2 * MARGINS[layout.margin])
  const hex = c => { const m = c.match(/\d+(\.\d+)?/g); if (!m || (m[3] !== undefined && +m[3] === 0)) return null; return m.slice(0, 3).map(x => (+x).toString(16).padStart(2, '0')).join('') }
  const ALIGN = { center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, end: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED }
  let olInstance = 0

  async function imageRun(img) {
    const src = img.getAttribute('src') || ''
    let type = (src.match(/^data:image\/(png|jpe?g|gif|bmp)/) || [])[1]
    let data
    if (type) data = Uint8Array.from(atob(src.split(',')[1]), c => c.charCodeAt(0))
    else { // other formats (webp, linked images): redraw as PNG
      const c = document.createElement('canvas'); c.width = img.naturalWidth || 1; c.height = img.naturalHeight || 1
      try { c.getContext('2d').drawImage(img, 0, 0); data = new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/png'))).arrayBuffer()); type = 'png' } catch { return null }
    }
    const w = Math.min(img.getBoundingClientRect().width / zoom || img.naturalWidth, contentPx)
    const hgt = w * (img.naturalHeight || 1) / (img.naturalWidth || 1)
    return new D.ImageRun({ type: type === 'jpeg' ? 'jpg' : type, data, transformation: { width: Math.round(w), height: Math.round(hgt) } })
  }

  // inline content → runs
  async function runs(node, out = [], skipLists = true) {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) {
        if (!n.textContent) continue
        const el = n.parentElement, cs = getComputedStyle(el)
        let under = false, strike = false, bg = null, va = null
        for (let a = el; a && a !== sheet; a = a.parentElement) {
          const s = getComputedStyle(a)
          if (s.textDecorationLine.includes('underline')) under = true
          if (s.textDecorationLine.includes('line-through')) strike = true
          if (!bg && /^(SPAN|MARK|FONT|B|I|U|STRONG|EM|S|A|SUB|SUP)$/.test(a.tagName)) bg = hex(s.backgroundColor)
          if (!va && (s.verticalAlign === 'sub' || s.verticalAlign === 'super')) va = s.verticalAlign
          if (/^(P|H1|H2|H3|LI|TD|TH|BLOCKQUOTE|DIV)$/.test(a.tagName)) break
        }
        out.push(new D.TextRun({
          text: n.textContent.replace(/\s+/g, ' '), bold: +cs.fontWeight >= 600, italics: cs.fontStyle === 'italic',
          underline: under ? {} : undefined, strike, color: hex(cs.color) || undefined, size: Math.round(parseFloat(cs.fontSize) * .75 * 2),
          font: cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), shading: bg ? { fill: bg, type: D.ShadingType.CLEAR, color: 'auto' } : undefined,
          subScript: va === 'sub', superScript: va === 'super'
        }))
      } else if (n.nodeType === 1) {
        if (n.tagName === 'BR') out.push(new D.TextRun({ break: 1 }))
        else if (n.tagName === 'IMG') { const r = await imageRun(n); if (r) out.push(r) }
        else if (n.tagName === 'A' && (n.getAttribute('href') || '').startsWith('#')) await runs(n, out, skipLists)
        else if (n.tagName === 'A' && n.href) out.push(new D.ExternalHyperlink({ link: n.href, children: (await runs(n)).map(r => r) }))
        else if (skipLists && /^(UL|OL)$/.test(n.tagName)) continue
        else await runs(n, out, skipLists)
      }
    }
    return out
  }
  const para = async (el, extra = {}) => new D.Paragraph({ children: await runs(el), alignment: ALIGN[getComputedStyle(el).textAlign], ...extra })

  async function blocks(parent, out = []) {
    for (const n of parent.childNodes) {
      if (n.nodeType === 3) { if (n.textContent.trim()) out.push(new D.Paragraph({ children: [new D.TextRun(n.textContent)] })); continue }
      if (n.nodeType !== 1) continue
      const t = n.tagName
      if (n.classList.contains('pb')) out.push(new D.Paragraph({ children: [new D.PageBreak()] }))
      else if (t === 'H1' || t === 'H2' || t === 'H3') out.push(await para(n, { heading: D.HeadingLevel['HEADING_' + t[1]] }))
      else if (t === 'BLOCKQUOTE') out.push(await para(n, { indent: { left: 567 }, border: { left: { style: D.BorderStyle.SINGLE, size: 18, color: 'D32F2F', space: 8 } } }))
      else if (t === 'HR') out.push(new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: '999999', space: 1 } } }))
      else if (t === 'UL' || t === 'OL') await list(n, 0, out)
      else if (t === 'TABLE') {
        const rows = []
        for (const tr of n.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tr')) {
          const cells = []
          for (const td of tr.cells) { const kids = await blocks(td); cells.push(new D.TableCell({ children: kids.length ? kids : [new D.Paragraph('')] })) }
          rows.push(new D.TableRow({ children: cells }))
        }
        if (rows.length) out.push(new D.Table({ rows, width: { size: 100, type: D.WidthType.PERCENTAGE } }))
      }
      else if (t === 'DIV' && n.querySelector('p,h1,h2,h3,ul,ol,table,blockquote,div')) await blocks(n, out)
      else {
        out.push(await para(n))
        // lists the browser nested inside a paragraph
        for (const l of n.querySelectorAll('ul, ol')) if (!n.contains(l.parentElement.closest('ul, ol'))) await list(l, 0, out)
      }
    }
    return out
  }
  async function list(el, level, out) {
    const ordered = el.tagName === 'OL', inst = ++olInstance
    for (const li of el.children) {
      if (li.tagName !== 'LI') continue
      out.push(await para(li, ordered ? { numbering: { reference: 'num', level: Math.min(level, 8), instance: inst } } : { bullet: { level: Math.min(level, 8) } }))
      for (const sub of li.querySelectorAll(':scope > ul, :scope > ol')) await list(sub, level + 1, out)
    }
  }

  const children = await blocks(sheet)
  const small = { size: 18, color: '555555', font: 'Calibri' }
  const footerRuns = [...(hf.footer ? [new D.TextRun({ text: hf.footer, ...small })] : []),
    ...(hf.pageNum ? [new D.TextRun({ text: hf.footer ? '\t' : '', ...small }), new D.TextRun({ children: ['Page ', D.PageNumber.CURRENT, ' of ', D.PageNumber.TOTAL_PAGES], ...small })] : [])]
  const rightTab = { tabStops: [{ type: D.TabStopType.RIGHT, position: tw(wMm - 2 * MARGINS[layout.margin]) }] }
  const doc = new D.Document({
    numbering: { config: [{ reference: 'num', levels: Array.from({ length: 9 }, (_, l) => ({ level: l, format: D.LevelFormat.DECIMAL, text: `%${l + 1}.`, alignment: D.AlignmentType.START, style: { paragraph: { indent: { left: 720 * (l + 1), hanging: 360 } } } })) }] },
    sections: [{
      properties: { page: {
        size: { width: tw(Math.min(wMm, hMm)), height: tw(Math.max(wMm, hMm)), orientation: layout.orient === 'landscape' ? D.PageOrientation.LANDSCAPE : D.PageOrientation.PORTRAIT },
        margin: Object.fromEntries(['top', 'right', 'bottom', 'left'].map(k => [k, tw(MARGINS[layout.margin])])) } },
      headers: hf.header ? { default: new D.Header({ children: [new D.Paragraph({ children: [new D.TextRun({ text: hf.header, ...small })] })] }) } : undefined,
      footers: footerRuns.length ? { default: new D.Footer({ children: [new D.Paragraph({ children: footerRuns, ...rightTab, alignment: hf.footer ? undefined : D.AlignmentType.RIGHT })] }) } : undefined,
      children: children.length ? children : [new D.Paragraph('')]
    }]
  })
  return D.Packer.toBlob(doc)
}
