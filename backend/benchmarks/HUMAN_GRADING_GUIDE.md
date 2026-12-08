# Independent Human Grading Guide (Phase 3E)

## 1. Blind Grading Rules
1. **Do NOT inspect AI-generated marks, AI feedback, or synthetic expected labels** before completing your independent review.
2. **Do NOT modify or save benchmark annotations into the live MongoDB academic database.** All annotations stay in offline JSON/CSV files under `backend/benchmarks/`.
3. **Never convert unassessable criteria to `0`:**
   - If evidence is inaccessible, truncated, or unavailable, set `assessable: false` and `awardedMarks: null`.
   - Use `0` **only** when the artifact is verified empty (`VERIFIED_EMPTY`) or the required work is demonstrably absent/unmet.

## 2. Step-by-Step Review Workflow
1. Open the sanitized fixture in `backend/benchmarks/fixtures/sample-fixtures.json` (inspect `assignment`, `rubric`, `submission`, and `figmaInspection` metadata/screenshots — ignore `syntheticExpectedClassification`).
2. Record your `reviewerId`, `reviewedAt` (ISO-8601), `rubricVersion`, and `evidenceRevision`.
3. For each rubric criterion:
   - Determine `assessable` (`true` or `false`).
   - Award `awardedMarks` strictly matching the rubric's `maxMarks` and `scoringPrecision` (`integer`, `half`, or `decimal`), or `null` if `assessable: false`.
   - Cite specific `evidenceRefs` (frame IDs, node IDs, or screenshot names) and write a concise `rationale`.
4. Set `totalMarks` equal to the exact sum of assessable criterion marks (or `null` if any required criterion is unassessable).
5. Classify `relevanceStatus` (`RELEVANT`, `PARTIALLY_RELEVANT`, `UNRELATED`, `UNABLE_TO_DETERMINE`) and `completionStatus` (`COMPLETED`, `PARTIALLY_COMPLETED`, `NOT_STARTED`, `UNABLE_TO_ASSESS`).
6. List `mandatoryDeliverables` (`PRESENT`, `PARTIAL`, `MISSING`, `UNVERIFIED`) and any `unsupportedOrUnverifiedRequirements`.

## 3. Dual-Reviewer Adjudication
- When two reviewers grade the same sample, preserve both `reviewers[]` entries without overwriting either.
- Never silently average incompatible scores (e.g., `2` vs `8` or `null` vs `5`).
- If total marks differ by > 1 mark or relevance/completion labels disagree, record `adjudication.required: true`, document `disagreementNotes`, and have an adjudicator set `adjudication.reference*` explicitly.
