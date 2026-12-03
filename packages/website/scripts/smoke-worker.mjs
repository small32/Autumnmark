import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const origin = 'http://127.0.0.1:8788'
const windows = process.platform === 'win32'
const wrangler = fileURLToPath(new URL('./bin/wrangler.js', import.meta.resolve('wrangler/package.json')))
const worker = spawn(
  process.execPath,
  [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', '8788'],
  { stdio: 'inherit', detached: !windows }
)
let workerError
worker.on('error', (error) => {
  workerError = error
})

try {
  const deadline = Date.now() + 60_000
  while (true) {
    if (workerError) throw workerError
    assert.equal(worker.exitCode, null, 'Worker exited before becoming ready')
    try {
      // Any HTTP response means the server is ready; a 500 must fail below.
      await fetch(origin, { signal: AbortSignal.timeout(1000) })
      break
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await setTimeout(250)
    }
  }

  for (const [path, contentType, content] of [
    ['/', 'text/html', 'MarkText'],
    ['/docs', 'text/html', 'MarkText'],
    ['/docs/dev/architecture', 'text/html', 'Project Architecture'],
    ['/robots.txt', 'text/plain', 'Sitemap:'],
    ['/sitemap.xml', 'xml', '<loc>https://marktext.me/docs/introduction</loc>'],
    ['/docs-index.json', 'application/json', 'introduction']
  ]) {
    const response = await fetch(`${origin}${path}`, {
      signal: AbortSignal.timeout(10_000)
    })
    const body = await response.text()
    assert.equal(response.status, 200, `${path}: ${body.slice(0, 1000)}`)
    assert.ok(response.headers.get('content-type')?.includes(contentType), path)
    assert.ok(body.includes(content), `${path}: expected ${content}`)
    if (path === '/docs/dev/architecture') {
      assert.match(body, /<link rel="canonical" href="https:\/\/marktext\.me\/docs\/dev\/architecture"/)
      assert.match(body, /<meta property="og:url" content="https:\/\/marktext\.me\/docs\/dev\/architecture"/)
    }
    console.log(`PASS ${path}`)
  }
} finally {
  // Wrangler launches workerd as a child; stop the whole preview process group.
  if (worker.pid) {
    if (windows) {
      if (worker.exitCode === null) {
        const result = spawnSync('taskkill.exe', ['/pid', String(worker.pid), '/t', '/f'], {
          stdio: 'ignore',
          windowsHide: true
        })
        if (result.error) throw result.error
      }
    } else {
      try {
        process.kill(-worker.pid, 'SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
    }
  }
}
