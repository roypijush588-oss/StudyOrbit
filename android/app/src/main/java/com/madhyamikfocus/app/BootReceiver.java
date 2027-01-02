package com.madhyamikfocus.app;

import android.app.AlarmManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

public class BootReceiver extends BroadcastReceiver {

    private static final String TAG = "StudyOrbitBootReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) {
            return;
        }
        String action = intent.getAction();
        boolean isExactAlarmStateChange =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED.equals(action);

        if (isExactAlarmStateChange) {
            if (AlarmNotificationHelper.canScheduleExactAlarms(context)) {
                Log.i(TAG, "Exact alarm permission granted; restoring scheduled alarms.");
                AlarmNotificationHelper.restoreAlarms(context);
            } else {
                Log.w(TAG, "Exact alarm permission revoked; exact alarms cannot be scheduled.");
            }
            return;
        }

        if (
            Intent.ACTION_BOOT_COMPLETED.equals(action) ||
            Intent.ACTION_MY_PACKAGE_REPLACED.equals(action) ||
            Intent.ACTION_TIME_CHANGED.equals(action) ||
            Intent.ACTION_TIMEZONE_CHANGED.equals(action) ||
            "android.intent.action.QUICKBOOT_POWERON".equals(action)
        ) {
            AlarmNotificationHelper.restoreAlarms(context);
        }
    }
}
