const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const express = require('express')
const jwt = require('jsonwebtoken')

const db = require('../config/db')
const Assignment = require('../models/Assignment')
const Rubric = require('../models/Rubric')
const User = require('../models/User')
const RevokedToken = require('../models/RevokedToken')
const assignmentRoutes = require('../routes/assignmentRoutes')
const rubricRoutes = require('../routes/rubricRoutes')

const TEST_SECRET = 'test_jwt_secret_rubric_workflow_suite'
process.env.JWT_SECRET = TEST_SECRET

function makeToken(role = 'facilitator', userId = '60b8d295f1d5a80015bc0088') {
  return jwt.sign({ id: userId, userId, role }, TEST_SECRET, { expiresIn: '1h' })
}

test('Reusable Rubric Workflow, Assignment Association & Frontend Contract Suite', async (t) => {
  const origIsDatabaseConnected = db.isDatabaseConnected
  const origUserFindById = User.findById
  const origRevokedExists = RevokedToken.exists
  const origRubricCreate = Rubric.create
  const origRubricFind = Rubric.find
  const origRubricFindById = Rubric.findById
  const origRubricFindOne = Rubric.findOne
  const origRubricExists = Rubric.exists
  const origAssignmentCreate = Assignment.create
  const origAssignmentFindById = Assignment.findById

  const app = express()
  app.use(express.json())
  app.use('/api/assignments', assignmentRoutes)
  app.use('/api/rubrics', rubricRoutes)

  const server = app.listen(0)
  const port = server.address().port
  const facilitatorId = '60b8d295f1d5a80015bc0088'
  const otherFacilitatorId = '60b8d295f1d5a80015bc0099'
  const facilitatorToken = makeToken('facilitator', facilitatorId)
  const studentToken = makeToken('student', '60b8d295f1d5a80015bc0077')

  User.findById = (id) => ({
    select: async () => ({
      _id: String(id),
      role: String(id) === '60b8d295f1d5a80015bc0077' ? 'student' : 'facilitator',
      isActive: true,
      tokenVersion: 0,
      enrolledCourseIds: ['course-uiux-101'],
    }),
  })
  RevokedToken.exists = async () => false

  t.after(() => {
    db.isDatabaseConnected = origIsDatabaseConnected
    User.findById = origUserFindById
    RevokedToken.exists = origRevokedExists
    Rubric.create = origRubricCreate
    Rubric.find = origRubricFind
    Rubric.findById = origRubricFindById
    Rubric.findOne = origRubricFindOne
    Rubric.exists = origRubricExists
    Assignment.create = origAssignmentCreate
    Assignment.findById = origAssignmentFindById
    server.close()
  })

  await t.test('1. Standalone rubric endpoints reject student role and invalid payloads', async () => {
    db.isDatabaseConnected = () => true

    // Student cannot create rubric
    const studentRes = await fetch(`http://localhost:${port}/api/rubrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${studentToken}`,
      },
      body: JSON.stringify({
        title: 'Unauthorized Rubric',
        criteria: [{ name: 'Flow', maxMarks: 10, weightage: 100 }],
      }),
    })
    assert.strictEqual(studentRes.status, 403)

    // Missing title for standalone rubric returns 400
    const missingTitleRes = await fetch(`http://localhost:${port}/api/rubrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        criteria: [{ name: 'Flow', maxMarks: 10, weightage: 100 }],
      }),
    })
    assert.strictEqual(missingTitleRes.status, 400)
    const missingTitleBody = await missingTitleRes.json()
    assert.strictEqual(missingTitleBody.message, 'Rubric title is required')

    // Weightage not summing to 100 returns 400
    const badWeightRes = await fetch(`http://localhost:${port}/api/rubrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Bad Weightage Rubric',
        criteria: [
          { name: 'Flow', maxMarks: 10, weightage: 40 },
          { name: 'Polish', maxMarks: 10, weightage: 40 },
        ],
      }),
    })
    assert.strictEqual(badWeightRes.status, 400)
    const badWeightBody = await badWeightRes.json()
    assert.strictEqual(badWeightBody.message, 'Total rubric weightage must equal 100')
  })

  await t.test('2. Creating reusable rubric via POST /api/rubrics persists independent entity and links to assignment', async () => {
    db.isDatabaseConnected = () => true
    const rubricId = '60b8d295f1d5a80015bc0111'
    const assignmentId = '60b8d295f1d5a80015bc0222'

    let savedRubric = null
    Rubric.create = async (doc) => {
      savedRubric = {
        _id: rubricId,
        ...doc,
        toObject() { return { ...this } },
      }
      return savedRubric
    }
    Rubric.findById = (id) => ({
      populate: async () => (id === rubricId ? savedRubric : null),
      then: (resolve, reject) => Promise.resolve(id === rubricId ? savedRubric : null).then(resolve, reject),
    })

    const createRubricRes = await fetch(`http://localhost:${port}/api/rubrics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Prototype Critique Rubric',
        description: 'Reusable rubric for interactive prototypes',
        status: 'PUBLISHED',
        criteria: [
          { name: 'Interaction Flow', description: 'Seamless navigation', maxMarks: 12, weightage: 60 },
          { name: 'Visual Polish', description: 'Spacing and contrast', maxMarks: 8, weightage: 40 },
        ],
      }),
    })
    assert.strictEqual(createRubricRes.status, 201)
    const rubricEnvelope = await createRubricRes.json()
    const rubricBody = rubricEnvelope.data || rubricEnvelope
    assert.strictEqual(rubricBody._id, rubricId)
    assert.strictEqual(rubricBody.totalMarks, 20)
    assert.strictEqual(rubricBody.totalWeightage, 100)
    assert.strictEqual(rubricBody.assignmentId, null)

    // Now create assignment referencing that rubricId
    let savedAssignment = null
    Assignment.create = async (doc) => {
      savedAssignment = {
        _id: assignmentId,
        ...doc,
      }
      return savedAssignment
    }

    const createAsgRes = await fetch(`http://localhost:${port}/api/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Sprint 07 Prototype',
        description: 'Build an interactive prototype.',
        totalMarks: 20,
        deadline: '2026-12-30T00:00:00.000Z',
        status: 'active',
        rubricId,
      }),
    })
    assert.strictEqual(createAsgRes.status, 201)
    const asgEnvelope = await createAsgRes.json()
    const asgBody = asgEnvelope.data || asgEnvelope
    assert.strictEqual(asgBody.rubricId, rubricId)

    // GET /api/assignments/:assignmentId/rubric resolves via assignment.rubricId
    Assignment.findById = async (id) => (
      id === assignmentId
        ? { _id: assignmentId, createdBy: facilitatorId, status: 'active', rubricId }
        : null
    )
    Rubric.findOne = async () => null

    const fetchLinkedRubricRes = await fetch(`http://localhost:${port}/api/assignments/${assignmentId}/rubric`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    })
    assert.strictEqual(fetchLinkedRubricRes.status, 200)
    const linkedEnvelope = await fetchLinkedRubricRes.json()
    const linkedRubricBody = linkedEnvelope.data || linkedEnvelope
    assert.strictEqual(linkedRubricBody._id, rubricId)
    assert.strictEqual(linkedRubricBody.criteria.length, 2)
  })

  await t.test('3. Assignment creation rejects invalid, missing, or unowned rubricId', async () => {
    db.isDatabaseConnected = () => true

    // Invalid ObjectId
    const badIdRes = await fetch(`http://localhost:${port}/api/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Sprint 07',
        description: 'Test',
        totalMarks: 20,
        deadline: '2026-12-30T00:00:00.000Z',
        rubricId: 'not-an-object-id',
      }),
    })
    assert.strictEqual(badIdRes.status, 400)

    // Non-existent rubric
    Rubric.findById = async () => null
    const notFoundRes = await fetch(`http://localhost:${port}/api/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Sprint 07',
        description: 'Test',
        totalMarks: 20,
        deadline: '2026-12-30T00:00:00.000Z',
        rubricId: '60b8d295f1d5a80015bc0999',
      }),
    })
    assert.strictEqual(notFoundRes.status, 404)

    // Rubric owned by another facilitator
    Rubric.findById = async () => ({
      _id: '60b8d295f1d5a80015bc0888',
      createdBy: otherFacilitatorId,
    })
    const forbiddenRes = await fetch(`http://localhost:${port}/api/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${facilitatorToken}`,
      },
      body: JSON.stringify({
        title: 'Sprint 07',
        description: 'Test',
        totalMarks: 20,
        deadline: '2026-12-30T00:00:00.000Z',
        rubricId: '60b8d295f1d5a80015bc0888',
      }),
    })
    assert.strictEqual(forbiddenRes.status, 403)
  })

  await t.test('4. Frontend contracts: FacilitatorSubmissions, Notifications, Rubric workflow & Layouts', () => {
    const submissionsPage = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/pages/facilitator/FacilitatorSubmissions.jsx'),
      'utf8'
    )
    assert.ok(submissionsPage.includes("import { isDemoSession } from '../../api/facilitatorApi'"), 'FacilitatorSubmissions must import isDemoSession')
    assert.ok(submissionsPage.includes('const fetchData = useCallback'), 'fetchData must be defined at component level for Retry')
    assert.ok(submissionsPage.includes('onClick={fetchData}'), 'Error state Retry button must invoke fetchData')

    const navbarCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/components/facilitator/FacilitatorNavbar.jsx'),
      'utf8'
    )
    const notifPopoverCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/components/facilitator/NotificationPopover.jsx'),
      'utf8'
    )
    assert.ok(navbarCode.includes('NotificationPopover'), 'FacilitatorNavbar integrates NotificationPopover')
    assert.ok(!navbarCode.includes('top-1.5 right-1.5 w-2 h-2 bg-brand-warning'), 'Hardcoded bell badge removed')
    assert.ok(notifPopoverCode.includes("e.key === 'Escape'"), 'Notification popover closes on Escape')
    assert.ok(notifPopoverCode.includes('handleClickOutside'), 'Notification popover closes on outside click')
    assert.ok(notifPopoverCode.includes('No notifications'), 'Empty state present in NotificationPopover')

    const assignmentModalCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/components/facilitator/AssignmentModal.jsx'),
      'utf8'
    )
    assert.ok(assignmentModalCode.includes('Use Existing Rubric'), 'AssignmentModal has Use Existing Rubric option')
    assert.ok(assignmentModalCode.includes('Create New Rubric'), 'AssignmentModal has Create New Rubric option')
    assert.ok(assignmentModalCode.includes('rubricApi.createRubric'), 'Inline rubric creation uses rubricApi.createRubric')
    assert.ok(assignmentModalCode.includes('setSelectedRubricId(savedRubric.id)'), 'Newly created rubric is automatically selected')
    assert.ok(!assignmentModalCode.includes('Import Rubric'), 'Avoids confusing import terminology')

    const dashboardCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/pages/facilitator/FacilitatorDashboard.jsx'),
      'utf8'
    )
    assert.ok(!dashboardCode.includes('Review Queue (8)'), 'Hardcoded Review Queue (8) removed')
    assert.ok(!dashboardCode.includes('Open Complete Review Queue (8 Submissions)'), 'Hardcoded (8 Submissions) removed')

    const sidebarCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/components/facilitator/FacilitatorSidebar.jsx'),
      'utf8'
    )
    assert.ok(!sidebarCode.includes('8 Pending'), 'Hardcoded 8 Pending removed from FacilitatorSidebar')
  })
})
