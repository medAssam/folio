# Folio

A PDF app that runs as a **desktop app** (Electron) and as a **website** from the same code.

## Run it

```powershell
npm install
npm run dev:web     # browser only: opens http://127.0.0.1:5173 (always works, even if Electron is broken)
npm run dev         # desktop window with live reload
npm start           # build, then open the desktop app
```

## Build it

```powershell
npm run build:web   # static website in dist/
npm run dist        # Windows installer in release/  ("Folio Setup x.y.z.exe")
```

### Update the installed desktop app

The app installed in `C:\Program Files\Folio` (the one your desktop shortcut opens) is a **copy**.
It does not change when the code changes. After making changes, update it with:

```powershell
npm run install:desktop   # builds the installer, then opens it; click through to update
```

`npm run dev` and `npm start` always run the latest code from this folder.

### Deploy the website

`dist/` is a plain static site with relative paths, so it works on any static host:

- **Netlify**: drag the `dist` folder onto app.netlify.com/drop, or set build command `npm run build:web` and publish directory `dist`.
- **Vercel**: framework "Vite", build command `npm run build:web`, output `dist`.
- **GitHub Pages**: push the contents of `dist/` to a `gh-pages` branch.

Sign-in (Supabase) needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` set at build time
(in `.env.local` locally, or in the host's environment settings). Without them the app works, but sign-in is unavailable.
If you use Google sign-in, add the site's URL to the allowed redirect URLs in Supabase.

## Publish to the Microsoft Store

1. Create a developer account at https://partner.microsoft.com/dashboard/registration (individual accounts are free).
2. In Partner Center: **Apps and games → New product → MSIX or PWA app**, then reserve the name **Folio** (or another name if it is taken).
3. Open **Product identity** for the new app and copy three values into `package.json` → `build.appx`:
   - `Package/Identity/Name` → `identityName`
   - `Package/Identity/Publisher` (starts with `CN=`) → `publisher`
   - `Package/Properties/PublisherDisplayName` → `publisherDisplayName`
4. Build the Store package: `npm run dist:store`. This creates `release/Folio <version>.appx`. It does not need a code-signing certificate: the Store signs it.
5. In Partner Center, start a submission: upload the `.appx` under **Packages**. Then fill in pricing, age rating, a description and at least one screenshot, and a **privacy policy URL** (required because the app has optional sign-in).
6. The app declares `runFullTrust` (all Electron apps do). Explain it in the certification notes as: *Desktop app built with Electron; needs full trust to read and save the user's files.*
7. Submit. Certification usually takes a few days. For each update, raise `version` in `package.json`, run `npm run dist:store` again and upload the new package.

Store tile images are in `build/appx/` (made from `public/folio-logo.svg` with `npx electron scripts/make-icons.cjs`).

## Electron won't start

Symptoms: `npm run dev` never opens a window, or `npm install` fails while downloading Electron.

1. **Use Node 22 LTS.** Check with `node -v`. Very new Node versions (odd numbers such as 25 or 26) can break
   Electron's download step. Install Node 22 from nodejs.org (or `nvm use`, which reads `.nvmrc`), then run `npm install` again.
2. **Re-run the Electron download** without reinstalling everything:
   ```powershell
   npm run fix:electron
   ```
3. **If the download is blocked or slow**, use a mirror for that one command:
   ```powershell
   $env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
   npm run fix:electron
   Remove-Item Env:ELECTRON_MIRROR
   ```
4. **Check these are not set** (they skip the download on purpose):
   ```powershell
   $env:ELECTRON_SKIP_BINARY_DOWNLOAD   # should print nothing
   npm config get ignore-scripts        # should print false
   ```
5. **Window flashes and closes with no error**: the `ELECTRON_RUN_AS_NODE` variable (set by VS Code and some
   terminals) makes Electron behave like plain Node. `npm run dev` and `npm start` clear it for you; if you run
   `electron .` yourself, run `Remove-Item Env:ELECTRON_RUN_AS_NODE` first.

If Electron still won't install, `npm run dev:web` gives you the full app in your browser.

## What it does

- Read PDFs, convert Office files and images to PDF, and manage a local document library.
- Annotate: highlight, draw, add text, place a saved signature, then export or save a copy.
- **Fill & Sign**: open a PDF with AcroForm fields, type into text boxes, tick checkboxes and
  radio buttons, pick from dropdowns and lists, and sign signature fields. The Forms tab only
  appears when a PDF has fillable fields. Saving writes `<name>-filled.pdf` (the original is never
  overwritten), and "Flatten form" bakes the values into the page so they show everywhere.
  Everything is processed locally with `pdf.js` and `pdf-lib`; nothing is uploaded.
- Organize pages: reorder, rotate, duplicate, delete, insert PDFs or blank pages.

## Project layout

- `src/main.js`: the app (library, viewer, annotations, fillable forms, page organizer, tools)
- `src/style.css`: styles
- `src/auth.js`, `src/lib/supabase.js`: optional sign-in
- `electron/main.cjs`, `electron/preload.cjs`: desktop shell (context isolation on, no Node in the page)
- `scripts/electron.cjs`: starts Electron safely and explains what to do if it's missing
- `public/`: logo and icons

Your document library is stored in the browser/app's IndexedDB (`PDFStationDB`), so it stays on your computer.

`test-files/fillable-form.pdf` is generated by `node scripts/make-form-fixture.cjs`; it has text,
multiline, checkbox, radio, dropdown, list and read-only fields, plus a rotated second page.

## License

Copyright (c) 2026 Mohamed ASSAM. All rights reserved.
The code is public to view only; copying, modifying or redistributing it requires written permission. See [LICENSE](LICENSE).
