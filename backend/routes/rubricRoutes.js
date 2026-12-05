const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const roleMiddleware = require('../middleware/roleMiddleware')
const {
  createStandaloneRubric,
  deleteRubricById,
  getRubricById,
  listRubrics,
  updateRubricById,
  updateRubricStatus,
} = require('../controllers/rubricController')

const facilitator = roleMiddleware('facilitator')
const router = express.Router()

router.use(authMiddleware)
router.get('/', facilitator, listRubrics)
router.post('/', facilitator, createStandaloneRubric)
router.get('/:id', getRubricById)
router.put('/:id', facilitator, updateRubricById)
router.patch('/:id/status', facilitator, updateRubricStatus)
router.delete('/:id', facilitator, deleteRubricById)

module.exports = router
