// Keep file contents and folder listings off the service worker cache.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).pathname !== '/') return
  event.respondWith(
    (async () => {
      try {
        const response = await fetch(event.request)
        if (response.ok) return response
      } catch {}
      return new Response(
        `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="refresh" content="12">
    <title>Laptop Connect</title>
    <style>body{font:16px/1.55 system-ui;max-width:430px;margin:18vh auto;padding:24px;color:#154b42;background:#f6f8f6}a{display:inline-block;padding:11px 20px;background:#096954;color:white;text-decoration:none;border-radius:12px}</style>
    <body><strong>Laptop Connect</strong><h1>Waiting for your laptop</h1>
    <p>Check that your laptop is awake and sharing. For a private link, connect Tailscale. For a new quick link, scan the latest code.</p>
    <p>Trying again in 12 seconds.</p><a href="/">Retry now</a></body></html>`,
        { headers: { 'Content-Type': 'text/html;charset=UTF-8', 'Cache-Control': 'no-store' } },
      )
    })(),
  )
})
