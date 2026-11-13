package com.dwgfreeview.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Repeating alarms are cleared when the device reboots, so re-arm them on boot.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String action = intent.getAction();
        if (action != null &&
                (action.equals(Intent.ACTION_BOOT_COMPLETED)
                 || action.equals("android.intent.action.QUICKBOOT_POWERON"))) {
            ReminderScheduler.createChannel(ctx);
            ReminderScheduler.scheduleAll(ctx);
        }
    }
}
