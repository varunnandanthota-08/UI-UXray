const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const roleMiddleware = require('../middleware/roleMiddleware')
const { alternativeEvidenceUploadLimiter } = require('../middleware/rateLimitMiddleware')
const {
  getSubmission,
  listStudentSubmissions,
  updateSubmission,
  uploadAlternativeEvidence,
  verifyAlternativeEvidenceAccess,
} = require('../controllers/submissionController')

const router = express.Router()

router.use(authMiddleware)
router.get('/student/mine', roleMiddleware('student'), listStudentSubmissions)
router.get('/:id', getSubmission)
router.put('/:id', roleMiddleware('student'), updateSubmission)
router.post(
  '/:id/alternative-evidence',
  roleMiddleware('facilitator'),
  alternativeEvidenceUploadLimiter,
  verifyAlternativeEvidenceAccess,
  express.json({ limit: '22mb' }),
  uploadAlternativeEvidence,
)

module.exports = router
