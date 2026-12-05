const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const roleMiddleware = require('../middleware/roleMiddleware')
const {
  createBatch,
  getBatch,
  listBatches,
  processBatchItem,
  updateBatch,
} = require('../controllers/batchController')

const router = express.Router()

router.use(authMiddleware)
router.use(roleMiddleware('facilitator'))

router.get('/', listBatches)
router.post('/', createBatch)
router.get('/:id', getBatch)
router.patch('/:id', updateBatch)
router.put('/:id', updateBatch)
router.post('/:id/process-item', processBatchItem)

module.exports = router
