const express = require('express')
const authMiddleware = require('../middleware/authMiddleware')
const { loginLimiter, registerLimiter } = require('../middleware/rateLimitMiddleware')
const { login, register, getMe, logout, logoutAll } = require('../controllers/authController')

const router = express.Router()

router.post('/register', registerLimiter, register)
router.post('/login', loginLimiter, login)
router.get('/me', authMiddleware, getMe)
router.post('/logout', authMiddleware, logout)
router.post('/logout-all', authMiddleware, logoutAll)

module.exports = router