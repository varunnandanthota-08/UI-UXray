const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')
const express = require('express')
const jwt = require('jsonwebtoken')

const db = require('../config/db')
const { CANONICAL_COURSES } = require('../config/curriculum')
const Assignment = require('../models/Assignment')
const Rubric = require('../models/Rubric')
const User = require('../models/User')
const assignmentRoutes = require('../routes/assignmentRoutes')
const curriculumRoutes = require('../routes/curriculumRoutes')
const submissionRoutes = require('../routes/submissionRoutes')

const TEST_SECRET = 'test_jwt_secret_curriculum_sync'
process.env.JWT_SECRET = TEST_SECRET

function makeToken(role, userId, extra = {}) {
  return jwt.sign({ id: userId, userId, role, ...extra }, TEST_SECRET, { expiresIn: '1h' })
}

test('Canonical Curriculum, Publishing Lifecycle & Multi-Assignment Synchronization Suite', async (t) => {
  const origIsDatabaseConnected = db.isDatabaseConnected
  const origAssignmentCreate = Assignment.create
  const origAssignmentFind = Assignment.find
  const origAssignmentFindById = Assignment.findById
  const origRubricFindById = Rubric.findById
  const origRubricFindOne = Rubric.findOne
  const origUserFindById = User.findById
  const Evaluation = require('../models/Evaluation')
  const origEvalExists = Evaluation.exists
  Evaluation.exists = async () => false
  const RevokedToken = require('../models/RevokedToken')
  const origRevokedExists = RevokedToken.exists
  db.isDatabaseConnected = () => true
  RevokedToken.exists = async () => false
  User.findById = (id) => ({
    select: async () => ({
      _id: String(id),
      role: String(id) === facilitatorId ? 'facilitator' : 'student',
      isActive: true,
      tokenVersion: 0,
      courseId: 'course-uiux-101',
      cohort: String(id) === otherCohortStudentId ? 'Cohort 5' : 'Cohort 4',
      enrolledCourseIds: ['course-uiux-101'],
    }),
  })

  const app = express()
  app.use(express.json())
  app.use('/api/assignments', assignmentRoutes)
  app.use('/api/curriculum', curriculumRoutes)
  app.use('/api/submissions', submissionRoutes)

  const server = app.listen(0)
  const port = server.address().port

  const facilitatorId = '60b8d295f1d5a80015bc0011'
  const eligibleStudentId = '60b8d295f1d5a80015bc0022'
  const otherCohortStudentId = '60b8d295f1d5a80015bc0033'

  const facilitatorToken = makeToken('facilitator', facilitatorId)
  const eligibleStudentToken = makeToken('student', eligibleStudentId, {
    courseId: 'course-uiux-101',
    cohort: 'Cohort 4',
    enrolledCourseIds: ['course-uiux-101'],
  })
  const otherCohortToken = makeToken('student', otherCohortStudentId, {
    courseId: 'course-uiux-101',
    cohort: 'Cohort 5',
    enrolledCourseIds: ['course-uiux-101'],
  })

  t.after(() => {
    db.isDatabaseConnected = origIsDatabaseConnected
    Assignment.create = origAssignmentCreate
    Assignment.find = origAssignmentFind
    Assignment.findById = origAssignmentFindById
    Rubric.findById = origRubricFindById
    Rubric.findOne = origRubricFindOne
    User.findById = origUserFindById
    RevokedToken.exists = origRevokedExists
    Evaluation.exists = origEvalExists
    server.close()
  })

  await t.test('1. Backend and frontend canonical curriculum units match identically', async () => {
    const feCurriculumCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/data/curriculum.js'),
      'utf8'
    )
    const course = CANONICAL_COURSES[0]
    assert.strictEqual(course.units.length, 6)
    for (const unit of course.units) {
      assert.ok(feCurriculumCode.includes(`id: '${unit.id}'`), `Frontend curriculum includes ${unit.id}`)
      assert.ok(feCurriculumCode.includes(`title: '${unit.title}'`), `Frontend curriculum includes ${unit.title}`)
    }

    User.findById = (id) => ({
      select: async () => (id === otherCohortStudentId
        ? { _id: String(id), role: 'student', isActive: true, tokenVersion: 0, courseId: 'course-uiux-101', cohort: 'Cohort 5', enrolledCourseIds: ['course-uiux-101'] }
        : { _id: String(id), role: String(id) === facilitatorId ? 'facilitator' : 'student', isActive: true, tokenVersion: 0, courseId: 'course-uiux-101', cohort: 'Cohort 4', enrolledCourseIds: ['course-uiux-101'] }),
    })

    const curRes = await fetch(`http://localhost:${port}/api/curriculum/units/unit-4`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(curRes.status, 200)
    const curBody = await curRes.json()
    assert.strictEqual(curBody.data.id, 'unit-4')
    assert.strictEqual(curBody.data.unitNumber, 4)
    assert.strictEqual(curBody.data.title, 'Interactive Prototyping & Motion Easing')

    // Unenrolled cohort student is rejected
    const forbiddenCurRes = await fetch(`http://localhost:${port}/api/curriculum/units/unit-4`, {
      headers: { Authorization: `Bearer ${otherCohortToken}` },
    })
    assert.strictEqual(forbiddenCurRes.status, 403)
  })

  await t.test('2. Draft isolation, publishing lifecycle, multi-assignment unit mapping, and cohort enrollment', async () => {
    db.isDatabaseConnected = () => true

    const rubric1Id = '60b8d295f1d5a80015bc1001'
    const rubric2Id = '60b8d295f1d5a80015bc1002'
    const asg1Id = '60b8d295f1d5a80015bc2001'
    const asg2Id = '60b8d295f1d5a80015bc2002'
    const closedAsgId = '60b8d295f1d5a80015bc2003'

    const assignmentsStore = []

    User.findById = (id) => ({
      select: async () => (id === otherCohortStudentId
        ? { _id: String(id), role: 'student', isActive: true, tokenVersion: 0, courseId: 'course-uiux-101', cohort: 'Cohort 5', enrolledCourseIds: ['course-uiux-101'] }
        : { _id: String(id), role: String(id) === facilitatorId ? 'facilitator' : 'student', isActive: true, tokenVersion: 0, courseId: 'course-uiux-101', cohort: 'Cohort 4', enrolledCourseIds: ['course-uiux-101'] }),
    })

    Rubric.findById = async (id) => {
      if (id === rubric1Id || id === rubric2Id) {
        return {
          _id: id,
          createdBy: facilitatorId,
          title: id === rubric1Id ? 'Existing Rubric' : 'Inline Rubric',
          criteria: [{ name: 'Flow', maxMarks: 20, weightage: 100 }],
          totalMarks: 20,
          totalWeightage: 100,
        }
      }
      return null
    }
    Rubric.findOne = async () => null

    Assignment.create = async (doc) => {
      const id = assignmentsStore.length === 0 ? asg1Id : asg2Id
      const created = {
        _id: id,
        ...doc,
        async save() { return this },
      }
      assignmentsStore.push(created)
      return created
    }

    Assignment.find = (filter) => ({
      sort: async () => {
        if (filter.createdBy) {
          return assignmentsStore.filter((a) => a.createdBy === filter.createdBy)
        }
        return assignmentsStore.filter((a) => {
          if (filter.status && a.status !== filter.status) return false
          // Match $and course/cohort conditions
          const courseAllowed = filter.$and?.[0]?.$or
            ? filter.$and[0].$or.some((cond) => cond.courseId?.$in?.includes(a.courseId))
            : filter.$and?.[0]?.courseId?.$in?.includes(a.courseId)
          const cohortAllowed = filter.$and?.[1]?.$or
            ? filter.$and[1].$or.some((cond) => cond.cohort === a.cohort)
            : filter.$and?.[1]?.cohort === a.cohort
          return Boolean(courseAllowed && cohortAllowed)
        })
      },
    })

    Assignment.findById = async (id) => assignmentsStore.find((a) => a._id === id) || null

    // Facilitator creates two DRAFT assignments under unit-4
    for (const [idx, rubId] of [rubric1Id, rubric2Id].entries()) {
      const res = await fetch(`http://localhost:${port}/api/assignments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${facilitatorToken}`,
        },
        body: JSON.stringify({
          title: `Unit 4 Draft Assignment ${idx + 1}`,
          description: 'Draft description',
          unitId: 'unit-4',
          courseId: 'course-uiux-101',
          cohort: 'Cohort 4',
          totalMarks: 20,
          deadline: '2026-12-30T00:00:00.000Z',
          status: 'draft',
          rubricId: rubId,
        }),
      })
      assert.strictEqual(res.status, 201)
      const body = await res.json()
      assert.strictEqual(body.data.unitId, 'unit-4')
      assert.strictEqual(body.data.unitTitle, 'Interactive Prototyping & Motion Easing')
      assert.strictEqual(body.data.status, 'draft')
    }

    // Eligible student does NOT see draft assignments
    const stuListDraft = await fetch(`http://localhost:${port}/api/assignments`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(stuListDraft.status, 200)
    const stuDraftBody = await stuListDraft.json()
    assert.strictEqual(stuDraftBody.data.length, 0)

    // Direct access to draft assignment returns 404 for student
    const stuDirectDraft = await fetch(`http://localhost:${port}/api/assignments/${asg1Id}`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(stuDirectDraft.status, 404)

    // Facilitator publishes both assignments
    for (const id of [asg1Id, asg2Id]) {
      const pubRes = await fetch(`http://localhost:${port}/api/assignments/${id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${facilitatorToken}`,
        },
        body: JSON.stringify({ status: 'active' }),
      })
      assert.strictEqual(pubRes.status, 200)
    }

    // Eligible student sees BOTH published assignments under unit-4
    const stuListPub = await fetch(`http://localhost:${port}/api/assignments`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(stuListPub.status, 200)
    const stuPubBody = await stuListPub.json()
    assert.strictEqual(stuPubBody.data.length, 2)
    assert.ok(stuPubBody.data.every((a) => a.unitId === 'unit-4' && a.unitNumber === 4))

    // Student can view linked rubric
    const rubricRes = await fetch(`http://localhost:${port}/api/assignments/${asg1Id}/rubric`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(rubricRes.status, 200)
    const rubricBody = await rubricRes.json()
    assert.strictEqual(rubricBody.data._id, rubric1Id)

    // Other cohort student CANNOT list or access assignments or submit
    const otherList = await fetch(`http://localhost:${port}/api/assignments`, {
      headers: { Authorization: `Bearer ${otherCohortToken}` },
    })
    assert.strictEqual((await otherList.json()).data.length, 0)

    const otherDirect = await fetch(`http://localhost:${port}/api/assignments/${asg1Id}`, {
      headers: { Authorization: `Bearer ${otherCohortToken}` },
    })
    assert.strictEqual(otherDirect.status, 403)

    const otherSubmit = await fetch(`http://localhost:${port}/api/assignments/${asg1Id}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${otherCohortToken}`,
      },
      body: JSON.stringify({ figmaUrl: 'https://www.figma.com/file/abc123/test' }),
    })
    assert.strictEqual(otherSubmit.status, 403)

    // Closed assignment stays hidden from student GET and rejects submission with 409
    assignmentsStore.push({
      _id: closedAsgId,
      title: 'Closed Asg',
      courseId: 'course-uiux-101',
      cohort: 'Cohort 4',
      unitId: 'unit-4',
      status: 'closed',
      deadline: new Date('2026-12-30T00:00:00.000Z'),
      createdBy: facilitatorId,
    })

    const closedGet = await fetch(`http://localhost:${port}/api/assignments/${closedAsgId}`, {
      headers: { Authorization: `Bearer ${eligibleStudentToken}` },
    })
    assert.strictEqual(closedGet.status, 404)

    const closedPost = await fetch(`http://localhost:${port}/api/assignments/${closedAsgId}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${eligibleStudentToken}`,
      },
      body: JSON.stringify({ figmaUrl: 'https://www.figma.com/file/abc123/test' }),
    })
    assert.strictEqual(closedPost.status, 409)
  })

  await t.test('3. Student UI components dynamically render multiple assignments per unit and isolate real mode', () => {
    const unitCardCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/components/student/UnitCard.jsx'),
      'utf8'
    )
    assert.ok(unitCardCode.includes('unit?.assignments'), 'UnitCard reads unit.assignments array')
    assert.ok(unitCardCode.includes('assignmentActions.map'), 'UnitCard renders all assignments in unit')

    const unitDetailsCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/pages/student/UnitDetails.jsx'),
      'utf8'
    )
    assert.ok(unitDetailsCode.includes('assignmentEntries.map'), 'UnitDetails renders multiple assignments per unit')

    const studentApiCode = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/api/studentApi.js'),
      'utf8'
    )
    assert.ok(studentApiCode.includes('isStudentDemoSession'), 'studentApi separates demo and real sessions')
    assert.ok(studentApiCode.includes("apiClient.get('/curriculum/courses'"), 'studentApi fetches canonical curriculum')
    assert.ok(studentApiCode.includes('unwrapBackendData(res)'), 'studentApi unwraps Express envelope')
  })

  await t.test('4. Targeted localStorage reset clears stale test records while preserving auth tokens', async () => {
    const { pathToFileURL } = require('node:url')
    const resetMod = await import(
      pathToFileURL(path.join(__dirname, '../../frontend/src/utils/resetStaleTestStorage.js')).href
    )

    const backing = new Map([
      ['barabari_student_token', 'jwt-student'],
      ['barabari_facilitator_token', 'jwt-facilitator'],
      ['barabari_facilitator_user', '{"id":"u1"}'],
      ['barabari_active_student_user', '{"id":"s1"}'],
      ['barabari_facilitator_prefs_u1', '{"theme":"light"}'],
      ['barabari_facilitator_assignments_v1', '[{"id":"asg-1"}]'],
      ['barabari_facilitator_rubrics_v1', '[{"id":"rub-1"}]'],
      ['barabari_facilitator_submissions_v1', '[{"id":"sub-1"}]'],
      ['barabari_facilitator_evaluations_v1', '[{"id":"eval-1"}]'],
      ['barabari_facilitator_batches_v1', '[{"id":"batch-1"}]'],
      ['barabari_mock_submissions', '[{"id":"sub-2"}]'],
      ['barabari_mock_reevaluations', '[{"id":"re-1"}]'],
      ['barabari_mock_drafts_asg-4', '{"figmaUrl":"stale"}'],
      ['barabari_student_draft_s1_123', '{"figmaUrl":"stale-real"}'],
      ['barabari_facilitator_read_notifications_u1', '["sub-1"]'],
    ])

    const prevWindow = global.window
    const prevStorage = global.localStorage
    global.window = {}
    global.localStorage = {
      get length() {
        return backing.size
      },
      key(i) {
        return Array.from(backing.keys())[i] ?? null
      },
      getItem(k) {
        return backing.has(k) ? backing.get(k) : null
      },
      setItem(k, v) {
        backing.set(k, String(v))
      },
      removeItem(k) {
        backing.delete(k)
      },
    }

    try {
      const ranFirst = resetMod.runOneTimeTestDataReset()
      assert.strictEqual(ranFirst, true)
      assert.strictEqual(backing.get('barabari_student_token'), 'jwt-student')
      assert.strictEqual(backing.get('barabari_facilitator_token'), 'jwt-facilitator')
      assert.strictEqual(backing.get('barabari_facilitator_user'), '{"id":"u1"}')
      assert.strictEqual(backing.get('barabari_active_student_user'), '{"id":"s1"}')
      assert.strictEqual(backing.get('barabari_facilitator_prefs_u1'), '{"theme":"light"}')

      assert.strictEqual(backing.has('barabari_facilitator_assignments_v1'), false)
      assert.strictEqual(backing.has('barabari_facilitator_rubrics_v1'), false)
      assert.strictEqual(backing.has('barabari_facilitator_submissions_v1'), false)
      assert.strictEqual(backing.has('barabari_facilitator_evaluations_v1'), false)
      assert.strictEqual(backing.has('barabari_facilitator_batches_v1'), false)
      assert.strictEqual(backing.has('barabari_mock_submissions'), false)
      assert.strictEqual(backing.has('barabari_mock_reevaluations'), false)
      assert.strictEqual(backing.has('barabari_mock_drafts_asg-4'), false)
      assert.strictEqual(backing.has('barabari_student_draft_s1_123'), false)
      assert.strictEqual(backing.has('barabari_facilitator_read_notifications_u1'), false)

      const ranSecond = resetMod.runOneTimeTestDataReset()
      assert.strictEqual(ranSecond, false)
    } finally {
      global.window = prevWindow
      global.localStorage = prevStorage
    }
  })

  await t.test('5. Facilitator and student pages avoid dummy-data initializers and mock fallbacks in real mode', () => {
    const readFe = (relPath) =>
      fs.readFileSync(path.join(__dirname, '../../frontend/src', relPath), 'utf8')

    const evalPage = readFe('pages/facilitator/FacilitatorEvaluations.jsx')
    assert.ok(!evalPage.includes('useState(getFacilitatorEvaluations)'), 'Evaluations must not unconditionally init mock evaluations')
    assert.ok(evalPage.includes('requestIdRef'), 'Evaluations guards stale async responses')

    const batchPage = readFe('pages/facilitator/FacilitatorBatchEvaluation.jsx')
    assert.ok(!batchPage.includes("useState(assignments[3]?.id || assignments[0]?.id || 'asg-4')"), 'Batch must not default to asg-4')
    assert.ok(batchPage.includes('requestIdRef'), 'Batch guards stale async responses')

    const analyticsPage = readFe('pages/facilitator/FacilitatorAnalytics.jsx')
    assert.ok(!analyticsPage.includes('useState(getFacilitatorSubmissions)'), 'Analytics must not unconditionally init mock submissions')
    assert.ok(analyticsPage.includes('Retry'), 'Analytics exposes Retry on API failure')

    const reEvalPage = readFe('pages/facilitator/FacilitatorReEvaluation.jsx')
    assert.ok(!reEvalPage.includes('useMemo(() => getFacilitatorRubrics()'), 'ReEvaluation must not unconditionally use mock rubrics')

    const settingsPage = readFe('pages/facilitator/FacilitatorSettings.jsx')
    assert.ok(!settingsPage.includes("facilitator?.name || 'Rohan Mehta'"), 'Settings must not fall back to demo user name')

    const facApi = readFe('api/facilitatorApi.js')
    assert.ok(!facApi.includes('withFacilitatorFallback('), 'facilitatorApi must not silently fall back to mock data in real sessions')

    const submitPage = readFe('pages/student/SubmitAssignment.jsx')
    assert.ok(!submitPage.includes("useState('https://www.figma.com/proto/barabari-prototype-demo-ananya')"), 'SubmitAssignment must not prefill demo Figma URL in real mode')
  })

  await t.test('6. Accessible clickable cards handle nested controls cleanly and CourseDetails copy is updated', async () => {
    const { pathToFileURL } = require('node:url')
    const cardMod = await import(
      pathToFileURL(path.join(__dirname, '../../frontend/src/utils/interactiveCard.js')).href
    )

    const outerCard = { id: 'unit-card' }
    const nestedBtn = {
      closest: (sel) => (sel.includes('button') ? { tagName: 'BUTTON' } : null),
    }
    const plainChild = {
      closest: () => null,
    }

    const prevWindow = global.window
    global.window = { getSelection: () => ({ toString: () => '' }) }
    try {
      let activated = 0
      const props = cardMod.getInteractiveCardProps({
        onActivate: () => { activated += 1 },
        label: 'Open Unit 1',
      })
      assert.strictEqual(props.tabIndex, 0)
      assert.strictEqual(props.role, 'link')

      // Outer click triggers
      let stopped = false
      props.onClick({
        defaultPrevented: false,
        button: 0,
        target: plainChild,
        currentTarget: outerCard,
        stopPropagation: () => { stopped = true },
      })
      assert.strictEqual(activated, 1)
      assert.strictEqual(stopped, true)

      // Nested button click does NOT trigger parent card
      props.onClick({
        defaultPrevented: false,
        button: 0,
        target: nestedBtn,
        currentTarget: outerCard,
        stopPropagation: () => {},
      })
      assert.strictEqual(activated, 1)

      // Keyboard Enter and Space activate card when focused directly
      props.onKeyDown({
        key: 'Enter',
        target: outerCard,
        currentTarget: outerCard,
        preventDefault: () => {},
        stopPropagation: () => {},
      })
      assert.strictEqual(activated, 2)

      props.onKeyDown({
        key: ' ',
        target: outerCard,
        currentTarget: outerCard,
        preventDefault: () => {},
        stopPropagation: () => {},
      })
      assert.strictEqual(activated, 3)
    } finally {
      global.window = prevWindow
    }

    const courseDetails = fs.readFileSync(
      path.join(__dirname, '../../frontend/src/pages/student/CourseDetails.jsx'),
      'utf8'
    )
    assert.ok(courseDetails.includes('Explore curriculum units and their published studio assignments.'))
    assert.ok(!courseDetails.includes('Each unit contains an associated studio assignment'))
  })
})
