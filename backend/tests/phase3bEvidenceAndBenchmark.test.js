const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const zlib = require('node:zlib')

const figmaInspector = require('../services/figmaInspector')
const { parseAndNormalizeAlternativeEvidence } = require('../services/alternativeEvidenceService')
const { prepareEvaluationDraft } = require('../services/evaluationPreparer')
const { computeEvidenceRevision } = require('../services/evidenceRevisionService')
const {
  PROMPT_VERSION,
  loadBaselineConfig,
  loadBenchmarkManifest,
  loadBenchmarkFixtures,
  runBenchmarkFixture,
  runBenchmarkSuite,
} = require('../services/benchmarkHarness')

function makeTestPngBuffer(markerByte = 1) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(25)
  ihdr.writeUInt32BE(13, 0)
  ihdr.write('IHDR', 4)
  ihdr.writeUInt32BE(1, 8)
  ihdr.writeUInt32BE(1, 12)
  ihdr[16] = 8
  ihdr[17] = 6
  ihdr.writeUInt32BE(markerByte, 21)

  const idatPayload = Buffer.from([markerByte])
  const idat = Buffer.alloc(12 + idatPayload.length)
  idat.writeUInt32BE(idatPayload.length, 0)
  idat.write('IDAT', 4)
  idatPayload.copy(idat, 8)
  idat.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from('IDAT'), idatPayload])), 8 + idatPayload.length)

  const iend = Buffer.alloc(12)
  iend.writeUInt32BE(0, 0)
  iend.write('IEND', 4)
  iend.writeUInt32BE(zlib.crc32(Buffer.from('IEND')), 8)

  return Buffer.concat([sig, ihdr, idat, iend])
}

function buildMinimalZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    const compressed = zlib.deflateRawSync(raw)
    const crc = zlib.crc32(raw)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(8, 8)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(raw.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt32LE(offset, 42)

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralDir, eocd])
}

function makeMockFigmaDoc({ frames = [], editorType = 'figma', styles = {} } = {}) {
  return {
    name: 'Test Figma File',
    editorType,
    lastModified: '2026-12-01T00:00:00Z',
    version: '123',
    role: 'viewer',
    styles,
    document: {
      id: '0:0',
      name: 'Document',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          name: 'Page 1',
          type: 'CANVAS',
          flowStartingPoints: [{ nodeId: frames[0]?.id || '1:1', name: 'Start' }],
          children: frames,
        },
      ],
    },
  }
}

function makeScreenFrame(id, name, width = 375, height = 812, extra = {}) {
  return {
    id,
    name,
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width, height },
    layoutMode: 'VERTICAL',
    itemSpacing: 16,
    paddingTop: 24,
    paddingRight: 16,
    paddingBottom: 24,
    paddingLeft: 16,
    primaryAxisAlignItems: 'MIN',
    counterAxisAlignItems: 'STRETCH',
    layoutWrap: 'NO_WRAP',
    layoutSizingHorizontal: 'FIXED',
    layoutSizingVertical: 'HUG',
    constraints: { vertical: 'TOP', horizontal: 'LEFT' },
    children: [
      {
        id: `${id}-txt`,
        name: 'Heading',
        type: 'TEXT',
        characters: `${name} Title Content`,
        style: {
          fontFamily: 'Inter',
          fontWeight: 700,
          fontSize: 24,
          lineHeightPx: 32,
          letterSpacing: -0.5,
          textCase: 'TITLE',
          textAlignHorizontal: 'LEFT',
        },
        styles: { text: 'S:heading' },
        fills: [{ type: 'SOLID', color: { r: 0.06, g: 0.09, b: 0.16, a: 1 } }],
      },
      {
        id: `${id}-body`,
        name: 'Body',
        type: 'TEXT',
        characters: `${name} descriptive copy for user action`,
        style: {
          fontFamily: 'Inter',
          fontWeight: 400,
          fontSize: 14,
          lineHeightPx: 20,
          letterSpacing: 0,
        },
        fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.25, b: 0.33, a: 1 } }],
      },
    ],
    ...extra,
  }
}

