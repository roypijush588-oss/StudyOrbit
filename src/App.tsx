import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BellRing,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  History,
  House,
  Lightbulb,
  ListChecks,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Settings,
  Square,
  Timer,
  Trash2,
  X,
} from 'lucide-react';
import {
  DAY_ORDER,
  DayKey,
  DayPlanData,
  RoutineSlot,
  WEEKLY_SYSTEM,
} from './data/studySystem';
import {
  formatWeekRange as formatCycleWeekRange,
  getWeekBounds,
  getWeeklyStudySummary,
  msUntilNextLocalMidnight,
  resolveSessionDate,
  shiftCalendarDate,
  type WeeklyStudySummary,
} from './utils/weeklyCycle';
import {
  applyRoutineUpdates,
  getSortedExceptionDates,
  removeDateException,
  resolveScheduleForDate,
  type ApplyResult,
} from './utils/scheduleExceptions';
import {
  applyExamPlanToAppState,
  applyRoutineDaysToAppState,
} from './utils/examApplyEngine';
import {
  ChatMessage,
  ExamPlanProposal,
  RoutineAssistantChat,
} from './components/RoutineAssistantChat';
import {
  applyMemoryUpdate,
  applyMemoryUpdateWithMeta,
  loadMemory,
  loadMemoryMeta,
  loadSessions,
  newSessionId,
  saveMemory,
  saveMemoryMeta,
  saveSessions,
  type ChatMemory,
  type ChatMemoryMeta,
  type ChatSession,
} from './utils/chatStore';
import { ExamPlanModal } from './components/ExamPlanModal';
import {
  PersonalizedStudyPlanResult,
  formatExamLongDate,
  isValidISODate,
} from './utils/examPlan';
import {
  AppState,
  SecondaryExam,
  StoredTimerState,
  StudyTask,
  TIMER_STORAGE_KEY,
  clearAllPersistedData,
  createEmptyAppState,
  hasMeaningfulAppData,
  loadAppStateFromIndexedDB,
  loadInitialAppState,
  loadTimerStateFromIndexedDB,
  mergeAppStates,
  requestPersistentBrowserStorage,
  saveAppStateToIndexedDB,
  saveAppStateToLocalStorage,
  saveTimerStateToIndexedDB,
  saveTimerStateToLocalStorage,
  wasDataExplicitlyCleared,
} from './utils/storage';
import {
  AlarmPermissionStatus,
  NativeAlarmState,
  NativeScheduledTaskPayload,
  cancelNativeFocusTimer,
  dismissNativeAlarm,
  getNativeAlarmPermissions,
  getNativeAlarmState,
  isNativeAndroid,
  markNativeTimerSessionRecorded,
  openNativeNotificationSettings,
  pickNativeDeviceAlarmSound,
  previewNativeAlarmSound,
  requestNativeBatteryOptimizationExemption,
  requestNativeExactAlarmPermission,
  requestNativeNotificationPermission,
  saveNativeBackupFile,
  scheduleNativeDailyReminder,
  scheduleNativeFocusTimer,
  scheduleNativeTestAlarm,
  setNativeAlarmSound,
  setNativeMotivationalEnabled,
  stopNativePreviewSound,
  subscribeNativeAlarmEvents,
  syncNativeTaskReminders,
} from './utils/nativeAlarm';
import {
  BackupSummary,
  exportBackupJson,
  formatBackupSummary,
  parseAndValidateBackup,
  serializeBackupData,
} from './utils/backup';
import {
  DEMO_ALARM_SOUNDS,
  getAlarmSoundDisplayName,
  playWebAlarmCycle,
  previewWebAlarmSound,
  sanitizeAlarmSoundId,
  stopWebAlarmCycle,
  stopWebAlarmPreview,
} from './utils/alarmSounds';
import { useFirebaseAuth } from './components/FirebaseProvider';
import { formatCloudErrorMessage } from './firebase';
import {
  clearStoredCloudOwnerUid,
  getStoredCloudOwnerUid,
  loadAccountSnapshot,
  mergeChatSessions,
  planAccountTransition,
  setStoredCloudOwnerUid,
  stashAccountSnapshot,
} from './utils/accountIsolation';
import {
  computeSyncFingerprint,
  ensureOwnerDocs,
  pullCloudState,
  pushCloudState,
  type CloudSnapshotMeta,
} from './utils/cloudSync';

type PageId =
  | 'overview'
  | 'planner'
  | 'routine'
  | 'chat'
  | 'timer'
  | 'analytics'
  | 'updates'
  | 'history'
  | 'settings';

type TaskFilter = 'all' | 'today' | 'selected' | 'pending' | 'done';
type CalendarMode = 'week' | 'month';
type FocusSession = AppState['sessions'][number];

const SUBJECT_PROGRESS_LIST = [
  'Mathematics',
  'Science',
  'English',
  'History',
  'Geography',
  'Language',
  'Computer Science',
];

const PLANNER_SUBJECTS = [
  'Mathematics',
  'Science',
  'English',
  'History',
  'Geography',
  'Language',
  'Computer Science',
  'Optional Subject',
  'Other',
];

const TIMER_SUBJECTS = [
  'Mathematics',
  'Science',
  'English',
  'History',
  'Geography',
  'Language',
  'Computer Science',
  'Other',
];

const EXAM_CHECKLIST_ITEMS = [
  'Admit card and required stationery ready',
  'Check exam centre and reporting instructions',
  'Reach the centre with enough time',
  'Read the question paper calmly first',
];

const getSlotSubjects = (slot: RoutineSlot): string[] => {
  const text = `${slot.title} ${slot.meta}`.toLowerCase();
  const matched = new Set<string>();

  if (/\bmath(?:ematics)?\b|quantitative/.test(text)) {
    matched.add('Mathematics');
  }
  if (/\bscience\b|\bphysics\b|\bchemistry\b|\bbiology\b|physical\s*science|life\s*science|analytical\s*sciences?/.test(text)) {
    matched.add('Science');
  }
  if (/\bhistory\b|humanities|social\s*studies/.test(text)) {
    matched.add('History');
  }
  if (/\bgeography\b|humanities|social\s*studies/.test(text)) {
    matched.add('Geography');
  }
  if (/\blanguage\b|\bbengali\b|\bhindi\b|\bsanskrit\b|languages/.test(text)) {
    matched.add('Language');
  }
  if (/\benglish\b|languages/.test(text)) {
    matched.add('English');
  }
  if (/\bcomputer\b|\bcoding\b|\binformatics\b/.test(text)) {
    matched.add('Computer Science');
  }

  return Array.from(matched);
};

const todayISO = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const addDays = (iso: string, n: number): string => shiftCalendarDate(iso, n);

const fmtDate = (iso: string): string =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

const minsText = (m: number): string => `${Math.floor(m / 60)}h ${m % 60}m`;

const formatTime12h = (hhmm?: string): string => {
  if (!hhmm || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return '';
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const amPm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${amPm}`;
};

const computeTaskTriggerMillis = (dateISO: string, timeHHmm?: string): number | null => {
  if (!isValidISODate(dateISO) || !timeHHmm || !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeHHmm)) {
    return null;
  }
  const [y, mo, d] = dateISO.split('-').map(Number);
  const [h, mi] = timeHHmm.split(':').map(Number);
  const dt = new Date(y, mo - 1, d, h, mi, 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
};


const getToneVars = (percent: number): React.CSSProperties => {
  const p = Math.max(0, Math.min(100, percent));
  const tone = p >= 80 ? 'var(--done)' : p >= 40 ? 'var(--warn)' : p > 0 ? 'var(--margin)' : 'var(--faint)';
  return { '--tone': tone } as React.CSSProperties;
};

const dayDiff = (date: string): number => {
  if (!isValidISODate(date)) return 0;
  const a = new Date(`${todayISO()}T00:00:00`);
  const b = new Date(`${date}T00:00:00`);
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcB - utcA) / 86400000);
};

const parseTimeToMinutes = (timeStr?: string): number | null => {
  if (!timeStr) return null;
  const trimmed = timeStr.trim();
  const m12 = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const mins = Number(m12[2]);
    const mer = m12[3].toUpperCase();
    if (h < 1 || h > 12 || mins > 59) return null;
    if (mer === 'AM') {
      if (h === 12) h = 0;
    } else if (h !== 12) {
      h += 12;
    }
    return h * 60 + mins;
  }
  const m24 = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h = Number(m24[1]);
    const mins = Number(m24[2]);
    if (h < 0 || h > 23 || mins > 59) return null;
    return h * 60 + mins;
  }
  return null;
};

const DAY_INDEX_MAP: DayKey[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const getDayKeyForISO = (iso: string): DayKey => {
  const idx = new Date(`${iso}T12:00:00`).getDay();
  return DAY_INDEX_MAP[idx];
};

const getWeekDates = (anchorISO: string): string[] => getWeekBounds(anchorISO).dates;

const getMonthGridDates = (anchorISO: string): { iso: string; inMonth: boolean }[] => {
  const d = new Date(`${anchorISO}T12:00:00`);
  const year = d.getFullYear();
  const month = d.getMonth();
  const firstISO = `${year}-${String(month + 1).padStart(2, '0')}-01`;
  const firstDay = new Date(`${firstISO}T12:00:00`).getDay();
  const leadDays = firstDay === 0 ? 6 : firstDay - 1;
  const gridStartISO = addDays(firstISO, -leadDays);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = Math.ceil((leadDays + daysInMonth) / 7) * 7;
  return Array.from({ length: totalCells }, (_, i) => {
    const iso = addDays(gridStartISO, i);
    const cellMonth = Number(iso.slice(5, 7)) - 1;
    return { iso, inMonth: cellMonth === month };
  });
};

const shiftMonth = (anchorISO: string, delta: number): string => {
  const [y, m] = anchorISO.split('-').map(Number);
  const target = new Date(y, m - 1 + delta, 1, 12, 0, 0);
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-01`;
};

const formatMonthYear = (iso: string): string =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });

const formatWeekRange = (weekDates: string[]): string => {
  const first = new Date(`${weekDates[0]}T12:00:00`);
  const last = new Date(`${weekDates[6]}T12:00:00`);
  const sameMonth = first.getMonth() === last.getMonth() && first.getFullYear() === last.getFullYear();
  const firstStr = first.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: sameMonth ? undefined : 'short',
  });
  const lastStr = last.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return `${firstStr} – ${lastStr}`;
};

interface InitialTimerResolved {
  durationSec: number;
  remainingSec: number;
  timerRunning: boolean;
  timerActive: boolean;
  endAt: number | null;
  focusSubject: string;
  focusTopic: string;
  expiredSession: { mins: number; subject: string; topic: string } | null;
}

const resolveTimerSnapshot = (
  saved: Partial<StoredTimerState> | null
): InitialTimerResolved => {
  const fallback: InitialTimerResolved = {
    durationSec: 25 * 60,
    remainingSec: 25 * 60,
    timerRunning: false,
    timerActive: false,
    endAt: null,
    focusSubject: 'History',
    focusTopic: '',
    expiredSession: null,
  };
  if (!saved || typeof saved.durationSec !== 'number' || saved.durationSec <= 0) {
    return fallback;
  }
  const durationSec = Math.min(99 * 3600 + 59 * 60 + 59, Math.max(1, saved.durationSec));
  const focusSubject = typeof saved.focusSubject === 'string' ? saved.focusSubject : 'History';
  const focusTopic = typeof saved.focusTopic === 'string' ? saved.focusTopic : '';

  if (saved.timerRunning && typeof saved.endAt === 'number') {
    const secsLeft = Math.ceil((saved.endAt - Date.now()) / 1000);
    if (secsLeft > 0) {
      return {
        durationSec,
        remainingSec: secsLeft,
        timerRunning: true,
        timerActive: true,
        endAt: saved.endAt,
        focusSubject,
        focusTopic,
        expiredSession: null,
      };
    }
    return {
      durationSec,
      remainingSec: 0,
      timerRunning: false,
      timerActive: true,
      endAt: null,
      focusSubject,
      focusTopic,
      expiredSession: {
        mins: Math.max(1, Math.round(durationSec / 60)),
        subject: focusSubject,
        topic: focusTopic.trim(),
      },
    };
  }

  if (saved.timerActive) {
    const remainingSec =
      typeof saved.remainingSec === 'number'
        ? Math.max(0, Math.min(durationSec, saved.remainingSec))
        : durationSec;
    return {
      durationSec,
      remainingSec,
      timerRunning: false,
      timerActive: true,
      endAt: null,
      focusSubject,
      focusTopic,
      expiredSession: null,
    };
  }

  return {
    durationSec,
    remainingSec: durationSec,
    timerRunning: false,
    timerActive: false,
    endAt: null,
    focusSubject,
    focusTopic,
    expiredSession: null,
  };
};

const loadInitialTimerSnapshot = (): InitialTimerResolved => {
  try {
    const saved = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY) || 'null') as
      | Partial<StoredTimerState>
      | null;
    return resolveTimerSnapshot(saved);
  } catch {
    return resolveTimerSnapshot(null);
  }
};

function BrandLogo() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <ellipse cx="16" cy="16" rx="14" ry="7" transform="rotate(-32 16 16)" stroke="currentColor" strokeWidth="2" />
      <circle cx="16" cy="16" r="5" fill="currentColor" />
      <circle cx="27" cy="7.5" r="3" style={{ fill: 'var(--margin)' }} />
    </svg>
  );
}

const WHEEL_ITEM_HEIGHT = 56;

