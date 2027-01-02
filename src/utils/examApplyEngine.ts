import type { DayPlanData, ExamItem, PhaseInfo } from '../data/studySystem';
import type { AppState, SecondaryExam } from './storage';
import {
  applyRoutineUpdates,
  getRoutineProposalKey,
  isValidExceptionDate,
  type ApplyResult,
} from './scheduleExceptions';

export interface MilestoneTaskInput {
  date: string;
  time?: string;
  subject: string;
  title: string;
  duration: number;
}

export interface ExamPlanInput {
  summary: string;
  examType: 'public' | 'local';
  confidenceNote: string;
  examName: string;
  examStartDate: string;
  exams: ExamItem[];
  phases: PhaseInfo[];
  milestoneTasks: MilestoneTaskInput[];
  days: DayPlanData[];
}

export function applyRoutineDaysToAppState(
  prev: AppState,
  days: readonly DayPlanData[]
): { nextState: AppState; result: ApplyResult } {
  if (!Array.isArray(days) || days.length === 0) {
    return {
      nextState: prev,
      result: {
        ok: false,
        appliedKeys: [],
        appliedRecurringCount: 0,
        appliedExceptionCount: 0,
        addedTaskCount: 0,
        skippedCount: 0,
        error: 'No valid routine days to apply.',
      },
    };
  }

  const merged = applyRoutineUpdates(prev.customWeeklySystem, prev.scheduleExceptions, days);
  const appliedKeys = [
    ...merged.appliedRecurring.map((d) => getRoutineProposalKey(d)),
    ...merged.appliedExceptions.map((d) => getRoutineProposalKey(d)),
  ];

  if (appliedKeys.length === 0) {
    return {
      nextState: prev,
      result: {
        ok: false,
        appliedKeys: [],
        appliedRecurringCount: 0,
        appliedExceptionCount: 0,
        addedTaskCount: 0,
        skippedCount: merged.rejectedCount,
        error: 'No valid schedule blocks could be applied.',
      },
    };
  }

  return {
    nextState: {
      ...prev,
      customWeeklySystem: merged.customWeeklySystem,
      scheduleExceptions: merged.scheduleExceptions,
    },
    result: {
      ok: true,
      appliedKeys,
      appliedRecurringCount: merged.appliedRecurring.length,
      appliedExceptionCount: merged.appliedExceptions.length,
      addedTaskCount: 0,
      skippedCount: merged.rejectedCount,
    },
  };
}

