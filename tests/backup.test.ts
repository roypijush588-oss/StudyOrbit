import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBackupFilename,
  exportBackupJson,
  formatBackupSummary,
  parseAndValidateBackup,
  serializeBackupData,
} from '../src/utils/backup.ts';
import { createEmptyAppState } from '../src/utils/storage.ts';

test('serializeBackupData emits dated StudyOrbit JSON envelope compatible with older backups', () => {
  const state = createEmptyAppState();
  state.tasks = [
    {
      id: 101,
      date: '2027-01-10',
      time: '18:00',
      subject: 'History',
      title: 'Revise chapter 3',
      duration: 30,
      done: false,
    },
  ];
  state.sessions = [
    {
      date: '2027-01-01',
      minutes: 45,
      subject: 'Math',
      topic: 'Algebra',
      at: '2027-01-01T10:00:00.000Z',
    },
  ];
  state.routineChecks = {
    '2027-01-01:friday': { 'slot-1': true, 'slot-2': false },
  };
  state.examChecklist = { 'Geometry set': true, 'Admit card': false };
  state.dailyReminderEnabled = false;
  state.reminderTime = '20:30';

  const fixedNow = new Date(2027, 0, 5, 12, 0, 0);
  const serialized = serializeBackupData(state, fixedNow);
  assert.equal(serialized.filename, 'studyorbit-backup-2027-01-05.json');
  assert.ok(serialized.byteSize > 0);
  assert.equal(serialized.summary.taskCount, 1);
  assert.equal(serialized.summary.sessionCount, 1);
  assert.equal(serialized.summary.routineDayCount, 1);
  assert.equal(serialized.summary.checklistCount, 1);

  const parsed = parseAndValidateBackup(serialized.json);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.state.tasks.length, 1);
    assert.equal(parsed.state.tasks[0].title, 'Revise chapter 3');
    assert.equal(parsed.state.sessions.length, 1);
    assert.equal(parsed.state.sessions[0].topic, 'Algebra');
    assert.equal(parsed.state.routineChecks['2027-01-01:friday']['slot-1'], true);
    assert.equal(parsed.state.examChecklist?.['Geometry set'], true);
    assert.equal(parsed.state.dailyReminderEnabled, false);
    assert.equal(parsed.state.reminderTime, '20:30');
    assert.equal(parsed.exportedAt, fixedNow.toISOString());
  }

  assert.equal(
    formatBackupSummary(serialized.summary),
    '1 task, 1 focus session, 1 routine day, 1 checklist item'
  );
  assert.equal(buildBackupFilename(fixedNow), 'studyorbit-backup-2027-01-05.json');
});

test('parseAndValidateBackup accepts UTF-8 BOM and legacy raw AppState exports', () => {
  const legacy = JSON.stringify({
    tasks: [],
    sessions: [
      {
        date: '2027-01-02',
        minutes: 25,
        subject: 'Physics',
        topic: 'Optics',
        at: '2027-01-02T09:00:00.000Z',
      },
    ],
    routineChecks: {},
    examChecklist: {},
  });
  const parsed = parseAndValidateBackup(`\uFEFF${legacy}`);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.state.sessions.length, 1);
    assert.equal(parsed.state.sessions[0].subject, 'Physics');
    assert.equal(parsed.exportedAt, undefined);
  }
});

test('parseAndValidateBackup rejects empty, invalid JSON, arrays, unrecognized objects, and bad collection types', () => {
  assert.equal(parseAndValidateBackup('   ').ok, false);
  assert.equal(parseAndValidateBackup('{not json').ok, false);
  assert.equal(parseAndValidateBackup('[]').ok, false);
  assert.equal(parseAndValidateBackup('{"hello":"world"}').ok, false);
  assert.equal(parseAndValidateBackup('{"tasks":"not-an-array"}').ok, false);
  assert.equal(parseAndValidateBackup('{"routineChecks":[]}').ok, false);
  assert.equal(parseAndValidateBackup('{"examChecklist":"bad"}').ok, false);
});

test('exportBackupJson uses native saver first and falls back cleanly when unavailable', async () => {
  const nativeSaved = await exportBackupJson('{"tasks":[]}', 'backup.json', async () => ({
    saved: true,
  }));
  assert.deepEqual(nativeSaved, { method: 'native', saved: true });

  const nativeCancelled = await exportBackupJson('{"tasks":[]}', 'backup.json', async () => ({
    saved: false,
    cancelled: true,
  }));
  assert.deepEqual(nativeCancelled, { method: 'native', saved: false, cancelled: true });

  const nativeError = await exportBackupJson('{"tasks":[]}', 'backup.json', async () => ({
    saved: false,
    error: 'Disk full',
  }));
  assert.deepEqual(nativeError, { method: 'manual', saved: false, error: 'Disk full' });

  // Without DOM (Node runtime), falls back cleanly to manual copy with clear error message
  const noDom = await exportBackupJson('{"tasks":[]}', 'backup.json', null);
  assert.equal(noDom.method, 'manual');
  assert.equal(noDom.saved, false);
  assert.ok(noDom.error && noDom.error.length > 0);
});
