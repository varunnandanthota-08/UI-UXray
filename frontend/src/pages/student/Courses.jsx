import React, { useEffect, useState, useCallback, useRef } from 'react';
import studentApi from '../../api/studentApi';
import CourseCard from '../../components/student/CourseCard';
import { CardSkeleton } from '../../components/ui/Skeleton';
import EmptyState from '../../components/ui/EmptyState';
import { BookOpen, AlertCircle } from 'lucide-react';

export const Courses = () => {
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const requestIdRef = useRef(0);

  const fetchCourses = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    try {
      setLoading(true);
      setError(null);
      const res = await studentApi.getCourses();
      if (reqId === requestIdRef.current) {
        setCourses(Array.isArray(res?.data) ? res.data : []);
      }
    } catch (err) {
      if (reqId === requestIdRef.current) {
        setError(err?.userFriendlyMessage || err?.message || 'Unable to load courses');
      }
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchCourses();
    return () => { requestIdRef.current += 1; };
  }, [fetchCourses]);

  return (
    <div className="space-y-4 md:space-y-5">
      <div className="bg-white rounded-3xl border border-brand-border p-4 sm:p-5 md:p-6 shadow-soft">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-brand-blue-light text-brand-blue flex items-center justify-center">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-2xl md:text-3xl font-black text-brand-text-primary tracking-tight">
              Enrolled Courses
            </h1>
            <p className="text-xs text-brand-text-secondary mt-0.5">
              Barabari Collective product and interaction design curriculum.
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <CardSkeleton />
        </div>
      ) : error ? (
        <EmptyState
          icon={AlertCircle}
          title="Unable to load courses"
          description={error}
          actionLabel="Retry"
          onAction={fetchCourses}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {courses.map((course) => (
            <CourseCard key={course.id} course={course} />
          ))}
        </div>
      )}
    </div>
  );
};

export default Courses;
