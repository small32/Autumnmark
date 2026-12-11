import { ENCODING_NAME_MAP, getEncodingName, type Encoding } from 'common/encoding'
import { bufferedMarkdownEncoding } from '@shared/largeFile'
import { delay } from '@/util'
import bus from '../bus'
import getCommandDescriptionById from './descriptions'
import { t } from '../i18n'
import type { EditorState } from '@/store/editor'

interface EncodingSubcommand {
  id: string
  description: string
}

class FileEncodingCommand {
  id: string
  description: string
  placeholder: string
  subcommands: EncodingSubcommand[]
  subcommandSelectedIndex: number
  private _editorState: EditorState

  constructor(editorState: EditorState) {
    this.id = 'file.change-encoding'
    this.description = getCommandDescriptionById('file.change-encoding')
    this.placeholder = t('commandPalette.placeholders.selectOption')

    this.subcommands = []
    this.subcommandSelectedIndex = -1

    this._editorState = editorState
  }

  run = async(): Promise<void> => {
    this.subcommands = []
    this.subcommandSelectedIndex = -1

    const encodingObj = this._getCurrentEncoding()
    const { encoding, isBom } = encodingObj
    const buffered = this._editorState.currentFile?.largeFileEdits !== undefined

    // NOTE: We support UTF-BOM encodings but don't allow to set them.
    if (isBom) {
      this.subcommandSelectedIndex = 0
      this.subcommands.push({
        id: `${encoding}-bom`,
        description: `${getEncodingName(encodingObj)} - current`
      })
    }

    for (const [key, value] of Object.entries(ENCODING_NAME_MAP)) {
      const codec = buffered ? bufferedMarkdownEncoding(key) : key
      if (!codec) continue
      const isTabEncoding = !isBom && codec === (buffered ? bufferedMarkdownEncoding(encoding) : encoding)
      const item: EncodingSubcommand = {
        id: key,
        description: isTabEncoding ? `${value} - current` : value
      }
      if (isTabEncoding) {
        // unshift moves the current encoding to index 0, so that is what the
        // palette must preselect (the old loop index pointed at the wrong entry).
        this.subcommandSelectedIndex = 0
        this.subcommands.unshift(item)
      } else {
        this.subcommands.push(item)
      }
    }
  }

  execute = async(): Promise<void> => {
    // Timeout to hide the command palette and then show again to prevent issues.
    await delay(100)
    bus.emit('show-command-palette', this)
  }

  executeSubcommand = async(id: string): Promise<void> => {
    // NOTE: We support UTF-BOM encodings but don't allow to set them.
    if (!id.endsWith('-bom')) {
      bus.emit('mt::set-file-encoding', id)
    }
  }

  unload = (): void => {
    this.subcommands = []
  }

  _getCurrentEncoding = (): Encoding => {
    const { _editorState } = this
    const { currentFile } = _editorState
    if (currentFile) {
      return currentFile.encoding as Encoding
    }
    return { encoding: '' }
  }
}

export default FileEncodingCommand
