import type { KeyBinding } from '@codemirror/view'
import { redo } from '@codemirror/commands'

export const getSourceExtraKeys = (isWindows: boolean): KeyBinding[] => {
  // Main-process shortcuts honor user overrides before CodeMirror receives the event.
  // Suppress native redo bindings so unbinding or rebinding redo also takes effect.
  return isWindows ? [
    { key: 'Ctrl-Shift-z', run: () => true },
    { key: 'Ctrl-y', run: () => true }
  ] : [{ key: 'Ctrl-Shift-z', run: redo }]
}
