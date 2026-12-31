import type { FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'

type SetCreationTime = (fd: number, birthtimeNs: bigint) => Promise<void>

export const supportsCreationTime = process.platform === 'win32' || process.platform === 'darwin'

async function loadSetter(): Promise<SetCreationTime> {
  const { load } = await import('koffi')
  if (process.platform === 'win32') {
    // The CRT owning Node's descriptor can differ from the system CRT in Electron.
    const getHandle = load(null).func('void *uv_get_osfhandle(int fd)')
    const setTime = promisify(load('kernel32.dll').func(
      'int __stdcall SetFileTime(void *handle, const void *creation, const void *access, const void *write)'
    ).async)
    return async(fd, birthtimeNs) => {
      // FILETIME counts 100 ns intervals from 1601, including the offset to the Unix epoch.
      const creation = Buffer.alloc(8)
      creation.writeBigUInt64LE(birthtimeNs / 100n + 116444736000000000n)
      const success = await setTime(getHandle(fd), creation, null, null)
      if (!success) throw new Error('SetFileTime failed')
    }
  }

  const setAttributes = promisify(load(null).func(
    'int fsetattrlist(int fd, const void *attributes, const void *values, size_t size, unsigned long options)'
  ).async)
  // Darwin's struct attrlist has five attribute groups. Only ATTR_CMN_CRTIME is present.
  const attributes = Buffer.alloc(24)
  attributes.writeUInt16LE(5)
  attributes.writeUInt32LE(0x200, 4)
  return async(fd, birthtimeNs) => {
    const time = Buffer.alloc(16)
    time.writeBigInt64LE(birthtimeNs / 1_000_000_000n)
    time.writeBigInt64LE(birthtimeNs % 1_000_000_000n, 8)
    const status = await setAttributes(fd, attributes, time, time.length, 0)
    if (status !== 0) throw new Error('fsetattrlist failed')
  }
}

let setter: Promise<SetCreationTime> | undefined
let warned = false

/** Some network volumes reject metadata changes. A failed timestamp copy must never block a save. */
export async function preserveCreationTime(file: FileHandle, birthtimeNs: bigint) {
  if (!supportsCreationTime || birthtimeNs <= 0n) return
  try {
    setter ??= loadSetter()
    const setTime = await setter
    await setTime(file.fd, birthtimeNs)
  } catch (error) {
    if (!warned) {
      warned = true
      console.warn('Could not preserve the file creation time', error)
    }
  }
}
