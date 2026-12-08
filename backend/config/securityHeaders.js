const helmet = require('helmet')

/**
 * Configures HTTP security headers for API responses.
 * Note: Frontend HTML document CSP should be enforced at the frontend static host / reverse proxy;
 * this API-level policy locks down API JSON responses without breaking cross-port dev or base64 previews.
 */
function createSecurityHeadersMiddleware(env = process.env) {
  const isProd = env.NODE_ENV === 'production'

  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    frameguard: { action: 'deny' },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    hidePoweredBy: true,
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  })
}

module.exports = {
  createSecurityHeadersMiddleware,
}
