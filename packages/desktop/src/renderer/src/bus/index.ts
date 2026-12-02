import mitt, { type Emitter } from 'mitt'

const emitter: Emitter<Record<string, unknown> & { 'find-jump': number }> = mitt()

export default emitter