describe('Phase 3B — Evidence Extraction & Offline Benchmark Suite', () => {
  it('1. renders up to 4 screens in 1 batched /v1/images call and deduplicates identical PNGs', async () => {
    const fileData = makeMockFigmaDoc({
      frames: [
        makeScreenFrame('1:1', 'Home'),
        makeScreenFrame('1:2', 'Catalog'),
        makeScreenFrame('1:3', 'Cart'),
        makeScreenFrame('1:4', 'Checkout'),
      ],
    })

    let imageApiCalls = 0
    const png1 = makeTestPngBuffer(1)
    const png2 = makeTestPngBuffer(2)
    const png3 = makeTestPngBuffer(3)
    const png4 = makeTestPngBuffer(4)

    const fetchImpl = async (url) => {
      if (url.includes('/v1/files/')) {
        return { ok: true, status: 200, json: async () => fileData }
      }
      if (url.includes('/v1/images/')) {
        imageApiCalls += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            images: {
              '1:1': 'https://img.test/1.png',
              '1:2': 'https://img.test/2.png',
              '1:3': 'https://img.test/3.png',
              '1:4': 'https://img.test/4.png',
            },
          }),
        }
      }
      const map = {
        'https://img.test/1.png': png1,
        'https://img.test/2.png': png2,
        'https://img.test/3.png': png3,
        'https://img.test/4.png': png4,
      }
      return { ok: true, status: 200, arrayBuffer: async () => map[url] }
    }

    const res = await figmaInspector.inspectFigmaDesign('https://www.figma.com/design/ABC1234567890/Test', {
      accessToken: 'figd_test_token',
      includeImages: true,
      useCache: false,
      fetchImpl,
    })

    assert.equal(res.ok, true)
    assert.equal(imageApiCalls, 1)
    assert.equal(res.renderedImages.length, 4)
    assert.equal(res.evidence.renderedImagesCount, 4)
    assert.equal(res.evidence.summary.coverageTelemetry.renderedImagesCount, 4)
    assert.equal(res.evidence.summary.coverageTelemetry.visualCoveragePartial, false)

    // Duplicate PNG bytes should be deduplicated
    const dupFetch = async (url) => {
      if (url.includes('/v1/files/')) return { ok: true, status: 200, json: async () => fileData }
      if (url.includes('/v1/images/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            images: { '1:1': 'https://img.test/a.png', '1:2': 'https://img.test/b.png' },
          }),
        }
      }
      return { ok: true, status: 200, arrayBuffer: async () => png1 }
    }
    const dupRes = await figmaInspector.inspectFigmaDesign('https://www.figma.com/design/ABC1234567890/Dup', {
      accessToken: 'figd_test_token',
      includeImages: true,
      useCache: false,
      fetchImpl: dupFetch,
    })
    assert.equal(dupRes.renderedImages.length, 1)
    assert.equal(dupRes.evidence.summary.coverageTelemetry.visualCoveragePartial, true)
  })

  it('2. selects primary screens inside SECTION wrappers and deprioritizes small/nested cards & empty templates', () => {
    const doc = {
      id: '0:0',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          type: 'CANVAS',
          name: 'Screens',
          children: [
            {
              id: 'sec-1',
              name: 'Checkout Section',
              type: 'SECTION',
              absoluteBoundingBox: { x: 0, y: 0, width: 1800, height: 1000 },
              children: [
                makeScreenFrame('scr-1', 'Mobile Home', 375, 812),
                makeScreenFrame('scr-2', 'Desktop Dashboard', 1440, 900),
              ],
            },
            {
              id: 'small-card',
              name: 'Mini Card',
              type: 'FRAME',
              absoluteBoundingBox: { x: 0, y: 0, width: 120, height: 80 },
              children: [],
            },
            {
              id: 'empty-tpl',
              name: 'Frame 1',
              type: 'FRAME',
              absoluteBoundingBox: { x: 0, y: 0, width: 375, height: 812 },
              children: [],
            },
            makeScreenFrame('scr-3', 'Mobile Profile', 390, 844),
            makeScreenFrame('scr-4', 'Mobile Settings', 390, 844),
            makeScreenFrame('scr-5', 'Extra Fifth Screen', 390, 844),
          ],
        },
      ],
    }

    const norm = figmaInspector.normalizeFigmaTree(doc, { artifactKind: 'figma_design' })
    assert.equal(norm.renderCandidateIds.length, 4)
    assert.ok(!norm.renderCandidateIds.includes('sec-1'))
    assert.ok(!norm.renderCandidateIds.includes('small-card'))
    assert.ok(!norm.renderCandidateIds.includes('empty-tpl'))
    assert.equal(norm.summary.coverageTelemetry.visualCoveragePartial, true)
    assert.ok(norm.summary.coverageTelemetry.omittedScreenCandidates.length >= 1)
  })

  it('3. handles FigJam research boards, components, layout/typography summaries, prototype metadata, and truncation telemetry', () => {
    const figjamDoc = {
      id: '0:0',
      type: 'DOCUMENT',
      children: [
        {
          id: '0:1',
          type: 'CANVAS',
          name: 'Research',
          children: [
            {
              id: 'fj-sec',
              name: 'Affinity Cluster',
              type: 'SECTION',
              absoluteBoundingBox: { x: 0, y: 0, width: 900, height: 700 },
              children: [
                { id: 'st-1', type: 'STICKY', name: 'Sticky', characters: 'Users want faster checkout' },
              ],
            },
          ],
        },
      ],
    }
    const figjamNorm = figmaInspector.normalizeFigmaTree(figjamDoc, { artifactKind: 'figjam' })
    assert.equal(figjamNorm.summary.stickyNotesCount, 1)
    assert.ok(figjamNorm.renderCandidateIds.includes('fj-sec'))

    const protoFrame = makeScreenFrame('p:1', 'Prototype Screen', 375, 812, {
      reactions: [
        {
          trigger: { type: 'ON_CLICK' },
          action: {
            type: 'NODE',
            navigation: 'NAVIGATE',
            destinationId: 'p:2',
            transition: { type: 'SMART_ANIMATE', easing: { type: 'EASE_IN_AND_OUT' }, duration: 0.3 },
          },
        },
      ],
    })
    const compFrame = makeScreenFrame('p:2', 'Target Screen', 375, 812, {
      children: [
        { id: 'c:1', name: 'PrimaryButton', type: 'COMPONENT', children: [] },
        { id: 'i:1', name: 'PrimaryButton', type: 'INSTANCE', children: [] },
      ],
    })
    const designDoc = makeMockFigmaDoc({ frames: [protoFrame, compFrame] }).document
    const designNorm = figmaInspector.normalizeFigmaTree(designDoc, {
      artifactKind: 'figma_design',
      maxItems: 6,
    })

    assert.ok(designNorm.summary.layoutSummary.autoLayoutFrameCount >= 2)
    assert.ok(designNorm.summary.layoutSummary.observedSizingModes.length >= 1)
    assert.ok(designNorm.summary.typographySummary.uniqueStylesCount >= 1)
    assert.equal(designNorm.summary.prototypeSamples[0].sourceNodeId, 'p:1')
    assert.equal(designNorm.summary.prototypeSamples[0].transitionType, 'SMART_ANIMATE')
    assert.equal(designNorm.summary.coverageTelemetry.truncated, true)
    assert.ok(designNorm.summary.coverageTelemetry.omittedNodesCount > 0)
  })

  it('4. preserves backward compatibility for legacy v1.0 plugin ZIPs, legacy caches, and appeal-scoped evaluations', async () => {
    const legacyManifest = {
      schemaVersion: '1.0',
      source: 'figma-evidence-plugin',
      pluginVersion: '1.0.0',
      extractedAt: '2026-10-01T00:00:00Z',
      metadata: {
        fileKey: 'LEGACYFILE123456',
        documentName: 'Legacy Export',
        editorType: 'figma',
      },
      evidence: {
        summary: {
          totalNodesScanned: 10,
          nodesRetained: 10,
          totalFramesCount: 2,
          meaningfulFramesCount: 2,
          autoLayoutFrameCount: 1,
          totalComponentsCount: 0,
          totalInstancesCount: 0,
          totalTextNodesCount: 2,
          nonEmptyTextCount: 2,
          prototypeConnectionCount: 0,
          uniqueColorCount: 1,
          colors: ['#000000'],
          typography: [{ fontFamily: 'Inter', fontStyle: 'Regular', fontSize: 16 }],
          textSamples: ['Legacy Heading'],
          isEmptyArtifact: false,
          truncated: false,
        },
        nodes: [],
        frames: [],
        components: [],
        prototypeConnections: [],
        screenshots: [{ fileName: 'screen-1.png', nodeId: '1:1', nodeName: 'Screen 1' }],
      },
    }

    const zipBuf = buildMinimalZip([
      { name: 'evidence.json', data: JSON.stringify(legacyManifest) },
      { name: 'screen-1.png', data: makeTestPngBuffer(9) },
    ])

    const parsed = parseAndNormalizeAlternativeEvidence({
      base64Data: zipBuf.toString('base64'),
      submissionFigmaUrl: 'https://www.figma.com/design/LEGACYFILE123456/Legacy-Export',
      uploadedBy: 'student-legacy-1',
    })

    assert.equal(parsed.normalized.ok, true)
    assert.equal(parsed.normalized.evidence.summary.coverageTelemetry.renderedImagesCount, 1)
    assert.equal(parsed.normalized.evidence.summary.layoutSummary, null)
    assert.equal(parsed.normalized.evidence.summary.typographySummary, null)

    // Appeal-scoped draft compatibility with legacy inspection object (no coverageTelemetry)
    const draft = await prepareEvaluationDraft({
      criteria: [{ criterionId: 'c1', title: 'Clarity', maxMarks: 5 }],
      submission: { designUrl: 'https://www.figma.com/design/LEGACYFILE123456/Legacy-Export' },
      assignmentTotalMarks: 5,
      assignmentTitle: 'Legacy Compatibility Check',
      inspectionResult: parsed.normalized,
      mode: 'heuristic',
    })
    assert.ok(draft.aiFeedback)
    assert.ok(typeof computeEvidenceRevision(parsed.normalized) === 'string')
  })

  it('5. executes offline benchmark manifest & fixtures without external HTTP calls or fabricated grades', async () => {
    const baseline = loadBaselineConfig()
    const manifest = loadBenchmarkManifest()
    const fixtures = loadBenchmarkFixtures()

    assert.equal(baseline.baselineId, 'phase3b-baseline-v1')
    assert.equal(manifest.totalPlannedSamples, 35)
    assert.equal(manifest.samples.length, 35)
    assert.ok(fixtures.length >= 3)

    const originalFetch = globalThis.fetch
    let externalFetchCount = 0
    globalThis.fetch = async () => {
      externalFetchCount += 1
      throw new Error('Offline benchmark must not make external fetch calls')
    }

    try {
      const suite = await runBenchmarkSuite()
      assert.equal(suite.offlineOnly, true)
      assert.equal(suite.promptVersion, PROMPT_VERSION)
      assert.equal(suite.executedCount, fixtures.length)
      assert.equal(externalFetchCount, 0)

      for (const item of suite.results) {
        assert.equal(item.labelled, false)
        assert.equal(item.groundTruthMarks, null)
        assert.ok(item.evidenceRevision.startsWith('rev-'))
      }

      const single = await runBenchmarkFixture(fixtures[2])
      assert.equal(single.fixtureId, 'bm-high-01')
      assert.equal(single.inspectionState, 'VERIFIED_CONTENT')
    } finally {
      globalThis.fetch = originalFetch
    }

    // Payload size measurement comparison (enriched summary stays compact vs 14 MiB / 22 MB limits)
    const richDoc = makeMockFigmaDoc({
      frames: [
        makeScreenFrame('s:1', 'Screen 1'),
        makeScreenFrame('s:2', 'Screen 2'),
        makeScreenFrame('s:3', 'Screen 3'),
        makeScreenFrame('s:4', 'Screen 4'),
      ],
    }).document
    const richNorm = figmaInspector.normalizeFigmaTree(richDoc, { artifactKind: 'figma_design' })
    const afterBytes = Buffer.byteLength(JSON.stringify(richNorm.summary), 'utf8')
    const baselineSummaryCopy = { ...richNorm.summary }
    delete baselineSummaryCopy.layoutSummary
    delete baselineSummaryCopy.typographySummary
    delete baselineSummaryCopy.coverageTelemetry
    const beforeBytes = Buffer.byteLength(JSON.stringify(baselineSummaryCopy), 'utf8')
    assert.ok(afterBytes > beforeBytes)
    assert.ok(afterBytes < 100 * 1024, `Enriched summary (${afterBytes} bytes) must stay compact`)
  })
})
