/**
 * Built-in HTTP Response Compression Middleware (Phase 4B)
 *
 * Uses Node's native zlib to compress eligible JSON/text responses >= 1024 bytes,
 * respecting Accept-Encoding and Vary: Accept-Encoding, while skipping auth routes
 * (preventing BREACH side-channel on token responses) and binary formats.
 */

const zlib = require('zlib')

const MIN_COMPRESS_BYTES = 1024

function appendVaryHeader(res, value) {
  const existing = res.getHeader('Vary')
  if (!existing) {
    res.setHeader('Vary', value)
    return
  }
  const list = String(existing)
    .split(',')
    .map((v) => v.trim().toLowerCase())
  if (!list.includes(value.toLowerCase())) {
    res.setHeader('Vary', `${existing}, ${value}`)
  }
}

function createCompressionMiddleware({ minBytes = MIN_COMPRESS_BYTES } = {}) {
  return function compressionMiddleware(req, res, next) {
    if (req.method === 'HEAD' || req.path.startsWith('/api/auth') || req.headers['x-no-compression']) {
      return next()
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase()
    const encoding = acceptEncoding.includes('gzip')
      ? 'gzip'
      : acceptEncoding.includes('deflate')
      ? 'deflate'
      : null

    appendVaryHeader(res, 'Accept-Encoding')
    if (!encoding) {
      return next()
    }

    const originalJson = res.json.bind(res)
    res.json = function compressedJson(body) {
      if (res.headersSent || res.locals?.skipCompression) {
        return originalJson(body)
      }

      const jsonStr = JSON.stringify(body)
      if (jsonStr === undefined) {
        return originalJson(body)
      }

      const rawBuf = Buffer.from(jsonStr, 'utf8')
      if (rawBuf.length < minBytes) {
        return originalJson(body)
      }

      const compressed = encoding === 'gzip' ? zlib.gzipSync(rawBuf) : zlib.deflateSync(rawBuf)
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Content-Encoding', encoding)
      res.setHeader('Content-Length', String(compressed.length))
      return res.end(compressed)
    }

    return next()
  }
}

module.exports = {
  MIN_COMPRESS_BYTES,
  createCompressionMiddleware,
}
