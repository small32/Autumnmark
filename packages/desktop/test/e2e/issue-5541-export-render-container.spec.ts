import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchElectron, launchWithMarkdown, waitForMenuReady, sendIpcToRenderer } from './helpers'

const LONG_DOC = Array.from(
  { length: 850 },
  (_, i) =>
    `## Section ${i}\n\nParagraph ${i} with **bold** and *italic* text.\n\n- item a\n- item b\n`
).join('\n\n') + '\n\n# End of the complete document\n'

interface ContainerSample {
  bodyScrollHeight: number
  bodyClientHeight: number
}

const installContainerProbe = async(page: Page): Promise<void> => {
  await page.evaluate(() => {
    const w = window as unknown as { __mt_container_samples__?: ContainerSample[] }
    const samples: ContainerSample[] = []
    w.__mt_container_samples__ = samples
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          if (!(node instanceof HTMLElement)) continue
          if (!node.classList.contains('mu-render-container')) continue
          samples.push({
            bodyScrollHeight: document.body.scrollHeight,
            bodyClientHeight: document.body.clientHeight
          })
        }
      }
    })
    observer.observe(document.body, { childList: true })
  })
}

const readContainerSamples = async(page: Page): Promise<ContainerSample[]> =>
  await page.evaluate(() => {
    const w = window as unknown as { __mt_container_samples__?: ContainerSample[] }
    return (w.__mt_container_samples__ ?? []).slice()
  })

const stubSaveDialog = async(app: ElectronApplication, targetPath: string): Promise<void> => {
  await app.evaluate(async({ dialog }, savePath) => {
    ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async() => ({
      canceled: false,
      filePath: savePath
    })
  }, targetPath)
}

const waitForFile = async(filePath: string, timeoutMs = 30000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`PDF was not written within ${timeoutMs}ms: ${filePath}`)
}

