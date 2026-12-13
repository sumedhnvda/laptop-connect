import { build } from 'esbuild'
import { cp, rm } from 'node:fs/promises'
import sharp from 'sharp'
import QRCode from 'qrcode'
await rm('dist', { recursive: true, force: true })
await cp('public', 'dist', { recursive: true })
await QRCode.toFile('dist/tailscale.png', 'https://tailscale.com/download', {
  width: 460,
  margin: 3,
  color: { dark: '#102e29' },
})
for (const n of [180, 192, 512])
  await sharp('public/mark.svg', { density: 800 })
    .resize(n, n)
    .png()
    .toFile('dist/icon-' + n + '.png')
await sharp('dist/icon-512.png')
  .resize(380)
  .flatten({ background: '#096554' })
  .extend({ top: 66, bottom: 66, right: 66, left: 66, background: '#096554' })
  .png()
  .toFile('dist/maskable.png')
await cp('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', 'dist/inter.woff2')
for (const f of ['pdf.worker.min.mjs', 'pdf.min.mjs'])
  await cp('node_modules/pdfjs-dist/build/' + f, 'dist/' + f)
for (const dir of ['wasm', 'standard_fonts', 'cmaps'])
  await cp('node_modules/pdfjs-dist/' + dir, 'dist', { recursive: true })
await build({
  entryPoints: ['client/app.jsx'],
  bundle: true,
  splitting: true,
  format: 'esm',
  outdir: 'dist',
  minify: true,
  external: ['/inter.woff2', '/pdf.min.mjs'],
  target: ['safari16', 'chrome110'],
  logLevel: 'info',
  define: { 'process.env.NODE_ENV': '"production"' },
})
