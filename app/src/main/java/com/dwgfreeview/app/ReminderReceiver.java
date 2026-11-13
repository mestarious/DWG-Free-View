package com.dwgfreeview.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import java.util.Calendar;

/**
 * Fires when a daily reminder alarm goes off and posts the notification.
 * Shows a rotating "construction tip of the day". Tapping opens the app.
 */
public class ReminderReceiver extends BroadcastReceiver {

    private static final String[] TIPS = {
        "Dry volume of concrete = wet volume × 1.54. Always estimate on dry volume.",
        "1 bag of cement = 50 kg ≈ 0.0347 m³. Handy for quick mix checks.",
        "Rebar unit weight (kg/m) = d²/162, where d is the bar diameter in mm.",
        "Add 5–10% wastage to brick and tile quantities before ordering.",
        "Standard brick with mortar ≈ 500 bricks per m³ of brickwork.",
        "M20 ≈ 1:1.5:3 by volume. Confirm grade before estimating cement.",
        "Compaction of subgrade should reach ≥ 95% of max dry density.",
        "Lap length for tension bars is typically 50× the bar diameter.",
        "Plaster: add the thickness (12–20 mm) to wall area for cement mortar.",
        "Excavated soil swells 10–25% — account for swell when hauling.",
        "Water tank: ~135–150 litres per person per day for domestic demand.",
        "Always cross-check estimates with a qualified engineer before procurement."
    };

    @Override
    public void onReceive(Context ctx, Intent intent) {
        String title = intent.getStringExtra(ReminderScheduler.EXTRA_TITLE);
        int notifId  = intent.getIntExtra(ReminderScheduler.EXTRA_NOTIF_ID, 1);
        if (title == null) title = "DWG Free View";

        int day = Calendar.getInstance().get(Calendar.DAY_OF_YEAR);
        String text = "Tip: " + TIPS[(day + notifId) % TIPS.length];

        // Make sure the channel exists (e.g. first fire after a reboot).
        ReminderScheduler.createChannel(ctx);

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent contentPi = PendingIntent.getActivity(ctx, notifId, open, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b = new Notification.Builder(ctx, ReminderScheduler.CHANNEL_ID);
        } else {
            b = new Notification.Builder(ctx);
        }
        b.setSmallIcon(R.mipmap.ic_launcher)
         .setContentTitle(title)
         .setContentText(text)
         .setStyle(new Notification.BigTextStyle().bigText(text))
         .setAutoCancel(true)
         .setContentIntent(contentPi);

        NotificationManager nm =
                (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(notifId, b.build());
    }
}
