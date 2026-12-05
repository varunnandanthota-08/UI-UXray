const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const { getCourse, getUnit, listCourses } = require('../controllers/curriculumController')

const router = express.Router()

router.use(authMiddleware)
router.get('/courses', listCourses)
router.get('/courses/:courseId', getCourse)
router.get('/units/:unitId', getUnit)

module.exports = router
