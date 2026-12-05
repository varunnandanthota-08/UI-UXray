const zlib = require('zlib')

const MAX_ZIP_ENTRIES = 30
const MAX_TOTAL_UNCOMPRESSED_BYTES = 15 * 1024 * 1024 // 15 MB

function isSafeEntryPath(name) {
  if (!name || typeof name !== 'string') return false
  if (name.includes('\0')) return false
  if (name.startsWith('/') || name.startsWith('\\')) return false
  const normalized = name.replace(/\\/g, '/')
  if (normalized.split('/').some((seg) => seg === '..')) return false
  return true
}

/**
 * Parses a standard ZIP buffer (STORE method 0 and DEFLATE method 8)
 * without external dependencies.
 */
function parseZipBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('Invalid or corrupted ZIP archive')
  }

  // Locate End of Central Directory (EOCD: 0x06054b50) scanning backwards
  const minOffset = Math.max(0, buffer.length - 65557)
  let eocdOffset = -1
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory signature not found')
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16)

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive exceeds maximum allowed entries (${MAX_ZIP_ENTRIES})`)
  }
  if (centralDirOffset >= buffer.length) {
    throw new Error('Invalid ZIP archive: central directory offset out of bounds')
  }

  const files = new Map()
  let ptr = centralDirOffset
  let totalUncompressed = 0

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupted central directory header')
    }

    const method = buffer.readUInt16LE(ptr + 10)
    const compressedSize = buffer.readUInt32LE(ptr + 20)
    const uncompressedSize = buffer.readUInt32LE(ptr + 24)
    const nameLen = buffer.readUInt16LE(ptr + 28)
    const extraLen = buffer.readUInt16LE(ptr + 30)
    const commentLen = buffer.readUInt16LE(ptr + 32)
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42)

    const fileName = buffer.toString('utf8', ptr + 46, ptr + 46 + nameLen)
    ptr += 46 + nameLen + extraLen + commentLen

    if (!isSafeEntryPath(fileName)) {
      throw new Error(`Unsafe ZIP entry path rejected: ${fileName}`)
    }
    if (fileName.endsWith('/')) continue

    totalUncompressed += uncompressedSize
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP archive exceeds maximum uncompressed size limit (15 MB)')
    }

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted local header for ZIP entry: ${fileName}`)
    }

    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen
    const dataEnd = dataStart + compressedSize

    if (dataEnd > buffer.length) {
      throw new Error(`Truncated ZIP entry data: ${fileName}`)
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd)
    let uncompressed
    if (method === 0) {
      uncompressed = Buffer.from(compressedSlice)
    } else if (method === 8) {
      uncompressed = zlib.inflateRawSync(compressedSlice)
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for ${fileName}`)
    }

    files.set(fileName.replace(/\\/g, '/'), uncompressed)
  }

  return { files }
}

module.exports = {
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  parseZipBuffer,
}
