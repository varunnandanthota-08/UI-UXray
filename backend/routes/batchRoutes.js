const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const roleMiddleware = require('../middleware/roleMiddleware')
const { batchItemLimiter, batchProgressLimiter } = require('../middleware/rateLimitMiddleware')
const {
  createBatch,
  getBatch,
  getBatchProgress,
  listBatches,
  pauseBatch,
  processBatchItem,
  resumeBatch,
  retryBatch,
  startBatch,
  updateBatch,
} = require('../controllers/batchController')

const router = express.Router()

router.use(authMiddleware)
router.use(roleMiddleware('facilitator'))

router.get('/', listBatches)
router.post('/', createBatch)
router.get('/:id', getBatch)
router.get('/:id/progress', batchProgressLimiter, getBatchProgress)
router.patch('/:id', updateBatch)
router.put('/:id', updateBatch)
router.post('/:id/start', batchItemLimiter, startBatch)
router.post('/:id/pause', pauseBatch)
router.post('/:id/resume', batchItemLimiter, resumeBatch)
router.post('/:id/retry', batchItemLimiter, retryBatch)
router.post('/:id/process-item', batchItemLimiter, processBatchItem)

module.exports = router
