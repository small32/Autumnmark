import type { IImageLayoutMenu } from '@muyajs/core'
import type { ContextMenuItem } from './popupMenu'

export function imageLayoutMenu(layout: IImageLayoutMenu, current: () => boolean): ContextMenuItem {
  const choices = (items: IImageLayoutMenu['choices']): ContextMenuItem[] => items.map(item => ({
    label: item.label,
    type: 'checkbox',
    checked: item.checked,
    enabled: item.enabled,
    click: () => {
      if (item.enabled && current()) item.apply()
    }
  }))
  const submenu = choices(layout.choices)
  if (layout.opacities.length) {
    submenu.push({ type: 'separator' }, { label: layout.opacityLabel, submenu: choices(layout.opacities) })
  }
  return { id: 'imageLayout', label: layout.label, submenu }
}
