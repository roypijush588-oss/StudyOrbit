import { AppState, normalizeAppState } from './storage';

export interface BackupSummary {
  taskCount: number;
  sessionCount: number;
  routineDayCount: number;
  checklistCount: number;
  hasCustomRoutine: boolean;
  exceptionCount: number;
  examCount: number;
}

export interface SerializedBackup {
  json: string;
  filename: string;
  byteSize: number;
  summary: BackupSummary;
  exportedAt: string;
}

export type BackupParseResult =
  | {
      ok: true;
      state: AppState;
      summary: BackupSummary;
      exportedAt?: string;
    }
  | {
      ok: false;
      error: string;
    };

export interface BackupExportResult {
  method: 'native' | 'blob' | 'share' | 'manual';
  saved: boolean;
  cancelled?: boolean;
  error?: string;
}

export const buildBackupFilename = (now: Date = new Date()): string => {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `studyorbit-backup-${year}-${month}-${day}.json`;
};

export const summarizeAppState = (state: AppState): BackupSummary => {
  const routineDayCount = Object.values(state.routineChecks || {}).filter(
    (dayMap) => dayMap && Object.values(dayMap).some(Boolean)
  ).length;
  const checklistCount = Object.values(state.examChecklist || {}).filter(Boolean).length;
  const hasCustomRoutine = Object.keys(state.customWeeklySystem || {}).length > 0;
  const exceptionCount = Object.keys(state.scheduleExceptions || {}).length;
  const examCount = (state.customExams?.length ?? 0) + (state.secondaryExams?.length ?? 0);

  return {
    taskCount: state.tasks.length,
    sessionCount: state.sessions.length,
    routineDayCount,
    checklistCount,
    hasCustomRoutine,
    exceptionCount,
    examCount,
  };
};

export const formatBackupSummary = (summary: BackupSummary): string => {
  const parts: string[] = [];
  if (summary.taskCount > 0) {
    parts.push(`${summary.taskCount} ${summary.taskCount === 1 ? 'task' : 'tasks'}`);
  }
  if (summary.sessionCount > 0) {
    parts.push(
      `${summary.sessionCount} focus ${summary.sessionCount === 1 ? 'session' : 'sessions'}`
    );
  }
  if (summary.routineDayCount > 0) {
    parts.push(
      `${summary.routineDayCount} routine ${summary.routineDayCount === 1 ? 'day' : 'days'}`
    );
  }
  if (summary.checklistCount > 0) {
    parts.push(
      `${summary.checklistCount} checklist ${summary.checklistCount === 1 ? 'item' : 'items'}`
    );
  }
  if (summary.hasCustomRoutine) {
    parts.push('weekly routine');
  }
  if (summary.exceptionCount > 0) {
    parts.push(
      `${summary.exceptionCount} schedule ${summary.exceptionCount === 1 ? 'exception' : 'exceptions'}`
    );
  }
  if (summary.examCount > 0) {
    parts.push(`${summary.examCount} ${summary.examCount === 1 ? 'exam' : 'exams'}`);
  }
  return parts.length > 0 ? parts.join(', ') : 'preferences and settings';
};

export const serializeBackupData = (state: AppState, now: Date = new Date()): SerializedBackup => {
  const exportedAt = now.toISOString();
  // Keep AppState keys at top level so older versions of StudyOrbit can still import this backup.
  const payload = {
    backupVersion: 1,
    app: 'StudyOrbit',
    exportedAt,
    tasks: state.tasks,
    sessions: state.sessions,
    routineChecks: state.routineChecks,
    examChecklist: state.examChecklist,
    reminderTime: state.reminderTime,
    dailyReminderEnabled: state.dailyReminderEnabled,
    motivationalNotificationsEnabled: state.motivationalNotificationsEnabled,
    alarmSoundId: state.alarmSoundId,
    customAlarmSoundUri: state.customAlarmSoundUri,
    customAlarmSoundLabel: state.customAlarmSoundLabel,
    customWeeklySystem: state.customWeeklySystem,
    scheduleExceptions: state.scheduleExceptions,
    examStartDate: state.examStartDate,
    examName: state.examName,
    customExams: state.customExams,
    customPhases: state.customPhases,
    secondaryExams: state.secondaryExams,
  };
  const json = JSON.stringify(payload, null, 2);
  const byteSize =
    typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).byteLength : json.length;

  return {
    json,
    filename: buildBackupFilename(now),
    byteSize,
    summary: summarizeAppState(state),
    exportedAt,
  };
};

