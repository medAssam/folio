// Builds test-files/fillable-form.pdf: the form used to check Fill & Sign by hand.
// Run once with: node scripts/make-form-fixture.cjs
const fs = require('fs')
const path = require('path')
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib')

async function main() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const ink = rgb(.1, .1, .12), muted = rgb(.42, .42, .46), accent = rgb(.83, .18, .18)

  const label = (page, text, x, y) => page.drawText(text, { x, y, size: 9, font, color: muted })
  const heading = (page, text, y) => page.drawText(text, { x: 54, y, size: 18, font: bold, color: ink })
  const rule = (page, y) => page.drawLine({ start: { x: 54, y }, end: { x: 558, y }, thickness: .8, color: rgb(.85, .85, .87) })

  // ---- page 1: every common control ----
  const p1 = pdf.addPage([612, 792])
  heading(p1, 'Folio test form', 736)
  p1.drawText('Fill this form to check text, multiline, checkbox, radio, dropdown, list and export.', { x: 54, y: 714, size: 10, font, color: muted })
  p1.drawRectangle({ x: 54, y: 680, width: 504, height: 2, color: accent })

  const form = pdf.getForm()

  label(p1, 'Full name (required, max 40)', 54, 650)
  const name = form.createTextField('fullName')
  name.enableRequired()
  name.setMaxLength(40)
  name.addToPage(p1, { x: 54, y: 616, width: 300, height: 26, borderWidth: 1 })
  name.setFontSize(12)

  label(p1, 'Email', 380, 650)
  const email = form.createTextField('email')
  email.addToPage(p1, { x: 380, y: 616, width: 178, height: 26, borderWidth: 1 })
  email.setFontSize(12)

  label(p1, 'Comments (multiline)', 54, 588)
  const comments = form.createTextField('comments')
  comments.enableMultiline()
  comments.addToPage(p1, { x: 54, y: 500, width: 504, height: 80, borderWidth: 1 })
  comments.setFontSize(11)
  comments.setText('Line one\nLine two')

  label(p1, 'Plan (radio group)', 54, 474)
  const plan = form.createRadioGroup('plan')
  plan.addOptionToPage('Basic', p1, { x: 54, y: 446, width: 15, height: 15, borderWidth: 1 })
  p1.drawText('Basic', { x: 74, y: 448, size: 11, font, color: ink })
  plan.addOptionToPage('Pro', p1, { x: 124, y: 446, width: 15, height: 15, borderWidth: 1 })
  p1.drawText('Pro', { x: 144, y: 448, size: 11, font, color: ink })
  plan.select('Pro')

  const subscribe = form.createCheckBox('subscribe')
  subscribe.addToPage(p1, { x: 54, y: 406, width: 15, height: 15, borderWidth: 1 })
  p1.drawText('Subscribe to the newsletter', { x: 74, y: 408, size: 11, font, color: ink })

  label(p1, 'Country (dropdown)', 54, 376)
  const country = form.createDropdown('country')
  country.addOptions(['Australia', 'Canada', 'Germany', 'United Kingdom', 'United States'])
  country.addToPage(p1, { x: 54, y: 340, width: 220, height: 26, borderWidth: 1 })
  country.select('Canada')
  country.setFontSize(11)

  label(p1, 'Topics (multi-select list)', 320, 376)
  const topics = form.createOptionList('topics')
  topics.addOptions(['Forms', 'Annotations', 'Organize pages', 'Convert'])
  topics.enableMultiselect()
  topics.addToPage(p1, { x: 320, y: 316, width: 238, height: 50, borderWidth: 1 })
  topics.select(['Forms', 'Convert'])
  topics.setFontSize(10)

  label(p1, 'Reference (read-only)', 54, 284)
  const ref = form.createTextField('reference')
  ref.setText('FORM-2026-001')
  ref.enableReadOnly()
  ref.addToPage(p1, { x: 54, y: 248, width: 220, height: 26, borderWidth: 1 })
  ref.setFontSize(11)

  p1.drawText('Page 1 - fill the controls above, then use Forms > Download filled.', { x: 54, y: 72, size: 9, font, color: muted })

  // ---- page 2: rotated page, to prove overlays follow /Rotate ----
  const p2 = pdf.addPage([612, 792])
  p2.setRotation({ type: 'degrees', angle: 90 })
  // Page coordinates are in the unrotated page space; the viewer shows them turned 90°.
  p2.drawText('Rotated page', { x: 54, y: 724, size: 18, font: bold, color: ink })
  p2.drawText('A field on a /Rotate 90 page should sit exactly on its widget box.', { x: 54, y: 700, size: 10, font, color: muted })

  const rot = form.createTextField('rotatedNote')
  rot.setText('Rotated field')
  rot.addToPage(p2, { x: 54, y: 620, width: 300, height: 26, borderWidth: 1 })
  rot.setFontSize(12)

  const rotdone = form.createCheckBox('rotatedDone')
  rotdone.addToPage(p2, { x: 380, y: 620, width: 15, height: 15, borderWidth: 1 })
  p2.drawText('Checked on a rotated page', { x: 400, y: 622, size: 10, font, color: ink })

  form.updateFieldAppearances(font)

  const bytes = await pdf.save()
  const out = path.join(__dirname, '..', 'test-files', 'fillable-form.pdf')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, bytes)
  console.log('Wrote', out, `(${bytes.length} bytes)`)
}

main().catch(err => { console.error(err); process.exit(1) })
