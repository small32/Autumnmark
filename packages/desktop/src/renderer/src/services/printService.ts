class MarkdownPrint {
  private pending = Promise.resolve()

  /**
   * Keep the window's print surface bound to this document until Electron finishes printing it.
   *
   * @param html HTML string from `exportStyledHTML`, whose local images the
   *   engine has already resolved to `file://` URLs (GH#678).
   * @param dir Text direction to mirror onto the container. `innerHTML` drops
   *   the exporter's outer `<html dir=…>` shell and the container is a sibling
   *   of `.editor-wrapper`, so RTL documents print LTR unless we set it here
   *   (#4833). LTR is the default and stays implicit.
   * @param print Invocation that settles after Electron releases the print surface.
   */
  renderAndPrint(html: string, dir: string | undefined, print: () => Promise<void>): Promise<void> {
    const job = this.pending.then(async() => {
      const container = this.createContainer(html, dir)
      document.body.appendChild(container)
      try {
        // The print container is hidden on screen, so layout does not request its fonts.
        await Promise.all([
          document.fonts.load('16px "Noto Music"', '𝅗𝅥𝅘𝅥𝅯'),
          document.fonts.load('16px "Noto Sans Math"', '⏜⏝'),
          ...Array.from(container.querySelectorAll<HTMLImageElement>('img[src^="data:image/"]'),
            image => image.decode().catch(() => {}))
        ])
        await document.fonts.ready
        await print()
      } finally {
        container.remove()
      }
    })
    this.pending = job.catch(() => {})
    return job
  }

  private createContainer(html: string, dir?: string): HTMLElement {
    const printContainer = document.createElement('article')
    printContainer.classList.add('print-container')
    if (dir === 'rtl' || dir === 'auto') {
      printContainer.setAttribute('dir', dir)
    }
    printContainer.innerHTML = html
    for (const fold of printContainer.querySelectorAll<HTMLDetailsElement>('details.mu-export-fold')) {
      fold.open = true
    }

    return printContainer
  }
}

export default new MarkdownPrint()
