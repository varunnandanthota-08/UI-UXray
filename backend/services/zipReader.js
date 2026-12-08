const zlib = require('zlib')

const MAX_ZIP_ENTRIES = 30
const MAX_COMPRESSED_ZIP_BYTES = 15 * 1024 * 1024 // 15 MB compressed package limit
const MAX_ENTRY_UNCOMPRESSED_BYTES = 10 * 1024 * 1024 // 10 MB per entry
const MAX_TOTAL_UNCOMPRESSED_BYTES = 15 * 1024 * 1024 // 15 MB cumulative
const MAX_COMPRESSION_RATIO = 50
const MAX_JSON_COMPRESSION_RATIO = 200
const NESTED_ARCHIVE_REGEX = /\.(zip|tar|gz|tgz|rar|7z|bz2|xz)$/i

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function computeCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0
  }
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function normalizeAndValidateEntryPath(name) {
  if (!name || typeof name !== 'string') return null
  if (name.includes('\0') || /[\x00-\x1f\x7f]/.test(name)) return null
  if (name.startsWith('/') || name.startsWith('\\')) return null
  if (/^[a-zA-Z]:/.test(name)) return null

  const normalized = name.replace(/\\/g, '/').replace(/^\.\//, '')
  const segments = normalized.split('/').filter((seg, idx, arr) => !(seg === '' && idx === arr.length - 1))
  if (segments.length === 0) return null
  if (segments.some((seg) => seg === '..' || seg === '.' || seg === '')) return null

  return normalized
}

/**
 * Parses a standard ZIP buffer (STORE method 0 and DEFLATE method 8)
 * with strict bounded decompression, path normalization, and CRC-32 checks.
 */
function parseZipBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('Invalid or corrupted ZIP archive')
  }
  if (buffer.length > MAX_COMPRESSED_ZIP_BYTES) {
    throw new Error('ZIP archive exceeds maximum compressed package size limit (15 MB)')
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

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4)
  const centralDirDisk = buffer.readUInt16LE(eocdOffset + 6)
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8)
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10)
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16)

  if (diskNumber !== 0 || centralDirDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Multi-disk or inconsistent ZIP archives are not supported')
  }
  if (totalEntries === 0) {
    throw new Error('ZIP archive contains no entries')
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive exceeds maximum allowed entries (${MAX_ZIP_ENTRIES})`)
  }
  if (centralDirOffset >= buffer.length) {
    throw new Error('Invalid ZIP archive: central directory offset out of bounds')
  }

  const files = new Map()
  const seenLowerPaths = new Set()
  let ptr = centralDirOffset
  let actualTotalUncompressed = 0

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: corrupted central directory header')
    }

    const flags = buffer.readUInt16LE(ptr + 8)
    const method = buffer.readUInt16LE(ptr + 10)
    const expectedCrc32 = buffer.readUInt32LE(ptr + 16)
    const compressedSize = buffer.readUInt32LE(ptr + 20)
    const declaredUncompressedSize = buffer.readUInt32LE(ptr + 24)
    const nameLen = buffer.readUInt16LE(ptr + 28)
    const extraLen = buffer.readUInt16LE(ptr + 30)
    const commentLen = buffer.readUInt16LE(ptr + 32)
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42)

    if (ptr + 46 + nameLen + extraLen + commentLen > buffer.length) {
      throw new Error('Invalid ZIP archive: central directory entry out of bounds')
    }

    const rawFileName = buffer.toString('utf8', ptr + 46, ptr + 46 + nameLen)
    ptr += 46 + nameLen + extraLen + commentLen

    if ((flags & 0x0001) !== 0) {
      throw new Error(`Encrypted ZIP entries are not supported: ${rawFileName}`)
    }

    const normalizedPath = normalizeAndValidateEntryPath(rawFileName)
    if (!normalizedPath) {
      throw new Error(`Unsafe ZIP entry path rejected: ${rawFileName}`)
    }

    const lowerPath = normalizedPath.toLowerCase()
    if (seenLowerPaths.has(lowerPath)) {
      throw new Error(`Duplicate ZIP entry path rejected: ${normalizedPath}`)
    }
    seenLowerPaths.add(lowerPath)

    if (normalizedPath.endsWith('/')) continue

    if (NESTED_ARCHIVE_REGEX.test(normalizedPath)) {
      throw new Error(`Nested archives are not permitted inside evidence ZIP: ${normalizedPath}`)
    }

    const remainingBytes = MAX_TOTAL_UNCOMPRESSED_BYTES - actualTotalUncompressed
    if (remainingBytes <= 0 || declaredUncompressedSize > remainingBytes || declaredUncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP archive exceeds maximum uncompressed size limit (15 MB)')
    }

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupted local header for ZIP entry: ${normalizedPath}`)
    }

    const lFlags = buffer.readUInt16LE(localHeaderOffset + 6)
    const lMethod = buffer.readUInt16LE(localHeaderOffset + 8)
    const lCrc32 = buffer.readUInt32LE(localHeaderOffset + 14)
    const lCompressedSize = buffer.readUInt32LE(localHeaderOffset + 18)
    const lUncompressedSize = buffer.readUInt32LE(localHeaderOffset + 22)
    const lNameLen = buffer.readUInt16LE(localHeaderOffset + 26)
    const lExtraLen = buffer.readUInt16LE(localHeaderOffset + 28)

    if ((flags & 0x0008) !== 0 || (lFlags & 0x0008) !== 0) {
      throw new Error(`ZIP data descriptors are not supported for ${normalizedPath}`)
    }
    if (
      lMethod !== method ||
      lCrc32 !== expectedCrc32 ||
      lCompressedSize !== compressedSize ||
      lUncompressedSize !== declaredUncompressedSize
    ) {
      throw new Error(`ZIP local header disagrees with central directory for ${normalizedPath}`)
    }

    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen
    const dataEnd = dataStart + compressedSize

    if (dataEnd > buffer.length) {
      throw new Error(`Truncated ZIP entry data: ${normalizedPath}`)
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd)
    const entryMaxBytes = Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, remainingBytes)

    let uncompressed
    if (method === 0) {
      if (compressedSlice.length > entryMaxBytes) {
        throw new Error('ZIP archive exceeds maximum uncompressed size limit (15 MB)')
      }
      uncompressed = Buffer.from(compressedSlice)
    } else if (method === 8) {
      try {
        uncompressed = zlib.inflateRawSync(compressedSlice, { maxOutputLength: entryMaxBytes })
      } catch (inflateErr) {
        if (
          inflateErr?.code === 'ERR_BUFFER_TOO_LARGE' ||
          inflateErr?.name === 'RangeError' ||
          /exceed|maxOutputLength|too large/i.test(String(inflateErr?.message || ''))
        ) {
          throw new Error('ZIP archive exceeds maximum uncompressed output limit (15 MB)')
        }
        throw new Error(`Corrupted DEFLATE stream for ZIP entry: ${normalizedPath}`)
      }
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for ${normalizedPath}`)
    }

    if (declaredUncompressedSize > 0 && uncompressed.length !== declaredUncompressedSize) {
      throw new Error(`ZIP entry size mismatch against declared header for ${normalizedPath}`)
    }

    const ratioLimit = lowerPath.endsWith('.json') ? MAX_JSON_COMPRESSION_RATIO : MAX_COMPRESSION_RATIO
    if (
      compressedSize > 0 &&
      uncompressed.length > 4096 &&
      uncompressed.length / compressedSize > ratioLimit
    ) {
      throw new Error(`ZIP entry compression ratio exceeds safe threshold for ${normalizedPath}`)
    }

    if (computeCrc32(uncompressed) !== expectedCrc32) {
      throw new Error(`ZIP entry CRC-32 integrity check failed for ${normalizedPath}`)
    }

    actualTotalUncompressed += uncompressed.length
    if (actualTotalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('ZIP archive exceeds maximum uncompressed size limit (15 MB)')
    }

    files.set(normalizedPath, uncompressed)
  }

  return { files }
}

module.exports = {
  MAX_COMPRESSION_RATIO,
  MAX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
  computeCrc32,
  normalizeAndValidateEntryPath,
  parseZipBuffer,
}