export const parseAndValidateBackup = (rawText: string): BackupParseResult => {
  if (typeof rawText !== 'string') {
    return { ok: false, error: 'Could not read the selected file.' };
  }

  const cleaned = rawText.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return { ok: false, error: 'The selected backup file is empty.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return {
      ok: false,
      error: 'Invalid JSON file. Please choose a valid StudyOrbit backup (.json) file.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'Invalid backup format. Expected a StudyOrbit JSON object.',
    };
  }

  const candidate = parsed as Record<string, unknown>;
  const restored = normalizeAppState(candidate);
  if (!restored) {
    return {
      ok: false,
      error:
        'Unrecognized or corrupted backup file. Choose a StudyOrbit JSON export containing tasks, routine checks, checklist, or focus history.',
    };
  }

  const exportedAt =
    typeof candidate.exportedAt === 'string' && !Number.isNaN(Date.parse(candidate.exportedAt))
      ? candidate.exportedAt
      : undefined;

  return {
    ok: true,
    state: restored,
    summary: summarizeAppState(restored),
    ...(exportedAt ? { exportedAt } : {}),
  };
};

export const triggerBlobDownload = (
  json: string,
  filename: string
): { ok: true } | { ok: false; error: string } => {
  if (
    typeof document === 'undefined' ||
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { ok: false, error: 'File downloads are not supported in this environment.' };
  }

  let url = '';
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Browser blocked the backup download.',
    };
  } finally {
    if (anchor || url) {
      const cleanupAnchor = anchor;
      const objectUrl = url;
      // Delay cleanup so mobile browsers and WebViews finish reading the anchor and Blob URL.
      setTimeout(() => {
        if (cleanupAnchor && cleanupAnchor.parentNode) {
          cleanupAnchor.parentNode.removeChild(cleanupAnchor);
        }
        if (objectUrl) {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore revoke errors
          }
        }
      }, 10_000);
    }
  }
};

export const tryShareBackupFile = async (
  json: string,
  filename: string
): Promise<{ shared: boolean; cancelled?: boolean; error?: string }> => {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return { shared: false };
  }
  if (typeof File === 'undefined') {
    return { shared: false };
  }
  try {
    const file = new File([json], filename, { type: 'application/json' });
    if (typeof navigator.canShare === 'function' && !navigator.canShare({ files: [file] })) {
      return { shared: false };
    }
    await navigator.share({
      title: 'StudyOrbit Backup',
      files: [file],
    });
    return { shared: true };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { shared: false, cancelled: true };
    }
    return {
      shared: false,
      error: err instanceof Error ? err.message : 'Share sheet could not save the backup file.',
    };
  }
};

export const exportBackupJson = async (
  json: string,
  filename: string,
  nativeSaver?: ((name: string, content: string) => Promise<{
    saved: boolean;
    cancelled?: boolean;
    error?: string;
  } | null>) | null
): Promise<BackupExportResult> => {
  if (nativeSaver) {
    const nativeResult = await nativeSaver(filename, json);
    if (nativeResult) {
      if (nativeResult.saved) {
        return { method: 'native', saved: true };
      }
      if (nativeResult.cancelled) {
        return { method: 'native', saved: false, cancelled: true };
      }
      // If native save returned an explicit error, surface it via manual fallback rather than silently failing
      if (nativeResult.error) {
        return { method: 'manual', saved: false, error: nativeResult.error };
      }
    }
  }

  const blobAttempt = triggerBlobDownload(json, filename);
  if (blobAttempt.ok) {
    return { method: 'blob', saved: true };
  }

  const shareAttempt = await tryShareBackupFile(json, filename);
  if (shareAttempt.shared) {
    return { method: 'share', saved: true };
  }
  if (shareAttempt.cancelled) {
    return { method: 'share', saved: false, cancelled: true };
  }

  return {
    method: 'manual',
    saved: false,
    error:
      shareAttempt.error ||
      blobAttempt.error ||
      'Automatic download is unavailable here. Copy the backup JSON below.',
  };
};
