// Build the app icon set from one square source image.
//
//   npx electron tools/icon/make-icon.cjs <source> build [--transparent[=56]]
//
// `--transparent` replaces the art's black surround with alpha before the
// resampling (see black-to-alpha.cjs) — the obelisk art is painted on a black
// field, and an icon wants that field to be the taskbar's, not black.
//
// Writes `icon.png` (256x256, what electron-builder falls back to) and
// `icon.ico` (16..256, what Windows actually uses for the exe, the installer,
// the taskbar and Explorer).
//
// It runs under ELECTRON rather than plain node on purpose: the source is a
// WebP, and Node has no decoder for it while Chromium has one built in. A
// hidden window does the decode and the resampling, so this needs no image
// dependency at all.
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')
const { decodePng, blackToAlpha } = require('./black-to-alpha.cjs')
const { encodePng } = require('../bar/dds2png.cjs')

/** Sizes Windows asks for. 256 is the Explorer "extra large" tile. */
const SIZES = [16, 24, 32, 48, 64, 128, 256]

/**
 * Pack PNGs into an ICO. Entries may be PNG blobs rather than BMPs — Vista
 * and later read those, and it keeps the alpha channel exactly as encoded
 * instead of hand-rolling a BMP with an AND mask.
 */
function buildIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: icon
  header.writeUInt16LE(images.length, 4)

  const entries = []
  let offset = 6 + images.length * 16
  for (const { size, data } of images) {
    const entry = Buffer.alloc(16)
    // 0 means 256 in this field — it is a single byte.
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt8(0, 2) // palette size: not paletted
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // colour planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += data.length
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)])
}

app.whenReady().then(async () => {
  const args = process.argv.slice(2)
  const transparentArg = args.find((a) => a.startsWith('--transparent'))
  const [source, outDir] = args.filter((a) => !a.startsWith('--'))
  const threshold = transparentArg ? Number(transparentArg.split('=')[1] ?? 56) : 0
  if (!source || !outDir || !Number.isFinite(threshold)) {
    console.error('usage: npx electron tools/icon/make-icon.cjs <source image> <outDir> [--transparent[=56]]')
    app.exit(2)
    return
  }

  const raw = fs.readFileSync(source)
  const ext = path.extname(source).slice(1).toLowerCase()
  const dataUrl = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${raw.toString('base64')}`

  const win = new BrowserWindow({ show: false, width: 300, height: 300 })
  await win.loadURL('data:text/html,<body></body>')

  // With --transparent the master makes a round trip through node: Chromium
  // decodes it (the WebP is why this runs under Electron at all), node cuts
  // the black surround at FULL resolution, and the resampling below then
  // runs on the cut image so every size inherits the same alpha.
  let sourceUrl = dataUrl
  if (threshold > 0) {
    const full = await win.webContents.executeJavaScript(`
      (async () => {
        const img = new Image()
        img.src = ${JSON.stringify(dataUrl)}
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        c.getContext('2d').drawImage(img, 0, 0)
        return c.toDataURL('image/png').split(',')[1]
      })()
    `)
    const img = decodePng(Buffer.from(full, 'base64'))
    const { touched, clear } = blackToAlpha(img, threshold)
    console.log(`  surround ${touched}px (${clear} fully transparent) at threshold ${threshold}`)
    sourceUrl = `data:image/png;base64,${encodePng(img.width, img.height, img.rgba).toString('base64')}`
  }

  const encoded = await win.webContents.executeJavaScript(`
    (async () => {
      const img = new Image()
      img.src = ${JSON.stringify(sourceUrl)}
      await img.decode()
      const sizes = ${JSON.stringify(SIZES)}
      const out = {}
      for (const size of sizes) {
        // Halve repeatedly down to the target. One big drawImage to 16px
        // aliases badly; successive halving is what browsers do well.
        let src = img
        let w = img.naturalWidth
        let h = img.naturalHeight
        while (w / 2 >= size) {
          w = Math.max(size, Math.round(w / 2))
          h = Math.max(size, Math.round(h / 2))
          const step = document.createElement('canvas')
          step.width = w
          step.height = h
          const sctx = step.getContext('2d')
          sctx.imageSmoothingEnabled = true
          sctx.imageSmoothingQuality = 'high'
          sctx.drawImage(src, 0, 0, w, h)
          src = step
        }
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(src, 0, 0, size, size)
        out[size] = canvas.toDataURL('image/png').split(',')[1]
      }
      return { sizes: out, w: img.naturalWidth, h: img.naturalHeight }
    })()
  `)

  if (encoded.w !== encoded.h) {
    console.warn(`! source is ${encoded.w}x${encoded.h}, not square — it will be squashed, not cropped`)
  }

  fs.mkdirSync(outDir, { recursive: true })
  const images = SIZES.map((size) => ({ size, data: Buffer.from(encoded.sizes[size], 'base64') }))

  const png = images.find((i) => i.size === 256).data
  fs.writeFileSync(path.join(outDir, 'icon.png'), png)
  fs.writeFileSync(path.join(outDir, 'icon.ico'), buildIco(images))

  console.log(`source ${encoded.w}x${encoded.h} -> ${outDir}`)
  console.log(`  icon.png  256x256, ${png.length} bytes`)
  console.log(`  icon.ico  ${SIZES.join('/')}, ${fs.statSync(path.join(outDir, 'icon.ico')).size} bytes`)
  app.exit(0)
})
