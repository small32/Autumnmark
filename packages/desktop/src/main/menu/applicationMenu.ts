import type { BrowserWindow, Menu, MenuItem } from 'electron'
import type { ApplicationMenuEntry, ApplicationMenuSnapshot } from '@shared/types/menu'

interface OpenMenu {
  serial: number
  window: BrowserWindow
  actions: Map<number, MenuItem[]>
  cancel: () => void
}

function entries(menu: Menu, opened: OpenMenu, parents: MenuItem[]): ApplicationMenuEntry[] {
  const result: ApplicationMenuEntry[] = []
  for (const item of menu.items) {
    if (!item.visible) continue
    if (item.type === 'separator' && (!result.length || result.at(-1)?.type === 'separator')) continue

    const path = [...parents, item]
    const children = item.submenu ? entries(item.submenu, opened, path) : undefined
    const enabled = item.enabled && item.type !== 'header' && item.type !== 'separator' && (!children || children.length > 0)
    if (!children && enabled && path.every(parent => parent.enabled)) {
      opened.actions.set(item.commandId, path)
    }
    result.push({
      command: item.commandId,
      label: item.label,
      type: item.type === 'header' ? 'normal' : item.type === 'palette' ? 'submenu' : item.type,
      enabled,
      checked: item.checked,
      accelerator: item.accelerator ?? undefined,
      children
    })
  }
  if (result.at(-1)?.type === 'separator') result.pop()
  return result
}

export class ApplicationMenuSessions {
  private serial = 0
  private readonly open = new WeakMap<Menu, OpenMenu>()

  begin(window: BrowserWindow, menu: Menu): ApplicationMenuSnapshot {
    this.release(menu)
    const cancel = () => this.invalidate(menu)
    const opened: OpenMenu = { serial: ++this.serial, window, actions: new Map(), cancel }
    const categories = menu.items.flatMap((item, index) =>
      item.visible && item.enabled && item.submenu
        ? [{ index, items: entries(item.submenu, opened, [item]) }]
        : []
    )
    this.open.set(menu, opened)
    window.once('move', cancel)
    window.once('blur', cancel)
    window.once('closed', cancel)
    return { serial: opened.serial, categories }
  }

  private release(menu: Menu): void {
    const opened = this.open.get(menu)
    if (!opened) return
    this.open.delete(menu)
    const { window, cancel } = opened
    window.removeListener('move', cancel)
    window.removeListener('blur', cancel)
    window.removeListener('closed', cancel)
  }

  invalidate(menu: Menu): void {
    const opened = this.open.get(menu)
    if (!opened) return
    this.release(menu)
    const { window } = opened
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('mt::menu::application-categories-changed')
    }
  }

  finish(window: BrowserWindow, menu: Menu, serial: number, command: number | null): void {
    const opened = this.open.get(menu)
    if (!opened || opened.window !== window || serial !== opened.serial) return
    this.release(menu)
    if (command === null || !Number.isSafeInteger(command) || !window.isFocused()) return
    const path = opened.actions.get(command)
    if (!path) return
    let current: Menu | undefined = menu
    for (const item of path) {
      if (!current?.items.includes(item) || !item.visible || !item.enabled) return
      current = item.submenu
    }
    const leaf = path.at(-1)
    if (!leaf || leaf.submenu || leaf.type === 'separator' || leaf.commandId !== command) return
    // Electron 的 click 包装会执行原生 role 并切换 checkbox/radio 状态，切勿重复调用原生菜单项。
    leaf.click(undefined, window, window.webContents)
  }
}
