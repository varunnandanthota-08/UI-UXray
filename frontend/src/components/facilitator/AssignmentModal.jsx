import React, { useState, useEffect, useCallback, useRef } from 'react';
import Button from '../ui/Button';
import Badge from '../ui/Badge';
import RubricModal from './RubricModal';
import { rubricApi } from '../../api/rubricApi';
import { 
  X, 
  Plus, 
  Trash2, 
  Calendar, 
  Award, 
  CheckCircle2, 
  BookOpen, 
  Layers,
  HelpCircle,
  AlertCircle,
  Sliders
} from 'lucide-react';
import { CANONICAL_COURSES } from '../../data/curriculum';

export const AssignmentModal = ({
  isOpen,
  onClose,
  onSave,
  assignment = null // If provided, we are editing; otherwise creating
}) => {
  const isEditing = !!assignment;

  // Form State
  const [courseId, setCourseId] = useState('course-uiux-101');
  const [unitId, setUnitId] = useState('unit-4');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [phase, setPhase] = useState('Phase 2 • Interactive Prototyping');
  const [sprint, setSprint] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [maxScore, setMaxScore] = useState(20);
  const [status, setStatus] = useState('DRAFT');
  const [submissionInstructions, setSubmissionInstructions] = useState('');
  const [figmaGuidance, setFigmaGuidance] = useState('');
  const [requirements, setRequirements] = useState([
    { id: 'req-1', title: '', description: '', required: true }
  ]);
  const [errors, setErrors] = useState({});
  const [submitError, setSubmitError] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const modalRef = useRef(null);
  const previousFocusRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const isDirtyRef = useRef(false);
  const showDiscardConfirmRef = useRef(false);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    isSubmittingRef.current = isSubmitting;
    isDirtyRef.current = isDirty;
    showDiscardConfirmRef.current = showDiscardConfirm;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current = document.activeElement;
    const focusTimer = setTimeout(() => {
      const firstFocusable = modalRef.current?.querySelector('input, select, textarea, button');
      firstFocusable?.focus();
    }, 0);

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSubmittingRef.current) {
        if (showDiscardConfirmRef.current) {
          setShowDiscardConfirm(false);
          return;
        }
        if (isDirtyRef.current) {
          setShowDiscardConfirm(true);
          return;
        }
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && modalRef.current) {
        const focusables = modalRef.current.querySelectorAll(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [isOpen]);

  // Rubric selection & inline creation state
  const [rubricMode, setRubricMode] = useState('existing'); // 'existing' | 'new'
  const [rubrics, setRubrics] = useState([]);
  const [rubricsLoading, setRubricsLoading] = useState(false);
  const [rubricsError, setRubricsError] = useState(null);
  const [selectedRubricId, setSelectedRubricId] = useState('');
  const [newlyCreatedRubricId, setNewlyCreatedRubricId] = useState('');
  const [isCreateRubricOpen, setIsCreateRubricOpen] = useState(false);

  const loadRubrics = useCallback(async () => {
    setRubricsLoading(true);
    setRubricsError(null);
    try {
      const list = await rubricApi.getRubrics();
      const normalized = Array.isArray(list) ? list : [];
      setRubrics(normalized);
      if (assignment && !assignment.rubricId) {
        const linked = normalized.find((r) => r.assignmentId === assignment.id);
        if (linked) setSelectedRubricId(linked.id);
      }
    } catch (err) {
      setRubricsError(err?.userFriendlyMessage || err?.message || 'Unable to load saved rubrics.');
    } finally {
      setRubricsLoading(false);
    }
  }, [assignment]);

  // Populate data if editing
  useEffect(() => {
    if (!isOpen) return;
    if (assignment) {
      setCourseId(assignment.courseId || 'course-uiux-101');
      setUnitId(assignment.unitId || 'unit-4');
      setTitle(assignment.title || '');
      setDescription(assignment.description || '');
      setPhase(assignment.phase || 'Phase 2 • Interactive Prototyping');
      setSprint(assignment.sprint || '');
      setDueDate(assignment.dueDate || '');
      setMaxScore(assignment.maxScore || 20);
      setStatus(assignment.status || 'DRAFT');
      setSubmissionInstructions(assignment.submissionInstructions || '');
      setFigmaGuidance(assignment.figmaGuidance || '');
      setRequirements(
        assignment.requirements && assignment.requirements.length > 0
          ? assignment.requirements
          : [{ id: 'req-1', title: '', description: '', required: true }]
      );
      setSelectedRubricId(assignment.rubricId || '');
    } else {
      // Defaults for new assignment
      setCourseId('course-uiux-101');
      setUnitId('unit-4');
      setTitle('');
      setDescription('');
      setPhase('Phase 2 • Interactive Prototyping');
      setSprint('Sprint 07');
      setDueDate('2026-10-30');
      setMaxScore(20);
      setStatus('DRAFT');
      setSubmissionInstructions('Provide view or edit access to your Figma project file with active starting flow.');
      setFigmaGuidance('Starting frame must be titled [START-FLOW]. Zero detached components allowed.');
      setRequirements([
        { id: `req-${Date.now()}-1`, title: 'Primary Flow Screens Frame', description: 'At least 4 screens organized into a clean Auto-Layout flow.', required: true },
        { id: `req-${Date.now()}-2`, title: 'Interactive Prototype Connections', description: 'Smart-animate easing applied between interactive states.', required: true }
      ]);
      setSelectedRubricId('');
    }
    setRubricMode('existing');
    setNewlyCreatedRubricId('');
    setIsCreateRubricOpen(false);
    setErrors({});
    setSubmitError(null);
    setIsSubmitting(false);
    setIsDirty(false);
    setShowDiscardConfirm(false);
    loadRubrics();
  }, [assignment, isOpen, loadRubrics]);

  if (!isOpen) return null;

  const currentCourse = CANONICAL_COURSES.find(c => c.id === courseId) || CANONICAL_COURSES[0];
  const units = currentCourse.units || [];

  // Requirements handlers
  const handleAddRequirement = () => {
    setIsDirty(true);
    setShowDiscardConfirm(false);
    setRequirements([
      ...requirements,
      { id: `req-${Date.now()}`, title: '', description: '', required: true }
    ]);
  };

  const handleUpdateRequirement = (index, field, value) => {
    setIsDirty(true);
    setShowDiscardConfirm(false);
    const updated = [...requirements];
    updated[index] = { ...updated[index], [field]: value };
    setRequirements(updated);
  };

  const handleRemoveRequirement = (index) => {
    if (requirements.length <= 1) return;
    setIsDirty(true);
    setShowDiscardConfirm(false);
    setRequirements(requirements.filter((_, i) => i !== index));
  };

  const handleAttemptClose = () => {
    if (isSubmitting) return;
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  };

  const handleConfirmDiscard = () => {
    setShowDiscardConfirm(false);
    setIsDirty(false);
    onClose();
  };

  const validate = () => {
    const newErrors = {};
    if (!title.trim()) newErrors.title = 'Assignment title is required.';
    if (!description.trim()) newErrors.description = 'Assignment description is required.';
    if (!dueDate) newErrors.dueDate = 'Due date is required.';
    if (!maxScore || Number(maxScore) <= 0) newErrors.maxScore = 'Max marks must be greater than 0.';
    
    // Check if at least one requirement has a title
    const validReqs = requirements.filter(r => r.title.trim());
    if (validReqs.length === 0) {
      newErrors.requirements = 'At least one deliverable requirement is required.';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const selectedRubric = rubrics.find((r) => r.id === selectedRubricId) || null;

  const handleInlineRubricSave = async (rubricPayload) => {
    const savedRubric = await rubricApi.createRubric(rubricPayload);
    setRubrics((prev) => [savedRubric, ...prev.filter((r) => r.id !== savedRubric.id)]);
    setSelectedRubricId(savedRubric.id);
    setNewlyCreatedRubricId(savedRubric.id);
    setRubricMode('existing');
    setIsDirty(true);
    return savedRubric;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!validate()) return;

    const selectedUnit = units.find(u => u.id === unitId) || units[0];

    const payload = {
      courseId,
      courseTitle: currentCourse.title,
      cohort: currentCourse.cohort || 'Cohort 4',
      unitId,
      unitNumber: selectedUnit.unitNumber,
      unitTitle: selectedUnit.title,
      title: title.trim(),
      description: description.trim(),
      phase: selectedUnit.phase || phase.trim(),
      sprint: sprint.trim() || 'Sprint 07',
      dueDate,
      maxScore: Number(maxScore),
      status,
      rubricId: selectedRubricId || null,
      submissionInstructions: submissionInstructions.trim(),
      figmaGuidance: figmaGuidance.trim(),
      requirements: requirements.filter(r => r.title.trim())
    };

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onSave(payload);
      setIsDirty(false);
      setShowDiscardConfirm(false);
      onClose();
    } catch (err) {
      setSubmitError(err?.userFriendlyMessage || err?.message || 'Failed to save assignment. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) handleAttemptClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-200"
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="assignment-modal-title"
        className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-3xl my-6 overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-brand-border flex items-center justify-between bg-[#FCFCFA]">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2.5 py-0.5 rounded-full">
                {isEditing ? 'EDIT ASSIGNMENT' : 'NEW ASSIGNMENT'}
              </span>
              <span className="text-xs text-brand-text-secondary">
                Course: {currentCourse.title}
              </span>
            </div>
            <h2 id="assignment-modal-title" className="text-lg md:text-xl font-bold text-brand-text-primary tracking-tight">
              {isEditing ? `Edit Assignment: ${assignment?.title}` : 'Create Studio Assignment'}
            </h2>
          </div>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleAttemptClose}
            aria-label="Close assignment dialog"
            className="p-2 rounded-xl text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F0F0EB] transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body / Scrollable Form */}
        <form
          onSubmit={handleSubmit}
          onChangeCapture={() => {
            setIsDirty(true);
            if (showDiscardConfirm) setShowDiscardConfirm(false);
          }}
          className="p-4 sm:p-5 md:p-6 space-y-4 sm:space-y-5 overflow-y-auto flex-1 text-xs"
        >
          {/* Section 1: Course Hierarchy & Unit Mapping */}
          <div className="space-y-3 pb-4 border-b border-brand-border/60">
            <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
              <Layers className="w-3.5 h-3.5" />
              <span>Course Hierarchy (Course → Unit)</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block">
                  Course
                </label>
                <select
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                >
                  {CANONICAL_COURSES.map(c => (
                    <option key={c.id} value={c.id}>{c.title} ({c.cohort})</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block">
                  Curriculum Unit
                </label>
                <select
                  value={unitId}
                  onChange={(e) => setUnitId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                >
                  {units.map(u => (
                    <option key={u.id} value={u.id}>Unit 0{u.unitNumber}: {u.title}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Section 2: Assignment Specifications */}
          <div className="space-y-4 pb-4 border-b border-brand-border/60">
            <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
              <BookOpen className="w-3.5 h-3.5" />
              <span>Assignment Specifications</span>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-brand-text-primary block">
                Assignment Title <span className="text-brand-error">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. One Clickable Prototype with Motion"
                className={`w-full px-3.5 py-2.5 rounded-xl border ${errors.title ? 'border-brand-error bg-red-50/20' : 'border-brand-border bg-[#FBFBFA]'} text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium`}
              />
              {errors.title && (
                <p className="text-[11px] text-brand-error flex items-center gap-1 mt-0.5">
                  <AlertCircle className="w-3 h-3" /> {errors.title}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-brand-text-primary block">
                Description & Brief <span className="text-brand-error">*</span>
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="Detailed explanation of the student learning outcomes, user scenario, and studio constraints."
                className={`w-full px-3.5 py-2.5 rounded-xl border ${errors.description ? 'border-brand-error bg-red-50/20' : 'border-brand-border bg-[#FBFBFA]'} text-brand-text-primary focus:outline-none focus:border-brand-blue font-normal leading-relaxed`}
              />
              {errors.description && (
                <p className="text-[11px] text-brand-error flex items-center gap-1 mt-0.5">
                  <AlertCircle className="w-3 h-3" /> {errors.description}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-brand-text-secondary" />
                  Due Date <span className="text-brand-error">*</span>
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl border ${errors.dueDate ? 'border-brand-error bg-red-50/20' : 'border-brand-border bg-[#FBFBFA]'} text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium`}
                />
                {errors.dueDate && (
                  <p className="text-[11px] text-brand-error mt-0.5">{errors.dueDate}</p>
                )}
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block flex items-center gap-1">
                  <Award className="w-3.5 h-3.5 text-brand-text-secondary" />
                  Max Marks <span className="text-brand-error">*</span>
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={maxScore}
                  onChange={(e) => setMaxScore(e.target.value)}
                  className={`w-full px-3 py-2 rounded-xl border ${errors.maxScore ? 'border-brand-error' : 'border-brand-border bg-[#FBFBFA]'} text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium`}
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block">
                  Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                >
                  <option value="DRAFT">Draft (Hidden from students)</option>
                  <option value="PUBLISHED">Published (Open for submission)</option>
                  <option value="CLOSED">Closed (Archived)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Section 3: Deliverables & Requirements */}
          <div className="space-y-3 pb-4 border-b border-brand-border/60">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Student Deliverables / Requirements</span>
                </div>
                <p className="text-[11px] text-brand-text-secondary mt-0.5">
                  Specify what artifacts the student must produce. (Natural order without rubric weight sorting).
                </p>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddRequirement}
                icon={Plus}
              >
                Add Deliverable
              </Button>
            </div>

            {errors.requirements && (
              <p className="text-[11px] text-brand-error flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {errors.requirements}
              </p>
            )}

            <div className="space-y-2.5">
              {requirements.map((req, idx) => (
                <div
                  key={req.id || idx}
                  className="p-3 bg-[#FBFBFA] rounded-2xl border border-brand-border/80 flex items-start gap-3"
                >
                  <div className="w-6 h-6 rounded-full bg-brand-blue-light text-brand-blue font-bold flex items-center justify-center shrink-0 mt-1 text-[11px]">
                    {idx + 1}
                  </div>

                  <div className="flex-1 space-y-2">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        type="text"
                        value={req.title}
                        onChange={(e) => handleUpdateRequirement(idx, 'title', e.target.value)}
                        placeholder="Deliverable Title (e.g. Interactive Prototype Flow)"
                        className="flex-1 px-3 py-1.5 rounded-lg border border-brand-border bg-white text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                      />

                      <label className="flex items-center gap-1.5 cursor-pointer select-none text-[11px] text-brand-text-secondary shrink-0">
                        <input
                          type="checkbox"
                          checked={req.required}
                          onChange={(e) => handleUpdateRequirement(idx, 'required', e.target.checked)}
                          className="rounded text-brand-blue focus:ring-brand-blue"
                        />
                        <span>Mandatory item</span>
                      </label>
                    </div>

                    <textarea
                      value={req.description}
                      onChange={(e) => handleUpdateRequirement(idx, 'description', e.target.value)}
                      rows={1}
                      placeholder="Guidance on deliverables (e.g. 5 connected screens with transitions)"
                      className="w-full px-3 py-1.5 rounded-lg border border-brand-border bg-white text-brand-text-primary focus:outline-none focus:border-brand-blue text-[11px]"
                    />
                  </div>

                  {requirements.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveRequirement(idx)}
                      className="p-1.5 text-brand-text-secondary hover:text-brand-error rounded-lg hover:bg-red-50 transition-colors"
                      title="Remove deliverable"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Section 4: Evaluation Rubric Selection or Inline Creation */}
          <div className="space-y-4 pb-4 border-b border-brand-border/60">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Evaluation Rubric</span>
                </div>
                <p className="text-[11px] text-brand-text-secondary mt-0.5">
                  Attach a reusable rubric from your library or create a new rubric right here.
                </p>
              </div>

              <div className="inline-flex items-center bg-[#F4F4F0] p-1 rounded-xl shrink-0">
                <button
                  type="button"
                  onClick={() => setRubricMode('existing')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    rubricMode === 'existing'
                      ? 'bg-white text-brand-text-primary shadow-2xs'
                      : 'text-brand-text-secondary hover:text-brand-text-primary'
                  }`}
                >
                  Use Existing Rubric
                </button>
                <button
                  type="button"
                  onClick={() => setRubricMode('new')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    rubricMode === 'new'
                      ? 'bg-white text-brand-text-primary shadow-2xs'
                      : 'text-brand-text-secondary hover:text-brand-text-primary'
                  }`}
                >
                  Create New Rubric
                </button>
              </div>
            </div>

            {rubricMode === 'existing' ? (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                  <select
                    value={selectedRubricId}
                    onChange={(e) => setSelectedRubricId(e.target.value)}
                    aria-label="Select saved rubric"
                    disabled={rubricsLoading}
                    className="flex-1 px-3.5 py-2.5 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                  >
                    <option value="">
                      {rubricsLoading ? 'Loading saved rubrics...' : 'No rubric selected (optional)'}
                    </option>
                    {rubrics.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title} ({r.totalMarks || 20} Marks • {r.criteria?.length || 0} criteria)
                      </option>
                    ))}
                  </select>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    icon={Plus}
                    onClick={() => setIsCreateRubricOpen(true)}
                    className="shrink-0 whitespace-nowrap"
                  >
                    Create New Rubric
                  </Button>
                </div>

                {rubricsError && (
                  <div className="p-2.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-[11px] flex items-center justify-between gap-2">
                    <span>{rubricsError}</span>
                    <button type="button" onClick={loadRubrics} className="font-bold underline">
                      Retry
                    </button>
                  </div>
                )}

                {!rubricsLoading && !rubricsError && rubrics.length === 0 && (
                  <div className="p-4 rounded-2xl border border-dashed border-brand-border bg-[#FBFBFA] text-center space-y-2">
                    <p className="text-xs font-semibold text-brand-text-primary">
                      No saved rubrics in your library yet
                    </p>
                    <p className="text-[11px] text-brand-text-secondary">
                      Create a reusable rubric now and it will automatically be selected for this assignment.
                    </p>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      icon={Plus}
                      onClick={() => setIsCreateRubricOpen(true)}
                    >
                      Create New Rubric
                    </Button>
                  </div>
                )}

                {selectedRubric && (
                  <div className="p-4 rounded-2xl border border-brand-blue/25 bg-brand-blue-light/25 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-xs font-bold text-brand-text-primary">
                            {selectedRubric.title}
                          </h4>
                          {selectedRubric.id === newlyCreatedRubricId && (
                            <Badge variant="success" size="sm">
                              Created & Selected
                            </Badge>
                          )}
                        </div>
                        {selectedRubric.description && (
                          <p className="text-[11px] text-brand-text-secondary mt-0.5 leading-relaxed">
                            {selectedRubric.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[11px] font-bold text-brand-blue bg-white px-2.5 py-1 rounded-lg border border-brand-border shrink-0">
                        <span>{selectedRubric.totalMarks || 20} Marks</span>
                        <span>•</span>
                        <span>{selectedRubric.totalWeightage || 100}% Weightage</span>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                        Criteria ({selectedRubric.criteria?.length || 0})
                      </span>
                      <div className="space-y-1.5">
                        {(selectedRubric.criteria || []).map((crit, idx) => (
                          <div
                            key={crit.id || crit._id || idx}
                            className="p-2.5 rounded-xl bg-white border border-brand-border/80 flex items-start justify-between gap-3"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-brand-text-primary">
                                {idx + 1}. {crit.name}
                              </p>
                              {crit.description && (
                                <p className="text-[11px] text-brand-text-secondary mt-0.5 leading-snug">
                                  {crit.description}
                                </p>
                              )}
                            </div>
                            <span className="text-[11px] font-bold text-brand-blue whitespace-nowrap shrink-0">
                              {crit.maxMarks ?? crit.marks ?? 5}m ({crit.weightage !== undefined ? `${crit.weightage}%` : crit.weight || '0%'})
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-2xl border border-brand-border bg-[#FBFBFA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-xs font-bold text-brand-text-primary">
                    Build a New Reusable Rubric
                  </p>
                  <p className="text-[11px] text-brand-text-secondary leading-relaxed">
                    Define criteria, descriptions, maximum marks, and weightage. Saving automatically adds it to your rubric library and selects it here.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={Plus}
                  onClick={() => setIsCreateRubricOpen(true)}
                  className="shrink-0 whitespace-nowrap"
                >
                  Create New Rubric
                </Button>
              </div>
            )}
          </div>

          {/* Section 5: Submission Instructions & Figma Guidance */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
              <HelpCircle className="w-3.5 h-3.5" />
              <span>Submission Guidelines & Tool Guidance</span>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-brand-text-primary block">
                General Submission Instructions
              </label>
              <textarea
                value={submissionInstructions}
                onChange={(e) => setSubmissionInstructions(e.target.value)}
                rows={2}
                placeholder="e.g. Provide view or edit access to your Figma project file with active starting flow."
                className="w-full px-3.5 py-2.5 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-brand-text-primary block">
                Optional Figma / FigJam Specific Guidance
              </label>
              <input
                type="text"
                value={figmaGuidance}
                onChange={(e) => setFigmaGuidance(e.target.value)}
                placeholder="e.g. Starting frame must be titled [START-PROTOTYPE]. Auto-Layout required."
                className="w-full px-3.5 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue"
              />
            </div>
          </div>

          {submitError && (
            <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          {showDiscardConfirm && (
            <div
              role="alertdialog"
              aria-label="Unsaved assignment changes"
              className="p-3 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-2"
            >
              <span className="font-semibold">You have unsaved changes. Discard them?</span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowDiscardConfirm(false)}
                >
                  Keep Editing
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  onClick={handleConfirmDiscard}
                >
                  Discard
                </Button>
              </div>
            </div>
          )}

          {/* Modal Footer Actions */}
          <div className="pt-4 border-t border-brand-border flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="md"
              onClick={handleAttemptClose}
              disabled={isSubmitting}
            >
              Cancel
            </Button>

            <div className="flex items-center gap-3">
              <Button
                type="submit"
                variant="primary"
                size="md"
                isLoading={isSubmitting}
                disabled={isSubmitting}
                className="font-bold shadow-sm"
              >
                {isEditing ? 'Save Changes' : 'Create Assignment'}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>

    {/* Inline Create New Rubric Modal */}
    <RubricModal
      isOpen={isCreateRubricOpen}
      onClose={() => setIsCreateRubricOpen(false)}
      onSave={handleInlineRubricSave}
      hideAssignmentLinkage={true}
      defaultMaxMarks={maxScore}
      submitLabel="Save & Select Rubric"
    />
    </>
  );
};

export default AssignmentModal;