export function applyExamPlanToAppState(
  prev: AppState,
  proposal: ExamPlanInput,
  baseId = Date.now()
): { nextState: AppState; result: ApplyResult } {
  const examName = typeof proposal?.examName === 'string' ? proposal.examName.trim() : '';
  const examStartDate =
    typeof proposal?.examStartDate === 'string' ? proposal.examStartDate.trim() : '';
  if (!proposal || !examName || !isValidExceptionDate(examStartDate)) {
    return {
      nextState: prev,
      result: {
        ok: false,
        appliedKeys: [],
        appliedRecurringCount: 0,
        appliedExceptionCount: 0,
        addedTaskCount: 0,
        skippedCount: 0,
        error: 'This exam plan has an invalid exam name or start date and was not applied.',
      },
    };
  }

  const nextTasks = [...prev.tasks];
  let addedTaskCount = 0;
  let skippedTasks = 0;
  if (Array.isArray(proposal.milestoneTasks) && proposal.milestoneTasks.length > 0) {
    const existingKeys = new Set(
      nextTasks.map((t) => `${t.date}|${t.title.toLowerCase().trim()}`)
    );
    proposal.milestoneTasks.forEach((t, idx) => {
      if (
        !t ||
        !isValidExceptionDate(t.date) ||
        typeof t.title !== 'string' ||
        !t.title.trim()
      ) {
        skippedTasks += 1;
        return;
      }
      const normalizedDate = t.date.trim();
      const normalizedTitle = t.title.trim();
      const key = `${normalizedDate}|${normalizedTitle.toLowerCase()}`;
      if (existingKeys.has(key)) return;
      existingKeys.add(key);
      nextTasks.push({
        id: baseId + idx,
        date: normalizedDate,
        ...(t.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time) ? { time: t.time } : {}),
        subject: (t.subject || 'Other').trim(),
        title: normalizedTitle,
        duration:
          typeof t.duration === 'number' && Number.isFinite(t.duration) && t.duration >= 15
            ? Math.min(240, Math.round(t.duration))
            : 60,
        done: false,
      });
      addedTaskCount += 1;
    });
  }

  const rawDays = Array.isArray(proposal.days) ? proposal.days : [];
  const isLocal = proposal.examType === 'local';

  if (isLocal) {
    // CRITICAL: Local/school tests MUST NEVER overwrite the recurring weekly template
    // or the student's main board exam. Only valid date-specific preparation days go into
    // scheduleExceptions.
    const dateSpecificDays = rawDays.filter((d) => d && isValidExceptionDate(d.date));
    const skippedNonDateDays = rawDays.length - dateSpecificDays.length;

    const routineMerged = applyRoutineUpdates(
      prev.customWeeklySystem,
      prev.scheduleExceptions,
      dateSpecificDays
    );

    const nextSecondary: SecondaryExam[] = [...(prev.secondaryExams || [])];
    const papers = Array.isArray(proposal.exams) ? proposal.exams : [];
    const primarySubject =
      papers[0]?.subject || (papers.length > 1 ? 'Multiple subjects' : 'General');
    const syllabusSummary =
      papers.length > 1
        ? papers.map((p) => `${p.subject} (${p.date.slice(5)})`).join(', ')
        : proposal.summary;

    const dedupeKey = `${examName.toLowerCase()}|${examStartDate}`;
    const alreadyExists = nextSecondary.some(
      (ex) => `${ex.title.toLowerCase().trim()}|${ex.date}` === dedupeKey
    );
    let secondaryAdded = false;
    if (!alreadyExists) {
      nextSecondary.push({
        id: `sec-ai-${baseId}`,
        title: examName,
        date: examStartDate,
        subject: primarySubject,
        syllabus: syllabusSummary ? syllabusSummary.slice(0, 180) : undefined,
        source: 'ai',
        papers,
      });
      nextSecondary.sort((a, b) => a.date.localeCompare(b.date));
      secondaryAdded = true;
    }

    const appliedKeys = routineMerged.appliedExceptions.map((d) => getRoutineProposalKey(d));

    return {
      nextState: {
        ...prev,
        secondaryExams: nextSecondary,
        scheduleExceptions: routineMerged.scheduleExceptions,
        tasks: nextTasks,
      },
      result: {
        ok: true,
        appliedKeys,
        appliedRecurringCount: 0,
        appliedExceptionCount: routineMerged.appliedExceptions.length,
        addedTaskCount,
        skippedCount: skippedTasks + skippedNonDateDays + routineMerged.rejectedCount,
        secondaryAdded,
      },
    };
  }

  // Public / board exam plan: update main exam, optional phases, tasks, and valid days
  const routineMerged = applyRoutineUpdates(
    prev.customWeeklySystem,
    prev.scheduleExceptions,
    rawDays
  );
  const appliedKeys = [
    ...routineMerged.appliedRecurring.map((d) => getRoutineProposalKey(d)),
    ...routineMerged.appliedExceptions.map((d) => getRoutineProposalKey(d)),
  ];

  return {
    nextState: {
      ...prev,
      examName,
      examStartDate,
      customExams: Array.isArray(proposal.exams) && proposal.exams.length > 0 ? proposal.exams : prev.customExams,
      ...(Array.isArray(proposal.phases) && proposal.phases.length > 0
        ? { customPhases: proposal.phases }
        : {}),
      ...(rawDays.length > 0 && appliedKeys.length > 0
        ? {
            customWeeklySystem: routineMerged.customWeeklySystem,
            scheduleExceptions: routineMerged.scheduleExceptions,
          }
        : {}),
      tasks: nextTasks,
    },
    result: {
      ok: true,
      appliedKeys,
      appliedRecurringCount: routineMerged.appliedRecurring.length,
      appliedExceptionCount: routineMerged.appliedExceptions.length,
      addedTaskCount,
      skippedCount: skippedTasks + routineMerged.rejectedCount,
    },
  };
}
