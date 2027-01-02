package com.madhyamikfocus.app;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationManagerCompat;

public class AlarmService extends Service {

    private static final String TAG = "StudyOrbitAlarmService";
    private static final long FOCUS_RING_TIMEOUT_MS = 60_000L;
    private static final long REMINDER_RING_TIMEOUT_MS = 35_000L;
    private static final long WAKELOCK_EXTRA_MS = 30_000L;

    private MediaPlayer mediaPlayer;
    private Vibrator vibrator;
    private PowerManager.WakeLock wakeLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable autoStopRunnable;

    private int playerGeneration = 0;
    private boolean isUsingBundledFallback = false;
    private boolean isRinging = false;
    private String currentAlarmType = AlarmNotificationHelper.ALARM_TYPE_FOCUS;
    private String currentTitle = "Madhyamik Focus";
    private String currentBody = "Alarm";
    private int currentNotifId = AlarmNotificationHelper.NOTIF_ID_FOCUS_ALARM;

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String incomingType = currentAlarmType;
        String incomingTitle = currentTitle;
        String incomingBody = currentBody;
        int incomingNotifId = currentNotifId;

        if (intent != null) {
            String t = intent.getStringExtra(AlarmNotificationHelper.EXTRA_ALARM_TYPE);
            if (t != null) incomingType = t;
            String title = intent.getStringExtra(AlarmNotificationHelper.EXTRA_TITLE);
            if (title != null) incomingTitle = title;
            String body = intent.getStringExtra(AlarmNotificationHelper.EXTRA_BODY);
            if (body != null) incomingBody = body;
            incomingNotifId = intent.getIntExtra(
                AlarmNotificationHelper.EXTRA_NOTIF_ID,
                AlarmNotificationHelper.getNotificationIdForType(incomingType)
            );
        }

        boolean sameAlarmAlreadyRinging =
            isRinging &&
            incomingType.equals(currentAlarmType) &&
            incomingNotifId == currentNotifId;

        currentAlarmType = incomingType;
        currentTitle = incomingTitle;
        currentBody = incomingBody;
        currentNotifId = incomingNotifId;

