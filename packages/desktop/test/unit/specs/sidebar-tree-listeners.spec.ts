import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import bus from '@/bus'
import TreeFolder from '@/components/sideBar/treeFolder.vue'

vi.hoisted(() => {
  Object.assign(window, { path: { sep: '/', normalize: (p: string) => p } })
})

vi.mock('@/components/sideBar/icon.vue', () => ({ default: { render: () => null } }))
vi.mock('@/contextMenu/sideBar', () => ({ showContextMenu: vi.fn() }))
vi.mock('@/services/notification', () => ({ default: { notify: vi.fn() } }))

it('releases both folder and child file listeners when the tree is remounted', () => {
  const folder = {
    name: 'notes', pathname: '/notes', isDirectory: true, isFile: false, isMarkdown: false,
    folders: [], files: [{ name: 'a.md', pathname: '/notes/a.md', isDirectory: false, isFile: true, isMarkdown: true }]
  } as const
  const counts = () => ['SIDEBAR::show-new-input', 'SIDEBAR::show-rename-input']
    .map(key => bus.all.get(key)?.length ?? 0)
  for (let i = 0; i < 3; i++) {
    const app = createApp(() => h(TreeFolder, { folder: { ...folder, folders: [], files: [...folder.files] } }))
    app.use(createPinia())
    app.component('ElIcon', { render: () => null })
    app.mount(document.createElement('div'))
    try {
      expect(counts()).toEqual([1, 2])
    } finally {
      app.unmount()
    }
    expect(counts()).toEqual([0, 0])
  }
})
