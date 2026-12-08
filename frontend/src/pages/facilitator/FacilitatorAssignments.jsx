import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import Card from '../../components/ui/Card';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import FilterToolbar from '../../components/ui/FilterToolbar';
import KpiCard from '../../components/ui/KpiCard';
import AssignmentModal from '../../components/facilitator/AssignmentModal';
import AssignmentSpecsModal from '../../components/facilitator/AssignmentSpecsModal';
import { assignmentApi } from '../../api/assignmentApi';
import { isDemoSession } from '../../api/facilitatorApi';
import { CANONICAL_COURSES } from '../../data/curriculum';
import { getFacilitatorAssignments } from '../../data/mockFacilitatorData';
import { CLICKABLE_CARD_CLASSES, getInteractiveCardProps } from '../../utils/interactiveCard';
import { 
  Plus, 
  Search,
  Calendar, 
  Inbox, 
  AlertCircle,
  Trash2,
  RotateCcw
} from 'lucide-react';

export const FacilitatorAssignments = () => {
  const [assignments, setAssignments] = useState(() => (
    isDemoSession() ? getFacilitatorAssignments() : []
  ));
  const [isLoading, setIsLoading] = useState(!isDemoSession());
  const [apiError, setApiError] = useState(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [selectedUnit, setSelectedUnit] = useState('ALL');
  const [viewMode, setViewMode] = useState('TABLE'); // 'TABLE' or 'CARDS'

  // Modals state
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [isSpecsModalOpen, setIsSpecsModalOpen] = useState(false);
  const [editingAssignment, setEditingAssignment] = useState(null);
  const [viewingAssignment, setViewingAssignment] = useState(null);
  const [deletingAssignmentId, setDeletingAssignmentId] = useState(null);
  const [isDeletingAssignment, setIsDeletingAssignment] = useState(false);

  const currentCourse = CANONICAL_COURSES[0];
  const units = currentCourse?.units || [];
  const requestIdRef = useRef(0);

  // Data fetching via API adapter
  const fetchAssignments = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!isDemoSession()) setIsLoading(true);
    setApiError(null);
    try {
      const data = await assignmentApi.getAssignments();
      if (reqId === requestIdRef.current && data) {
        setAssignments(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setApiError(err.userFriendlyMessage || err.message || 'Failed to sync assignments with server');
      }
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAssignments();
    return () => { requestIdRef.current += 1; };
  }, [fetchAssignments]);

  // Filter & Search logic
  const filteredAssignments = useMemo(() => {
    return assignments.filter((asg) => {
      // Search match
      const query = searchQuery.toLowerCase().trim();
      const matchesSearch = !query || 
        asg.title?.toLowerCase().includes(query) ||
        asg.sprint?.toLowerCase().includes(query) ||
        asg.unitTitle?.toLowerCase().includes(query) ||
        asg.phase?.toLowerCase().includes(query);

      // Status match
      const matchesStatus = selectedStatus === 'ALL' || asg.status === selectedStatus;

      // Unit match
      const matchesUnit = selectedUnit === 'ALL' || asg.unitId === selectedUnit;

      return matchesSearch && matchesStatus && matchesUnit;
    });
  }, [assignments, searchQuery, selectedStatus, selectedUnit]);

  // Metric counts
  const totalCount = assignments.length;
  const publishedCount = assignments.filter(a => a.status === 'PUBLISHED' || a.status === 'ACTIVE').length;
  const draftCount = assignments.filter(a => a.status === 'DRAFT').length;
  const closedCount = assignments.filter(a => a.status === 'CLOSED').length;

  // Handlers
  const handleOpenCreateModal = () => {
    setEditingAssignment(null);
    setIsFormModalOpen(true);
  };

  const handleOpenEditModal = (asg) => {
    setEditingAssignment(asg);
    setIsFormModalOpen(true);
  };

  const handleOpenSpecsModal = (asg) => {
    setViewingAssignment(asg);
    setIsSpecsModalOpen(true);
  };

  const handleSaveAssignment = async (formData) => {
    try {
      if (editingAssignment) {
        const updated = await assignmentApi.updateAssignment(editingAssignment.id, formData);
        setAssignments(prev => prev.map(a => a.id === editingAssignment.id ? updated : a));
      } else {
        const created = await assignmentApi.createAssignment(formData);
        setAssignments(prev => [created, ...prev]);
      }
    } catch (err) {
      setApiError(err.userFriendlyMessage || err.message || 'Failed to save assignment');
      throw err;
    }
  };

  const handleToggleStatus = async (id, nextStatus) => {
    try {
      const updated = await assignmentApi.toggleAssignmentStatus(id, nextStatus);
      setAssignments(prev => prev.map(a => a.id === id ? updated : a));
    } catch (err) {
      setApiError(err.message || 'Failed to update assignment status');
    }
  };

  const handleDeleteAssignment = (id) => {
    setDeletingAssignmentId(id);
  };

  const confirmDeleteAssignment = async () => {
    if (!deletingAssignmentId || isDeletingAssignment) return;
    setIsDeletingAssignment(true);
    try {
      await assignmentApi.deleteAssignment(deletingAssignmentId);
      setAssignments(prev => prev.filter(a => a.id !== deletingAssignmentId));
      setDeletingAssignmentId(null);
    } catch (err) {
      setApiError(err.message || 'Failed to delete assignment');
    } finally {
      setIsDeletingAssignment(false);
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
            <Badge variant="warning" size="sm">
              FACILITATOR WORKSPACE
            </Badge>
            <span className="text-xs text-brand-text-secondary">
              Curriculum Control • {currentCourse?.title}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
            Assignment Management
          </h1>
          <p className="text-xs md:text-sm text-brand-text-secondary mt-1 max-w-xl leading-relaxed">
            Author curriculum assignments, define deliverables, set submission cutoffs, and monitor cohort completion.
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
            Create Assignment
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
            <Button variant="outline" size="sm" icon={RotateCcw} iconPosition="left" onClick={fetchAssignments}>
              Retry
            </Button>
            <button onClick={() => setApiError(null)} className="text-amber-700 hover:text-amber-900 font-bold text-sm px-1.5">×</button>
          </div>
        </div>
      )}

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiCard label="Total Assignments" value={totalCount} isLoading={isLoading} />
        <KpiCard label="Published & Active" value={publishedCount} valueClassName="text-brand-blue" isLoading={isLoading} />
        <KpiCard label="In Draft" value={draftCount} valueClassName="text-brand-warning" isLoading={isLoading} />
        <KpiCard label="Closed / Archived" value={closedCount} valueClassName="text-brand-text-secondary" isLoading={isLoading} />
      </div>

      {/* Filter and Search Toolbar */}
      <FilterToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search by assignment title, sprint, or unit..."
        searchAriaLabel="Search assignments"
        selects={[
          {
            key: 'unit',
            ariaLabel: 'Filter by Unit',
            value: selectedUnit,
            onChange: setSelectedUnit,
            className: 'max-w-[230px]',
            options: [
              { value: 'ALL', label: 'All Units' },
              ...units.map((u) => ({ value: u.id, label: `Unit ${u.unitNumber}: ${u.title}` })),
            ],
          },
        ]}
        tabs={[
          { value: 'ALL', label: 'All Status', count: totalCount },
          { value: 'PUBLISHED', label: 'Published', count: publishedCount },
          { value: 'DRAFT', label: 'Draft', count: draftCount },
          { value: 'CLOSED', label: 'Closed', count: closedCount },
        ]}
        activeTab={selectedStatus}
        onTabChange={setSelectedStatus}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        hasActiveFilters={hasActiveFilters}
        onResetFilters={handleClearFilters}
        resultCount={filteredAssignments.length}
        totalCount={totalCount}
        resultLabel="assignments"
        activeFilterSummary={hasActiveFilters ? <span>Active filter applied</span> : null}
      />

      {/* Main Content Area: Assignments List/Table */}
      {isLoading ? (
        <Card className="p-12 text-center shadow-soft">
          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-8 h-8 rounded-full border-2 border-brand-blue border-t-transparent animate-spin" />
            <p className="text-xs font-semibold text-brand-text-secondary">Loading assignments...</p>
          </div>
        </Card>
      ) : filteredAssignments.length === 0 ? (
        /* Empty State */
        <Card className="p-12 text-center space-y-4 shadow-soft">
          <div className="w-12 h-12 rounded-2xl bg-[#F4F4F0] text-brand-text-secondary mx-auto flex items-center justify-center">
            <Search className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-brand-text-primary">
              No assignments found
            </h3>
            <p className="text-xs text-brand-text-secondary max-w-sm mx-auto">
              No curriculum assignments match your current search or filter criteria. Try resetting filters or creating a new assignment.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={handleClearFilters}>
            Clear Filters
          </Button>
        </Card>
      ) : viewMode === 'TABLE' ? (
        /* TABLE VIEW */
        <Card className="w-full max-w-full !p-0 shadow-soft overflow-hidden">
          <div className="w-full overflow-x-auto">
            <table className="w-full min-w-[880px] text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-brand-border bg-[#FCFCFA] text-[11px] font-bold text-brand-text-secondary uppercase tracking-wider">
                  <th className="py-2.5 px-5 min-w-[260px]">Assignment &amp; Unit</th>
                  <th className="py-2.5 px-4 min-w-[100px]">Status</th>
                  <th className="py-2.5 px-4 min-w-[120px]">Due Date</th>
                  <th className="py-2.5 px-4 min-w-[80px]">Marks</th>
                  <th className="py-2.5 px-4 min-w-[140px]">Submission Progress</th>
                  <th className="py-2.5 px-5 min-w-[160px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-brand-border/60">
                {filteredAssignments.map((asg) => {
                  const totalEnrolled = asg.totalEnrolled > 0 ? asg.totalEnrolled : 0;
                  const percentSubmitted = totalEnrolled > 0 ? Math.round((asg.submittedCount / totalEnrolled) * 100) : 0;
                  const isClosed = asg.status === 'CLOSED';
                  const isPublished = asg.status === 'PUBLISHED' || asg.status === 'ACTIVE';

                  return (
                    <tr 
                      key={asg.id}
                      className="hover:bg-[#FCFCFA] transition-colors group align-middle"
                    >
                      {/* Assignment & Hierarchy */}
                      <td className="py-3.5 px-5 align-middle">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0">
                              {asg.sprint}
                            </span>
                            <span
                              className="text-[11px] text-brand-text-secondary truncate font-medium min-w-0"
                              title={asg.unitTitle || 'Curriculum Unit'}
                            >
                              {asg.unitTitle || 'Curriculum Unit'}
                            </span>
                          </div>
                          <h4 
                            onClick={() => handleOpenSpecsModal(asg)}
                            className="text-xs font-bold text-brand-text-primary group-hover:text-brand-blue cursor-pointer transition-colors truncate"
                            title={asg.title}
                          >
                            {asg.title}
                          </h4>
                          <p className="text-[11px] text-brand-text-secondary line-clamp-1 leading-snug">
                            {asg.description}
                          </p>
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <Badge
                          variant={isPublished ? 'success' : isClosed ? 'neutral' : 'warning'}
                          size="sm"
                          dot={isPublished}
                        >
                          {asg.status}
                        </Badge>
                      </td>

                      {/* Due Date */}
                      <td className="py-4 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1.5 text-brand-text-secondary">
                          <Calendar className="w-3.5 h-3.5 text-brand-warning" />
                          <span className="font-semibold text-brand-text-primary">
                            {asg.dueDateFormatted || asg.dueDate}
                          </span>
                        </div>
                      </td>

                      {/* Marks */}
                      <td className="py-4 px-4 whitespace-nowrap font-bold text-brand-text-primary">
                        {asg.maxScore} Marks
                      </td>

                      {/* Submissions Progress */}
                      <td className="py-4 px-5 min-w-[180px]">
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="font-semibold text-brand-text-primary">
                              {asg.submittedCount} / {asg.totalEnrolled} ({percentSubmitted}%)
                            </span>
                            <span className="text-brand-text-secondary">
                              {asg.evaluatedCount} eval • {asg.pendingReviewCount} pend
                            </span>
                          </div>

                          {/* Multi-segment progress bar */}
                          <div className="w-full bg-[#EFEFEA] h-2 rounded-full overflow-hidden flex">
                            <div
                              className="bg-brand-success h-full transition-all"
                              style={{ width: `${(asg.evaluatedCount / asg.totalEnrolled) * 100}%` }}
                              title={`${asg.evaluatedCount} Evaluated`}
                            />
                            <div
                              className="bg-brand-warning h-full transition-all"
                              style={{ width: `${(asg.pendingReviewCount / asg.totalEnrolled) * 100}%` }}
                              title={`${asg.pendingReviewCount} Pending Review`}
                            />
                          </div>
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-4 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {/* View Specs */}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleOpenSpecsModal(asg)}
                            title="View Assignment Specifications"
                          >
                            Specs
                          </Button>

                          {/* Edit */}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleOpenEditModal(asg)}
                            title="Edit Assignment"
                          >
                            Edit
                          </Button>

                          {/* Submissions button */}
                          <Link to={`/facilitator/submissions?assignmentId=${asg.id}`}>
                            <Button
                              variant={asg.pendingReviewCount > 0 ? 'primary' : 'outline'}
                              size="sm"
                              icon={Inbox}
                              title="Inspect Submissions Queue"
                            >
                              Submissions
                            </Button>
                          </Link>

                          {/* Quick Publish button when in DRAFT */}
                          {asg.status === 'DRAFT' && (
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => handleToggleStatus(asg.id, 'PUBLISHED')}
                              title="Publish Assignment to Students"
                            >
                              Publish
                            </Button>
                          )}

                          {/* Status toggle quick action */}
                          <select
                            value={asg.status}
                            onChange={(e) => handleToggleStatus(asg.id, e.target.value)}
                            className="text-[10px] font-semibold px-2 py-1.5 rounded-lg border border-brand-border bg-white text-brand-text-secondary focus:outline-none"
                            title="Change status"
                          >
                            <option value="DRAFT">Draft</option>
                            <option value="PUBLISHED">Publish</option>
                            <option value="CLOSED">Close</option>
                          </select>

                          {/* Delete Action */}
                          <button
                            onClick={() => handleDeleteAssignment(asg.id)}
                            className="p-1.5 rounded-lg text-brand-text-secondary hover:text-red-600 hover:bg-red-50 transition-colors"
                            title="Delete Assignment"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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
        /* CARDS VIEW */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
          {filteredAssignments.map((asg) => {
            const percentSubmitted = Math.round((asg.submittedCount / asg.totalEnrolled) * 100);
            const isClosed = asg.status === 'CLOSED';
            const isPublished = asg.status === 'PUBLISHED' || asg.status === 'ACTIVE';

            return (
              <Card 
                key={asg.id}
                hover
                className={`p-5 shadow-soft flex flex-col justify-between space-y-4 ${CLICKABLE_CARD_CLASSES}`}
                {...getInteractiveCardProps({
                  onActivate: () => handleOpenSpecsModal(asg),
                  label: `Inspect assignment specs for ${asg.title}`,
                  role: 'button',
                })}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-brand-blue bg-brand-blue-light px-2.5 py-0.5 rounded-full whitespace-nowrap shrink-0">
                      {asg.sprint}
                    </span>
                    <Badge
                      variant={isPublished ? 'success' : isClosed ? 'neutral' : 'warning'}
                      size="sm"
                      dot={isPublished}
                    >
                      {asg.status}
                    </Badge>
                  </div>

                  <div>
                    <h3 
                      onClick={() => handleOpenSpecsModal(asg)}
                      className="text-sm font-bold text-brand-text-primary hover:text-brand-blue cursor-pointer transition-colors leading-snug"
                    >
                      {asg.title}
                    </h3>
                    <p className="text-[11px] text-brand-text-secondary mt-1 line-clamp-2 leading-relaxed">
                      {asg.description}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-brand-text-secondary pt-1 border-t border-brand-border/60">
                    <div className="flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-brand-warning" />
                      <span>{asg.dueDateFormatted || asg.dueDate}</span>
                    </div>
                    <span>•</span>
                    <div>
                      Max Marks: <strong>{asg.maxScore}</strong>
                    </div>
                  </div>

                  {/* Submission Progress */}
                  <div className="space-y-1.5 pt-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-brand-text-secondary">
                        Submissions: <strong>{asg.submittedCount} / {asg.totalEnrolled}</strong> ({percentSubmitted}%)
                      </span>
                      <span className="text-brand-text-secondary font-medium">
                        {asg.evaluatedCount} eval • {asg.pendingReviewCount} pend
                      </span>
                    </div>
                    <div className="w-full bg-[#EFEFEA] h-2 rounded-full overflow-hidden flex">
                      <div
                        className="bg-brand-success h-full"
                        style={{ width: `${(asg.evaluatedCount / asg.totalEnrolled) * 100}%` }}
                      />
                      <div
                        className="bg-brand-warning h-full"
                        style={{ width: `${(asg.pendingReviewCount / asg.totalEnrolled) * 100}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="pt-3 border-t border-brand-border/60 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenSpecsModal(asg)}
                    >
                      Specs
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleOpenEditModal(asg)}
                    >
                      Edit
                    </Button>
                    <button
                      onClick={() => handleDeleteAssignment(asg.id)}
                      className="p-1.5 rounded-lg text-brand-text-secondary hover:text-red-600 hover:bg-red-50 transition-colors"
                      title="Delete Assignment"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {asg.status === 'DRAFT' && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => handleToggleStatus(asg.id, 'PUBLISHED')}
                      >
                        Publish
                      </Button>
                    )}
                    <Link to={`/facilitator/submissions?assignmentId=${asg.id}`}>
                      <Button
                        variant={asg.pendingReviewCount > 0 ? 'primary' : 'outline'}
                        size="sm"
                        icon={Inbox}
                        iconPosition="right"
                      >
                        Submissions
                      </Button>
                    </Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Assignment Create / Edit Modal */}
      <AssignmentModal
        isOpen={isFormModalOpen}
        onClose={() => setIsFormModalOpen(false)}
        onSave={handleSaveAssignment}
        assignment={editingAssignment}
      />

      {/* Assignment Specs Preview Modal */}
      <AssignmentSpecsModal
        isOpen={isSpecsModalOpen}
        onClose={() => setIsSpecsModalOpen(false)}
        assignment={viewingAssignment}
        onEdit={handleOpenEditModal}
      />

      {/* Delete Assignment Confirmation Modal */}
      {deletingAssignmentId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-assignment-title"
            className="bg-white rounded-3xl border border-brand-border shadow-2xl w-full max-w-sm p-5 sm:p-6 space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 id="delete-assignment-title" className="text-sm font-bold text-brand-text-primary">
                  Delete Assignment?
                </h3>
                <p className="text-xs text-brand-text-secondary mt-0.5">
                  This will permanently remove the assignment record.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                disabled={isDeletingAssignment}
                onClick={() => setDeletingAssignmentId(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={isDeletingAssignment}
                onClick={confirmDeleteAssignment}
              >
                {isDeletingAssignment ? 'Deleting...' : 'Delete'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FacilitatorAssignments;