function TimerWheelColumn({
  label,
  value,
  max,
  active,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  active: boolean;
  onChange: (val: number) => void;
}) {
  const count = max + 1;
  const listRef = useRef<HTMLDivElement | null>(null);
  const syncingRef = useRef(false);
  const recenterTimerRef = useRef<number | null>(null);

  const items = useMemo(
    () => Array.from({ length: count * 3 }, (_, idx) => idx % count),
    [count]
  );

  useEffect(() => {
    const el = listRef.current;
    if (!el || !active) return;
    const currentCenterIdx = Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT) + 1;
    const currentVal = ((currentCenterIdx % count) + count) % count;
    const targetTop = (count + value - 1) * WHEEL_ITEM_HEIGHT;
    if (currentVal !== value || el.scrollTop === 0) {
      syncingRef.current = true;
      el.scrollTop = targetTop;
      requestAnimationFrame(() => {
        syncingRef.current = false;
      });
    }
  }, [value, active, count]);

  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (recenterTimerRef.current !== null) {
        window.clearTimeout(recenterTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const handleScroll = () => {
    if (syncingRef.current || scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = listRef.current;
      if (!el || syncingRef.current) return;
      const centerIdx = Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT) + 1;
      const nextVal = ((centerIdx % count) + count) % count;
      if (nextVal !== value) {
        onChange(nextVal);
      }
      if (recenterTimerRef.current !== null) {
        window.clearTimeout(recenterTimerRef.current);
      }
      recenterTimerRef.current = window.setTimeout(() => {
        if (!listRef.current) return;
        const settledIdx = Math.round(listRef.current.scrollTop / WHEEL_ITEM_HEIGHT) + 1;
        if (settledIdx < count || settledIdx >= count * 2) {
          const settledVal = ((settledIdx % count) + count) % count;
          syncingRef.current = true;
          listRef.current.scrollTop = (count + settledVal - 1) * WHEEL_ITEM_HEIGHT;
          requestAnimationFrame(() => {
            syncingRef.current = false;
          });
        }
      }, 140);
    });
  };

  const stepBy = (delta: number) => {
    const el = listRef.current;
    const nextVal = (value + delta + count) % count;
    onChange(nextVal);
    if (el) {
      el.scrollTo({
        top: el.scrollTop + delta * WHEEL_ITEM_HEIGHT,
        behavior: 'smooth',
      });
    }
  };

  return (
    <div className="wheel-col">
      <div className="wheel-label">{label}</div>
      <div className="wheel-viewport">
        <div ref={listRef} className="wheel-scroll" onScroll={handleScroll} aria-label={label}>
          {items.map((num, idx) => (
            <button
              key={idx}
              type="button"
              tabIndex={-1}
              className={`wheel-item ${num === value ? 'selected' : ''}`}
              onClick={() => {
                const centerIdx = listRef.current
                  ? Math.round(listRef.current.scrollTop / WHEEL_ITEM_HEIGHT) + 1
                  : count + value;
                const diff = idx - centerIdx;
                if (diff !== 0) {
                  stepBy(diff > 0 ? 1 : -1);
                }
              }}
            >
              {String(num).padStart(2, '0')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function WeekBars({ summary }: { summary: WeeklyStudySummary }) {
  const max = Math.max(60, ...summary.days.map((d) => d.minutes));

  return (
    <div
      className="week-bars"
      role="group"
      aria-label={`Weekly study time, Monday ${summary.weekStart} to Sunday ${summary.weekEnd}: ${minsText(summary.totalMinutes)} total`}
    >
      {summary.days.map((day) => {
        const barHeight = Math.max(3, (day.minutes / max) * 96);
        return (
          <div
            className={`week-bar-wrap ${day.isToday ? 'today' : ''}`}
            key={day.date}
            title={`${day.shortName} ${day.date}: ${day.minutes > 0 ? minsText(day.minutes) : '0h 0m'}`}
          >
            <div className="week-val">{day.minutes ? minsText(day.minutes) : ''}</div>
            <div className="week-bar" style={{ height: `${barHeight}px` }} />
            <div className="week-label">{day.label}</div>
          </div>
        );
      })}
    </div>
  );
}

function TaskItemRow({
  task,
  onToggle,
  onEdit,
  onDelete,
}: {
  task: StudyTask;
  onToggle: (id: number, done: boolean) => void;
  onEdit: (task: StudyTask) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <div className={`row ${task.done ? 'done' : ''}`}>
      <input
        type="checkbox"
        checked={task.done}
        onChange={(e) => onToggle(task.id, e.target.checked)}
        aria-label={`Mark ${task.title} completed`}
      />
      <div className="row-main">
        <div className="row-title">{task.title}</div>
        <div className="row-meta">
          {task.subject}
          {task.time ? `, ${formatTime12h(task.time)}` : ''}, {task.duration} min, {fmtDate(task.date)}
        </div>
      </div>
      <button type="button" className="icon-btn" onClick={() => onEdit(task)} title="Edit task" aria-label={`Edit ${task.title}`}>
        <Pencil size={16} />
      </button>
      <button type="button" className="icon-btn danger" onClick={() => onDelete(task.id)} title="Delete task" aria-label={`Delete ${task.title}`}>
        <Trash2 size={16} />
      </button>
    </div>
  );
}

export default function App() {
  const initialLoadRef = useRef<ReturnType<typeof loadInitialAppState> | null>(null);
  if (initialLoadRef.current === null) {
    initialLoadRef.current = loadInitialAppState();
  }
  const [state, setState] = useState<AppState>(() => initialLoadRef.current!.state);
  const hydrationDoneRef = useRef(hasMeaningfulAppData(initialLoadRef.current.state));
  const stateRef = useRef(state);
  stateRef.current = state;

  const [activePage, setActivePage] = useState<PageId>('overview');
  const [selectedDate, setSelectedDate] = useState<string>(todayISO);
  const [calendarMode, setCalendarMode] = useState<CalendarMode>('week');
  const [calendarAnchor, setCalendarAnchor] = useState<string>(todayISO);
  const [examPlanModalOpen, setExamPlanModalOpen] = useState(false);
  const [addingSecondary, setAddingSecondary] = useState(false);
  const [secTitle, setSecTitle] = useState('');
  const [secDate, setSecDate] = useState(todayISO);
  const [secSubject, setSecSubject] = useState('Mathematics');
  const [secMarks, setSecMarks] = useState('');
  const [secSyllabus, setSecSyllabus] = useState('');
  const plannerTopRef = useRef<HTMLDivElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [topMenuOpen, setTopMenuOpen] = useState(false);
  const desktopMenuRef = useRef<HTMLDivElement | null>(null);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!topMenuOpen) return;
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      const inDesktop = desktopMenuRef.current?.contains(target) ?? false;
      const inMobile = mobileMenuRef.current?.contains(target) ?? false;
      if (!inDesktop && !inMobile) {
        setTopMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTopMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [topMenuOpen]);

  // Toast
  const [toastMsg, setToastMsg] = useState('');
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setToastVisible(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastVisible(false);
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Persist state to primary localStorage immediately and debounce IndexedDB mirror writes
  // so rapid checkbox toggles or typing never cause storage-transaction jank.
  const stateIdbTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!hydrationDoneRef.current && !hasMeaningfulAppData(state)) {
      return;
    }
    saveAppStateToLocalStorage(state);
    if (stateIdbTimerRef.current !== null) {
      window.clearTimeout(stateIdbTimerRef.current);
    }
    stateIdbTimerRef.current = window.setTimeout(() => {
      stateIdbTimerRef.current = null;
      void saveAppStateToIndexedDB(stateRef.current);
    }, 250);
    return () => {
      if (stateIdbTimerRef.current !== null) {
        window.clearTimeout(stateIdbTimerRef.current);
        stateIdbTimerRef.current = null;
      }
    };
  }, [state]);

  // Connectivity state
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Register offline-first service worker safely
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let active = true;

    const registerSW = async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        if (!active) return;
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              showToast('Updated offline cache is ready');
            }
          });
        });
      } catch {
        // Ignore service worker registration errors on restricted environments
      }
    };

    if (document.readyState === 'complete') {
      registerSW();
      return () => {
        active = false;
      };
    }

    window.addEventListener('load', registerSW, { once: true });
    return () => {
      active = false;
      window.removeEventListener('load', registerSW);
    };
  }, [showToast]);

  // Daily reminder scheduling (Android AlarmManager on native APK; setTimeout fallback on web)
  const nativeAndroid = isNativeAndroid();
  const reminderTimeoutRef = useRef<number | null>(null);
  const [reminderInput, setReminderInput] = useState(state.reminderTime || '19:00');
  const [alarmPermissions, setAlarmPermissions] = useState<AlarmPermissionStatus | null>(null);
  const [nativeOverlayAlarm, setNativeOverlayAlarm] = useState<{
    title: string;
    body: string;
  } | null>(null);

  const refreshAlarmPermissions = useCallback(async () => {
    if (!nativeAndroid) return null;
    const status = await getNativeAlarmPermissions();
    if (status) {
      setAlarmPermissions(status);
    }
    return status;
  }, [nativeAndroid]);

  useEffect(() => {
    setReminderInput(state.reminderTime || '19:00');
  }, [state.reminderTime]);

  const scheduleReminder = useCallback(
    (timeStr: string, enabled = true) => {
      const cleanTime = timeStr || '19:00';
      if (reminderTimeoutRef.current !== null) {
        window.clearTimeout(reminderTimeoutRef.current);
        reminderTimeoutRef.current = null;
      }

      if (!enabled) {
        if (nativeAndroid) {
          void scheduleNativeDailyReminder({ time: cleanTime, enabled: false });
        }
        return;
      }

      if (nativeAndroid) {
        void scheduleNativeDailyReminder({ time: cleanTime, enabled: true }).then((res) => {
          if (res) {
            setAlarmPermissions(res);
          }
          if (res && res.scheduled === false && res.errorCode === 'EXACT_ALARM_PERMISSION_REQUIRED') {
            showToast(res.error || 'Enable "Alarms & reminders" for exact daily reminders');
          }
        });
        return;
      }

      const match = cleanTime.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
      const h = match ? Number(match[1]) : 19;
      const m = match ? Number(match[2]) : 0;
      const safeTime = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      const now = new Date();
      const next = new Date();
      next.setHours(h, m, 0, 0);
      if (next <= now) {
        next.setDate(next.getDate() + 1);
      }
      const delayMs = Math.max(1000, next.getTime() - now.getTime());
      reminderTimeoutRef.current = window.setTimeout(() => {
        try {
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('StudyOrbit', {
              body: 'Your planned study time is here. Open your study plan and choose one small task.',
            });
          }
        } catch {
          // Notification constructor may throw in restricted WebViews
        }
        scheduleReminder(safeTime, true);
      }, delayMs);
    },
    [nativeAndroid, showToast]
  );

  useEffect(() => {
    const enabled = state.dailyReminderEnabled !== false;
    if (nativeAndroid) {
      if (wasDataExplicitlyCleared() && !hasMeaningfulAppData(state)) {
        return;
      }
      void scheduleNativeDailyReminder({
        time: state.reminderTime || '19:00',
        enabled,
      });
      return;
    }
    scheduleReminder(state.reminderTime || '19:00', enabled);
    return () => {
      if (reminderTimeoutRef.current !== null) {
        window.clearTimeout(reminderTimeoutRef.current);
      }
    };
  }, [nativeAndroid, state.reminderTime, state.dailyReminderEnabled, scheduleReminder]);

  const requestNotifications = async () => {
    if (nativeAndroid) {
      let status = await requestNativeNotificationPermission();
      if (status && !status.notificationsGranted) {
        status = await openNativeNotificationSettings();
      }
      if (status && status.notificationsGranted && !status.exactAlarmGranted) {
        status = await requestNativeExactAlarmPermission();
      }
      if (status) {
        setAlarmPermissions(status);
        if (status.notificationsGranted && status.exactAlarmGranted) {
          showToast('Alarm notifications & exact alarms enabled');
        } else if (status.notificationsGranted) {
          showToast('Notifications enabled. Allow exact alarms for precise background timing.');
        } else {
          showToast('Notification permission is required for background alarms');
        }
      }
      return;
    }

    if (!('Notification' in window)) {
      showToast('Notifications are not supported by this browser');
      return;
    }
    const p = await Notification.requestPermission();
    showToast(
      p === 'granted'
        ? 'Notifications enabled'
        : p === 'denied'
          ? 'Notifications were blocked'
          : 'Permission not granted'
    );
  };

  const requestExactAlarms = async () => {
    if (!nativeAndroid) return;
    const status = await requestNativeExactAlarmPermission();
    if (status) {
      setAlarmPermissions(status);
      showToast(
        status.exactAlarmGranted
          ? 'Exact alarm permission granted'
          : 'Enable "Alarms & reminders" for exact timing'
      );
    }
  };

  const requestBatteryExemption = async () => {
    if (!nativeAndroid) return;
    const status = await requestNativeBatteryOptimizationExemption();
    if (status) {
      setAlarmPermissions(status);
      showToast(
        status.batteryOptimizationIgnored
          ? 'Unrestricted background battery enabled'
          : 'Allow unrestricted battery usage for reliable background reminders'
      );
    }
  };

  const navigate = (page: PageId) => {
    setTopMenuOpen(false);
    setActivePage(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Planner custom task form state
  const [taskDate, setTaskDate] = useState(todayISO);
  const [taskTime, setTaskTime] = useState('18:00');
  const [taskSubject, setTaskSubject] = useState('History');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDuration, setTaskDuration] = useState(25);
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');
  const [editingTaskId, setEditingTaskId] = useState<number | null>(null);
  const [addTaskModalOpen, setAddTaskModalOpen] = useState(false);

  const openAddTaskModal = () => {
    setEditingTaskId(null);
    setTaskDate(selectedDate);
    setTaskTime('18:00');
    setTaskSubject('History');
    setTaskTitle('');
    setTaskDuration(25);
    setAddTaskModalOpen(true);
  };

  const openEditTaskModal = (task: StudyTask) => {
    setEditingTaskId(task.id);
    setTaskDate(task.date);
    setTaskTime(task.time || '');
    setTaskSubject(task.subject);
    setTaskTitle(task.title);
    setTaskDuration(task.duration);
    setAddTaskModalOpen(true);
  };

  const handleSaveTask = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = taskTitle.trim();
    if (!trimmed) return;
    const cleanTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(taskTime) ? taskTime : undefined;
    if (editingTaskId !== null) {
      setState((prev) => ({
        ...prev,
        tasks: prev.tasks.map((t) => {
          if (t.id !== editingTaskId) return t;
          const next: StudyTask = {
            ...t,
            date: taskDate,
            subject: taskSubject,
            title: trimmed,
            duration: taskDuration,
          };
          if (cleanTime) {
            next.time = cleanTime;
          } else {
            delete next.time;
          }
          return next;
        }),
      }));
      setEditingTaskId(null);
      setTaskTitle('');
      setAddTaskModalOpen(false);
      showToast('Task updated');
      return;
    }
    setState((prev) => ({
      ...prev,
      tasks: [
        ...prev.tasks,
        {
          id: Math.max(Date.now(), ...prev.tasks.map((t) => t.id), 0) + 1,
          date: taskDate,
          ...(cleanTime ? { time: cleanTime } : {}),
          subject: taskSubject,
          title: trimmed,
          duration: taskDuration,
          done: false,
        },
      ],
    }));
    setTaskTitle('');
    setAddTaskModalOpen(false);
    showToast('Task added to your plan');
  };

  const toggleTask = (id: number, done: boolean) => {
    setState((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => (t.id === id ? { ...t, done } : t)),
    }));
  };

  const deleteTask = (id: number) => {
    setState((prev) => ({
      ...prev,
      tasks: prev.tasks.filter((t) => t.id !== id),
    }));
    showToast('Task removed');
  };

  const effectiveWeeklySystem = useMemo<Record<DayKey, DayPlanData>>(() => {
    const base = {} as Record<DayKey, DayPlanData>;
    for (const key of DAY_ORDER) {
      base[key] = state.customWeeklySystem?.[key] || {
        key,
        shortLabel: WEEKLY_SYSTEM[key].shortLabel,
        label: WEEKLY_SYSTEM[key].label,
        subtitle: 'No routine yet',
        primaryFocus: '',
        selfStudyTarget: '0 h',
        specialRuleText: '',
        tuitionSummary: '',
        slots: [],
      };
    }
    return base;
  }, [state.customWeeklySystem]);

  const customRoutineDayKeys = useMemo(
    () =>
      (Object.keys(state.customWeeklySystem || {}) as DayKey[]).filter(
        (key) => (state.customWeeklySystem?.[key]?.slots?.length ?? 0) > 0
      ),
    [state.customWeeklySystem]
  );
  const hasAnyRoutine = customRoutineDayKeys.length > 0;

  const [today, setToday] = useState<string>(todayISO);
  useEffect(() => {
    let timerId: number | null = null;
    const syncToday = () => {
      const next = todayISO();
      setToday((prev) => (prev === next ? prev : next));
    };
    const scheduleMidnightCheck = () => {
      if (timerId !== null) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        syncToday();
        scheduleMidnightCheck();
      }, msUntilNextLocalMidnight());
    };
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        syncToday();
        scheduleMidnightCheck();
      }
    };
    scheduleMidnightCheck();
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    return () => {
      if (timerId !== null) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, []);
  const todayDayKey = getDayKeyForISO(today);
  const todayResolved = useMemo(
    () => resolveScheduleForDate(today, effectiveWeeklySystem, state.scheduleExceptions),
    [today, effectiveWeeklySystem, state.scheduleExceptions]
  );
  const todayDayPlan = todayResolved.plan;
  const todayIsException = todayResolved.isException;
  const activeDayKey = getDayKeyForISO(selectedDate);
  const activeResolved = useMemo(
    () => resolveScheduleForDate(selectedDate, effectiveWeeklySystem, state.scheduleExceptions),
    [selectedDate, effectiveWeeklySystem, state.scheduleExceptions]
  );
  const activeDayPlan = activeResolved.plan;
  const activeIsException = activeResolved.isException;
  const sortedExceptionDates = useMemo(
    () => getSortedExceptionDates(state.scheduleExceptions),
    [state.scheduleExceptions]
  );

  const selectedDayChecks = state.routineChecks[`${selectedDate}:${activeDayKey}`] || {};
  const todayChecks = state.routineChecks[`${today}:${todayDayKey}`] || {};

  const toggleRoutineSlot = (dateISO: string, dayKey: DayKey, slotId: string) => {
    const k = `${dateISO}:${dayKey}`;
    setState((prev) => {
      const current = prev.routineChecks[k] || {};
      return {
        ...prev,
        routineChecks: {
          ...prev.routineChecks,
          [k]: {
            ...current,
            [slotId]: !current[slotId],
          },
        },
      };
    });
  };

  // Remounts the chat after a data reset so it drops transient draft state.
  const [chatResetKey, setChatResetKey] = useState(0);
  const [sessions, setSessions] = useState<ChatSession<ChatMessage>[]>(() => loadSessions<ChatMessage>());
  const [activeId, setActiveId] = useState(() => sessions[0]?.id || newSessionId());
  const [memory, setMemory] = useState<ChatMemory>(() => loadMemory());
  const [memoryMeta, setMemoryMeta] = useState<ChatMemoryMeta>(() => loadMemoryMeta(loadMemory()));
  const [memoryNote, setMemoryNote] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(null);

  useEffect(() => {
    saveSessions(sessions);
  }, [sessions]);

  useEffect(() => {
    saveMemory(memory);
  }, [memory]);

  useEffect(() => {
    saveMemoryMeta(memoryMeta);
  }, [memoryMeta]);

  // Optional Firebase Cloud Sync (offline-first: app never blocks on login)
  const {
    user: cloudUser,
    authReady: cloudAuthReady,
    signingIn: cloudSigningIn,
    authError: cloudAuthError,
    clearAuthError: clearCloudAuthError,
    signIn: signInCloud,
    signOut: signOutCloud,
  } = useFirebaseAuth();
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudLastSyncedAt, setCloudLastSyncedAt] = useState<string>('');
  const [cloudSyncError, setCloudSyncError] = useState<string>('');
  const cloudMetaRef = useRef<CloudSnapshotMeta | null>(null);
  const cloudLastFingerprintRef = useRef<string>('');
  const cloudHydratedUidRef = useRef<string | null>(null);
  const cloudSyncInFlightRef = useRef(false);
  const cloudSyncPausedAfterClearRef = useRef(false);
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const memoryMetaRef = useRef(memoryMeta);
  memoryMetaRef.current = memoryMeta;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const formatSyncTime = () =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const runInitialCloudSync = useCallback(
    async (activeUser: NonNullable<typeof cloudUser>, notify = false) => {
      if (cloudSyncInFlightRef.current) return;
      if (!activeUser.emailVerified) {
        setCloudSyncError('Please verify your Google email address before syncing.');
        return;
      }
      if (!navigator.onLine) {
        if (notify) showToast('Offline — will sync when online');
        return;
      }
      cloudSyncInFlightRef.current = true;
      setCloudSyncing(true);
      setCloudSyncError('');
      try {
        const previousOwnerUid = getStoredCloudOwnerUid();
        const transition = planAccountTransition({
          previousOwnerUid,
          nextUid: activeUser.uid,
        });

        let baseState = stateRef.current;
        let baseMemory = memoryRef.current;
        let baseMemoryMeta = memoryMetaRef.current;
        let baseSessions = sessionsRef.current;

        if (transition === 'switch_account') {
          if (previousOwnerUid) {
            stashAccountSnapshot(previousOwnerUid, {
              state: stateRef.current,
              memory: memoryRef.current,
              memoryMeta: memoryMetaRef.current,
              sessions: sessionsRef.current,
            });
          }
          const incomingSnapshot = loadAccountSnapshot<ChatMessage>(activeUser.uid);
          baseState = incomingSnapshot ? incomingSnapshot.state : createEmptyAppState();
          baseMemory = incomingSnapshot ? incomingSnapshot.memory : {};
          baseMemoryMeta = incomingSnapshot?.memoryMeta || loadMemoryMeta(baseMemory);
          baseSessions = incomingSnapshot ? incomingSnapshot.sessions : [];
        }

        await ensureOwnerDocs(activeUser);
        const pulled = await pullCloudState(activeUser.uid);
        const mergedState = mergeAppStates(pulled.state, baseState);
        if (pulled.meta.preferencesDigest !== null && !hasMeaningfulAppData(baseState)) {
          mergedState.reminderTime = pulled.state.reminderTime;
          mergedState.dailyReminderEnabled = pulled.state.dailyReminderEnabled;
          mergedState.motivationalNotificationsEnabled = pulled.state.motivationalNotificationsEnabled;
          mergedState.alarmSoundId = pulled.state.alarmSoundId;
          mergedState.examStartDate = pulled.state.examStartDate;
          mergedState.examName = pulled.state.examName;
        }
        const mergedMemory: ChatMemory = { ...pulled.memory, ...baseMemory };
        const mergedSessions = mergeChatSessions<ChatMessage>(
          pulled.chatSessions as ChatSession<ChatMessage>[],
          baseSessions
        );

        const mergedFp = computeSyncFingerprint(mergedState, mergedMemory, mergedSessions);
        const pulledFp = computeSyncFingerprint(pulled.state, pulled.memory, pulled.chatSessions);

        let nextMeta = pulled.meta;
        if (
          mergedFp !== pulledFp ||
          pulled.meta.preferencesDigest === null ||
          pulled.meta.examDataDigest === null
        ) {
          nextMeta = await pushCloudState(
            activeUser,
            mergedState,
            mergedMemory,
            mergedSessions,
            pulled.meta,
            { allowDeletes: transition === 'same' && !cloudSyncPausedAfterClearRef.current }
          );
        }

        setStoredCloudOwnerUid(activeUser.uid);
        cloudMetaRef.current = nextMeta;
        cloudLastFingerprintRef.current = mergedFp;
        cloudHydratedUidRef.current = activeUser.uid;
        cloudSyncPausedAfterClearRef.current = false;

        const localFp = computeSyncFingerprint(
          stateRef.current,
          memoryRef.current,
          sessionsRef.current
        );
        if (mergedFp !== localFp || transition === 'switch_account') {
          hydrationDoneRef.current = true;
          setState(mergedState);
          setMemory(mergedMemory);
          setMemoryMeta(() => {
            const nextMetaEntries: ChatMemoryMeta = { ...baseMemoryMeta };
            const now = Date.now();
            for (const key of Object.keys(mergedMemory)) {
              if (!nextMetaEntries[key]) {
                nextMetaEntries[key] = { source: 'manual', updatedAt: now };
              }
            }
            return nextMetaEntries;
          });
          setSessions(mergedSessions);
          if (transition === 'switch_account') {
            setActiveId(mergedSessions[0]?.id || newSessionId());
            setConfirmDeleteChatId(null);
            setChatResetKey((n) => n + 1);
            setReminderInput(mergedState.reminderTime || '19:00');
            setAddTaskModalOpen(false);
            setEditingTaskId(null);
            setExamPlanModalOpen(false);
            setAddingSecondary(false);
            setPendingRestore(null);
            setManualBackup(null);
            setConfirmClearOpen(false);
            setDataActionError('');
          }
        }
        setCloudLastSyncedAt(formatSyncTime());
        if (notify) showToast('Synced with cloud');
      } catch (error) {
        setCloudSyncError(formatCloudErrorMessage(error));
        if (notify) showToast('Cloud sync failed');
      } finally {
        cloudSyncInFlightRef.current = false;
        setCloudSyncing(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!cloudAuthReady) return;
    if (!cloudUser) {
      cloudHydratedUidRef.current = null;
      cloudMetaRef.current = null;
      cloudLastFingerprintRef.current = '';
      cloudSyncPausedAfterClearRef.current = false;
      setCloudSyncError('');
      return;
    }
    if (!isOnline) return;
    if (cloudSyncPausedAfterClearRef.current) return;
    if (cloudHydratedUidRef.current === cloudUser.uid) return;
    void runInitialCloudSync(cloudUser, false);
  }, [cloudAuthReady, cloudUser, isOnline, runInitialCloudSync]);

  // Retry initial cloud sync when returning to the foreground while online
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!cloudAuthReady || !cloudUser || !navigator.onLine) return;
      if (cloudSyncPausedAfterClearRef.current) return;
      if (cloudHydratedUidRef.current !== cloudUser.uid) {
        void runInitialCloudSync(cloudUser, false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [cloudAuthReady, cloudUser, runInitialCloudSync]);

  // Debounced auto-sync (>= 2000ms) while signed in
  useEffect(() => {
    if (!cloudUser || !cloudUser.emailVerified || !isOnline) return;
    if (cloudSyncPausedAfterClearRef.current) return;
    if (cloudHydratedUidRef.current !== cloudUser.uid) return;
    if (!cloudMetaRef.current) return;

    const currentFp = computeSyncFingerprint(state, memory, sessions);
    if (currentFp === cloudLastFingerprintRef.current) return;

    const timerId = window.setTimeout(async () => {
      if (
        cloudSyncInFlightRef.current ||
        !cloudMetaRef.current ||
        cloudSyncPausedAfterClearRef.current
      ) {
        return;
      }
      const latestState = stateRef.current;
      const latestMemory = memoryRef.current;
      const latestSessions = sessionsRef.current;
      const latestFp = computeSyncFingerprint(latestState, latestMemory, latestSessions);
      if (latestFp === cloudLastFingerprintRef.current) return;

      cloudSyncInFlightRef.current = true;
      setCloudSyncing(true);
      setCloudSyncError('');
      try {
        const nextMeta = await pushCloudState(
          cloudUser,
          latestState,
          latestMemory,
          latestSessions,
          cloudMetaRef.current,
          { allowDeletes: true }
        );
        cloudMetaRef.current = nextMeta;
        cloudLastFingerprintRef.current = latestFp;
        setCloudLastSyncedAt(formatSyncTime());
      } catch (error) {
        setCloudSyncError(formatCloudErrorMessage(error));
      } finally {
        cloudSyncInFlightRef.current = false;
        setCloudSyncing(false);
      }
    }, 2000);

    return () => window.clearTimeout(timerId);
  }, [cloudUser, isOnline, state, memory, sessions]);

  const handleCloudSignIn = async () => {
    clearCloudAuthError();
    setCloudSyncError('');
    cloudSyncPausedAfterClearRef.current = false;
    const signedInUser = await signInCloud();
    if (signedInUser) {
      await runInitialCloudSync(signedInUser, true);
    }
  };

  const handleCloudSignOut = async () => {
    setCloudSyncError('');
    if (cloudUser) {
      stashAccountSnapshot(cloudUser.uid, {
        state: stateRef.current,
        memory: memoryRef.current,
        sessions: sessionsRef.current,
      });
      setStoredCloudOwnerUid(cloudUser.uid);
    }
    cloudHydratedUidRef.current = null;
    cloudMetaRef.current = null;
    cloudLastFingerprintRef.current = '';
    cloudSyncPausedAfterClearRef.current = false;
    await signOutCloud();
    showToast('Signed out. Offline copy stays on this device.');
  };

  const memoryLabel = (key: string): string => {
    const text = key.replace(/_/g, ' ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  };

  const addMemoryNote = () => {
    const value = memoryNote.trim();
    if (!value) return;
    const key = `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const merged = applyMemoryUpdateWithMeta(
      memoryRef.current,
      memoryMetaRef.current,
      { set: { [key]: value } },
      'manual'
    );
    setMemory(merged.memory);
    setMemoryMeta(merged.meta);
    setMemoryNote('');
    showToast('Saved to memory');
  };

  const openHistoryChat = (id: string) => {
    setActiveId(id);
    setConfirmDeleteChatId(null);
    navigate('chat');
  };

  const handleConfirmDeleteHistoryChat = (id: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== id));
    setConfirmDeleteChatId(null);
    if (id === activeId) setActiveId(newSessionId());
    showToast('Chat deleted');
  };

  const applyRoutineDays = useCallback((days: DayPlanData[]): ApplyResult => {
    const { result } = applyRoutineDaysToAppState(stateRef.current, days);
    if (!result.ok) {
      showToast(result.error || 'Could not apply routine update.');
      return result;
    }

    setState((prev) => applyRoutineDaysToAppState(prev, days).nextState);

    const firstException = days.find((d) => d && d.date && result.appliedKeys.includes(`date:${d.date.trim()}`));
    const firstRecurring = days.find((d) => d && !d.date && result.appliedKeys.includes(d.key));

    if (result.appliedExceptionCount > 0 && result.appliedRecurringCount === 0) {
      showToast(
        result.appliedExceptionCount === 1 && firstException?.date
          ? `One-off schedule saved for ${fmtDate(firstException.date)} (${firstException.label} routine unchanged)`
          : `Saved ${result.appliedExceptionCount} one-off date exceptions`
      );
    } else if (result.appliedExceptionCount > 0 && result.appliedRecurringCount > 0) {
      showToast(
        `Updated ${result.appliedRecurringCount} weekly day${result.appliedRecurringCount === 1 ? '' : 's'} and ${result.appliedExceptionCount} one-off date${result.appliedExceptionCount === 1 ? '' : 's'}`
      );
    } else {
      showToast(
        result.appliedRecurringCount === 1 && firstRecurring
          ? `${firstRecurring.label} routine updated`
          : `Updated routine for ${result.appliedRecurringCount} days`
      );
    }
    return result;
  }, [showToast]);

  const removeScheduleException = useCallback((dateISO: string) => {
    setState((prev) => ({
      ...prev,
      scheduleExceptions: removeDateException(prev.scheduleExceptions, dateISO),
    }));
    showToast(`Exception removed for ${fmtDate(dateISO)} — reverted to weekly routine`);
  }, [showToast]);

  const resetRoutineToDefault = useCallback(() => {
    setState((prev) => ({
      ...prev,
      customWeeklySystem: {},
    }));
    showToast('Weekly routine cleared');
  }, [showToast]);

  const getDayProgress = useCallback(
    (iso: string) => {
      const dk = getDayKeyForISO(iso);
      const { plan, isException } = resolveScheduleForDate(
        iso,
        effectiveWeeklySystem,
        state.scheduleExceptions
      );
      const checks = state.routineChecks[`${iso}:${dk}`] || {};
      const routineDone = plan.slots.filter((s) => checks[s.id]).length;
      const routineTotal = plan.slots.length;
      const dayExtraTasks = state.tasks.filter((t) => t.date === iso);
      const extraDone = dayExtraTasks.filter((t) => t.done).length;
      const extraTotal = dayExtraTasks.length;
      const done = routineDone + extraDone;
      const total = routineTotal + extraTotal;
      const percent = total ? Math.round((done / total) * 100) : 0;
      return { routineDone, routineTotal, extraDone, extraTotal, done, total, percent, isException };
    },
    [effectiveWeeklySystem, state.scheduleExceptions, state.routineChecks, state.tasks]
  );

  const selectedDayProgress = useMemo(
    () => getDayProgress(selectedDate),
    [getDayProgress, selectedDate]
  );

  const weekDates = useMemo(() => getWeekDates(calendarAnchor), [calendarAnchor]);
  const monthGridDates = useMemo(() => getMonthGridDates(calendarAnchor), [calendarAnchor]);

  const [nowMinutes, setNowMinutes] = useState<number>(() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  });
  const [earlierExpanded, setEarlierExpanded] = useState(true);

  useEffect(() => {
    const syncClock = () => {
      const d = new Date();
      const next = d.getHours() * 60 + d.getMinutes();
      setNowMinutes((prev) => (prev === next ? prev : next));
    };
    const id = window.setInterval(syncClock, 30000);
    window.addEventListener('focus', syncClock);
    document.addEventListener('visibilitychange', syncClock);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', syncClock);
      document.removeEventListener('visibilitychange', syncClock);
    };
  }, []);

  const todayOverviewSlots = useMemo(() => {
    const nonBreak = todayDayPlan.slots.filter((s) => s.category !== 'break');
    const upcoming: { slot: RoutineSlot; isNow: boolean }[] = [];
    for (const slot of nonBreak) {
      const startMin = parseTimeToMinutes(slot.start) ?? 0;
      const rawEnd = parseTimeToMinutes(slot.end);
      const effectiveEndMin =
        rawEnd === null ? startMin + 30 : rawEnd <= startMin ? 1440 : rawEnd;
      if (effectiveEndMin > nowMinutes) {
        upcoming.push({
          slot,
          isNow: nowMinutes >= startMin && nowMinutes < effectiveEndMin,
        });
      }
    }
    return upcoming.slice(0, 5);
  }, [todayDayPlan.slots, nowMinutes]);

  const { activeAndUpcomingSlots, earlierSlots } = useMemo(() => {
    if (selectedDate !== today) {
      return {
        activeAndUpcomingSlots: activeDayPlan.slots.map((slot) => ({
          slot,
          status: undefined as 'now' | 'next' | undefined,
        })),
        earlierSlots: [] as RoutineSlot[],
      };
    }

    const upcoming: { slot: RoutineSlot; status?: 'now' | 'next' }[] = [];
    const earlier: RoutineSlot[] = [];
    let hasCurrentNow = false;

    for (const slot of activeDayPlan.slots) {
      const startMin = parseTimeToMinutes(slot.start) ?? 0;
      const rawEnd = parseTimeToMinutes(slot.end);
      const effectiveEndMin =
        rawEnd === null ? startMin + 30 : rawEnd <= startMin ? 1440 : rawEnd;

      if (effectiveEndMin <= nowMinutes) {
        earlier.push(slot);
      } else {
        const isNow = nowMinutes >= startMin && nowMinutes < effectiveEndMin;
        if (isNow) hasCurrentNow = true;
        upcoming.push({ slot, status: isNow ? 'now' : undefined });
      }
    }

    if (!hasCurrentNow && upcoming.length > 0) {
      upcoming[0] = { ...upcoming[0], status: 'next' };
    }

    return { activeAndUpcomingSlots: upcoming, earlierSlots: earlier };
  }, [activeDayPlan.slots, selectedDate, today, nowMinutes]);

  const earlierMissedCount = useMemo(
    () => earlierSlots.filter((s) => !selectedDayChecks[s.id]).length,
    [earlierSlots, selectedDayChecks]
  );

  // Focus timer state (persisted across page refreshes via stored endAt)
  const initialTimerRef = useRef<InitialTimerResolved | null>(null);
  if (initialTimerRef.current === null) {
    initialTimerRef.current = loadInitialTimerSnapshot();
  }
  const initTimer = initialTimerRef.current;

  const [durationSec, setDurationSec] = useState(initTimer.durationSec);
  const [remainingSec, setRemainingSec] = useState(initTimer.remainingSec);
  const [timerRunning, setTimerRunning] = useState(initTimer.timerRunning);
  const [timerActive, setTimerActive] = useState(initTimer.timerActive);
  const [timerAlarmActive, setTimerAlarmActive] = useState(
    !nativeAndroid && Boolean(initTimer.expiredSession)
  );
  const [completedSessionInfo, setCompletedSessionInfo] = useState<{
    mins: number;
    subject: string;
    topic: string;
  } | null>(initTimer.expiredSession);
  const [focusSubject, setFocusSubject] = useState(initTimer.focusSubject);
  const [focusTopic, setFocusTopic] = useState(initTimer.focusTopic);
  const durationSecRef = useRef(durationSec);
  durationSecRef.current = durationSec;
  const focusSubjectRef = useRef(focusSubject);
  focusSubjectRef.current = focusSubject;
  const audioCtxRef = useRef<AudioContext | null>(null);
  const endAtRef = useRef<number | null>(initTimer.endAt);
  const completedRef = useRef(Boolean(initTimer.expiredSession));
  const pendingExpiredRef = useRef(initTimer.expiredSession);
  const timerModifiedRef = useRef(false);
  const timerPayloadRef = useRef<StoredTimerState>({
    durationSec: initTimer.durationSec,
    remainingSec: initTimer.remainingSec,
    timerRunning: initTimer.timerRunning,
    timerActive: initTimer.timerActive,
    endAt: initTimer.endAt,
    focusSubject: initTimer.focusSubject,
    focusTopic: initTimer.focusTopic,
  });

  const selectedAlarmSoundId = sanitizeAlarmSoundId(state.alarmSoundId);
  const selectedAlarmSoundLabel = getAlarmSoundDisplayName(
    selectedAlarmSoundId,
    state.customAlarmSoundLabel
  );
  const [previewingSoundId, setPreviewingSoundId] = useState<string | null>(null);
  const previewTimerRef = useRef<number | null>(null);

  const stopSoundPreview = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewingSoundId(null);
    stopWebAlarmPreview();
    if (nativeAndroid) {
      void stopNativePreviewSound();
    }
  }, [nativeAndroid]);

  const toggleSoundPreview = useCallback(
    (soundId: string, customUri?: string) => {
      if (previewingSoundId === soundId) {
        stopSoundPreview();
        return;
      }
      stopSoundPreview();
      setPreviewingSoundId(soundId);

      if (nativeAndroid) {
        void previewNativeAlarmSound({ soundId, customUri }).then((playing) => {
          if (!playing) {
            setPreviewingSoundId(null);
          }
        });
        previewTimerRef.current = window.setTimeout(() => {
          setPreviewingSoundId((cur) => (cur === soundId ? null : cur));
        }, 4100);
        return;
      }

      previewWebAlarmSound(soundId, () => {
        setPreviewingSoundId((cur) => (cur === soundId ? null : cur));
      });
    },
    [nativeAndroid, previewingSoundId, stopSoundPreview]
  );

  const selectAlarmSound = useCallback(
    (soundId: string, customUri?: string, customLabel?: string) => {
      const cleanId = sanitizeAlarmSoundId(soundId);
      setState((prev) => ({
        ...prev,
        alarmSoundId: cleanId,
        customAlarmSoundUri:
          customUri !== undefined ? customUri : prev.customAlarmSoundUri || '',
        customAlarmSoundLabel:
          customLabel !== undefined ? customLabel : prev.customAlarmSoundLabel || '',
      }));
      if (nativeAndroid) {
        void setNativeAlarmSound({
          soundId: cleanId,
          customUri: customUri !== undefined ? customUri : stateRef.current.customAlarmSoundUri || '',
          customLabel:
            customLabel !== undefined ? customLabel : stateRef.current.customAlarmSoundLabel || '',
        });
      }
      const label = getAlarmSoundDisplayName(
        cleanId,
        customLabel !== undefined ? customLabel : stateRef.current.customAlarmSoundLabel
      );
      showToast(`Alarm sound: ${label}`);
    },
    [nativeAndroid, showToast]
  );

  const handlePickDeviceSound = useCallback(async () => {
    if (!nativeAndroid) return;
    stopSoundPreview();
    const res = await pickNativeDeviceAlarmSound();
    if (res?.picked && res.alarmSoundId === 'device_custom') {
      setState((prev) => ({
        ...prev,
        alarmSoundId: 'device_custom',
        customAlarmSoundUri: res.customAlarmSoundUri || '',
        customAlarmSoundLabel: res.customAlarmSoundLabel || 'Custom Phone Ringtone',
      }));
      showToast(`Alarm sound: ${res.customAlarmSoundLabel || 'Custom Phone Ringtone'}`);
    }
  }, [nativeAndroid, showToast, stopSoundPreview]);

  useEffect(() => {
    return () => {
      stopSoundPreview();
    };
  }, [stopSoundPreview]);

  const unlockAudio = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
    } catch {
      // Ignore audio errors on restricted devices
    }
  }, []);

  const playTimerCompleteSound = useCallback(() => {
    playWebAlarmCycle(stateRef.current.alarmSoundId || 'classic_chime', audioCtxRef);
  }, []);

  const triggerTimerVibration = useCallback(() => {
    try {
      if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate([300, 140, 300, 140, 450]);
      }
    } catch {
      // Ignore vibration errors on unsupported browsers
    }
  }, []);

  const stopTimerAlarm = useCallback(() => {
    setTimerAlarmActive(false);
    setNativeOverlayAlarm(null);
    stopWebAlarmCycle();
    stopSoundPreview();
    if (nativeAndroid) {
      void dismissNativeAlarm();
    }
    try {
      if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(0);
      }
    } catch {
      // Ignore vibration errors on unsupported browsers
    }
  }, [nativeAndroid, stopSoundPreview]);

  useEffect(() => {
    if (!timerAlarmActive || nativeAndroid) return;
    stopSoundPreview();
    playTimerCompleteSound();
    triggerTimerVibration();
    const alarmId = window.setInterval(() => {
      playTimerCompleteSound();
      triggerTimerVibration();
    }, 2900);
    return () => {
      window.clearInterval(alarmId);
      try {
        if ('vibrate' in navigator && typeof navigator.vibrate === 'function') {
          navigator.vibrate(0);
        }
      } catch {
        // Ignore
      }
    };
  }, [
    timerAlarmActive,
    nativeAndroid,
    playTimerCompleteSound,
    triggerTimerVibration,
    stopSoundPreview,
  ]);

  const applyNativeAlarmSync = useCallback(
    (nativeState: NativeAlarmState | null) => {
      if (!nativeState) return;
      setAlarmPermissions({
        isNative: nativeState.isNative,
        sdkInt: nativeState.sdkInt,
        notificationsGranted: nativeState.notificationsGranted,
        exactAlarmGranted: nativeState.exactAlarmGranted,
        batteryOptimizationIgnored: nativeState.batteryOptimizationIgnored,
      });

      if (nativeState.eventKind === 'task_reminder') {
        showToast(
          nativeState.body
            ? `Study Reminder: ${nativeState.body}`
            : 'Study task reminder sent'
        );
      } else if (nativeState.eventKind === 'motivational') {
        showToast(nativeState.body || 'Stay focused on your study goals.');
      }

      if (nativeState.eventKind === 'dismissed') {
        setTimerAlarmActive(false);
        setNativeOverlayAlarm(null);
      }

      if (nativeState.ringingActive) {
        if (nativeState.ringingType === 'focus_timer') {
          setTimerAlarmActive(true);
          setNativeOverlayAlarm(null);
        } else {
          setNativeOverlayAlarm({
            title: nativeState.ringingTitle || 'StudyOrbit',
            body: nativeState.ringingBody || 'Scheduled study alarm is ringing.',
          });
        }
      } else if (nativeState.eventKind === 'dismissed') {
        setNativeOverlayAlarm(null);
      }

      if (nativeState.timerFired && !nativeState.timerSessionRecorded && !completedRef.current) {
        completedRef.current = true;
        endAtRef.current = null;
        setTimerRunning(false);
        setTimerActive(true);
        setRemainingSec(0);
        const mins = Math.max(
          1,
          Math.round((nativeState.timerDurationSec || durationSecRef.current) / 60)
        );
        const subj = nativeState.timerSubject || focusSubjectRef.current;
        const topic = (nativeState.timerTopic || '').trim();
        setCompletedSessionInfo({ mins, subject: subj, topic });
        if (nativeState.ringingActive) {
          setTimerAlarmActive(true);
        }
        setState((s) => ({
          ...s,
          sessions: [
            ...s.sessions,
            {
              date: todayISO(),
              minutes: mins,
              subject: subj,
              topic,
              at: new Date().toISOString(),
            },
          ],
        }));
        void markNativeTimerSessionRecorded();
        showToast('Focus session saved');
      } else if (
        nativeState.timerActive &&
        nativeState.timerTriggerAt > Date.now() &&
        !timerModifiedRef.current &&
        !endAtRef.current
      ) {
        const secsLeft = Math.max(1, Math.ceil((nativeState.timerTriggerAt - Date.now()) / 1000));
        setDurationSec(nativeState.timerDurationSec || secsLeft);
        setRemainingSec(secsLeft);
        setFocusSubject(nativeState.timerSubject || 'History');
        setFocusTopic(nativeState.timerTopic || '');
        endAtRef.current = nativeState.timerTriggerAt;
        completedRef.current = false;
        setTimerActive(true);
        setTimerRunning(true);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!nativeAndroid) return;
    void refreshAlarmPermissions();
    void getNativeAlarmState().then((st) => {
      if (st) applyNativeAlarmSync(st);
    });
    return subscribeNativeAlarmEvents(
      (eventState) => applyNativeAlarmSync(eventState),
      (syncState) => applyNativeAlarmSync(syncState)
    );
  }, [nativeAndroid, refreshAlarmPermissions, applyNativeAlarmSync]);

  // Keep native Android task reminders synced whenever study tasks are added, edited, completed, or deleted
  useEffect(() => {
    if (!nativeAndroid) return;
    const now = Date.now();
    const scheduled: NativeScheduledTaskPayload[] = [];
    for (const t of state.tasks) {
      if (t.done || !t.time) continue;
      const triggerAtMillis = computeTaskTriggerMillis(t.date, t.time);
      if (triggerAtMillis !== null && triggerAtMillis > now + 500) {
        scheduled.push({
          id: t.id,
          title: t.title,
          subject: t.subject,
          date: t.date,
          time: t.time,
          triggerAtMillis,
        });
      }
    }
    void syncNativeTaskReminders(scheduled);
  }, [nativeAndroid, state.tasks]);

  // Keep separate motivational notifications setting synced with native AlarmManager
  useEffect(() => {
    if (!nativeAndroid) return;
    void setNativeMotivationalEnabled(state.motivationalNotificationsEnabled !== false);
  }, [nativeAndroid, state.motivationalNotificationsEnabled]);

  // Keep selected alarm sound synced with native AlarmStore
  useEffect(() => {
    if (!nativeAndroid) return;
    void setNativeAlarmSound({
      soundId: sanitizeAlarmSoundId(state.alarmSoundId),
      customUri: state.customAlarmSoundUri || '',
      customLabel: state.customAlarmSoundLabel || '',
    });
  }, [
    nativeAndroid,
    state.alarmSoundId,
    state.customAlarmSoundUri,
    state.customAlarmSoundLabel,
  ]);

  // Request durable browser storage and recover progress from IndexedDB if localStorage was cleared
  useEffect(() => {
    let cancelled = false;
    if (initialLoadRef.current?.recoveredFromBackup) {
      showToast('Study progress restored from local backup');
    }
    void requestPersistentBrowserStorage();

    const hydrateDurableStorage = async () => {
      const localHadData = hasMeaningfulAppData(initialLoadRef.current!.state);
      const explicitlyCleared = wasDataExplicitlyCleared();

      if (!localHadData && !explicitlyCleared) {
        const idbState = await loadAppStateFromIndexedDB();
        if (!cancelled && idbState && hasMeaningfulAppData(idbState)) {
          hydrationDoneRef.current = true;
          setState((current) => {
            const next = hasMeaningfulAppData(current)
              ? mergeAppStates(idbState, current)
              : idbState;
            saveAppStateToLocalStorage(next);
            void saveAppStateToIndexedDB(next);
            return next;
          });
          showToast('Previous study progress restored');
        }
      }

      let hasLocalTimer = false;
      try {
        hasLocalTimer = Boolean(localStorage.getItem(TIMER_STORAGE_KEY));
      } catch {
        hasLocalTimer = false;
      }
      if (!hasLocalTimer && !explicitlyCleared && !timerModifiedRef.current) {
        const idbTimer = await loadTimerStateFromIndexedDB();
        if (
          !cancelled &&
          !timerModifiedRef.current &&
          idbTimer &&
          (idbTimer.timerActive || idbTimer.timerRunning)
        ) {
          const recovered = resolveTimerSnapshot(idbTimer);
          setDurationSec(recovered.durationSec);
          setRemainingSec(recovered.remainingSec);
          setTimerRunning(recovered.timerRunning);
          setTimerActive(recovered.timerActive);
          endAtRef.current = recovered.endAt;
          setFocusSubject(recovered.focusSubject);
          setFocusTopic(recovered.focusTopic);
          if (recovered.expiredSession) {
            const expired = recovered.expiredSession;
            completedRef.current = true;
            setCompletedSessionInfo(expired);
            if (!nativeAndroid) {
              setTimerAlarmActive(true);
            } else {
              void markNativeTimerSessionRecorded();
            }
            setState((s) => ({
              ...s,
              sessions: [
                ...s.sessions,
                {
                  date: todayISO(),
                  minutes: expired.mins,
                  subject: expired.subject,
                  topic: expired.topic,
                  at: new Date().toISOString(),
                },
              ],
            }));
          }
        }
      }

      if (!cancelled) {
        hydrationDoneRef.current = true;
        saveAppStateToLocalStorage(stateRef.current);
        void saveAppStateToIndexedDB(stateRef.current);
      }
    };

    void hydrateDurableStorage();
    return () => {
      cancelled = true;
    };
  }, [nativeAndroid, showToast]);

  // Flush latest study state & timer snapshot immediately when app backgrounds or closes
  useEffect(() => {
    const flushNow = () => {
      if (hydrationDoneRef.current || hasMeaningfulAppData(stateRef.current)) {
        saveAppStateToLocalStorage(stateRef.current);
        void saveAppStateToIndexedDB(stateRef.current);
      }
      saveTimerStateToLocalStorage(timerPayloadRef.current);
      void saveTimerStateToIndexedDB(timerPayloadRef.current);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    };

    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Record session once if timer expired while app was closed/reloaded
  useEffect(() => {
    const expired = pendingExpiredRef.current;
    if (!expired) return;
    pendingExpiredRef.current = null;
    completedRef.current = true;
    if (nativeAndroid) {
      void markNativeTimerSessionRecorded();
    }
    setState((s) => ({
      ...s,
      sessions: [
        ...s.sessions,
        {
          date: todayISO(),
          minutes: expired.mins,
          subject: expired.subject,
          topic: expired.topic,
          at: new Date().toISOString(),
        },
      ],
    }));
    showToast('Focus session saved');
  }, [nativeAndroid, showToast]);

  // Keep timerPayloadRef fresh on every change without writing to storage on every running tick.
  // While running, `endAt` already preserves exact remaining time across refreshes and backgrounding.
  const timerPersistTimerRef = useRef<number | null>(null);
  useEffect(() => {
    timerPayloadRef.current = {
      durationSec,
      remainingSec,
      timerRunning,
      timerActive,
      endAt: timerRunning ? endAtRef.current : null,
      focusSubject,
      focusTopic,
    };
  }, [durationSec, remainingSec, timerRunning, timerActive, focusSubject, focusTopic]);

  useEffect(() => {
    const persistNow = () => {
      saveTimerStateToLocalStorage(timerPayloadRef.current);
      void saveTimerStateToIndexedDB(timerPayloadRef.current);
    };
    if (timerPersistTimerRef.current !== null) {
      window.clearTimeout(timerPersistTimerRef.current);
      timerPersistTimerRef.current = null;
    }
    if (timerRunning) {
      persistNow();
      return;
    }
    timerPersistTimerRef.current = window.setTimeout(() => {
      timerPersistTimerRef.current = null;
      persistNow();
    }, 180);
    return () => {
      if (timerPersistTimerRef.current !== null) {
        window.clearTimeout(timerPersistTimerRef.current);
        timerPersistTimerRef.current = null;
      }
    };
  }, [durationSec, timerRunning, timerActive, focusSubject, focusTopic]);

  const remainingSecRef = useRef(remainingSec);
  remainingSecRef.current = remainingSec;

  useEffect(() => {
    if (!timerRunning) return;
    if (!endAtRef.current) {
      endAtRef.current = Date.now() + remainingSecRef.current * 1000;
    }

    let id: number | null = null;
    const tick = () => {
      if (!endAtRef.current) return;
      const secsLeft = Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000));
      setRemainingSec((prev) => (prev === secsLeft ? prev : secsLeft));
      if (secsLeft <= 0 && !completedRef.current) {
        completedRef.current = true;
        endAtRef.current = null;
        if (id !== null) {
          window.clearInterval(id);
          id = null;
        }
        setTimerRunning(false);
        const mins = Math.max(1, Math.round(durationSec / 60));
        setCompletedSessionInfo({
          mins,
          subject: focusSubject,
          topic: focusTopic.trim(),
        });
        setTimerAlarmActive(true);
        if (nativeAndroid) {
          void markNativeTimerSessionRecorded();
        }
        setState((s) => ({
          ...s,
          sessions: [
            ...s.sessions,
            {
              date: todayISO(),
              minutes: mins,
              subject: focusSubject,
              topic: focusTopic.trim(),
              at: new Date().toISOString(),
            },
          ],
        }));
        showToast('Focus session saved');
        if (!nativeAndroid && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('Focus session complete', {
              body: `${mins} minutes recorded for ${focusSubject}.`,
            });
          } catch {
            // Notification constructor may throw in restricted WebViews
          }
        }
      }
    };

    tick();
    if (!completedRef.current) {
      id = window.setInterval(tick, 250);
    }
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      if (id !== null) {
        window.clearInterval(id);
      }
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [timerRunning, durationSec, focusSubject, focusTopic, nativeAndroid, showToast]);

  const handleTimerStartPause = () => {
    if (durationSec <= 0) return;
    timerModifiedRef.current = true;
    stopTimerAlarm();
    if (timerRunning) {
      if (endAtRef.current) {
        setRemainingSec(Math.max(0, Math.ceil((endAtRef.current - Date.now()) / 1000)));
      }
      endAtRef.current = null;
      setTimerRunning(false);
      if (nativeAndroid) {
        void cancelNativeFocusTimer();
      }
      return;
    }
    if (!nativeAndroid) {
      unlockAudio();
    }
    const startSec = remainingSec === 0 || !timerActive ? durationSec : remainingSec;
    if (remainingSec === 0 || !timerActive) {
      setRemainingSec(durationSec);
    }
    completedRef.current = false;
    const targetEndAt = Date.now() + startSec * 1000;
    endAtRef.current = targetEndAt;
    setTimerActive(true);
    setTimerRunning(true);

    if (nativeAndroid) {
      void (async () => {
        const perm = await getNativeAlarmPermissions();
        if (perm && !perm.notificationsGranted) {
          const nextPerm = await requestNativeNotificationPermission();
          if (nextPerm) setAlarmPermissions(nextPerm);
        } else if (perm) {
          setAlarmPermissions(perm);
        }
        const scheduledState = await scheduleNativeFocusTimer({
          triggerAtMillis: targetEndAt,
          durationSec,
          subject: focusSubject,
          topic: focusTopic.trim(),
        });
        if (scheduledState) {
          setAlarmPermissions(scheduledState);
          if (
            scheduledState.scheduled === false &&
            scheduledState.errorCode === 'EXACT_ALARM_PERMISSION_REQUIRED'
          ) {
            showToast(
              scheduledState.error ||
                'Enable "Alarms & reminders" for exact background focus alarms'
            );
            const updatedPerm = await requestNativeExactAlarmPermission();
            if (updatedPerm) setAlarmPermissions(updatedPerm);
          }
        }
      })();
    }
  };

  const handleTimerReset = () => {
    timerModifiedRef.current = true;
    stopTimerAlarm();
    endAtRef.current = null;
    completedRef.current = false;
    setTimerRunning(false);
    setTimerActive(false);
    setRemainingSec(durationSec);
    if (nativeAndroid) {
      void cancelNativeFocusTimer();
    }
  };

  const handleSelectPreset = (minutes: number) => {
    timerModifiedRef.current = true;
    stopTimerAlarm();
    endAtRef.current = null;
    completedRef.current = false;
    setTimerRunning(false);
    setTimerActive(false);
    const secs = minutes * 60;
    setDurationSec(secs);
    setRemainingSec(secs);
    if (nativeAndroid) {
      void cancelNativeFocusTimer();
    }
  };

  const updatePickerDuration = (h: number, m: number, s: number) => {
    timerModifiedRef.current = true;
    const total = h * 3600 + m * 60 + s;
    setDurationSec(total);
    setRemainingSec(total);
  };

  // Clear data confirmation modal & backup/restore UI state
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [dataActionError, setDataActionError] = useState('');
  const [pendingRestore, setPendingRestore] = useState<{
    filename: string;
    state: AppState;
    summary: BackupSummary;
    exportedAt?: string;
  } | null>(null);
  const [manualBackup, setManualBackup] = useState<{
    filename: string;
    json: string;
    reason: string;
  } | null>(null);

  // Derived metrics (empty until user asks AI or adds a plan)
  const effectiveExams = useMemo(
    () =>
      state.customExams && state.customExams.length > 0 ? state.customExams : [],
    [state.customExams]
  );

  const effectiveExamStartDate = state.examStartDate || effectiveExams[0]?.date || '';
  const effectiveExamName = state.examName || '';
  const effectivePhases = useMemo(
    () =>
      state.customPhases && state.customPhases.length > 0 ? state.customPhases : [],
    [state.customPhases]
  );
  const hasCustomExamPlan = Boolean(
    state.examStartDate ||
      state.examName ||
      (state.customExams && state.customExams.length > 0)
  );
  const rawDaysToFirstExam = effectiveExamStartDate ? dayDiff(effectiveExamStartDate) : null;
  const daysToFirstExam = rawDaysToFirstExam !== null ? Math.max(0, rawDaysToFirstExam) : null;

  const applyPersonalizedExamPlan = useCallback(
    (
      plan: PersonalizedStudyPlanResult,
      options: { updateWeeklyRoutine: boolean; addMilestoneTasks: boolean }
    ) => {
      const existingKeysBefore = new Set(
        stateRef.current.tasks.map((t) => `${t.date}|${t.title.toLowerCase().trim()}`)
      );
      let addedCount = 0;
      if (options.addMilestoneTasks && plan.milestoneTasks.length > 0) {
        for (const task of plan.milestoneTasks) {
          const key = `${task.date}|${task.title.toLowerCase().trim()}`;
          if (!existingKeysBefore.has(key)) {
            existingKeysBefore.add(key);
            addedCount += 1;
          }
        }
      }
      setState((prev) => {
        const nextTasks = [...prev.tasks];
        if (options.addMilestoneTasks && plan.milestoneTasks.length > 0) {
          const existingKeys = new Set(
            nextTasks.map((t) => `${t.date}|${t.title.toLowerCase().trim()}`)
          );
          for (const task of plan.milestoneTasks) {
            const key = `${task.date}|${task.title.toLowerCase().trim()}`;
            if (!existingKeys.has(key)) {
              existingKeys.add(key);
              nextTasks.push(task);
            }
          }
        }
        return {
          ...prev,
          examName: plan.examName,
          examStartDate: plan.examStartDate,
          customExams: plan.exams,
          customPhases: plan.phases,
          ...(options.updateWeeklyRoutine
            ? { customWeeklySystem: plan.weeklySystem }
            : {}),
          tasks: nextTasks,
        };
      });
      showToast(
        addedCount > 0
          ? `Study plan updated · ${addedCount} milestone tasks added`
          : `Study plan updated for ${formatExamLongDate(plan.examStartDate)}`
      );
    },
    [showToast]
  );

  const applyAiExamPlan = useCallback(
    (proposal: ExamPlanProposal): ApplyResult => {
      const baseId = Date.now();
      const { result } = applyExamPlanToAppState(stateRef.current, proposal, baseId);
      if (!result.ok) {
        showToast(result.error || 'Could not apply exam plan.');
        return result;
      }

      setState((prev) => applyExamPlanToAppState(prev, proposal, baseId).nextState);

      const isLocal = proposal.examType === 'local';
      if (isLocal) {
        const parts: string[] = [
          result.secondaryAdded ? 'Added secondary test' : 'Secondary test already saved',
        ];
        if (result.appliedExceptionCount > 0) {
          parts.push(
            `${result.appliedExceptionCount} prep day${result.appliedExceptionCount === 1 ? '' : 's'} saved`
          );
        }
        if (result.addedTaskCount > 0) {
          parts.push(
            `${result.addedTaskCount} milestone${result.addedTaskCount === 1 ? '' : 's'} added`
          );
        }
        parts.push('Main exam & weekly routine unchanged');
        showToast(parts.join(' · '));
      } else {
        const parts: string[] = [`${proposal.examName} plan applied`];
        if (result.addedTaskCount > 0) {
          parts.push(`${result.addedTaskCount} milestones added`);
        }
        const totalDays = result.appliedRecurringCount + result.appliedExceptionCount;
        if (totalDays > 0) {
          parts.push(`${totalDays} schedule day${totalDays === 1 ? '' : 's'} saved`);
        }
        showToast(parts.join(' · '));
      }
      return result;
    },
    [showToast]
  );

  const sortedSecondaryExams = useMemo(
    () =>
      [...(state.secondaryExams || [])].sort((a, b) => a.date.localeCompare(b.date)),
    [state.secondaryExams]
  );

  const nextSecondaryExam = useMemo(
    () => sortedSecondaryExams.find((ex) => ex.date >= today) || null,
    [sortedSecondaryExams, today]
  );

  // Memoize chat context props so RoutineAssistantChat skips re-rendering on timer ticks and unrelated UI updates.
  const chatExamContext = useMemo(
    () => ({
      examName: effectiveExamName,
      examStartDate: effectiveExamStartDate,
      daysLeft: daysToFirstExam ?? 0,
      papers: effectiveExams,
      secondaryCount: sortedSecondaryExams.length,
      secondaryExams: sortedSecondaryExams.slice(0, 10).map((e) => ({
        title: e.title,
        date: e.date,
        subject: e.subject,
        syllabus: e.syllabus,
      })),
    }),
    [effectiveExamName, effectiveExamStartDate, daysToFirstExam, effectiveExams, sortedSecondaryExams]
  );

  const chatUpcomingTasks = useMemo(
    () =>
      state.tasks
        .filter((t) => t.date >= today)
        .sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''))
        .slice(0, 20)
        .map((t) => ({
          date: t.date,
          time: t.time,
          subject: t.subject,
          title: t.title,
          done: t.done,
        })),
    [state.tasks, today]
  );

  const chatRecentSessions = useMemo(
    () =>
      state.sessions
        .slice(-15)
        .reverse()
        .map((s) => ({
          date: s.date,
          subject: s.subject,
          topic: s.topic,
          minutes: s.minutes,
        })),
    [state.sessions]
  );

  const addSecondaryExam = (e: React.FormEvent) => {
    e.preventDefault();
    const title = secTitle.trim();
    if (!title || !isValidISODate(secDate)) {
      showToast('Enter a test name and valid date');
      return;
    }
    const dedupeKey = `${title.toLowerCase()}|${secDate}`;
    if ((state.secondaryExams || []).some((ex) => `${ex.title.toLowerCase().trim()}|${ex.date}` === dedupeKey)) {
      showToast('That test is already listed for this date');
      return;
    }
    const parsedMarks = secMarks.trim() ? Number(secMarks.trim()) : undefined;
    const item: SecondaryExam = {
      id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title,
      date: secDate,
      subject: secSubject || 'Multiple subjects',
      ...(secSyllabus.trim() ? { syllabus: secSyllabus.trim() } : {}),
      ...(parsedMarks && Number.isFinite(parsedMarks) && parsedMarks > 0
        ? { marks: Math.min(1000, Math.round(parsedMarks)) }
        : {}),
      source: 'manual',
    };
    setState((prev) => ({
      ...prev,
      secondaryExams: [...(prev.secondaryExams || []), item].sort((a, b) =>
        a.date.localeCompare(b.date)
      ),
    }));
    setSecTitle('');
    setSecMarks('');
    setSecSyllabus('');
    setAddingSecondary(false);
    showToast(`Added "${title}" to secondary tests`);
  };

  const deleteSecondaryExam = (id: string) => {
    setState((prev) => ({
      ...prev,
      secondaryExams: (prev.secondaryExams || []).filter((ex) => ex.id !== id),
    }));
    showToast('Secondary test removed');
  };

  const resetExamPlanToDefault = useCallback(() => {
    setState((prev) => ({
      ...prev,
      examName: '',
      examStartDate: '',
      customExams: [],
      customPhases: [],
      customWeeklySystem: {},
    }));
    showToast('Exam schedule cleared');
  }, [showToast]);

  const currentExam = useMemo(
    () =>
      effectiveExams.length > 0
        ? effectiveExams.find((x) => x.date >= today) || effectiveExams[effectiveExams.length - 1]
        : null,
    [effectiveExams, today]
  );

  const weeklySummary = useMemo(
    () => getWeeklyStudySummary(state.sessions, today),
    [state.sessions, today]
  );
  const weekRangeLabel = useMemo(
    () => formatCycleWeekRange(weeklySummary.weekStart, weeklySummary.weekEnd),
    [weeklySummary.weekStart, weeklySummary.weekEnd]
  );
  const weekMinutes = weeklySummary.totalMinutes;
  const totalMinutes = state.sessions.reduce((a, s) => a + s.minutes, 0);
  const todaysFocusMinutes = useMemo(
    () =>
      state.sessions
        .filter((s) => resolveSessionDate(s) === today)
        .reduce((a, s) => a + s.minutes, 0),
    [state.sessions, today]
  );

  const todayRoutineDone = todayDayPlan.slots.filter((s) => todayChecks[s.id]).length;
  const todayRoutineTotal = todayDayPlan.slots.length;
  const todayRoutineRate = todayRoutineTotal
    ? Math.round((todayRoutineDone / todayRoutineTotal) * 100)
    : 0;

  const doneCount = state.tasks.filter((t) => t.done).length;
  const totalTasksCount = state.tasks.length;

  const subjectProgressData = useMemo(() => {
    const routineKeys = new Set<string>([`${today}:${todayDayKey}`]);
    for (const [key, checks] of Object.entries(state.routineChecks)) {
      if (checks && Object.values(checks).some(Boolean)) {
        routineKeys.add(key);
      }
    }

    return SUBJECT_PROGRESS_LIST.map((subj) => {
      const extraTasks = state.tasks.filter((t) => t.subject === subj);
      const extraDone = extraTasks.filter((t) => t.done).length;
      const extraTotal = extraTasks.length;

      let routineDone = 0;
      let routineTotal = 0;
      for (const key of routineKeys) {
        const [dateISO, dayKeyRaw] = key.split(':');
        const plan = dateISO
          ? resolveScheduleForDate(dateISO, effectiveWeeklySystem, state.scheduleExceptions).plan
          : effectiveWeeklySystem[dayKeyRaw as DayKey];
        if (!plan) continue;
        const checks = state.routineChecks[key] || {};
        for (const slot of plan.slots) {
          if (getSlotSubjects(slot).includes(subj)) {
            routineTotal += 1;
            if (checks[slot.id]) {
              routineDone += 1;
            }
          }
        }
      }

      const subjSessions = state.sessions.filter((s) => s.subject === subj);
      const focusMins = subjSessions.reduce((a, s) => a + s.minutes, 0);
      const sessionCount = subjSessions.length;

      const done = extraDone + routineDone + sessionCount;
      const total = extraTotal + routineTotal + sessionCount;
      const percent = total ? Math.round((done / total) * 100) : 0;

      return {
        subject: subj,
        done,
        total,
        percent,
        focusMins,
      };
    });
  }, [effectiveWeeklySystem, state.scheduleExceptions, state.tasks, state.routineChecks, state.sessions, today, todayDayKey]);

  const filteredTasks = useMemo(() => {
    const sorted = [...state.tasks].sort((a, b) => a.date.localeCompare(b.date));
    if (taskFilter === 'today') return sorted.filter((t) => t.date === today);
    if (taskFilter === 'selected') return sorted.filter((t) => t.date === selectedDate);
    if (taskFilter === 'pending') return sorted.filter((t) => !t.done);
    if (taskFilter === 'done') return sorted.filter((t) => t.done);
    return sorted;
  }, [state.tasks, taskFilter, today, selectedDate]);

  const pickerHours = Math.min(99, Math.floor(durationSec / 3600));
  const pickerMinutes = Math.floor((durationSec % 3600) / 60);
  const pickerSeconds = durationSec % 60;
  const cdHours = Math.floor(remainingSec / 3600);
  const cdMinutes = Math.floor((remainingSec % 3600) / 60);
  const cdSeconds = remainingSec % 60;
  const timerProgress = durationSec > 0 ? ((durationSec - remainingSec) / durationSec) * 100 : 0;
  const timerStateLabel = timerRunning
    ? 'Focus in progress'
    : timerActive && remainingSec === 0
      ? 'Session complete'
      : timerActive
        ? 'Paused'
        : 'Scroll to set hours, minutes & seconds';

  const exportData = async () => {
    if (exportingBackup) return;
    setDataActionError('');
    setExportingBackup(true);
    try {
      const backup = serializeBackupData(state);
      const result = await exportBackupJson(
        backup.json,
        backup.filename,
        nativeAndroid ? saveNativeBackupFile : null
      );

      if (result.cancelled) {
        showToast('Backup export canceled');
        return;
      }

      if (result.saved) {
        showToast(
          result.method === 'native'
            ? 'Backup file saved'
            : result.method === 'share'
              ? 'Backup file shared'
              : 'Backup file downloaded'
        );
        return;
      }

      const message =
        result.error || 'Could not start an automatic download. Copy the backup JSON below.';
      setDataActionError(message);
      setManualBackup({
        filename: backup.filename,
        json: backup.json,
        reason: message,
      });
      showToast('Automatic download unavailable — copy backup manually');
    } catch (error) {
      const message =
        error instanceof Error
          ? `Failed to export backup: ${error.message}`
          : 'Failed to export backup. Please try again.';
      setDataActionError(message);
      showToast(message);
    } finally {
      setExportingBackup(false);
    }
  };

  const handleCopyManualBackup = async () => {
    if (!manualBackup) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(manualBackup.json);
        showToast('Backup JSON copied to clipboard');
        return;
      }
      throw new Error('Clipboard API unavailable');
    } catch {
      const area = document.getElementById('manualBackupJsonText') as HTMLTextAreaElement | null;
      if (area) {
        area.focus();
        area.select();
        showToast('Select and copy the highlighted backup JSON');
      } else {
        showToast('Could not copy automatically. Select the text below.');
      }
    }
  };

  const openRestorePicker = () => {
    if (restoringBackup) return;
    setDataActionError('');
    if (importInputRef.current) {
      importInputRef.current.value = '';
      importInputRef.current.click();
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    setDataActionError('');
    setRestoringBackup(true);
    try {
      const text = await file.text();
      const parsed = parseAndValidateBackup(text);
      if (!parsed.ok) {
        setDataActionError(parsed.error);
        showToast(parsed.error);
        return;
      }

      setPendingRestore({
        filename: file.name || 'studyorbit-backup.json',
        state: parsed.state,
        summary: parsed.summary,
        ...(parsed.exportedAt ? { exportedAt: parsed.exportedAt } : {}),
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? `Could not read that backup file: ${error.message}`
          : 'Could not read that JSON backup file.';
      setDataActionError(message);
      showToast(message);
    } finally {
      setRestoringBackup(false);
    }
  };

  const confirmRestoreBackup = () => {
    if (!pendingRestore) return;
    const { state: restored, summary } = pendingRestore;
    try {
      hydrationDoneRef.current = true;
      cloudSyncPausedAfterClearRef.current = false;
      const savedLocal = saveAppStateToLocalStorage(restored);
      void saveAppStateToIndexedDB(restored);
      setState(restored);
      setReminderInput(restored.reminderTime || '19:00');
      setDataActionError('');
      setPendingRestore(null);

      if (nativeAndroid) {
        void scheduleNativeDailyReminder({
          time: restored.reminderTime || '19:00',
          enabled: restored.dailyReminderEnabled !== false,
        });
        void setNativeMotivationalEnabled(restored.motivationalNotificationsEnabled !== false);
        void setNativeAlarmSound({
          soundId: restored.alarmSoundId || 'classic_chime',
          customUri: restored.customAlarmSoundUri || '',
          customLabel: restored.customAlarmSoundLabel || '',
        });
      }

      if (!savedLocal) {
        const msg = 'Restored in memory, but device storage is full. Free up space to keep changes.';
        setDataActionError(msg);
        showToast(msg);
        return;
      }

      showToast(`Restored ${formatBackupSummary(summary)}`);
    } catch (error) {
      const message =
        error instanceof Error
          ? `Failed to apply backup: ${error.message}`
          : 'Failed to restore backup data.';
      setDataActionError(message);
      showToast(message);
      setPendingRestore(null);
    }
  };

  const clearAllData = () => {
    hydrationDoneRef.current = false;
    timerModifiedRef.current = true;
    stopTimerAlarm();
    endAtRef.current = null;
    completedRef.current = false;
    setTimerRunning(false);
    setTimerActive(false);
    setRemainingSec(durationSec);
    setCompletedSessionInfo(null);
    setReminderInput('19:00');
    const empty = createEmptyAppState();
    void clearAllPersistedData();
    if (nativeAndroid) {
      void cancelNativeFocusTimer();
      void dismissNativeAlarm();
      void scheduleNativeDailyReminder({ time: '19:00', enabled: false });
      void syncNativeTaskReminders([]);
      void setNativeMotivationalEnabled(true);
      void setNativeAlarmSound({ soundId: 'classic_chime', customUri: '', customLabel: '' });
    }
    setState(empty);
    setSessions([]);
    setActiveId(newSessionId());
    setMemory({});
    setMemoryMeta({});
    setMemoryNote('');
    setConfirmDeleteChatId(null);
    setChatResetKey((n) => n + 1);
    setConfirmClearOpen(false);
    if (cloudUser) {
      cloudSyncPausedAfterClearRef.current = true;
      cloudLastFingerprintRef.current = '';
      showToast('Local data cleared. Cloud backup is unchanged.');
    } else {
      clearStoredCloudOwnerUid();
      showToast('Local data cleared');
    }
  };

  const toggleExamChecklistItem = (item: string, checked: boolean) => {
    setState((prev) => ({
      ...prev,
      examChecklist: {
        ...(prev.examChecklist || {}),
        [item]: checked,
      },
    }));
  };

  const NAV_ITEMS: { id: PageId; label: string; Icon: typeof House }[] = [
    { id: 'overview', label: 'Home', Icon: House },
    { id: 'planner', label: 'Plan', Icon: ListChecks },
    { id: 'timer', label: 'Timer', Icon: Timer },
    { id: 'chat', label: 'Chat', Icon: MessageSquareText },
    { id: 'routine', label: 'Routine', Icon: CalendarDays },
    { id: 'analytics', label: 'Progress', Icon: BarChart3 },
    { id: 'updates', label: 'Tips', Icon: Lightbulb },
    { id: 'history', label: 'History', Icon: History },
    { id: 'settings', label: 'Settings', Icon: Settings },
  ];
  const primaryNav = NAV_ITEMS.slice(0, 4);
  const moreNav = NAV_ITEMS.slice(4);
  const moreActive = moreNav.some((item) => item.id === activePage);

  const renderNavButton = ({ id, label, Icon }: (typeof NAV_ITEMS)[number]) => (
    <button
      key={id}
      type="button"
      className={`nav-btn ${activePage === id ? 'active' : ''}`}
      aria-current={activePage === id ? 'page' : undefined}
      onClick={() => navigate(id)}
    >
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );

  const todayLong = new Date(`${today}T12:00:00`).toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  const extraTaskRate = totalTasksCount > 0 ? Math.round((doneCount / totalTasksCount) * 100) : 0;

  const renderMetrics = (items: { label: string; value: React.ReactNode; note: string; tone?: number }[]) => (
    <dl className="metrics">
      {items.map((m) => (
        <div className="metric" key={m.label} style={m.tone === undefined ? undefined : getToneVars(m.tone)}>
          <dt>{m.label}</dt>
          <dd className={m.tone === undefined ? '' : 'toned'}>{m.value}</dd>
          <dd className="metric-note">{m.note}</dd>
        </div>
      ))}
    </dl>
  );

  const renderSlotRow = (
    slot: RoutineSlot,
    dateISO: string,
    dayKey: DayKey,
    checks: Record<string, boolean>,
    statusBadge?: 'now' | 'next' | 'missed'
  ) => {
    const done = Boolean(checks[slot.id]);
    return (
      <div key={slot.id} className={`slot ${done ? 'done' : ''} ${statusBadge === 'now' ? 'is-now' : ''}`}>
        <div className="slot-time">
          <span>{slot.start}</span>
          <small>{slot.end || ''}</small>
        </div>
        <div className="slot-body">
          <button
            type="button"
            className={`check ${done ? 'checked' : ''}`}
            onClick={() => toggleRoutineSlot(dateISO, dayKey, slot.id)}
            aria-pressed={done}
            aria-label={`Mark ${slot.title} completed`}
          >
            {done && <Check size={14} strokeWidth={3} />}
          </button>
          <div className="row-main">
            <div className="row-title">{slot.title}</div>
            <div className="row-meta">{slot.meta}</div>
          </div>
          {statusBadge === 'now' && <span className="tag now">Now</span>}
          {statusBadge === 'next' && <span className="tag accent">Next</span>}
          {statusBadge === 'missed' && !done && <span className="tag warn">Missed</span>}
        </div>
      </div>
    );
  };

  const soundRow = (
    id: string,
    name: string,
    tag: string,
    sub: string,
    onSelect: () => void,
    onPreview: () => void
  ) => {
    const isSelected = selectedAlarmSoundId === id;
    const isPlaying = previewingSoundId === id;
    return (
      <div key={id} className={`sound-row ${isSelected ? 'active' : ''}`}>
        <button type="button" role="radio" aria-checked={isSelected} className="sound-select" onClick={onSelect}>
          <span className="sound-radio" />
          <span className="row-main">
            <span className="row-title">
              {name} <span className="tag">{tag}</span>
            </span>
            <span className="row-meta">{sub}</span>
          </span>
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onPreview}
          aria-label={isPlaying ? `Stop ${name}` : `Preview ${name}`}
        >
          {isPlaying ? <Square size={15} /> : <Play size={15} />}
        </button>
      </div>
    );
  };

  const closeTaskModal = () => {
    setEditingTaskId(null);
    setAddTaskModalOpen(false);
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <button type="button" className="brand" onClick={() => navigate('overview')}>
          <BrandLogo />
          <span className="brand-name">StudyOrbit</span>
        </button>
        <nav className="side-nav" aria-label="Main navigation" ref={desktopMenuRef}>
          {primaryNav.map(renderNavButton)}
          <div className="nav-gap" />
          {moreNav.map(renderNavButton)}
        </nav>
        <div className={`net ${isOnline ? 'online' : 'offline'}`}>
          <span className="dot" />
          {isOnline ? 'Online, works offline too' : 'Offline, saved on this device'}
        </div>
      </aside>

      <main className={`main ${activePage === 'chat' ? 'main-chat' : ''}`}>
        {/* Home */}
        <section className={`page ${activePage === 'overview' ? 'active' : ''}`}>
          <header className="page-head home-head">
            <div>
              <h1>{todayLong}</h1>
              <p>
                {hasCustomExamPlan
                  ? `Preparing for ${effectiveExamName || 'your exams'}.`
                  : 'No exam dates yet. Ask the chat to build your study plan.'}
              </p>
            </div>
            {effectiveExamStartDate && rawDaysToFirstExam !== null ? (
              <div className="countdown">
                <strong>{rawDaysToFirstExam < 0 ? 'Done' : daysToFirstExam}</strong>
                <div>
                  <span>
                    {rawDaysToFirstExam < 0
                      ? 'Exam completed'
                      : rawDaysToFirstExam === 0
                        ? 'Exam day!'
                        : `day${daysToFirstExam === 1 ? '' : 's'} to the first paper`}
                  </span>
                  <span className="row-meta">{formatExamLongDate(effectiveExamStartDate)}</span>
                  <button type="button" className="link" onClick={() => setExamPlanModalOpen(true)}>
                    Change exam date
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn primary" onClick={() => navigate('chat')}>
                Ask AI in Chat
              </button>
            )}
          </header>

          {renderMetrics([
            { label: 'This week', value: minsText(weekMinutes), note: `Mon–Sun · ${weekRangeLabel}` },
            { label: 'Today’s focus', value: minsText(todaysFocusMinutes), note: 'Completed timer sessions' },
            {
              label: 'Routine today',
              value: `${todayRoutineRate}%`,
              note: todayRoutineTotal > 0 ? `${todayRoutineDone} of ${todayRoutineTotal} blocks` : 'No routine yet',
              tone: todayRoutineRate,
            },
            {
              label: 'Next exam',
              value: currentExam ? currentExam.subject : 'Not set',
              note: currentExam ? fmtDate(currentExam.date) : 'Ask AI to add dates',
            },
          ])}

          {nextSecondaryExam && (
            <div className="banner">
              <div>
                <strong>{nextSecondaryExam.title}</strong>
                <span className="row-meta">
                  {nextSecondaryExam.subject}, {fmtDate(nextSecondaryExam.date)},{' '}
                  {dayDiff(nextSecondaryExam.date) === 0 ? 'today' : `${dayDiff(nextSecondaryExam.date)}d left`}
                </span>
              </div>
              <button type="button" className="link" onClick={() => navigate('routine')}>
                All tests ({sortedSecondaryExams.length})
              </button>
            </div>
          )}

          <div className="split">
            <div className="block">
              <div className="block-head">
                <div>
                  <h2>Today’s schedule</h2>
                  <p>
                    {todayDayPlan.slots.length > 0
                      ? `${todayIsException ? 'One-off schedule · ' : ''}${todayDayPlan.subtitle} (${todayDayPlan.selfStudyTarget})`
                      : 'No routine created yet'}
                  </p>
                </div>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    if (!hasAnyRoutine && !todayIsException) {
                      navigate('chat');
                      return;
                    }
                    setSelectedDate(today);
                    setCalendarAnchor(today);
                    navigate('planner');
                  }}
                >
                  {hasAnyRoutine || todayIsException ? 'Manage plan' : 'Ask AI'}
                </button>
              </div>
              {todayDayPlan.slots.length === 0 ? (
                <div className="empty">
                  <p>
                    {hasAnyRoutine
                      ? `No routine blocks scheduled for ${todayDayPlan.label} yet.`
                      : 'Tell the chat your class, subjects and free time, and it will build your daily routine.'}
                  </p>
                  <button type="button" className="btn primary" onClick={() => navigate('chat')}>
                    Ask AI to create routine
                  </button>
                </div>
              ) : todayOverviewSlots.length > 0 ? (
                <div className="timeline">
                  {todayOverviewSlots.map(({ slot, isNow }) =>
                    renderSlotRow(slot, today, todayDayKey, todayChecks, isNow ? 'now' : undefined)
                  )}
                </div>
              ) : (
                <div className="empty">No remaining blocks today. Open Manage plan to review earlier ones.</div>
              )}
            </div>

            <div>
              <div className="block">
                <div className="block-head">
                  <div>
                    <h2>Last 7 days</h2>
                    <p>Mon–Sun · {weekRangeLabel}</p>
                  </div>
                  <button type="button" className="link" onClick={() => navigate('analytics')}>
                    Full progress
                  </button>
                </div>
                <WeekBars summary={weeklySummary} />
              </div>
              <div className="block">
                <div className="shortcuts">
                  <button type="button" className="btn primary" onClick={() => navigate('timer')}>Start focus</button>
                  <button type="button" className="btn" onClick={() => navigate('planner')}>Study plan</button>
                  <button type="button" className="btn" onClick={() => navigate('routine')}>Exam routine</button>
                  <button type="button" className="btn" onClick={() => navigate('analytics')}>View progress</button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Plan */}
        <section className={`page ${activePage === 'planner' ? 'active' : ''}`}>
          <header className="page-head" ref={plannerTopRef}>
            <div>
              <h1>{selectedDate === today ? 'Today’s plan' : `${activeDayPlan.label}’s plan`}</h1>
              <p>
                {activeDayPlan.label}, {fmtDate(selectedDate)}.{' '}
                {activeDayPlan.slots.length > 0
                  ? `${activeDayPlan.subtitle} (${activeDayPlan.selfStudyTarget})`
                  : 'No routine scheduled yet.'}
              </p>
            </div>
            <button type="button" className="btn primary" onClick={openAddTaskModal}>
              <Plus size={16} /> Add task
            </button>
          </header>

          <div className="split split-plan">
            <div className="calendar">
              <div className="cal-nav">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={calendarMode === 'week' ? 'Previous week' : 'Previous month'}
                  onClick={() =>
                    setCalendarAnchor((prev) => (calendarMode === 'week' ? addDays(prev, -7) : shiftMonth(prev, -1)))
                  }
                >
                  <ChevronLeft size={18} />
                </button>
                <strong>{calendarMode === 'week' ? formatWeekRange(weekDates) : formatMonthYear(calendarAnchor)}</strong>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={calendarMode === 'week' ? 'Next week' : 'Next month'}
                  onClick={() =>
                    setCalendarAnchor((prev) => (calendarMode === 'week' ? addDays(prev, 7) : shiftMonth(prev, 1)))
                  }
                >
                  <ChevronRight size={18} />
                </button>
              </div>

              <div className="cal-grid">
                {WEEKDAY_HEADERS.map((wd) => (
                  <div key={wd} className="cal-weekday">{wd}</div>
                ))}
                {(calendarMode === 'week'
                  ? weekDates.map((iso) => ({ iso, inMonth: true }))
                  : monthGridDates
                ).map(({ iso, inMonth }) => {
                  const prog = getDayProgress(iso);
                  const isSelected = iso === selectedDate;
                  return (
                    <button
                      key={iso}
                      type="button"
                      className={`cal-day ${inMonth ? '' : 'outside'} ${iso === today ? 'today' : ''} ${isSelected ? 'selected' : ''} ${prog.isException ? 'has-exception' : ''}`}
                      style={getToneVars(prog.percent)}
                      aria-pressed={isSelected}
                      aria-label={`${fmtDate(iso)}, ${prog.percent}% done${prog.isException ? ', one-off exception' : ''}`}
                      title={prog.isException ? `One-off schedule exception for ${fmtDate(iso)}` : undefined}
                      onClick={() => {
                        setSelectedDate(iso);
                        if (!inMonth) setCalendarAnchor(iso);
                      }}
                    >
                      <span>{Number(iso.slice(8, 10))}</span>
                      <small>{prog.percent}%</small>
                    </button>
                  );
                })}
              </div>

              <div className="cal-foot">
                <div className="segmented" role="tablist" aria-label="Calendar view">
                  {(['week', 'month'] as CalendarMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      aria-selected={calendarMode === mode}
                      className={calendarMode === mode ? 'active' : ''}
                      onClick={() => {
                        setCalendarMode(mode);
                        setCalendarAnchor(selectedDate);
                      }}
                    >
                      {mode === 'week' ? 'Week' : 'Month'}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setSelectedDate(today);
                    setCalendarAnchor(today);
                  }}
                >
                  Today
                </button>
              </div>
            </div>

            <div className="plan-main">
              <div className="day-progress" style={getToneVars(selectedDayProgress.percent)}>
                <div>
                  <span>
                    {selectedDayProgress.done} of {selectedDayProgress.total} done
                  </span>
                  <strong>{selectedDayProgress.percent}%</strong>
                </div>
                <div className="track">
                  <div style={{ width: `${selectedDayProgress.percent}%` }} />
                </div>
              </div>

              {activeIsException ? (
                <div className="notice notice-with-action">
                  <div>
                    <strong>
                      {activeDayPlan.specialRuleTitle
                        ? `${activeDayPlan.specialRuleTitle} — One-off (${fmtDate(selectedDate)})`
                        : `One-off schedule for ${fmtDate(selectedDate)}`}
                    </strong>
                    <p>
                      {activeDayPlan.specialRuleText ||
                        `Applies to ${fmtDate(selectedDate)} only. Your recurring ${activeDayPlan.label} routine is unchanged.`}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => removeScheduleException(selectedDate)}
                  >
                    Remove exception
                  </button>
                </div>
              ) : activeDayPlan.specialRuleTitle ? (
                <div className="notice">
                  <strong>{activeDayPlan.specialRuleTitle}</strong>
                  <p>{activeDayPlan.specialRuleText}</p>
                </div>
              ) : null}

              {activeDayPlan.slots.length === 0 ? (
                <div className="empty">
                  <p>No routine scheduled for {activeDayPlan.label} yet. Ask the chat to generate your weekly routine.</p>
                  <button type="button" className="btn primary" onClick={() => navigate('chat')}>
                    Ask AI to build my routine
                  </button>
                </div>
              ) : activeAndUpcomingSlots.length > 0 ? (
                <div className="timeline">
                  {activeAndUpcomingSlots.map(({ slot, status }) =>
                    renderSlotRow(slot, selectedDate, activeDayKey, selectedDayChecks, status)
                  )}
                </div>
              ) : (
                <div className="empty">All blocks for today have passed. Check the earlier ones below.</div>
              )}

              {selectedDate === today && earlierSlots.length > 0 && (
                <div className="block">
                  <div className="block-head">
                    <div>
                      <h2>Earlier today</h2>
                      <p>{earlierMissedCount > 0 ? `${earlierMissedCount} missed` : 'All done'}</p>
                    </div>
                    <button type="button" className="link" onClick={() => setEarlierExpanded((prev) => !prev)}>
                      {earlierExpanded ? 'Hide' : `Show (${earlierSlots.length})`}
                    </button>
                  </div>
                  {earlierExpanded && (
                    <div className="timeline">
                      {earlierSlots.map((slot) =>
                        renderSlotRow(slot, selectedDate, activeDayKey, selectedDayChecks, 'missed')
                      )}
                    </div>
                  )}
                </div>
              )}

              {state.tasks.length > 0 && (
                <div className="block">
                  <div className="block-head">
                    <h2>Extra tasks</h2>
                    <select
                      className="compact-select"
                      aria-label="Filter tasks"
                      value={taskFilter}
                      onChange={(e) => setTaskFilter(e.target.value as TaskFilter)}
                    >
                      <option value="all">All tasks</option>
                      <option value="selected">Selected day</option>
                      <option value="today">Today</option>
                      <option value="pending">Pending</option>
                      <option value="done">Completed</option>
                    </select>
                  </div>
                  {filteredTasks.length ? (
                    filteredTasks.map((t) => (
                      <TaskItemRow key={t.id} task={t} onToggle={toggleTask} onEdit={openEditTaskModal} onDelete={deleteTask} />
                    ))
                  ) : (
                    <div className="empty">No tasks match this filter.</div>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Routine */}
        <section className={`page ${activePage === 'routine' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>{hasCustomExamPlan ? `${effectiveExamName || 'My exams'} routine` : 'Exam routine'}</h1>
              <p>
                {hasCustomExamPlan && effectiveExamStartDate && rawDaysToFirstExam !== null
                  ? rawDaysToFirstExam < 0
                    ? `Schedule started ${formatExamLongDate(effectiveExamStartDate)} and is completed.`
                    : `Starts ${formatExamLongDate(effectiveExamStartDate)}, ${daysToFirstExam} day${daysToFirstExam === 1 ? '' : 's'} remaining.`
                  : 'No exam dates yet. Ask the chat to build your schedule, or set dates yourself.'}
              </p>
            </div>
            <button type="button" className="btn primary" onClick={() => setExamPlanModalOpen(true)}>
              <CalendarDays size={16} />
              {hasCustomExamPlan ? 'Change exam date' : 'Set my exam date'}
            </button>
          </header>

          <div className="block">
            <div className="block-head">
              <h2>Exam timetable</h2>
              <span className="tag">{hasCustomExamPlan ? 'Personalized' : 'Not set yet'}</span>
            </div>
            {effectiveExams.length > 0 ? (
              effectiveExams.map((x) => {
                const diff = dayDiff(x.date);
                const badgeText =
                  diff < 0 ? 'Completed' : diff === 0 ? 'Today' : `${diff} day${diff === 1 ? '' : 's'} left`;
                const isNextPaper = Boolean(currentExam && diff >= 0 && x.date === currentExam.date);
                return (
                  <div key={`${x.date}-${x.subject}`} className={`exam-row ${isNextPaper ? 'next' : ''}`}>
                    <div>
                      <div className="row-title">{fmtDate(x.date)}</div>
                      <div className="row-meta">{x.day}</div>
                    </div>
                    <div>
                      <div className="row-title">{x.subject}</div>
                      <div className="row-meta">
                        {isNextPaper ? 'Next scheduled paper' : effectiveExamName || 'Exam'}, 10:45 AM – 2:00 PM
                      </div>
                    </div>
                    <span className={`tag ${diff === 0 || isNextPaper ? 'accent' : ''}`}>{badgeText}</span>
                  </div>
                );
              })
            ) : (
              <div className="empty">
                <p>Tell the chat your class, board or exam details to generate your timetable and study routine.</p>
                <button type="button" className="btn primary" onClick={() => navigate('chat')}>
                  Ask AI to generate schedule
                </button>
              </div>
            )}
          </div>

          {sortedExceptionDates.length > 0 && (
            <div className="block">
              <div className="block-head">
                <div>
                  <h2>One-off date exceptions</h2>
                  <p>Apply only to the listed calendar date. Your recurring weekly template stays unchanged.</p>
                </div>
              </div>
              {sortedExceptionDates.map((dateISO) => {
                const ex = state.scheduleExceptions?.[dateISO];
                if (!ex) return null;
                return (
                  <div key={dateISO} className="exam-row">
                    <div>
                      <div className="row-title">{fmtDate(dateISO)}</div>
                      <div className="row-meta">{ex.label}</div>
                    </div>
                    <div>
                      <div className="row-title">{ex.subtitle}</div>
                      <div className="row-meta">
                        {ex.slots.length} block{ex.slots.length === 1 ? '' : 's'} · {ex.selfStudyTarget} self-study
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn small"
                      aria-label={`Remove exception for ${fmtDate(dateISO)}`}
                      onClick={() => removeScheduleException(dateISO)}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="block">
            <div className="block-head">
              <div>
                <h2>School and tuition tests</h2>
                <p>Unit tests, mocks and quizzes. They never overwrite {effectiveExamName || 'your main exam'}.</p>
              </div>
              <button type="button" className="btn small" onClick={() => setAddingSecondary((prev) => !prev)}>
                {addingSecondary ? <X size={14} /> : <Plus size={14} />} {addingSecondary ? 'Close' : 'Add test'}
              </button>
            </div>

            {addingSecondary && (
              <form className="inline-form" onSubmit={addSecondaryExam}>
                <input type="text" aria-label="Test name" placeholder="Test name (e.g. School Unit Test 2)" value={secTitle} onChange={(e) => setSecTitle(e.target.value)} required />
                <input type="date" aria-label="Test date" value={secDate} onChange={(e) => setSecDate(e.target.value)} required />
                <select aria-label="Subject" value={secSubject} onChange={(e) => setSecSubject(e.target.value)}>
                  {PLANNER_SUBJECTS.map((subj) => (
                    <option key={subj} value={subj}>{subj}</option>
                  ))}
                  <option value="Multiple subjects">Multiple subjects</option>
                </select>
                <input type="number" min="1" max="1000" aria-label="Marks" placeholder="Marks (optional)" value={secMarks} onChange={(e) => setSecMarks(e.target.value)} />
                <input type="text" className="wide" aria-label="Syllabus" placeholder="Syllabus or chapters (optional)" value={secSyllabus} onChange={(e) => setSecSyllabus(e.target.value)} />
                <div className="actions wide">
                  <button type="submit" className="btn primary">Save test</button>
                  <button type="button" className="btn" onClick={() => setAddingSecondary(false)}>Cancel</button>
                </div>
              </form>
            )}

            {sortedSecondaryExams.length > 0 ? (
              sortedSecondaryExams.map((ex) => {
                const diff = dayDiff(ex.date);
                const badge =
                  diff < 0 ? 'Completed' : diff === 0 ? 'Today' : `${diff} day${diff === 1 ? '' : 's'} left`;
                return (
                  <div key={ex.id} className="row">
                    <div className="row-main">
                      <div className="row-title">
                        {ex.title} <span className="tag">{ex.source === 'ai' ? 'Chat' : 'Manual'}</span>
                      </div>
                      <div className="row-meta">
                        {fmtDate(ex.date)}, {ex.subject}
                        {ex.marks ? `, ${ex.marks} marks` : ''}
                        {ex.syllabus ? `, ${ex.syllabus}` : ''}
                      </div>
                    </div>
                    <span className={`tag ${diff === 0 ? 'warn' : diff > 0 ? 'accent' : ''}`}>{badge}</span>
                    <button type="button" className="icon-btn danger" onClick={() => deleteSecondaryExam(ex.id)} aria-label={`Remove ${ex.title}`}>
                      <Trash2 size={16} />
                    </button>
                  </div>
                );
              })
            ) : (
              <div className="empty">No tests yet. Add one here or mention it in Chat.</div>
            )}
          </div>

          <div className="block">
            <div className="block-head">
              <div>
                <h2>Study roadmap</h2>
                <p>
                  {hasCustomExamPlan && effectiveExamStartDate
                    ? `Phases from today until ${formatExamLongDate(effectiveExamStartDate)}.`
                    : 'Ask the chat or set your exam date to generate study phases.'}
                </p>
              </div>
              <button type="button" className="link" onClick={() => navigate('planner')}>Open planner</button>
            </div>
            {effectivePhases.length > 0 ? (
              <ol className="roadmap">
                {effectivePhases.map((phase) => (
                  <li key={`${phase.phase}-${phase.title}`}>
                    <span className="roadmap-num">{phase.phase}</span>
                    <div>
                      <h3>{phase.title}</h3>
                      <div className="row-meta">{phase.period}</div>
                      <p>{phase.mission}</p>
                      <ul>
                        {phase.bullets.slice(0, 4).map((bullet, i) => (
                          <li key={i}>{bullet}</li>
                        ))}
                      </ul>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="empty">No roadmap yet.</div>
            )}
          </div>

          <div className="split">
            <div className="block">
              <div className="block-head">
                <div>
                  <h2>Exam-day checklist</h2>
                  <p>Saved on your device.</p>
                </div>
              </div>
              {EXAM_CHECKLIST_ITEMS.map((item) => {
                const checked = Boolean(state.examChecklist?.[item]);
                return (
                  <label className={`row ${checked ? 'done' : ''}`} key={item}>
                    <input type="checkbox" checked={checked} onChange={(e) => toggleExamChecklistItem(item, e.target.checked)} />
                    <span className="row-main"><span className="row-title">{item}</span></span>
                  </label>
                );
              })}
            </div>
            <div className="block">
              <div className="block-head"><h2>Customize for your class</h2></div>
              <p className="muted">
                School, college, board or competitive exam: set your exam date, or use Chat to build a timetable around your syllabus and subjects.
              </p>
              <button type="button" className="btn" onClick={() => navigate('chat')}>Open Chat to customize</button>
            </div>
          </div>
        </section>

        {/* Timer */}
        <section className={`page page-timer ${activePage === 'timer' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>Focus timer</h1>
              <p>{minsText(todaysFocusMinutes)} focused today from completed sessions.</p>
            </div>
          </header>
          <div className="split">
            <div className={`timer-stage ${timerRunning ? 'running' : ''}`}>
              {!timerActive ? (
                <div className="wheels">
                  <TimerWheelColumn label="Hours" value={pickerHours} max={99} active={activePage === 'timer' && !timerActive} onChange={(h) => updatePickerDuration(h, pickerMinutes, pickerSeconds)} />
                  <div className="colon">:</div>
                  <TimerWheelColumn label="Minutes" value={pickerMinutes} max={59} active={activePage === 'timer' && !timerActive} onChange={(m) => updatePickerDuration(pickerHours, m, pickerSeconds)} />
                  <div className="colon">:</div>
                  <TimerWheelColumn label="Seconds" value={pickerSeconds} max={59} active={activePage === 'timer' && !timerActive} onChange={(s) => updatePickerDuration(pickerHours, pickerMinutes, s)} />
                </div>
              ) : (
                <div className="countdown-clock">
                  <div className="clock" role="timer">
                    {[cdHours, cdMinutes, cdSeconds].map((n) => String(n).padStart(2, '0')).join(':')}
                  </div>
                  <div className="track">
                    <div style={{ width: `${Math.min(100, Math.max(0, timerProgress))}%` }} />
                  </div>
                </div>
              )}

              <div className="muted" aria-live="polite">{timerStateLabel}</div>

              {!timerActive && (
                <div className="segmented">
                  {[25, 45, 60, 90].map((min) => (
                    <button key={min} type="button" className={durationSec === min * 60 ? 'active' : ''} onClick={() => handleSelectPreset(min)}>
                      {min} min
                    </button>
                  ))}
                </div>
              )}

              <div className="actions">
                <button type="button" className="btn primary large" disabled={durationSec <= 0} onClick={handleTimerStartPause}>
                  {timerRunning ? 'Pause' : timerActive && remainingSec > 0 ? 'Resume' : 'Start'}
                </button>
                {timerActive && (
                  <button type="button" className="btn large" onClick={handleTimerReset}>Reset</button>
                )}
              </div>
            </div>

            <div className="form-stack">
              <div className="field">
                <label htmlFor="focusSubject">Subject</label>
                <select id="focusSubject" value={focusSubject} onChange={(e) => setFocusSubject(e.target.value)}>
                  {TIMER_SUBJECTS.map((subj) => (
                    <option key={subj} value={subj}>{subj}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="focusTopic">Topic (optional)</label>
                <input id="focusTopic" value={focusTopic} onChange={(e) => setFocusTopic(e.target.value)} placeholder="e.g. Chapter 4 revision" />
              </div>
              <div className="field">
                <label htmlFor="focusAlarmSound">Alarm sound</label>
                <div className="input-row">
                  <select id="focusAlarmSound" value={selectedAlarmSoundId} onChange={(e) => selectAlarmSound(e.target.value)}>
                    {DEMO_ALARM_SOUNDS.map((sound) => (
                      <option key={sound.id} value={sound.id}>{sound.name}</option>
                    ))}
                    {nativeAndroid && <option value="device_default">Phone Default Alarm</option>}
                    {(nativeAndroid || selectedAlarmSoundId === 'device_custom') && Boolean(state.customAlarmSoundUri) && (
                      <option value="device_custom">{state.customAlarmSoundLabel || 'Custom Phone Ringtone'}</option>
                    )}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      toggleSoundPreview(
                        selectedAlarmSoundId,
                        selectedAlarmSoundId === 'device_custom' ? state.customAlarmSoundUri : undefined
                      )
                    }
                    aria-label={
                      previewingSoundId === selectedAlarmSoundId
                        ? `Stop ${selectedAlarmSoundLabel} preview`
                        : `Preview ${selectedAlarmSoundLabel}`
                    }
                  >
                    {previewingSoundId === selectedAlarmSoundId ? <Square size={14} /> : <Play size={14} />}
                  </button>
                </div>
              </div>
              <p className="fine">
                {nativeAndroid
                  ? 'Android alarms stay active offline, even when the app is closed or the screen is off.'
                  : 'Keep this app open while the timer runs. Alarms can’t reliably ring if it is completely closed.'}{' '}
                Completed sessions are recorded on this device. The timer doesn’t block apps or track activity elsewhere.
              </p>
              {nativeAndroid && alarmPermissions && (!alarmPermissions.notificationsGranted || !alarmPermissions.exactAlarmGranted) && (
                <div className="actions">
                  {!alarmPermissions.notificationsGranted && (
                    <button type="button" className="btn primary" onClick={requestNotifications}>Allow notifications</button>
                  )}
                  {!alarmPermissions.exactAlarmGranted && (
                    <button type="button" className="btn" onClick={requestExactAlarms}>Allow exact alarms</button>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Progress */}
        <section className={`page ${activePage === 'analytics' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>Your progress</h1>
              <p>Study consistency and task progress saved on this device.</p>
            </div>
          </header>
          {renderMetrics([
            { label: 'Total focus', value: minsText(totalMinutes), note: 'All recorded sessions' },
            { label: 'This week', value: minsText(weekMinutes), note: `Mon–Sun · ${weekRangeLabel}` },
            { label: 'Today’s routine', value: `${todayRoutineRate}%`, note: `${todayRoutineDone} of ${todayRoutineTotal} blocks`, tone: todayRoutineRate },
            {
              label: 'Extra tasks done',
              value: `${extraTaskRate}%`,
              note: totalTasksCount > 0 ? `${doneCount} of ${totalTasksCount} tasks` : 'No extra tasks added',
              tone: extraTaskRate,
            },
          ])}
          <div className="split">
            <div className="block">
              <div className="block-head">
                <div>
                  <h2>By subject</h2>
                  <p>Routine blocks, extra tasks and focus sessions.</p>
                </div>
              </div>
              {subjectProgressData.map(({ subject, done, total, percent, focusMins }) => (
                <div className="subject" key={subject}>
                  <span className="row-title">{subject}</span>
                  <span className="row-meta">
                    {total > 0 ? `${done}/${total}${focusMins > 0 ? `, ${minsText(focusMins)}` : ''}` : 'No tasks yet'}
                  </span>
                  <strong>{percent}%</strong>
                  <div className="track"><div style={{ width: `${percent}%` }} /></div>
                </div>
              ))}
            </div>
            <div className="block">
              <div className="block-head">
                <div>
                  <h2>Study time, last 7 days</h2>
                  <p>
                    Mon–Sun · {weekRangeLabel}
                    {weeklySummary.archivedMinutes > 0
                      ? ` · ${minsText(weeklySummary.archivedMinutes)} archived earlier`
                      : ''}
                  </p>
                </div>
              </div>
              <WeekBars summary={weeklySummary} />
            </div>
          </div>
        </section>

        {/* Tips */}
        <section className={`page ${activePage === 'updates' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>Exam updates and tips</h1>
              <p>Always verify exam dates and syllabus notices with your school, college or exam board.</p>
            </div>
          </header>
          <div className="notice">
            <strong>Personalize your timetable</strong>
            <p>Open Routine and choose Set my exam date, or ask Chat for a plan matched to your class, subjects and exam dates.</p>
          </div>
          <p className="muted">Schedules, study plans and progress stay saved offline on this device.</p>
        </section>

        {/* Chat */}
        <section className={`page routine-chat-page ${activePage === 'chat' ? 'active' : ''}`}>
          <RoutineAssistantChat
            key={chatResetKey}
            todayISO={today}
            currentWeeklySystem={effectiveWeeklySystem}
            scheduleExceptions={state.scheduleExceptions}
            customDayKeys={customRoutineDayKeys}
            sessions={sessions}
            setSessions={setSessions}
            activeId={activeId}
            setActiveId={setActiveId}
            memory={memory}
            setMemory={setMemory}
            memoryMeta={memoryMeta}
            setMemoryMeta={setMemoryMeta}
            examContext={chatExamContext}
            upcomingTasks={chatUpcomingTasks}
            recentSessions={chatRecentSessions}
            onApplyRoutineDays={applyRoutineDays}
            onApplyExamPlan={applyAiExamPlan}
            onResetRoutine={resetRoutineToDefault}
            onNotify={showToast}
          />
        </section>

        {/* History */}
        <section className={`page page-narrow ${activePage === 'history' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>Chat history</h1>
              <p>Saved conversations on this device.</p>
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                setActiveId(newSessionId());
                setConfirmDeleteChatId(null);
                navigate('chat');
              }}
            >
              <Plus size={16} aria-hidden="true" />
              New chat
            </button>
          </header>

          <div className="block">
            <div className="block-head">
              <h2>Conversations</h2>
              <span className="row-meta">
                {sessions.length} {sessions.length === 1 ? 'chat' : 'chats'}
              </span>
            </div>
            {sessions.length === 0 ? (
              <div className="empty">
                <p>No saved chats yet. Start a conversation in Chat to keep it here.</p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setActiveId(newSessionId());
                    navigate('chat');
                  }}
                >
                  Open Chat
                </button>
              </div>
            ) : (
              sessions.map((s) => (
                <div key={s.id} className={`row history-row ${s.id === activeId ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="history-open"
                    onClick={() => openHistoryChat(s.id)}
                  >
                    <span className="row-title history-title">
                      <span className="history-title-text">{s.topic || s.title}</span>
                      {s.id === activeId && <span className="tag accent">Current</span>}
                    </span>
                    <span className="row-meta">
                      {new Date(s.updatedAt).toLocaleDateString()} · {s.messages.length}{' '}
                      {s.messages.length === 1 ? 'message' : 'messages'}
                    </span>
                  </button>
                  {confirmDeleteChatId === s.id ? (
                    <div className="routine-chat-panel-confirm">
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => setConfirmDeleteChatId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn small routine-chat-danger-btn"
                        onClick={() => handleConfirmDeleteHistoryChat(s.id)}
                      >
                        Delete
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="icon-btn danger"
                      onClick={() => setConfirmDeleteChatId(s.id)}
                      aria-label={`Delete chat: ${s.topic || s.title}`}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* Settings */}
        <section className={`page page-narrow ${activePage === 'settings' ? 'active' : ''}`}>
          <header className="page-head">
            <div>
              <h1>Settings</h1>
              <p>Reminders and your study data.</p>
            </div>
          </header>

          <div className="block">
            <div className="block-head"><h2>Reminders</h2></div>
            <div className="setting">
              <label htmlFor="dailyReminderToggle">
                <span className="row-title">Daily reminder</span>
                <span className="row-meta">Get a daily nudge at your chosen study start time.</span>
              </label>
              <input
                id="dailyReminderToggle"
                type="checkbox"
                role="switch"
                className="switch"
                checked={state.dailyReminderEnabled !== false}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  const targetTime = reminderInput || state.reminderTime || '19:00';
                  setState((prev) => ({
                    ...prev,
                    dailyReminderEnabled: enabled,
                    ...(enabled ? { reminderTime: targetTime } : {}),
                  }));
                  scheduleReminder(targetTime, enabled);
                  showToast(enabled ? 'Daily reminder enabled' : 'Daily reminder turned off');
                }}
              />
            </div>
            <div className="setting">
              <label htmlFor="reminderTime">
                <span className="row-title">Daily reminder time</span>
                <span className="row-meta">
                  {state.dailyReminderEnabled === false
                    ? 'Turn on Daily reminder to edit this time.'
                    : 'A nudge for your planned study start.'}
                </span>
              </label>
              <input
                type="time"
                id="reminderTime"
                className="auto"
                value={reminderInput}
                disabled={state.dailyReminderEnabled === false}
                onChange={(e) => setReminderInput(e.target.value)}
              />
            </div>
            <div className="setting">
              <label htmlFor="motivationalToggle">
                <span className="row-title">Motivational notifications</span>
                <span className="row-meta">Short encouragement 2–3 times a week, sent offline.</span>
              </label>
              <input
                id="motivationalToggle"
                type="checkbox"
                role="switch"
                className="switch"
                checked={state.motivationalNotificationsEnabled !== false}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  setState((prev) => ({ ...prev, motivationalNotificationsEnabled: enabled }));
                  if (nativeAndroid) {
                    void setNativeMotivationalEnabled(enabled);
                  }
                  showToast(enabled ? 'Motivational reminders enabled' : 'Motivational reminders paused');
                }}
              />
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn primary"
                disabled={state.dailyReminderEnabled === false}
                onClick={() => {
                  const nextTime = reminderInput || '19:00';
                  setState((prev) => ({ ...prev, reminderTime: nextTime, dailyReminderEnabled: true }));
                  scheduleReminder(nextTime, true);
                  showToast('Daily reminder saved on this device');
                }}
              >
                Save reminder
              </button>
              <button type="button" className="btn" onClick={requestNotifications}>Enable notifications</button>
              {nativeAndroid && alarmPermissions && !alarmPermissions.exactAlarmGranted && (
                <button type="button" className="btn" onClick={requestExactAlarms}>Allow exact alarms</button>
              )}
              {nativeAndroid && alarmPermissions && !alarmPermissions.batteryOptimizationIgnored && (
                <button type="button" className="btn" onClick={requestBatteryExemption}>Allow background battery</button>
              )}
              {nativeAndroid && (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const res = await scheduleNativeTestAlarm(5, 'alarm');
                      if (res) setAlarmPermissions(res);
                      if (res && res.scheduled === false && res.errorCode === 'EXACT_ALARM_PERMISSION_REQUIRED') {
                        showToast(
                          res.error || 'Enable "Alarms & reminders" to schedule exact background test alarms'
                        );
                        const updatedPerm = await requestNativeExactAlarmPermission();
                        if (updatedPerm) setAlarmPermissions(updatedPerm);
                        return;
                      }
                      showToast('Test alarm scheduled in 5s — you can minimize or lock screen');
                    }}
                  >
                    Test alarm (5s)
                  </button>
                  <button type="button" className="btn" onClick={async () => { await scheduleNativeTestAlarm(5, 'task'); showToast('Test task reminder scheduled in 5s'); }}>
                    Test task notification (5s)
                  </button>
                  <button type="button" className="btn" onClick={async () => { await scheduleNativeTestAlarm(5, 'motivational'); showToast('Test motivational notification scheduled in 5s'); }}>
                    Test motivation (5s)
                  </button>
                </>
              )}
            </div>
            <p className="fine">
              {nativeAndroid
                ? 'Scheduled offline with Android AlarmManager. Alarms and reminders ring with sound and vibration and restore after a restart.'
                : 'Reminders work while this app is open. Install the Android APK for background task and motivational notifications.'}
              {nativeAndroid && alarmPermissions && (
                <>
                  <br />
                  Notifications: <strong>{alarmPermissions.notificationsGranted ? 'Allowed' : 'Permission needed'}</strong>. Exact alarms: <strong>{alarmPermissions.exactAlarmGranted ? 'Allowed' : 'Permission needed'}</strong>. Battery: <strong>{alarmPermissions.batteryOptimizationIgnored ? 'Unrestricted' : 'Restricted'}</strong>.
                </>
              )}
            </p>
          </div>

          <div className="block">
            <div className="block-head">
              <div>
                <h2>Alarm sound</h2>
                <p>For the focus timer and daily alarms. Active: {selectedAlarmSoundLabel}</p>
              </div>
              {nativeAndroid && (
                <button type="button" className="btn small" onClick={handlePickDeviceSound}>Choose ringtone</button>
              )}
            </div>
            <div role="radiogroup" aria-label="Alarm sound">
              {DEMO_ALARM_SOUNDS.map((sound) =>
                soundRow(sound.id, sound.name, sound.badge, sound.tagline, () => selectAlarmSound(sound.id), () => toggleSoundPreview(sound.id))
              )}
              {nativeAndroid &&
                soundRow('device_default', 'Phone Default Alarm', 'System', 'Your Android device’s default alarm tone', () => selectAlarmSound('device_default'), () => toggleSoundPreview('device_default'))}
              {(nativeAndroid || selectedAlarmSoundId === 'device_custom') &&
                Boolean(state.customAlarmSoundUri) &&
                soundRow(
                  'device_custom',
                  state.customAlarmSoundLabel || 'Custom Phone Ringtone',
                  'Phone',
                  'Selected from device ringtones',
                  () => selectAlarmSound('device_custom', state.customAlarmSoundUri, state.customAlarmSoundLabel),
                  () => toggleSoundPreview('device_custom', state.customAlarmSoundUri)
                )}
            </div>
          </div>

          <div className="block" id="settings-memory">
            <div className="block-head">
              <div>
                <h2>AI memory</h2>
                <p>Preferences saved from your chats. The assistant follows these.</p>
              </div>
            </div>
            {Object.keys(memory).length === 0 ? (
              <p className="fine memory-empty">
                No saved preferences yet. Tell Chat your wake-up time, sleep target, or schedule, or add one below.
              </p>
            ) : (
              Object.entries(memory).map(([key, value]) => (
                <div key={key} className="setting memory-setting">
                  <label className="memory-field">
                    <span className="row-meta">
                      {key.startsWith('note_') ? 'Note' : memoryLabel(key)}
                    </span>
                    <input
                      value={value}
                      maxLength={200}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMemory((prev) => ({ ...prev, [key]: val }));
                        setMemoryMeta((prev) => ({
                          ...prev,
                          [key]: { source: 'manual', updatedAt: Date.now() },
                        }));
                      }}
                      onBlur={(e) => {
                        const trimmed = e.target.value.trim();
                        if (!trimmed) {
                          const merged = applyMemoryUpdateWithMeta(
                            memoryRef.current,
                            memoryMetaRef.current,
                            { remove: [key] },
                            'manual'
                          );
                          setMemory(merged.memory);
                          setMemoryMeta(merged.meta);
                        } else if (trimmed !== e.target.value) {
                          setMemory((prev) => ({ ...prev, [key]: trimmed }));
                          setMemoryMeta((prev) => ({
                            ...prev,
                            [key]: { source: 'manual', updatedAt: Date.now() },
                          }));
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="icon-btn danger"
                    onClick={() => {
                      const merged = applyMemoryUpdateWithMeta(
                        memoryRef.current,
                        memoryMetaRef.current,
                        { remove: [key] },
                        'manual'
                      );
                      setMemory(merged.memory);
                      setMemoryMeta(merged.meta);
                    }}
                    aria-label={`Forget ${memoryLabel(key)}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              ))
            )}
            <div className="memory-add-row">
              <input
                value={memoryNote}
                maxLength={200}
                placeholder="e.g. Wake at 4 AM, total sleep 7 hours"
                aria-label="Add a preference"
                onChange={(e) => setMemoryNote(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addMemoryNote()}
              />
              <button type="button" className="btn" onClick={addMemoryNote}>
                Add
              </button>
            </div>
          </div>

          <div className="block" id="settings-cloud-sync">
            <div className="block-head">
              <div>
                <h2>Cloud sync</h2>
                <p>Optional backup across your devices. Your data stays on this device unless you sign in.</p>
              </div>
            </div>
            {cloudUser ? (
              <>
                <div className="setting">
                  <div>
                    <span className="row-title">
                      {cloudUser.displayName || 'Google account'}
                    </span>
                    <span className="row-meta">
                      {cloudUser.email || 'Signed in'}
                      {!isOnline
                        ? ' · Offline — will sync when online'
                        : cloudSyncing
                          ? ' · Syncing...'
                          : cloudLastSyncedAt
                            ? ` · Synced at ${cloudLastSyncedAt}`
                            : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn"
                      disabled={cloudSyncing || !isOnline}
                      onClick={() => void runInitialCloudSync(cloudUser, true)}
                    >
                      {cloudSyncing ? 'Syncing...' : 'Sync now'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={cloudSyncing}
                      onClick={() => void handleCloudSignOut()}
                    >
                      Sign out
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="setting">
                <div>
                  <span className="row-title">Sign in to back up</span>
                  <span className="row-meta">
                    Keep tasks, sessions, routine templates, exceptions, exams, AI memory, and chat history in sync.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn primary"
                  disabled={cloudSigningIn || !isOnline}
                  onClick={() => void handleCloudSignIn()}
                >
                  {cloudSigningIn ? 'Signing in...' : 'Sign in with Google'}
                </button>
              </div>
            )}
            {(cloudAuthError || cloudSyncError) && (
              <p className="fine" role="alert">
                {cloudSyncError || cloudAuthError}
              </p>
            )}
          </div>

          <div className="block">
            <div className="block-head">
              <div>
                <h2>Your data</h2>
                <p>Tasks, routine checks, checklist and focus history are saved on this device.</p>
              </div>
            </div>
            <div className="setting">
              <div>
                <span className="row-title">Export a backup</span>
                <span className="row-meta">Download your study data as a JSON file.</span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={exportData}
                disabled={exportingBackup}
              >
                {exportingBackup ? 'Exporting…' : 'Export data'}
              </button>
            </div>
            <div className="setting">
              <div>
                <span className="row-title">Restore a backup</span>
                <span className="row-meta">Import a StudyOrbit JSON backup file.</span>
              </div>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json,text/json,text/plain"
                className="hidden"
                aria-label="Restore backup JSON file"
                onChange={handleImportFile}
              />
              <button
                type="button"
                className="btn"
                onClick={openRestorePicker}
                disabled={restoringBackup}
              >
                {restoringBackup ? 'Reading…' : 'Restore data'}
              </button>
            </div>
            <div className="setting">
              <div>
                <span className="row-title">Clear local data</span>
                <span className="row-meta">Remove tasks and focus history from this device.</span>
              </div>
              <button type="button" className="btn danger" onClick={() => setConfirmClearOpen(true)}>Clear data</button>
            </div>
            {dataActionError && (
              <p className="fine" role="alert">
                {dataActionError}
              </p>
            )}
          </div>
        </section>
      </main>

      <div className="mobile-nav" ref={mobileMenuRef}>
        {topMenuOpen && (
          <div className="more-sheet" role="menu" aria-label="More options">
            {moreNav.map(renderNavButton)}
          </div>
        )}
        <nav aria-label="Main navigation">
          {primaryNav.map(renderNavButton)}
          <button
            type="button"
            className={`nav-btn ${topMenuOpen || moreActive ? 'active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={topMenuOpen}
            onClick={() => setTopMenuOpen((open) => !open)}
          >
            <MoreHorizontal size={19} aria-hidden="true" />
            <span>More</span>
          </button>
        </nav>
      </div>

      {addTaskModalOpen && (
        <div className="confirm-backdrop" role="dialog" aria-modal="true" aria-labelledby="taskModalTitle" onClick={(e) => { if (e.target === e.currentTarget) closeTaskModal(); }}>
          <div className="confirm-modal">
            <h2 id="taskModalTitle">{editingTaskId !== null ? 'Edit study task' : 'Add a study task'}</h2>
            <form onSubmit={handleSaveTask} className="form-stack">
              <div className="field">
                <label htmlFor="taskTitle">Task</label>
                <input id="taskTitle" maxLength={120} value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="e.g. Revise Chapter 3, solve 10 questions" required />
              </div>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="taskDate">Date</label>
                  <input id="taskDate" type="date" value={taskDate} onChange={(e) => setTaskDate(e.target.value)} required />
                </div>
                <div className="field">
                  <label htmlFor="taskSubject">Subject</label>
                  <select id="taskSubject" value={taskSubject} onChange={(e) => setTaskSubject(e.target.value)}>
                    {PLANNER_SUBJECTS.map((subj) => (
                      <option key={subj} value={subj}>{subj}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="taskTime">Reminder time (optional)</label>
                  <input id="taskTime" type="time" value={taskTime} onChange={(e) => setTaskTime(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="taskDuration">Target duration</label>
                  <select id="taskDuration" value={taskDuration} onChange={(e) => setTaskDuration(Number(e.target.value))}>
                    {[15, 25, 30, 45, 60, 90, 120].map((m) => (
                      <option key={m} value={m}>{m} minutes</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="actions">
                <button className="btn primary" type="submit">{editingTaskId !== null ? 'Save changes' : 'Add to plan'}</button>
                <button type="button" className="btn" onClick={closeTaskModal}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {timerAlarmActive && (
        <div className="confirm-backdrop" role="alertdialog" aria-modal="true">
          <div className="confirm-modal centered">
            <BellRing className="ring" size={32} />
            <h2>Time’s up!</h2>
            <p>
              {completedSessionInfo
                ? `${completedSessionInfo.mins} min focus session recorded for ${completedSessionInfo.subject}${completedSessionInfo.topic ? ` (${completedSessionInfo.topic})` : ''}.`
                : 'Your focus session is complete.'}
            </p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={handleTimerReset}>Dismiss alarm</button>
              <button type="button" className="btn" onClick={handleTimerStartPause}>Restart</button>
            </div>
          </div>
        </div>
      )}

      {!timerAlarmActive && nativeOverlayAlarm && (
        <div className="confirm-backdrop" role="alertdialog" aria-modal="true">
          <div className="confirm-modal centered">
            <BellRing className="ring" size={32} />
            <h2>{nativeOverlayAlarm.title}</h2>
            <p>{nativeOverlayAlarm.body}</p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={stopTimerAlarm}>Dismiss alarm</button>
            </div>
          </div>
        </div>
      )}

      {pendingRestore && (
        <div
          className="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restoreBackupTitle"
          onClick={(e) => { if (e.target === e.currentTarget) setPendingRestore(null); }}
        >
          <div className="confirm-modal">
            <h2 id="restoreBackupTitle">Restore backup?</h2>
            <p>
              Importing <strong>{pendingRestore.filename}</strong> will replace your current local study data with:
            </p>
            <p className="fine">
              {formatBackupSummary(pendingRestore.summary)}
              {pendingRestore.exportedAt
                ? ` · Exported ${new Date(pendingRestore.exportedAt).toLocaleDateString()}`
                : ''}
            </p>
            <div className="actions">
              <button type="button" className="btn primary" onClick={confirmRestoreBackup}>
                Restore backup
              </button>
              <button type="button" className="btn" onClick={() => setPendingRestore(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {manualBackup && (
        <div
          className="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manualBackupTitle"
          onClick={(e) => { if (e.target === e.currentTarget) setManualBackup(null); }}
        >
          <div className="confirm-modal">
            <h2 id="manualBackupTitle">Save backup manually</h2>
            <p>{manualBackup.reason}</p>
            <div className="field">
              <label htmlFor="manualBackupJsonText">{manualBackup.filename}</label>
              <textarea
                id="manualBackupJsonText"
                readOnly
                rows={7}
                value={manualBackup.json}
              />
            </div>
            <div className="actions">
              <button type="button" className="btn primary" onClick={handleCopyManualBackup}>
                Copy backup JSON
              </button>
              <button type="button" className="btn" onClick={() => setManualBackup(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmClearOpen && (
        <div className="confirm-backdrop" role="dialog" aria-modal="true">
          <div className="confirm-modal">
            <h2>Clear local data</h2>
            <p>Clear all saved tasks and focus sessions on this device?</p>
            <div className="actions">
              <button type="button" className="btn danger" onClick={clearAllData}>Clear data</button>
              <button type="button" className="btn" onClick={() => setConfirmClearOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      <ExamPlanModal
        open={examPlanModalOpen}
        todayISO={today}
        currentExamName={effectiveExamName}
        currentExamStartDate={effectiveExamStartDate}
        currentExams={effectiveExams}
        hasCustomPlan={hasCustomExamPlan}
        onClose={() => setExamPlanModalOpen(false)}
        onApplyPlan={applyPersonalizedExamPlan}
        onResetDefault={resetExamPlanToDefault}
      />

      <div className={`toast ${toastVisible ? 'show' : ''}`} role="status">{toastMsg}</div>
    </div>
  );
}
