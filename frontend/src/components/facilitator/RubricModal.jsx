import React, { useState, useEffect, useRef } from 'react';
import Button from '../ui/Button';
import { 
  X, 
  Plus, 
  Trash2, 
  Award, 
  CheckCircle2, 
  BookOpen, 
  Layers, 
  AlertCircle, 
  ArrowUp, 
  ArrowDown,
  Sliders,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { assignmentApi } from '../../api/assignmentApi';
import { CANONICAL_COURSES } from '../../data/curriculum';

export const RubricModal = ({
  isOpen,
  onClose,
  onSave,
  rubric = null,
  hideAssignmentLinkage = false,
  defaultMaxMarks = null,
  submitLabel = null
}) => {
  const isEditing = !!rubric;

  // Form State
  const [title, setTitle] = useState('');
  const [courseId, setCourseId] = useState('course-uiux-101');
  const [unitId, setUnitId] = useState('unit-4');
  const [assignmentId, setAssignmentId] = useState('');
  const [description, setDescription] = useState('');
  const [totalMarks, setTotalMarks] = useState(20);
  const [status, setStatus] = useState('PUBLISHED');
  const [expandedCriteria, setExpandedCriteria] = useState({});
  const [criteria, setCriteria] = useState([
    {
      id: 'crit-1',
      name: '',
      description: '',
      marks: 10,
      weightage: 50,
      weight: '50%',
      descriptors: [
        { level: 'Exemplary', scoreRange: '9-10', text: '' },
        { level: 'Proficient', scoreRange: '6-8', text: '' },
        { level: 'Developing', scoreRange: '1-5', text: '' }
      ]
    }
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
  const [assignments, setAssignments] = useState([]);

  useEffect(() => {
    if (hideAssignmentLinkage || !isOpen) return;
    let isMounted = true;
    assignmentApi.getAssignments().then(data => {
      if (isMounted && Array.isArray(data)) setAssignments(data);
    }).catch(() => {});
    return () => { isMounted = false; };
  }, [hideAssignmentLinkage, isOpen]);

  const currentCourse = CANONICAL_COURSES.find(c => c.id === courseId) || CANONICAL_COURSES[0];
  const units = currentCourse.units || [];

  // Filter assignments matching selected course and unit
  const eligibleAssignments = assignments.filter(a => a.courseId === courseId && a.unitId === unitId);

  useEffect(() => {
    if (!isOpen) return;
    if (rubric) {
      setTitle(rubric.title || '');
      setCourseId(rubric.courseId || 'course-uiux-101');
      setUnitId(rubric.unitId || 'unit-4');
      setAssignmentId(rubric.assignmentId || '');
      setDescription(rubric.description || '');
      setTotalMarks(rubric.totalMarks || 20);
      setStatus(rubric.status || 'PUBLISHED');
      setCriteria(
        rubric.criteria && rubric.criteria.length > 0
          ? rubric.criteria.map((c, idx) => {
              const m = Number(c.marks ?? c.maxMarks ?? 5);
              const w = c.weightage !== undefined
                ? Number(c.weightage)
                : (c.weight ? Number(String(c.weight).replace('%', '')) : Math.round((m / (Number(rubric.totalMarks) || 20)) * 100));
              return {
                ...c,
                id: c.id || c._id || `crit-${idx + 1}`,
                marks: m,
                weightage: Number.isFinite(w) ? w : 0,
                weight: `${Number.isFinite(w) ? w : 0}%`,
              };
            })
          : [
              {
                id: 'crit-1',
                name: '',
                description: '',
                marks: 10,
                weightage: 100,
                weight: '100%',
                descriptors: [
                  { level: 'Exemplary', scoreRange: '9-10', text: '' },
                  { level: 'Proficient', scoreRange: '6-8', text: '' },
                  { level: 'Developing', scoreRange: '1-5', text: '' }
                ]
              }
            ]
      );
    } else {
      const targetMarks = Number(defaultMaxMarks) > 0 ? Number(defaultMaxMarks) : 20;
      const halfA = Math.ceil(targetMarks / 2);
      const halfB = Math.max(1, targetMarks - halfA);
      setTitle('');
      setCourseId('course-uiux-101');
      setUnitId('unit-4');
      setAssignmentId('');
      setDescription(hideAssignmentLinkage ? '' : 'Assessment framework evaluating core student deliverables and execution polish.');
      setTotalMarks(targetMarks);
      setStatus('PUBLISHED');
      setCriteria([
        {
          id: `crit-${Date.now()}-1`,
          name: hideAssignmentLinkage ? '' : 'Core Workflow & Functional Execution',
          description: hideAssignmentLinkage ? '' : 'Completeness of primary deliverables with proper visual hierarchy.',
          marks: halfA,
          weightage: 50,
          weight: '50%',
          descriptors: [
            { level: 'Exemplary', scoreRange: `${Math.max(1, halfA - 1)}-${halfA}`, text: 'Flawless execution addressing all user scenarios with high polish.' },
            { level: 'Proficient', scoreRange: `${Math.max(1, Math.floor(halfA * 0.6))}-${Math.max(1, halfA - 2)}`, text: 'Meets main requirements with minor interaction gaps.' },
            { level: 'Developing', scoreRange: `1-${Math.max(1, Math.floor(halfA * 0.5))}`, text: 'Missing core deliverables or noticeable visual errors.' }
          ]
        },
        {
          id: `crit-${Date.now()}-2`,
          name: hideAssignmentLinkage ? '' : 'Visual Rigor & Auto-Layout Discipline',
          description: hideAssignmentLinkage ? '' : 'Design token structure, spacing consistency, and responsive auto-layout.',
          marks: halfB,
          weightage: 50,
          weight: '50%',
          descriptors: [
            { level: 'Exemplary', scoreRange: `${Math.max(1, halfB - 1)}-${halfB}`, text: 'Systematic auto-layout with zero detached elements.' },
            { level: 'Proficient', scoreRange: `${Math.max(1, Math.floor(halfB * 0.6))}-${Math.max(1, halfB - 2)}`, text: 'Consistent spacing with minor fixed-width frames.' },
            { level: 'Developing', scoreRange: `1-${Math.max(1, Math.floor(halfB * 0.5))}`, text: 'Unstructured layers and inconsistent type scale.' }
          ]
        }
      ]);
    }
    setErrors({});
    setSubmitError(null);
    setIsSubmitting(false);
    setIsDirty(false);
    setShowDiscardConfirm(false);
  }, [rubric, isOpen, hideAssignmentLinkage, defaultMaxMarks]);

  if (!isOpen) return null;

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

  // Criteria actions
  const handleAddCriterion = () => {
    setIsDirty(true);
    setShowDiscardConfirm(false);
    const newCrit = {
      id: `crit-${Date.now()}`,
      name: '',
      description: '',
      marks: 5,
      weightage: 0,
      weight: '0%',
      descriptors: [
        { level: 'Exemplary', scoreRange: '5', text: '' },
        { level: 'Proficient', scoreRange: '3-4', text: '' },
        { level: 'Developing', scoreRange: '1-2', text: '' }
      ]
    };
    setCriteria([...criteria, newCrit]);
  };

  const handleUpdateCriterion = (index, field, value) => {
    const updated = [...criteria];
    updated[index] = { ...updated[index], [field]: value };

    if (field === 'weightage') {
      const numWeight = Number(value);
      updated[index].weight = `${Number.isFinite(numWeight) ? numWeight : 0}%`;
    }

    setCriteria(updated);
  };

  const handleBalanceWeights = () => {
    const totalM = criteria.reduce((sum, c) => sum + (Number(c.marks) > 0 ? Number(c.marks) : 0), 0);
    if (criteria.length === 0) return;

    let running = 0;
    const balanced = criteria.map((c, idx) => {
      let w;
      if (idx === criteria.length - 1) {
        w = Math.max(0, Number((100 - running).toFixed(2)));
      } else if (totalM > 0) {
        w = Math.round(((Number(c.marks) || 0) / totalM) * 100);
        running += w;
      } else {
        w = Math.round(100 / criteria.length);
        running += w;
      }
      return {
        ...c,
        weightage: w,
        weight: `${w}%`,
      };
    });
    setCriteria(balanced);
    setTotalMarks(totalM > 0 ? totalM : totalMarks);
  };

  const handleUpdateDescriptor = (critIndex, descIndex, field, value) => {
    const updated = [...criteria];
    const updatedDescriptors = [...(updated[critIndex].descriptors || [])];
    updatedDescriptors[descIndex] = { ...updatedDescriptors[descIndex], [field]: value };
    updated[critIndex] = { ...updated[critIndex], descriptors: updatedDescriptors };
    setCriteria(updated);
  };

  const handleRemoveCriterion = (index) => {
    if (criteria.length <= 1) return;
    setCriteria(criteria.filter((_, i) => i !== index));
  };

  const handleMoveCriterion = (index, direction) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= criteria.length) return;
    const updated = [...criteria];
    const temp = updated[index];
    updated[index] = updated[targetIndex];
    updated[targetIndex] = temp;
    setCriteria(updated);
  };

  const toggleExpand = (id) => {
    setExpandedCriteria(prev => ({ ...prev, [id]: !prev[id] }));
  };

  // Calculations & reconciliation
  const sumOfCriterionMarks = criteria.reduce((sum, c) => sum + (Number(c.marks) || 0), 0);
  const sumOfWeightage = criteria.reduce((sum, c) => sum + (Number(c.weightage) || 0), 0);
  const marksDifference = Number(totalMarks) - sumOfCriterionMarks;
  const isWeightageValid = Math.abs(sumOfWeightage - 100) <= 0.01;

  const validate = () => {
    const newErrors = {};
    if (!title.trim()) newErrors.title = 'Rubric name is required.';
    if (!totalMarks || !Number.isFinite(Number(totalMarks)) || Number(totalMarks) <= 0) {
      newErrors.totalMarks = 'Total marks must be a positive number.';
    }

    if (!criteria || criteria.length === 0) {
      newErrors.criteria = 'At least one rubric criterion is required.';
    } else {
      for (let i = 0; i < criteria.length; i += 1) {
        const c = criteria[i];
        const m = Number(c.marks);
        const w = Number(c.weightage);
        if (!c.name || !c.name.trim()) {
          newErrors.criteria = `Criterion #${i + 1} name is required.`;
          break;
        }
        if (!Number.isFinite(m) || m <= 0) {
          newErrors.criteria = `Criterion "${c.name}" maximum marks must be greater than 0.`;
          break;
        }
        if (!Number.isFinite(w) || w < 0 || w > 100) {
          newErrors.criteria = `Criterion "${c.name}" weightage must be between 0 and 100.`;
          break;
        }
      }
      if (!newErrors.criteria && !isWeightageValid) {
        newErrors.criteria = `Total weightage currently equals ${sumOfWeightage}%. Total weightage must equal 100%.`;
      }
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!validate()) return;

    const selectedAssignment = assignmentId ? assignments.find(a => a.id === assignmentId) : null;
    const selectedUnit = units.find(u => u.id === unitId) || units[0];

    const payload = {
      courseId,
      courseTitle: currentCourse.title,
      unitId,
      unitTitle: selectedUnit.title,
      assignmentId: selectedAssignment ? selectedAssignment.id : null,
      assignmentTitle: selectedAssignment ? selectedAssignment.title : 'Reusable Library Rubric',
      title: title.trim(),
      description: description.trim(),
      totalMarks: sumOfCriterionMarks > 0 ? sumOfCriterionMarks : Number(totalMarks),
      totalWeightage: 100,
      status,
      criteria: criteria.map(c => {
        const cMarks = Number(c.marks) || 0;
        const cWeight = Number(c.weightage) || 0;
        return {
          ...c,
          name: c.name.trim(),
          description: (c.description || '').trim(),
          marks: cMarks,
          maxMarks: cMarks,
          weightage: cWeight,
          weight: `${cWeight}%`
        };
      })
    };

    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await onSave(payload);
      setIsDirty(false);
      setShowDiscardConfirm(false);
      onClose();
    } catch (err) {
      setSubmitError(err?.userFriendlyMessage || err?.message || 'Failed to save rubric. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) handleAttemptClose();
      }}
      className={`fixed inset-0 ${hideAssignmentLinkage ? 'z-[60]' : 'z-50'} flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs overflow-y-auto animate-in fade-in duration-200`}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="rubric-modal-title"
        className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-3xl my-6 overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-brand-border flex items-center justify-between bg-[#FCFCFA]">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2.5 py-0.5 rounded-full">
                {isEditing ? 'EDIT RUBRIC' : 'NEW RUBRIC'}
              </span>
              <span className="text-xs text-brand-text-secondary">
                Course: {currentCourse.title}
              </span>
            </div>
            <h2 id="rubric-modal-title" className="text-lg md:text-xl font-bold text-brand-text-primary tracking-tight">
              {isEditing ? `Edit Rubric: ${rubric?.title}` : 'Design Evaluation Rubric'}
            </h2>
          </div>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleAttemptClose}
            aria-label="Close rubric dialog"
            className="p-2 rounded-xl text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F0F0EB] transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <form
          onSubmit={handleSubmit}
          onChangeCapture={() => {
            setIsDirty(true);
            if (showDiscardConfirm) setShowDiscardConfirm(false);
          }}
          className="p-4 sm:p-5 md:p-6 space-y-4 sm:space-y-5 overflow-y-auto flex-1 text-xs"
        >
          {/* Section 1: Linked Hierarchy (optional for reusable rubrics) */}
          {!hideAssignmentLinkage && (
            <div className="space-y-3 pb-4 border-b border-brand-border/60">
              <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
                <Layers className="w-3.5 h-3.5" />
                <span>Assignment Linkage (Optional — Leave unlinked for reusable library)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      <option key={c.id} value={c.id}>{c.title}</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-brand-text-primary block">
                    Unit
                  </label>
                  <select
                    value={unitId}
                    onChange={(e) => setUnitId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                  >
                    {units.map(u => (
                      <option key={u.id} value={u.id}>Unit 0{u.unitNumber}: {u.title.substring(0, 20)}...</option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-semibold text-brand-text-primary block">
                    Linked Assignment
                  </label>
                  <select
                    value={assignmentId}
                    onChange={(e) => setAssignmentId(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                  >
                    <option value="">Reusable Library (No single assignment)</option>
                    {(eligibleAssignments.length > 0 ? eligibleAssignments : assignments).map(a => (
                      <option key={a.id} value={a.id}>{a.sprint ? `${a.sprint}: ` : ''}{a.title}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {submitError && (
            <div className="p-3 rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          {/* Section 2: Rubric Details & Marks Reconciliation */}
          <div className="space-y-4 pb-4 border-b border-brand-border/60">
            <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
              <BookOpen className="w-3.5 h-3.5" />
              <span>Rubric Overview & Total Marks</span>
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-brand-text-primary block">
                Rubric Name / Title <span className="text-brand-error">*</span>
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Prototype Motion & Interaction Evaluation Rubric"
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
                Framework Description
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                placeholder="Explain the criteria purpose, mentor grading guidelines, and qualitative assessment goals."
                className="w-full px-3.5 py-2.5 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue leading-relaxed"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block flex items-center gap-1">
                  <Award className="w-3.5 h-3.5 text-brand-blue" />
                  Total Maximum Marks <span className="text-brand-error">*</span>
                </label>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={totalMarks}
                  onChange={(e) => setTotalMarks(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-bold"
                />
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-brand-text-primary block">
                  Publish Status
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-brand-border bg-[#FBFBFA] text-brand-text-primary focus:outline-none focus:border-brand-blue font-medium"
                >
                  <option value="PUBLISHED">Published (Visible to Mentors & Students)</option>
                  <option value="DRAFT">Draft (Under Review)</option>
                </select>
              </div>
            </div>

            {/* Marks & Weightage Reconciliation Indicator */}
            <div className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
              marksDifference === 0 && isWeightageValid
                ? 'bg-emerald-50/60 border-emerald-200 text-emerald-800'
                : 'bg-amber-50/60 border-amber-200 text-amber-800'
            }`}>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1.5">
                  <Sliders className="w-4 h-4 shrink-0" />
                  <span>
                    Total Marks: <strong>{sumOfCriterionMarks}</strong> / <strong>{totalMarks}</strong>
                  </span>
                </span>
                <span>•</span>
                <span>
                  Total Weightage: <strong>{sumOfWeightage}%</strong> / <strong>100%</strong>
                </span>
              </div>
              <div className="flex items-center gap-2 font-semibold">
                {marksDifference === 0 && isWeightageValid ? (
                  <span className="flex items-center gap-1 text-brand-success">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Reconciled (100%)
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={handleBalanceWeights}
                    className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-[11px] font-bold transition-colors"
                  >
                    Auto-balance Weights (100%)
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Section 3: Criteria Builder */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 text-brand-blue font-bold uppercase tracking-wider text-[11px]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Evaluation Criteria ({criteria.length})</span>
                </div>
                <p className="text-[11px] text-brand-text-secondary mt-0.5">
                  Weightage belongs to the rubric framework. (Requirements are evaluated here without priority labels).
                </p>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAddCriterion}
                icon={Plus}
              >
                Add Criterion
              </Button>
            </div>

            {errors.criteria && (
              <p className="text-[11px] text-brand-error flex items-center gap-1">
                <AlertCircle className="w-3 h-3" /> {errors.criteria}
              </p>
            )}

            <div className="space-y-3">
              {criteria.map((crit, idx) => {
                const isExpanded = !!expandedCriteria[crit.id || idx];

                return (
                  <div
                    key={crit.id || idx}
                    className="bg-white rounded-2xl border border-brand-border/80 shadow-2xs overflow-hidden"
                  >
                    {/* Criterion Header */}
                    <div className="p-3.5 bg-[#FBFBFA] border-b border-brand-border/60 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 flex-1">
                        {/* Order Controls */}
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveCriterion(idx, -1)}
                            className="p-1 rounded text-brand-text-secondary hover:text-brand-text-primary disabled:opacity-30"
                            title="Move Up"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === criteria.length - 1}
                            onClick={() => handleMoveCriterion(idx, 1)}
                            className="p-1 rounded text-brand-text-secondary hover:text-brand-text-primary disabled:opacity-30"
                            title="Move Down"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>

                        <span className="w-5 h-5 rounded-full bg-brand-blue-light text-brand-blue font-bold flex items-center justify-center text-[10px]">
                          {idx + 1}
                        </span>

                        <input
                          type="text"
                          value={crit.name}
                          onChange={(e) => handleUpdateCriterion(idx, 'name', e.target.value)}
                          placeholder="Criterion Name (e.g. Prototype Flow Continuity & Logic)"
                          className="flex-1 px-3 py-1.5 rounded-lg border border-brand-border bg-white text-brand-text-primary font-bold text-xs focus:outline-none focus:border-brand-blue"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1.5 bg-white px-2.5 py-1 rounded-lg border border-brand-border">
                          <label className="font-semibold text-brand-text-secondary text-[11px]" htmlFor={`crit-marks-${idx}`}>
                            Marks:
                          </label>
                          <input
                            id={`crit-marks-${idx}`}
                            type="number"
                            min="1"
                            step="any"
                            value={crit.marks}
                            onChange={(e) => handleUpdateCriterion(idx, 'marks', e.target.value)}
                            className="w-12 text-center font-bold text-brand-text-primary focus:outline-none"
                          />
                        </div>

                        <div className="flex items-center gap-1 bg-white px-2.5 py-1 rounded-lg border border-brand-border">
                          <label className="font-semibold text-brand-text-secondary text-[11px]" htmlFor={`crit-weight-${idx}`}>
                            Weight:
                          </label>
                          <input
                            id={`crit-weight-${idx}`}
                            type="number"
                            min="0"
                            max="100"
                            step="any"
                            value={crit.weightage ?? ''}
                            onChange={(e) => handleUpdateCriterion(idx, 'weightage', e.target.value)}
                            className="w-12 text-center font-bold text-brand-blue focus:outline-none"
                          />
                          <span className="text-brand-blue font-bold text-[10px]">%</span>
                        </div>

                        <button
                          type="button"
                          onClick={() => toggleExpand(crit.id || idx)}
                          className="p-1.5 rounded-lg text-brand-text-secondary hover:text-brand-text-primary hover:bg-[#F0F0EB] transition-colors"
                          title={isExpanded ? 'Collapse Descriptors' : 'Expand Descriptors'}
                        >
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </button>

                        {criteria.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleRemoveCriterion(idx)}
                            className="p-1.5 rounded-lg text-brand-text-secondary hover:text-brand-error hover:bg-red-50 transition-colors"
                            title="Delete Criterion"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Criterion Body */}
                    <div className="p-3.5 space-y-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-semibold text-brand-text-secondary block">
                          Criterion Scope & Evaluation Guidelines
                        </label>
                        <textarea
                          value={crit.description}
                          onChange={(e) => handleUpdateCriterion(idx, 'description', e.target.value)}
                          rows={2}
                          placeholder="Explain how the facilitator assesses this criterion and what evidence in Figma to examine."
                          className="w-full px-3 py-1.5 rounded-lg border border-brand-border bg-[#FDFDFB] text-brand-text-primary text-[11px] focus:outline-none focus:border-brand-blue"
                        />
                      </div>

                      {/* Performance Descriptors (Collapsible) */}
                      {isExpanded && (
                        <div className="space-y-2 pt-2 border-t border-brand-border/60 animate-in fade-in duration-150">
                          <p className="text-[11px] font-bold text-brand-text-primary uppercase tracking-wider">
                            Performance Level Descriptors
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                            {crit.descriptors?.map((desc, dIdx) => (
                              <div key={dIdx} className="p-2.5 bg-[#F9FAF9] rounded-xl border border-brand-border/70 space-y-1.5">
                                <div className="flex items-center justify-between font-bold text-brand-text-primary">
                                  <span>{desc.level}</span>
                                  <input
                                    type="text"
                                    value={desc.scoreRange}
                                    onChange={(e) => handleUpdateDescriptor(idx, dIdx, 'scoreRange', e.target.value)}
                                    placeholder="Score"
                                    className="w-14 px-1.5 py-0.5 text-center bg-white rounded border border-brand-border text-[10px]"
                                  />
                                </div>
                                <textarea
                                  value={desc.text}
                                  onChange={(e) => handleUpdateDescriptor(idx, dIdx, 'text', e.target.value)}
                                  rows={2}
                                  placeholder={`${desc.level} performance expectation...`}
                                  className="w-full p-1.5 rounded border border-brand-border bg-white text-[10px] focus:outline-none"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {showDiscardConfirm && (
            <div
              role="alertdialog"
              aria-label="Unsaved rubric changes"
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

          {/* Modal Footer */}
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

            <Button
              type="submit"
              variant="primary"
              size="md"
              isLoading={isSubmitting}
              disabled={isSubmitting}
              className="font-bold shadow-sm"
            >
              {submitLabel || (isEditing ? 'Save Rubric Changes' : 'Publish Rubric')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default RubricModal;
