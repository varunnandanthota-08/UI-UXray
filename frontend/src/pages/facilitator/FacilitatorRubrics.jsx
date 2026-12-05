import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import FilterToolbar from '../../components/ui/FilterToolbar';
import KpiCard from '../../components/ui/KpiCard';
import RubricModal from '../../components/facilitator/RubricModal';
import RubricInspectModal from '../../components/facilitator/RubricInspectModal';
import { rubricApi } from '../../api/rubricApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { CANONICAL_COURSES } from '../../data/curriculum';
import { getFacilitatorRubrics } from '../../data/mockFacilitatorData';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import { 
  Plus, 
  Calendar, 
  Award, 
  Layers,
  Edit3,
  Eye,
  Trash2,
  Sliders,
  AlertCircle,
  FileCheck2,
  Sparkles,
  RotateCcw
} from 'lucide-react';

export const FacilitatorRubrics = () => {
  const [rubrics, setRubrics] = useState(() => (
    isDemoSession() ? getFacilitatorRubrics() : []
  ));
  const [isLoading, setIsLoading] = useState(!isDemoSession());
  const [apiError, setApiError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [selectedUnit, setSelectedUnit] = useState('ALL');
  const [viewMode, setViewMode] = useState('TABLE'); // 'TABLE' or 'CARDS'

  // Modals state
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [isInspectModalOpen, setIsInspectModalOpen] = useState(false);
  const [editingRubric, setEditingRubric] = useState(null);
  const [viewingRubric, setViewingRubric] = useState(null);
  const [deletingRubricId, setDeletingRubricId] = useState(null);

  const currentCourse = CANONICAL_COURSES[0];
  const units = currentCourse?.units || [];
  const requestIdRef = useRef(0);

  // Data fetching via API adapter
  const fetchRubrics = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!isDemoSession()) setIsLoading(true);
    setApiError(null);
    try {
      const data = await rubricApi.getRubrics();
      if (reqId === requestIdRef.current && data) {
        setRubrics(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setApiError(err.userFriendlyMessage || err.message || 'Failed to sync rubrics with server');
      }
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRubrics();
    return () => { requestIdRef.current += 1; };
  }, [fetchRubrics]);

  // Filter & Search logic
  const filteredRubrics = useMemo(() => {
    return rubrics.filter((rubric) => {
      const query = searchQuery.toLowerCase().trim();
      const matchesSearch = !query || 
        rubric.title?.toLowerCase().includes(query) ||
        rubric.assignmentTitle?.toLowerCase().includes(query) ||
        rubric.unitTitle?.toLowerCase().includes(query) ||
        rubric.description?.toLowerCase().includes(query);

      const matchesStatus = selectedStatus === 'ALL' || rubric.status === selectedStatus;
      const matchesUnit = selectedUnit === 'ALL' || rubric.unitId === selectedUnit;

      return matchesSearch && matchesStatus && matchesUnit;
    });
  }, [rubrics, searchQuery, selectedStatus, selectedUnit]);

  // Metric counts
  const totalCount = rubrics.length;
  const publishedCount = rubrics.filter(r => r.status === 'PUBLISHED').length;
  const draftCount = rubrics.filter(r => r.status === 'DRAFT').length;
  const totalCriteriaCount = rubrics.reduce((acc, r) => acc + (r.criteria?.length || 0), 0);

  // Handlers
  const handleOpenCreateModal = () => {
    setEditingRubric(null);
    setIsFormModalOpen(true);
  };

  const handleOpenEditModal = (rubric) => {
    setEditingRubric(rubric);
    setIsFormModalOpen(true);
  };

  const handleOpenInspectModal = (rubric) => {
    setViewingRubric(rubric);
    setIsInspectModalOpen(true);
  };

  const handleSaveRubric = async (formData) => {
    try {
      if (editingRubric) {
        const updated = await rubricApi.updateRubric(editingRubric.id, formData);
        setRubrics(prev => prev.map(r => r.id === editingRubric.id ? updated : r));
      } else {
        const created = await rubricApi.createRubric(formData);
        setRubrics(prev => [created, ...prev]);
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Failed to save rubric');
      throw err;
    }
  };

  const handleToggleStatus = async (id, nextStatus) => {
    try {
      const updated = await rubricApi.toggleRubricStatus(id, nextStatus);
      setRubrics(prev => prev.map(r => r.id === id ? updated : r));
    } catch (err) {
      setApiError(err.message || 'Failed to update rubric status');
    }
  };

  const handleDeleteRubric = async (id) => {
    try {
      await rubricApi.deleteRubric(id);
      setRubrics(prev => prev.filter(r => r.id !== id));
      setDeletingRubricId(null);
    } catch (err) {
      setApiError(err.message || 'Failed to delete rubric');
    }
  };

  const handleClearFilters = () => {
    setSearchQuery('');
    setSelectedStatus('ALL');
    setSelectedUnit('ALL');
  };

  const hasActiveFilters = searchQuery !== '' || selectedStatus !== 'ALL' || selectedUnit !== 'ALL';

  return (
    <div className="space-y-4 md:space-y-5">
      {/* Top Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <Badge variant="blue" size="sm">
              EVALUATION FRAMEWORK
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Curriculum Rubrics • {currentCourse?.title}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Rubric Management
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Construct and maintain structured evaluation criteria, mark weights, and scoring anchors. Facilitators retain full authority over grading.
          </p>
        </div>

        {/* Primary Action Button */}
        <div className="flex items-center gap-3 shrink-0">
          <Button
            variant="primary"
            size="md"
            icon={Plus}
            iconPosition="left"
            onClick={handleOpenCreateModal}
          >
            Create Rubric
          </Button>
        </div>
      </div>

      {/* API Notice / Error Banner if any */}
      {apiError && (
        <div className="flex items-center justify-between gap-3 p-3.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-xs text-amber-700 animate-in fade-in">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{apiError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={fetchRubrics}>
              Retry
            </Button>
            <button onClick={() => setApiError(null)} className="text-amber-700 hover:text-amber-900 font-bold text-sm px-1.5">×</button>
          </div>
        </div>
      )}

      {/* Human Assessment Notice */}
      <div className="p-4 bg-amber-50/60 rounded-2xl border border-amber-200/80 flex items-start gap-3.5">
        <Sparkles className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
        <div className="space-y-1 text-xs">
          <h4 className="font-bold text-amber-950">
            Facilitator Evaluation Principles
          </h4>
          <p className="text-amber-900 leading-relaxed">
            Rubric criteria define how facilitators assess student submissions. Rubric marks and weights do not reprioritize student requirements or dictate deliverable importance. All final grading decisions remain strictly human-controlled.
          </p>
        </div>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiCard label="Total Rubrics" value={totalCount} isLoading={isLoading} />
        <KpiCard label="Published Active" value={publishedCount} valueClassName="text-brand-blue" isLoading={isLoading} />
        <KpiCard label="In Draft" value={draftCount} valueClassName="text-brand-warning" isLoading={isLoading} />
        <KpiCard label="Total Criteria" value={totalCriteriaCount} valueClassName="text-emerald-600" isLoading={isLoading} />
      </div>

      {/* Filter and Search Toolbar */}
      <FilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search by rubric title, assignment, or unit..."
        searchAriaLabel="Search rubrics"
        selects={[
          {
            key: 'unit',
            ariaLabel: 'Filter by Unit',
            value: selectedUnit,
            onChange: setSelectedUnit,
            className: 'max-w-[230px]',
            options: [
              { value: 'ALL', label: 'All Curriculum Units' },
              ...units.map((u) => ({ value: u.id, label: `Unit ${u.unitNumber}: ${u.title}` })),
            ],
          },
        ]}
        tabs={[
          { value: 'ALL', label: 'All Status', count: totalCount },
          { value: 'PUBLISHED', label: 'Published', count: publishedCount },
          { value: 'DRAFT', label: 'Draft', count: draftCount },
        ]}
        activeTab={selectedStatus}
        onTabChange={setSelectedStatus}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={handleClearFilters}
        resultCount={filteredRubrics.length}
        totalCount={totalCount}
        resultLabel="rubrics"
        activeFilterSummary={hasActiveFilters ? <span>Filtered criteria applied</span> : null}
      />

      {/* Main Rubrics Content */}
      {isLoading ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-brand-blue border-t-transparent animate-spin" />
            <p className="text-xs font-semibold text-brand-text-secondary">Loading evaluation rubrics...</p>
          </div>
        </Card>
      ) : filteredRubrics.length === 0 ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="max-w-sm mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-brand-blue-light text-brand-blue flex items-center justify-center mx-auto">
              <FileCheck2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-brand-text-primary">
              No rubrics found
            </h3>
            <p className="text-xs text-brand-text-secondary leading-relaxed">
              {hasActiveFilters
                ? 'No rubrics matched your search or filter options. Try resetting your filters.'
                : 'No evaluation rubrics have been created for this course yet.'}
            </p>
            {hasActiveFilters ? (
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearFilters}
                className="mt-2"
              >
                Clear Filters
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                icon={Plus}
                iconPosition="left"
                onClick={handleOpenCreateModal}
                className="mt-2"
              >
                Create First Rubric
              </Button>
            )}
          </div>
        </Card>
      ) : viewMode === 'TABLE' ? (
        /* Table View */
        <Card className="!p-0 shadow-soft overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-brand-border bg-[#FCFCFA] text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  <th className="py-3.5 px-5">Rubric & Linked Assignment</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-4">Total Marks</th>
                  <th className="py-3.5 px-4">Criteria</th>
                  <th className="py-3.5 px-4">Last Updated</th>
                  <th className="py-3.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-border/60">
                {filteredRubrics.map((rubric) => {
                  const isPublished = rubric.status === 'PUBLISHED';
                  const criteriaList = rubric.criteria || [];
                  const criteriaMarks = criteriaList.reduce((s, c) => s + (Number(c.marks ?? c.maxMarks) || 0), 0);
                  const isReconciled = criteriaMarks === Number(rubric.totalMarks);

                  return (
                    <tr 
                      key={rubric.id}
                      className="hover:bg-[#FCFCFA] transition-colors group"
                    >
                      {/* Rubric Title & Hierarchy */}
                      <td className="py-4 px-5 max-w-xs sm:max-w-md">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2 py-0.5 rounded-full flex items-center gap-1">
                              <Layers className="w-3 h-3" />
                              {rubric.unitTitle ? rubric.unitTitle.split('&')[0].trim() : 'Curriculum Unit'}
                            </span>
                            <span className="text-[10px] text-brand-text-secondary truncate font-medium">
                              › {rubric.assignmentTitle || 'Linked Assignment'}
                            </span>
                          </div>
                          <h4 
                            onClick={() => handleOpenInspectModal(rubric)}
                            className="text-xs font-bold text-brand-text-primary group-hover:text-brand-blue cursor-pointer transition-colors"
                          >
                            {rubric.title}
                          </h4>
                          <p className="text-[11px] text-brand-text-secondary line-clamp-1 leading-snug">
                            {rubric.description || 'No description provided.'}
                          </p>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <button
                          onClick={() => handleToggleStatus(rubric.id, isPublished ? 'DRAFT' : 'PUBLISHED')}
                          title={`Click to switch to ${isPublished ? 'DRAFT' : 'PUBLISHED'}`}
                        >
                          <Badge
                            variant={isPublished ? 'success' : 'default'}
                            size="sm"
                            dot={isPublished}
                            className="cursor-pointer hover:opacity-85 transition-opacity"
                          >
                            {rubric.status}
                          </Badge>
                        </button>
                      </td>

                      {/* Marks & Reconciliation */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <Award className="w-3.5 h-3.5 text-brand-blue" />
                          <span className="font-bold text-brand-text-primary">
                            {rubric.totalMarks} Marks
                          </span>
                          {!isReconciled && (
                            <span title="Criteria marks do not equal total rubric marks" className="text-amber-500">
                              <AlertCircle className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Criteria Count */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-text-primary bg-[#F4F4F0] px-2.5 py-1 rounded-lg">
                          <Sliders className="w-3 h-3 text-emerald-600" />
                          {criteriaList.length} criteria
                        </span>
                      </td>

                      {/* Last Updated */}
                      <td className="py-4 px-4 whitespace-nowrap text-brand-text-secondary">
                        <div className="flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-amber-500" />
                          <span>{rubric.lastUpdated || 'Recent'}</span>
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-4 px-5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={Eye}
                            onClick={() => handleOpenInspectModal(rubric)}
                            title="Inspect Rubric"
                            aria-label="Inspect Rubric"
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={Edit3}
                            onClick={() => handleOpenEditModal(rubric)}
                            title="Edit Rubric"
                            aria-label="Edit Rubric"
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            icon={Trash2}
                            onClick={() => setDeletingRubricId(rubric.id)}
                            className="text-red-500 hover:text-red-700 hover:bg-red-50"
                            title="Delete Rubric"
                            aria-label="Delete Rubric"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        /* Cards View */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredRubrics.map((rubric) => {
            const isPublished = rubric.status === 'PUBLISHED';
            const criteriaList = rubric.criteria || [];

            return (
              <Card 
                key={rubric.id}
                hover
                className={`p-5 shadow-soft flex flex-col justify-between space-y-4 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => handleOpenInspectModal(rubric),
                  label: `Inspect rubric ${rubric.title}`,
                  role: 'button',
                })}
              >
                <div className="space-y-3">
                  {/* Card Header */}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2 py-0.5 rounded-full flex items-center gap-1">
                      <Layers className="w-3 h-3" />
                      {rubric.unitTitle ? rubric.unitTitle.split('&')[0].trim() : 'Unit'}
                    </span>
                    <button
                      onClick={() => handleToggleStatus(rubric.id, isPublished ? 'DRAFT' : 'PUBLISHED')}
                      title={`Click to switch to ${isPublished ? 'DRAFT' : 'PUBLISHED'}`}
                    >
                      <Badge
                        variant={isPublished ? 'success' : 'default'}
                        size="sm"
                        dot={isPublished}
                        className="cursor-pointer"
                      >
                        {rubric.status}
                      </Badge>
                    </button>
                  </div>

                  {/* Title & Description */}
                  <div>
                    <h3 
                      onClick={() => handleOpenInspectModal(rubric)}
                      className="text-sm font-bold text-brand-text-primary hover:text-brand-blue cursor-pointer transition-colors"
                    >
                      {rubric.title}
                    </h3>
                    <p className="text-[11px] text-brand-text-secondary mt-1 line-clamp-2 leading-relaxed">
                      {rubric.description || 'Structured criteria for evaluating deliverables against learning outcomes.'}
                    </p>
                  </div>

                  {/* Linked Assignment Pill */}
                  <div className="p-2.5 bg-[#FBFBFA] rounded-xl border border-brand-border text-[11px] flex items-center justify-between">
                    <span className="text-brand-text-secondary font-medium truncate max-w-[200px]">
                      {rubric.assignmentTitle || 'Assignment'}
                    </span>
                    <span className="font-bold text-brand-blue shrink-0">
                      {rubric.totalMarks} pts
                    </span>
                  </div>

                  {/* Criteria Preview */}
                  <div className="space-y-1.5 pt-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brand-text-secondary block">
                      Criteria Breakdown ({criteriaList.length})
                    </span>
                    <div className="space-y-1">
                      {criteriaList.slice(0, 3).map((crit, cIdx) => (
                        <div 
                          key={crit.id || cIdx} 
                          className="flex items-center justify-between text-[11px] text-brand-text-primary py-0.5"
                        >
                          <span className="truncate pr-2 font-medium">
                            • {crit.name}
                          </span>
                          <span className="text-brand-text-secondary font-bold shrink-0">
                            {crit.marks ?? crit.maxMarks ?? 5}m ({crit.weight || (crit.weightage !== undefined ? `${crit.weightage}%` : `${Math.round(((crit.marks ?? crit.maxMarks ?? 5) / (rubric.totalMarks || 1)) * 100)}%`)})
                          </span>
                        </div>
                      ))}
                      {criteriaList.length > 3 && (
                        <p className="text-[10px] text-brand-blue font-semibold pt-0.5">
                          +{criteriaList.length - 3} more criteria
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Card Footer */}
                <div className="pt-3 border-t border-brand-border/60 flex items-center justify-between text-[11px]">
                  <span className="text-brand-text-secondary">
                    {rubric.lastUpdated || 'Recent'}
                  </span>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Eye}
                      onClick={() => handleOpenInspectModal(rubric)}
                      title="Inspect"
                      aria-label="Inspect"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Edit3}
                      onClick={() => handleOpenEditModal(rubric)}
                      title="Edit"
                      aria-label="Edit"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Trash2}
                      onClick={() => setDeletingRubricId(rubric.id)}
                      className="text-red-500 hover:text-red-700"
                      title="Delete"
                      aria-label="Delete"
                    />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingRubricId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-sm p-6 space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-brand-text-primary">
                Delete Evaluation Rubric?
              </h3>
              <p className="text-xs text-brand-text-secondary mt-1 leading-relaxed">
                This will remove the rubric criteria and performance descriptors from the facilitator workspace. Existing student submissions will not be altered.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDeletingRubricId(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => handleDeleteRubric(deletingRubricId)}
              >
                Delete Rubric
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Rubric Modal */}
      <RubricModal
        isOpen={isFormModalOpen}
        onClose={() => {
          setIsFormModalOpen(false);
          setEditingRubric(null);
        }}
        onSave={handleSaveRubric}
        rubric={editingRubric}
      />

      {/* Inspect Rubric Modal */}
      <RubricInspectModal
        isOpen={isInspectModalOpen}
        onClose={() => {
          setIsInspectModalOpen(false);
          setViewingRubric(null);
        }}
        rubric={viewingRubric}
        onEdit={(rubric) => {
          setIsInspectModalOpen(false);
          handleOpenEditModal(rubric);
        }}
      />
    </div>
  );
};

export default FacilitatorRubrics;
