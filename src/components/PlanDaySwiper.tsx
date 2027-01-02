import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PencilLine, Share2 } from 'lucide-react';
import type { DayPlanData } from '../data/studySystem';
import {
  currentSlotIndex,
  formatDayText,
  formatMinutes,
  isToday,
  orderPlanDays,
  startDayIndex,
  studyMinutes,
} from '../utils/planDays';

interface PlanDaySwiperProps {
  days: DayPlanData[];
  todayISO: string;
  /** What the student has for that day now, to compare with the proposal. */
  currentNote?: (day: DayPlanData) => string;
  renderAction?: (day: DayPlanData) => React.ReactNode;
  onChangeDay: (day: DayPlanData) => void;
  onNotify: (message: string) => void;
}

const dayTitle = (day: DayPlanData): string => {
  if (!day.date) return day.label;
  const dt = new Date(`${day.date}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return day.label;
  return `${day.label}, ${dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`;
};

const PlanDaySwiperInner: React.FC<PlanDaySwiperProps> = ({
  days,
  todayISO,
  currentNote,
  renderAction,
  onChangeDay,
  onNotify,
}) => {
  const ordered = useMemo(() => orderPlanDays(days), [days]);
  const dayMeta = useMemo(
    () =>
      ordered.map((day) => ({
        title: dayTitle(day),
        studyLabel: formatMinutes(studyMinutes(day)),
        isTodayDay: isToday(day, todayISO),
      })),
    [ordered, todayISO]
  );

  const [index, setIndex] = useState(() => startDayIndex(ordered, todayISO));
  const safeIndex = Math.max(0, Math.min(ordered.length - 1, index));
  const indexRef = useRef(safeIndex);
  indexRef.current = safeIndex;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Array<HTMLElement | null>>([]);
  const lastWidthRef = useRef(0);
  const lastHeightRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    if (index !== safeIndex) setIndex(safeIndex);
  }, [index, safeIndex]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const syncTrackHeight = (idx: number) => {
    const track = trackRef.current;
    const page = pageRefs.current[idx];
    if (!track || !page) return;
    const h = Math.ceil(page.getBoundingClientRect().height || page.offsetHeight);
    if (h > 0 && h !== lastHeightRef.current) {
      lastHeightRef.current = h;
      track.style.height = `${h}px`;
    }
  };

  // Fit the track height to the active day so shorter days do not stretch to the tallest off-screen day.
  useEffect(() => {
    const track = trackRef.current;
    const activePage = pageRefs.current[safeIndex];
    if (!track) return;

    syncTrackHeight(safeIndex);
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        lastHeightRef.current = 0;
        track.style.height = '';
      };
    }

    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      // Defer DOM writes past the ResizeObserver delivery cycle to prevent loop errors.
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const w = track.clientWidth;
        if (w > 0 && w !== lastWidthRef.current) {
          lastWidthRef.current = w;
          track.scrollLeft = indexRef.current * w;
        }
        syncTrackHeight(indexRef.current);
      });
    });
    observer.observe(track);
    if (activePage) observer.observe(activePage);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      lastHeightRef.current = 0;
      track.style.height = '';
    };
  }, [safeIndex, ordered.length]);

  if (ordered.length === 0) return null;

  const goTo = (next: number) => {
    const track = trackRef.current;
    if (!track || next < 0 || next >= ordered.length) return;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    syncTrackHeight(next);
    track.scrollTo({ left: next * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
    if (next !== indexRef.current) setIndex(next);
  };

  const copyFallback = (text: string): boolean => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      return document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  };

  const share = async (day: DayPlanData) => {
    const text = formatDayText(day);
    try {
      if (navigator.share) {
        await navigator.share({ text });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        onNotify(`${day.label} plan copied`);
      } else if (copyFallback(text)) {
        onNotify(`${day.label} plan copied`);
      } else {
        onNotify('Could not share this plan');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (copyFallback(text)) {
        onNotify(`${day.label} plan copied`);
      } else {
        onNotify('Could not share this plan');
      }
    }
  };

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  return (
    <div className="plan-swiper" role="group" aria-roledescription="carousel" aria-label="Plan by day">
      {ordered.length > 1 && (
        <div className="plan-swiper-nav">
          <div className="plan-swiper-tabs">
            {ordered.map((day, i) => (
              <button
                key={day.date || day.key}
                type="button"
                className={`plan-swiper-tab ${i === safeIndex ? 'active' : ''}`}
                aria-current={i === safeIndex ? 'true' : undefined}
                onClick={() => goTo(i)}
              >
                {day.shortLabel}
                {dayMeta[i].isTodayDay && <span className="plan-swiper-today">today</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        ref={trackRef}
        className="plan-swiper-track"
        onScroll={() => {
          if (scrollRafRef.current !== null) return;
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null;
            const track = trackRef.current;
            if (!track || track.clientWidth <= 0) return;
            const clamped = Math.max(
              0,
              Math.min(ordered.length - 1, Math.round(track.scrollLeft / track.clientWidth))
            );
            if (clamped !== indexRef.current) setIndex(clamped);
          });
        }}
      >
        {ordered.map((day, i) => {
          const meta = dayMeta[i];
          const live = meta.isTodayDay ? currentSlotIndex(day.slots, nowMinutes) : -1;
          const note = currentNote?.(day);
          return (
            <section
              key={day.date || day.key}
              ref={(el) => {
                pageRefs.current[i] = el;
              }}
              className="plan-swiper-page"
              aria-label={meta.title}
              inert={i !== safeIndex}
            >
              <h3 className="plan-swiper-day">{meta.title}</h3>
              <div className="routine-proposal-day-meta">
                {day.primaryFocus ? `${day.primaryFocus} · ` : ''}{meta.studyLabel} study
              </div>
              {note && <div className="routine-proposal-day-meta">{note}</div>}
              <ol className="plan-timeline">
                {day.slots.map((slot, n) => (
                  <li key={`${slot.id}-${n}`} className={`plan-slot ${slot.category} ${n === live ? 'live' : ''}`}>
                    <span className="plan-slot-time">
                      {slot.start}
                      {slot.end && <small>{slot.end}</small>}
                    </span>
                    <span className="plan-slot-body">
                      <span className="plan-slot-title">{slot.title}</span>
                      <small>
                        {slot.category}
                        {n === live && <strong> · now</strong>}
                      </small>
                    </span>
                  </li>
                ))}
              </ol>
              <div className="plan-swiper-actions">
                <button type="button" className="small-btn" onClick={() => onChangeDay(day)}>
                  <PencilLine size={14} /> Change
                </button>
                <button type="button" className="small-btn" onClick={() => void share(day)}>
                  <Share2 size={14} /> Share
                </button>
                {renderAction?.(day)}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};

export const PlanDaySwiper = React.memo(PlanDaySwiperInner);
