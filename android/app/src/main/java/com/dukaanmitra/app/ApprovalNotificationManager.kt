package com.dukaanmitra.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

object ApprovalNotificationManager {
    const val CHANNEL_ID = "dukaanmitra_approvals_high"
    const val EXTRA_APPROVAL_ID = "extra_approval_id"
    const val EXTRA_DEEP_LINK = "extra_deep_link"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Pending Approvals",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "High-priority alerts for pending DukaanMitra super_admin approvals"
                enableVibration(true)
            }
            val manager = context.getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }
    }

    fun showPendingApprovalAlert(
        context: Context,
        proposalId: String,
        title: String,
        body: String
    ) {
        ensureChannel(context)

        val deepLink = "dukaanmitra://approvals/$proposalId"
        val intent = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse(deepLink)
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_APPROVAL_ID, proposalId)
            putExtra(EXTRA_DEEP_LINK, deepLink)
        }

        val pendingIntent = PendingIntent.getActivity(
            context,
            proposalId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(proposalId.hashCode(), notification)
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS permission not yet granted on Android 13+
        }
    }
}
