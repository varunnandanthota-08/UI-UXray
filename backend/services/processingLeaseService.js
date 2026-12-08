const crypto = require('crypto')
const mongoose = require('mongoose')
const ProcessingLease = require('../models/ProcessingLease')

// Accounts for Gemini request timeout (120s), retries, and fallback model
const DEFAULT_LEASE_TTL_MS = 180 * 1000

// Fallback store ONLY used in offline unit tests when mongoose.connection.readyState !== 1
const offlineFallbackLeases = new Map()

function isMongoReady() {
  return mongoose.connection?.readyState === 1 && Boolean(mongoose.connection?.db)
}

function makeOwnerToken() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex')
}

async function acquireProcessingLease({
  leaseKey,
  resourceType,
  resourceId,
  operationType,
  ttlMs = DEFAULT_LEASE_TTL_MS,
} = {}) {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlMs)
  const ownerToken = makeOwnerToken()

  if (!isMongoReady()) {
    const existing = offlineFallbackLeases.get(leaseKey)
    if (existing && existing.status === 'active' && existing.expiresAt > now) {
      return { acquired: false, conflict: true, lease: existing }
    }
    const next = {
      leaseKey,
      resourceType,
      resourceId: String(resourceId),
      operationType,
      ownerToken,
      status: 'active',
      attemptNumber: (existing?.attemptNumber || 0) + 1,
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt,
      releasedAt: null,
      lastError: '',
    }
    offlineFallbackLeases.set(leaseKey, next)
    return { acquired: true, ownerToken, lease: next }
  }

  try {
    const doc = await ProcessingLease.findOneAndUpdate(
      {
        leaseKey,
        $or: [
          { status: { $ne: 'active' } },
          { expiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          leaseKey,
          resourceType,
          resourceId: String(resourceId),
          operationType,
          ownerToken,
          status: 'active',
          acquiredAt: now,
          heartbeatAt: now,
          expiresAt,
          releasedAt: null,
          lastError: '',
        },
        $inc: { attemptNumber: 1 },
      },
      { upsert: true, new: true },
    )
    return { acquired: true, ownerToken, lease: doc }
  } catch (err) {
    // E11000 duplicate key on upsert means another worker holds an active non-expired lease
    if (err?.code === 11000) {
      return { acquired: false, conflict: true, lease: null }
    }
    throw err
  }
}

async function renewProcessingLease({
  leaseKey,
  ownerToken,
  ttlMs = DEFAULT_LEASE_TTL_MS,
} = {}) {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttlMs)

  if (!isMongoReady()) {
    const existing = offlineFallbackLeases.get(leaseKey)
    if (!existing || existing.ownerToken !== ownerToken || existing.status !== 'active') {
      return { renewed: false }
    }
    existing.heartbeatAt = now
    existing.expiresAt = expiresAt
    return { renewed: true, lease: existing }
  }

  const updated = await ProcessingLease.findOneAndUpdate(
    { leaseKey, ownerToken, status: 'active' },
    { $set: { heartbeatAt: now, expiresAt } },
    { new: true },
  )
  return { renewed: Boolean(updated), lease: updated }
}

async function verifyProcessingLease({
  leaseKey,
  ownerToken,
  session = null,
} = {}) {
  const now = new Date()

  if (!isMongoReady()) {
    const existing = offlineFallbackLeases.get(leaseKey)
    if (
      existing &&
      existing.ownerToken === ownerToken &&
      existing.status === 'active' &&
      existing.expiresAt > now
    ) {
      existing.heartbeatAt = now
      return true
    }
    return false
  }

  // Atomic conditional write inside the persistence transaction so lease reclamation
  // and result persistence contend on the same ProcessingLease document write.
  const query = ProcessingLease.findOneAndUpdate(
    {
      leaseKey,
      ownerToken,
      status: 'active',
      expiresAt: { $gt: now },
    },
    { $set: { heartbeatAt: now } },
    { new: true, ...(session ? { session } : {}) },
  )
  const doc = await query
  return Boolean(doc)
}

function startLeaseHeartbeat({
  leaseKey,
  ownerToken,
  intervalMs = 45 * 1000,
  ttlMs = DEFAULT_LEASE_TTL_MS,
} = {}) {
  const timer = setInterval(() => {
    renewProcessingLease({ leaseKey, ownerToken, ttlMs }).catch(() => {})
  }, intervalMs)
  if (typeof timer.unref === 'function') timer.unref()
  return () => clearInterval(timer)
}

async function releaseProcessingLease({
  leaseKey,
  ownerToken,
  lastError = '',
} = {}) {
  const now = new Date()

  if (!isMongoReady()) {
    const existing = offlineFallbackLeases.get(leaseKey)
    if (!existing || existing.ownerToken !== ownerToken) {
      return { released: false }
    }
    existing.status = 'released'
    existing.releasedAt = now
    existing.lastError = String(lastError || '').slice(0, 300)
    return { released: true }
  }

  const updated = await ProcessingLease.findOneAndUpdate(
    { leaseKey, ownerToken, status: 'active' },
    {
      $set: {
        status: 'released',
        releasedAt: now,
        lastError: String(lastError || '').slice(0, 300),
      },
    },
    { new: true },
  )
  return { released: Boolean(updated) }
}

async function isLeaseActivelyHeld(leaseKey) {
  const now = new Date()
  if (!isMongoReady()) {
    const existing = offlineFallbackLeases.get(leaseKey)
    return Boolean(existing && existing.status === 'active' && existing.expiresAt > now)
  }
  const doc = await ProcessingLease.findOne({
    leaseKey,
    status: 'active',
    expiresAt: { $gt: now },
  }).lean()
  return Boolean(doc)
}

function clearOfflineFallbackLeases() {
  offlineFallbackLeases.clear()
}

module.exports = {
  DEFAULT_LEASE_TTL_MS,
  acquireProcessingLease,
  clearOfflineFallbackLeases,
  isLeaseActivelyHeld,
  releaseProcessingLease,
  renewProcessingLease,
  startLeaseHeartbeat,
  verifyProcessingLease,
}
