import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, PencilLine, Share2 } from 'lucide-react';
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

const dayTitle = (day: DayPlanData): string =>
  day.date
    ? `${day.label}, ${new Date(`${day.date}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })}`
    : day.label;

export const PlanDaySwiper: React.FC<PlanDaySwiperProps> = ({
  days,
  todayISO,
  currentNote,
  renderAction,
  onChangeDay,
  onNotify,
}) => {
  const ordered = orderPlanDays(days);
  const [index, setIndex] = useState(() => startDayIndex(ordered, todayISO));
  const indexRef = useRef(index);
  indexRef.current = index;
  const trackRef = useRef<HTMLDivElement | null>(null);

  // The chat page may be hidden when this mounts, so align once it has a width.
  useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      track.scrollLeft = indexRef.current * track.clientWidth;
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, []);

  const goTo = (next: number) => {
    const track = trackRef.current;
    if (!track || next < 0 || next >= ordered.length) return;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.scrollTo({ left: next * track.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
    setIndex(next);
  };

  const share = async (day: DayPlanData) => {
    const text = formatDayText(day);
    try {
      if (navigator.share) {
        await navigator.share({ text });
      } else {
        await navigator.clipboard.writeText(text);
        onNotify(`${day.label} plan copied`);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) onNotify('Could not share this plan');
    }
  };

  const now = new Date();
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  return (
    <div className="plan-swiper" role="group" aria-roledescription="carousel" aria-label="Plan by day">
      {ordered.length > 1 && (
        <div className="plan-swiper-nav">
          <button type="button" className="plan-swiper-arrow" aria-label="Previous day" disabled={index === 0} onClick={() => goTo(index - 1)}>
            <ChevronLeft size={18} />
          </button>
          <div className="plan-swiper-tabs">
            {ordered.map((day, i) => (
              <button
                key={day.date || day.key}
                type="button"
                className={`plan-swiper-tab ${i === index ? 'active' : ''}`}
                aria-current={i === index ? 'true' : undefined}
                onClick={() => goTo(i)}
              >
                {day.shortLabel}
                {isToday(day, todayISO) && <span className="plan-swiper-today">today</span>}
              </button>
            ))}
          </div>
          <button type="button" className="plan-swiper-arrow" aria-label="Next day" disabled={index === ordered.length - 1} onClick={() => goTo(index + 1)}>
            <ChevronRight size={18} />
          </button>
        </div>
      )}

      <div
        ref={trackRef}
        className="plan-swiper-track"
        onScroll={(e) => {
          const { scrollLeft, clientWidth } = e.currentTarget;
          if (clientWidth) setIndex(Math.round(scrollLeft / clientWidth));
        }}
      >
        {ordered.map((day, i) => {
          const live = isToday(day, todayISO) ? currentSlotIndex(day.slots, nowMinutes) : -1;
          const note = currentNote?.(day);
          return (
            <section key={day.date || day.key} className="plan-swiper-page" aria-label={dayTitle(day)} inert={i !== index}>
              <h3 className="plan-swiper-day">{dayTitle(day)}</h3>
              <div className="routine-proposal-day-meta">
                {day.primaryFocus} · {formatMinutes(studyMinutes(day))} study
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