test.describe('#5541: the export render container stays out of the page layout', () => {
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async() => {
    const launched = await launchWithMarkdown(LONG_DOC)
    app = launched.app
    page = launched.page
    await waitForMenuReady(app)
  })

  test.afterAll(async() => {
    if (app) await app.close()
  })

  test('the PDF paginates the full document outside the active editor', async() => {
    const out = join(tmpdir(), 'marktext-e2e-5541-' + Date.now() + '.pdf')
    await stubSaveDialog(app, out)
    await installContainerProbe(page)
    await expect(page.locator('.editor-component[data-virtual-document] h2').first()).toBeVisible()
    await expect(page.locator('.editor-component h1')).toHaveCount(0)
    await app.evaluate(({ app }) => {
      app.on('browser-window-created', (_event, window) => {
        const contents = window.webContents
        const printToPDF = contents.printToPDF.bind(contents)
        contents.printToPDF = async options => {
          const heading = await contents.executeJavaScript('document.querySelector("h1")?.textContent')
          Object.assign(global, { pdfExportProbe: { hidden: !window.isVisible(), heading } })
          return printToPDF(options)
        }
      })
    })

    try {
      await sendIpcToRenderer(app, 'mt::show-export-dialog', 'pdf')
      const confirm = page.locator('.print-settings-dialog .button-primary')
      await confirm.waitFor({ state: 'visible', timeout: 10000 })
      await confirm.click()

      await waitForFile(out)
      const data = fs.readFileSync(out).toString('latin1')
      expect(data.startsWith('%PDF-')).toBe(true)
      expect((data.match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(30)
      expect(await app.evaluate(() => Reflect.get(global, 'pdfExportProbe'))).toEqual({
        hidden: true, heading: 'End of the complete document'
      })
      for (const sample of await readContainerSamples(page))
        expect(sample.bodyScrollHeight).toBeLessThanOrEqual(sample.bodyClientHeight)
      await expect(page.locator('.editor-component h1')).toHaveCount(0)
    } finally {
      fs.rmSync(out, { force: true })
    }
  })
})

for (const streamable of [false, true]) test('a disk Markdown export beyond 16 MiB keeps links and headings, streaming=' + streamable, async() => {
  test.setTimeout(75000)
  const directory = fs.mkdtempSync(join(tmpdir(), 'autumnmark-buffered-pdf-'))
  const pathname = join(directory, 'large-pdf.md')
  const out = join(directory, 'document.pdf')
  const comment = '<!-- ' + 'benchmark filler with text '.repeat(20000) + ' -->'
  const text = '# Start of the document\n\nRead [the guide][guide] and note[^tag].\n\n' +
    '\n'.repeat(192 * 1024) +
    Array.from({ length: 36 }, () => comment + '\n\n## Part\n\nSome **content**.\n\n').join('') +
    '# Final chapter in the large PDF\n\n[guide]: https://example.test/guide\n\n[^tag]: The note is also on the last page.\n'
  expect(Buffer.byteLength(text)).toBeGreaterThan(16 * 1024 ** 2)
  fs.writeFileSync(pathname, text)
  const { app, page } = await test.step('open the large input in the editor', () =>
    launchElectron([pathname], { preferences: { language: 'en', autoSave: false }, suppressErrorDialog: true }))
  try {
    await waitForMenuReady(app)
    await expect(page.locator('.editor-component h1')).toContainText('Start of the document')
    await stubSaveDialog(app, out)
    await app.evaluate(({ app }) => {
      const stages: string[] = []
      Object.assign(globalThis, { bufferedPdfStages: stages })
      app.on('browser-window-created', (_event, window) => {
        stages.push('created')
        const contents = window.webContents
        const run = contents.executeJavaScript.bind(contents)
        let usedStream = false
        contents.executeJavaScript = async(code, userGesture) => {
          if (code.startsWith('globalThis.autumnmarkPdfExport.startStream(')) usedStream = true
          if (code.includes('.render(')) stages.push('rendering')
          const result = await run(code, userGesture)
          if (code.includes('.render(')) stages.push('rendered')
          return result
        }
        const print = contents.printToPDF.bind(contents)
        contents.printToPDF = async options => {
          const result = await contents.executeJavaScript('({ heading: document.querySelector("h1:last-of-type")?.textContent,' +
            ' link: document.querySelector("article a[href]")?.getAttribute("href"), parts: document.querySelectorAll("article h2").length,' +
            ' lastId: Array.from(document.querySelectorAll("article h2")).at(-1)?.id,' +
            ' notes: document.querySelector("section.footnotes li")?.textContent?.trim() ?? null })')
          Object.assign(globalThis, { bufferedPdfTest: { ...result, usedStream } })
          return print(options)
        }
      })
    })
    const id = await page.locator('.document-body').getAttribute('data-document-id')
    if (!id) throw new Error('Expected a managed Markdown document')
    await page.evaluate(({ id, pathname, streamable }) => {
      window.electron.ipcRenderer.invoke('mt::response-export', {
        type: 'pdf', title: 'Large PDF', filename: 'large-pdf.md', pathname, content: '',
        pageOptions: { pageSize: 'A4' },
        bufferedPdf: { documentId: id, draft: '', options: {}, engineOptions: { footnote: streamable } }
      })
    }, { id, pathname, streamable })
    await expect(page.locator('.editor-component h1')).toContainText('Start of the document')
    try {
      await test.step('write the paginated PDF', () => waitForFile(out, 30000))
    } catch (error) {
      const stages = await app.evaluate(() => Reflect.get(globalThis, 'bufferedPdfStages'))
      throw new Error('PDF export stages: ' + JSON.stringify(stages), { cause: error })
    }
    expect(fs.readFileSync(out).subarray(0, 5).toString()).toBe('%PDF-')
    expect(await app.evaluate(() => Reflect.get(globalThis, 'bufferedPdfTest'))).toEqual({
      heading: 'Final chapter in the large PDF', link: 'https://example.test/guide', parts: 36, lastId: 'part-35',
      usedStream: streamable, notes: streamable ? 'The note is also on the last page. ↩' : null
    })
  } finally {
    await app.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
