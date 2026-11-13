package com.dwgfreeview.app;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import java.util.Calendar;

/**
 * Schedules the two daily reminder notifications (11:00 AM and 3:00 PM).
 *
 * Uses inexact repeating alarms (no SCHEDULE_EXACT_ALARM permission needed) — perfectly
 * adequate for daily reminders. Alarms are cleared on reboot, so BootReceiver re-arms them.
 */
public final class ReminderScheduler {

    public static final String CHANNEL_ID = "dwg_daily_reminders";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_TEXT  = "text";
    public static final String EXTRA_NOTIF_ID = "notif_id";

    // requestCode / notification id pairs
    private static final int REQ_MORNING   = 1101;
    private static final int REQ_AFTERNOON = 1501;

    private ReminderScheduler() {}

    /** Cancel both daily reminder alarms (called when the user opts out). */
    public static void cancelAll(Context ctx) {
        cancelOne(ctx, REQ_MORNING);
        cancelOne(ctx, REQ_AFTERNOON);
    }

    private static void cancelOne(Context ctx, int requestCode) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        Intent i = new Intent(ctx, ReminderReceiver.class);
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, requestCode, i, flags);
        if (pi != null) { am.cancel(pi); pi.cancel(); }
    }

    /** Create the notification channel (Android 8+). Safe to call repeatedly. */
    public static void createChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "Daily Reminders", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Reminders to use DWG Free View");
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    /** (Re)schedule both daily reminders. */
    public static void scheduleAll(Context ctx) {
        schedule(ctx, REQ_MORNING, 11, 0, 1,
                "DWG Free View",
                "Time to estimate — open the app to run your calculations.");
        schedule(ctx, REQ_AFTERNOON, 15, 0, 2,
                "DWG Free View",
                "Afternoon check-in — got quantities to work out? Tap to open.");
    }

    private static void schedule(Context ctx, int requestCode, int hour, int minute,
                                 int notifId, String title, String text) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent i = new Intent(ctx, ReminderReceiver.class);
        i.putExtra(EXTRA_TITLE, title);
        i.putExtra(EXTRA_TEXT, text);
        i.putExtra(EXTRA_NOTIF_ID, notifId);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, requestCode, i, flags);

        Calendar next = Calendar.getInstance();
        next.set(Calendar.HOUR_OF_DAY, hour);
        next.set(Calendar.MINUTE, minute);
        next.set(Calendar.SECOND, 0);
        next.set(Calendar.MILLISECOND, 0);
        // If today's time already passed, start tomorrow.
        if (next.getTimeInMillis() <= System.currentTimeMillis()) {
            next.add(Calendar.DAY_OF_YEAR, 1);
        }

        am.setInexactRepeating(AlarmManager.RTC_WAKEUP, next.getTimeInMillis(),
                AlarmManager.INTERVAL_DAY, pi);
    }
}
