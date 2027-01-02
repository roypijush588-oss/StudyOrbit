import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('AlarmService starts vibration immediately before async MediaPlayer preparation and falls back to bundled sound', () => {
  const src = fs.readFileSync(
    'android/app/src/main/java/com/madhyamikfocus/app/AlarmService.java',
    'utf8'
  );
  const vibIndex = src.indexOf('startAlarmVibration();');
  const soundIndex = src.indexOf('startAlarmSoundAsync();');
  assert.ok(vibIndex > 0 && soundIndex > 0, 'Expected vibration and async sound calls');
  assert.ok(vibIndex < soundIndex, 'Vibration must start before audio initialization/preparation');
  assert.match(src, /prepareAsync\(\)/);
  assert.doesNotMatch(src, /\.prepare\(\)/);
  assert.match(src, /setOnPreparedListener/);
  assert.match(src, /setOnErrorListener/);
  assert.match(src, /setLooping\(true\)/);
  assert.match(src, /FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK/);
  assert.match(src, /handleAudioFailure/);
  assert.match(src, /Log\.e\(TAG,/);
});

test('AlarmNotificationHelper requires exact alarms for focus timer, daily reminder, and test alarm without silent inexact fallback', () => {
  const helper = fs.readFileSync(
    'android/app/src/main/java/com/madhyamikfocus/app/AlarmNotificationHelper.java',
    'utf8'
  );
  assert.match(helper, /scheduleExactAlarm\(context,\s*REQ_CODE_FOCUS_ALARM,\s*triggerAtMillis,\s*intent,\s*true,\s*true\)/);
  assert.match(helper, /REQ_CODE_DAILY_REMINDER,\s*\n\s*nextTrigger,\s*\n\s*intent,\s*\n\s*true,\s*\n\s*true/);
  assert.match(helper, /scheduleExactAlarm\(context,\s*REQ_CODE_TEST_ALARM,\s*triggerAtMillis,\s*intent,\s*true,\s*true\)/);
  // Task and motivational reminders keep idle-safe fallback
  assert.match(helper, /scheduleExactAlarm\(context,\s*item\.requestCode,\s*item\.triggerAtMillis,\s*intent,\s*true,\s*false\)/);
  assert.match(helper, /scheduleExactAlarm\(context,\s*REQ_CODE_MOTIVATIONAL,\s*triggerAtMillis,\s*intent,\s*false,\s*false\)/);
  assert.match(helper, /refusing inexact fallback/);
});

test('BootReceiver and AndroidManifest restore alarms on exact-alarm permission grant', () => {
  const boot = fs.readFileSync(
    'android/app/src/main/java/com/madhyamikfocus/app/BootReceiver.java',
    'utf8'
  );
  const manifest = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
  assert.match(boot, /ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED/);
  assert.match(boot, /canScheduleExactAlarms\(context\)/);
  assert.match(boot, /restoreAlarms\(context\)/);
  assert.match(manifest, /android\.app\.action\.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED/);
  assert.match(manifest, /android:foregroundServiceType="mediaPlayback"/);
});

test('AlarmReceiver logs service startup errors, releases WakeLock safely, and deduplicates triggers', () => {
  const receiver = fs.readFileSync(
    'android/app/src/main/java/com/madhyamikfocus/app/AlarmReceiver.java',
    'utf8'
  );
  assert.match(receiver, /Log\.e\(TAG,\s*"Failed to start AlarmService/);
  assert.match(receiver, /isDuplicateRingTrigger\(alarmType,\s*now\)/);
  assert.match(receiver, /finally\s*\{[\s\S]*wakeLock\.release\(\)/);
  assert.match(receiver, /clearRingTriggerTimestamp\(alarmType\)/);
});

test('StudyAlarmPlugin and App.tsx surface exact alarm permission denial explicitly', () => {
  const plugin = fs.readFileSync(
    'android/app/src/main/java/com/madhyamikfocus/app/StudyAlarmPlugin.java',
    'utf8'
  );
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  assert.match(plugin, /ERROR_EXACT_ALARM_REQUIRED/);
  assert.match(plugin, /EXACT_ALARM_PERMISSION_MESSAGE/);
  assert.match(app, /EXACT_ALARM_PERMISSION_REQUIRED/);
  assert.match(app, /requestNativeExactAlarmPermission\(\)/);
});
