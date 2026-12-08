const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const { buildPaginationMeta, parsePaginationParams } = require('../controllers/controllerUtils')
const { resolvePoolConfig } = require('../config/db')
const figmaCache = require('../services/figmaEvidenceCache')
const db = require('../config/db')
const FigmaEvidenceCache = require('../models/FigmaEvidenceCache')

describe('Phase 4C — MongoDB Query Optimization, Pagination & Cache Lifecycle Suite', () => {
  it('1. validates pagination parameters, enforces maxLimit, and builds deterministic metadata', () => {
    const disabled = parsePaginationParams({})
    assert.equal(disabled.enabled, false)

    const valid = parsePaginationParams({ page: '2', limit: '25' }, { defaultLimit: 25, maxLimit: 100 })
    assert.equal(valid.enabled, true)
    assert.equal(valid.page, 2)
    assert.equal(valid.limit, 25)
    assert.equal(valid.skip, 25)

    assert.ok(parsePaginationParams({ page: '0' }).error)
    assert.ok(parsePaginationParams({ page: '-1' }).error)
    assert.ok(parsePaginationParams({ page: 'abc' }).error)
    assert.ok(parsePaginationParams({ limit: '101' }, { maxLimit: 100 }).error)
    assert.ok(parsePaginationParams({ limit: '0' }).error)

    const meta = buildPaginationMeta({ page: 2, limit: 25, totalItems: 60 })
    assert.equal(meta.totalPages, 3)
    assert.equal(meta.hasNextPage, true)
    assert.equal(meta.hasPrevPage, true)
  })

  it('2. resolves conservative MongoDB pool configuration and preserves autoIndex: false', () => {
    const defaults = resolvePoolConfig({})
    assert.equal(defaults.maxPoolSize, 10)
    assert.equal(defaults.minPoolSize, 2)
    assert.equal(defaults.serverSelectionTimeoutMS, 5000)
    assert.equal(defaults.waitQueueTimeoutMS, 5000)
    assert.equal(defaults.autoIndex, false)

    const clamped = resolvePoolConfig({
      MONGO_MAX_POOL_SIZE: '999',
      MONGO_MIN_POOL_SIZE: '60',
      MONGO_SERVER_SELECTION_TIMEOUT_MS: '100',
    })
    assert.equal(clamped.maxPoolSize, 50)
    assert.equal(clamped.minPoolSize, 50)
    assert.equal(clamped.serverSelectionTimeoutMS, 1000)
    assert.equal(clamped.autoIndex, false)
  })

  it('3. cleanupExpiredEvidenceCache defaults to dry-run and deletes only bounded expired entries when applied', async () => {
    figmaCache.clearMemoryCaches()
    const now = Date.now()
    figmaCache.setMemoryCacheEntry('fresh-mem', { expiresAt: now + 60000, payload: 'new' })
    figmaCache.setMemoryCacheEntry('expired-mem', { expiresAt: now - 1000, payload: 'old' })

    const origIsDb = db.isDatabaseConnected
    const origFind = FigmaEvidenceCache.find
    const origDeleteMany = FigmaEvidenceCache.deleteMany

    let deleteCalls = 0
    try {
      db.isDatabaseConnected = () => true
      FigmaEvidenceCache.find = () => ({
        select: () => ({
          limit: () => ({
            lean: async () => [{ _id: 'exp-1' }, { _id: 'exp-2' }],
          }),
        }),
      })
      FigmaEvidenceCache.deleteMany = async (filter) => {
        deleteCalls += 1
        assert.deepEqual(filter, { _id: { $in: ['exp-1', 'exp-2'] } })
        return { deletedCount: 2 }
      }

      const dryRes = await figmaCache.cleanupExpiredEvidenceCache({ dryRun: true, now })
      assert.equal(dryRes.ok, true)
      assert.equal(dryRes.dryRun, true)
      assert.equal(dryRes.memoryExpiredCount, 1)
      assert.equal(dryRes.persistentExpiredMatched, 2)
      assert.equal(dryRes.persistentDeletedCount, 0)
      assert.equal(deleteCalls, 0)

      const applyRes = await figmaCache.cleanupExpiredEvidenceCache({ dryRun: false, now })
      assert.equal(applyRes.ok, true)
      assert.equal(applyRes.dryRun, false)
      assert.equal(applyRes.persistentDeletedCount, 2)
      assert.equal(deleteCalls, 1)
      assert.equal(figmaCache.getMemoryCacheStats().entries, 1)
    } finally {
      db.isDatabaseConnected = origIsDb
      FigmaEvidenceCache.find = origFind
      FigmaEvidenceCache.deleteMany = origDeleteMany
      figmaCache.clearMemoryCaches()
    }
  })
})