        // Start foreground immediately before any audio I/O to avoid ForegroundServiceDidNotStartInTimeException.
        Notification foregroundNotif = AlarmNotificationHelper.buildAlarmNotification(
            this,
            currentAlarmType,
            currentNotifId,
            currentTitle,
            currentBody,
            true,
            true
        );

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    currentNotifId,
                    foregroundNotif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                );
            } else {
                startForeground(currentNotifId, foregroundNotif);
            }
        } catch (RuntimeException e) {
            Log.e(TAG, "Failed to enter foreground mode for alarm type=" + currentAlarmType, e);
            postFallbackSoundNotification();
            AlarmStore.clearRinging(getApplicationContext());
            stopSelf();
            return START_NOT_STICKY;
        }

        if (sameAlarmAlreadyRinging) {
            Log.w(TAG, "Ignoring duplicate start for already-ringing alarm type=" + currentAlarmType);
            return START_NOT_STICKY;
        }

        isRinging = true;
        long timeoutMs = getRingTimeoutMs(currentAlarmType);
        acquireWakeLock(timeoutMs + WAKELOCK_EXTRA_MS);

        // Start vibration BEFORE initializing or preparing audio so haptics begin immediately.
        startAlarmVibration();
        startAlarmSoundAsync();
        scheduleAutoStop(timeoutMs);

        return START_NOT_STICKY;
    }

    private long getRingTimeoutMs(String alarmType) {
        return AlarmNotificationHelper.ALARM_TYPE_REMINDER.equals(alarmType)
            ? REMINDER_RING_TIMEOUT_MS
            : FOCUS_RING_TIMEOUT_MS;
    }

    private void postFallbackSoundNotification() {
        if (!AlarmNotificationHelper.areNotificationsEnabled(this)) {
            return;
        }
        postNotificationSafely(
            AlarmNotificationHelper.buildAlarmNotification(
                this,
                currentAlarmType,
                currentNotifId,
                currentTitle,
                currentBody,
                false,
                true
            )
        );
    }

    @SuppressLint("MissingPermission")
    private void postNotificationSafely(Notification notification) {
        if (!AlarmNotificationHelper.areNotificationsEnabled(getApplicationContext())) {
            return;
        }
        try {
            NotificationManagerCompat.from(getApplicationContext()).notify(currentNotifId, notification);
        } catch (SecurityException e) {
            Log.e(TAG, "Notification permission denied while posting alarm notification", e);
        } catch (RuntimeException e) {
            Log.e(TAG, "Failed to post alarm notification", e);
        }
    }

    private void acquireWakeLock(long durationMs) {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK,
                        "MadhyamikFocus:AlarmServiceWakeLock"
                    );
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null) {
                wakeLock.acquire(durationMs);
            }
        } catch (RuntimeException e) {
            Log.e(TAG, "Failed to acquire AlarmService WakeLock", e);
        }
    }

    private void releaseWakeLockSafely() {
        if (wakeLock != null) {
            try {
                if (wakeLock.isHeld()) {
                    wakeLock.release();
                }
            } catch (RuntimeException e) {
                Log.w(TAG, "Failed to release AlarmService WakeLock", e);
            }
        }
    }

    private void startAlarmSoundAsync() {
        stopAlarmSound();
        Uri primaryUri = AlarmNotificationHelper.getAlarmSoundUri(this);
        Uri bundledUri = AlarmNotificationHelper.getBundledAlarmUri(this);
        isUsingBundledFallback = primaryUri.equals(bundledUri);
        prepareAndStartMediaPlayer(primaryUri, bundledUri);
    }

    private void prepareAndStartMediaPlayer(Uri uri, Uri bundledUri) {
        if (uri == null) {
            handleAudioFailure(uri, bundledUri, new IllegalArgumentException("Alarm sound URI is null"));
            return;
        }

        final int generation = ++playerGeneration;
        final MediaPlayer player = new MediaPlayer();
        mediaPlayer = player;

        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            player.setAudioAttributes(attrs);
            player.setLooping(true);
            player.setWakeMode(getApplicationContext(), PowerManager.PARTIAL_WAKE_LOCK);
            player.setOnPreparedListener(mp -> {
                if (generation != playerGeneration || mp != mediaPlayer || !isRinging) {
                    releasePlayerSafely(mp);
                    return;
                }
                try {
                    mp.start();
                } catch (IllegalStateException e) {
                    Log.e(TAG, "MediaPlayer start() failed for uri=" + uri, e);
                    handleAudioFailure(uri, bundledUri, e);
                }
            });
            player.setOnErrorListener((mp, what, extra) -> {
                Log.e(
                    TAG,
                    "MediaPlayer error (what=" + what + ", extra=" + extra + ") for uri=" + uri
                );
                if (generation != playerGeneration || mp != mediaPlayer) {
                    releasePlayerSafely(mp);
                    return true;
                }
                handleAudioFailure(uri, bundledUri, null);
                return true;
            });
            player.setDataSource(getApplicationContext(), uri);
            player.prepareAsync();
        } catch (Exception e) {
            Log.e(TAG, "Failed to initialize MediaPlayer for uri=" + uri, e);
            if (generation == playerGeneration) {
                handleAudioFailure(uri, bundledUri, e);
            } else {
                releasePlayerSafely(player);
            }
        }
    }

    private void handleAudioFailure(Uri failedUri, Uri bundledUri, @Nullable Throwable cause) {
        stopAlarmSound();
        if (!isRinging) {
            return;
        }
        if (!isUsingBundledFallback && bundledUri != null && !bundledUri.equals(failedUri)) {
            Log.w(TAG, "Falling back to bundled alarm sound after failure for uri=" + failedUri, cause);
            isUsingBundledFallback = true;
            prepareAndStartMediaPlayer(bundledUri, bundledUri);
            return;
        }
        Log.e(TAG, "Bundled alarm sound also failed; falling back to notification sound", cause);
        postFallbackSoundNotification();
    }

    private void releasePlayerSafely(@Nullable MediaPlayer player) {
        if (player == null) {
            return;
        }
        try {
            player.setOnPreparedListener(null);
            player.setOnErrorListener(null);
        } catch (RuntimeException ignored) {}
        try {
            if (player.isPlaying()) {
                player.stop();
            }
        } catch (IllegalStateException ignored) {}
        try {
            player.release();
        } catch (RuntimeException e) {
            Log.w(TAG, "MediaPlayer release failed", e);
        }
    }

    private void stopAlarmSound() {
        playerGeneration++;
        MediaPlayer existing = mediaPlayer;
        mediaPlayer = null;
        releasePlayerSafely(existing);
    }

    private void startAlarmVibration() {
        stopAlarmVibration();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                vibrator = vm != null ? vm.getDefaultVibrator() : null;
            } else {
                vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator == null || !vibrator.hasVibrator()) {
                Log.w(TAG, "Device does not report an available vibrator");
                return;
            }

            long[] pattern = AlarmNotificationHelper.VIBRATION_PATTERN;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                VibrationEffect effect = VibrationEffect.createWaveform(pattern, 0);
                VibrationAttributes attrs = new VibrationAttributes.Builder()
                    .setUsage(VibrationAttributes.USAGE_ALARM)
                    .build();
                vibrator.vibrate(effect, attrs);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                VibrationEffect effect = VibrationEffect.createWaveform(pattern, 0);
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build();
                vibrator.vibrate(effect, attrs);
            } else {
                vibrator.vibrate(pattern, 0);
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to start alarm vibration", e);
        }
    }

    private void stopAlarmVibration() {
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception e) {
                Log.w(TAG, "Failed to cancel alarm vibration", e);
            }
        }
    }

    private void scheduleAutoStop(long timeoutMs) {
        if (autoStopRunnable != null) {
            handler.removeCallbacks(autoStopRunnable);
        }
        autoStopRunnable = () -> {
            isRinging = false;
            AlarmStore.clearRinging(getApplicationContext());
            stopAlarmSound();
            stopAlarmVibration();

            // Leave a dismissible non-ongoing reminder notification in the shade.
            if (AlarmNotificationHelper.areNotificationsEnabled(getApplicationContext())) {
                Notification summary = AlarmNotificationHelper.buildAlarmNotification(
                    getApplicationContext(),
                    currentAlarmType,
                    currentNotifId,
                    currentTitle,
                    currentBody,
                    true,
                    false
                );
                postNotificationSafely(summary);
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_DETACH);
            } else {
                stopForeground(false);
            }
            stopSelf();
        };
        handler.postDelayed(autoStopRunnable, timeoutMs);
    }

    @Override
    public void onDestroy() {
        isRinging = false;
        if (autoStopRunnable != null) {
            handler.removeCallbacks(autoStopRunnable);
            autoStopRunnable = null;
        }
        stopAlarmSound();
        stopAlarmVibration();
        releaseWakeLockSafely();
        super.onDestroy();
    }
}
