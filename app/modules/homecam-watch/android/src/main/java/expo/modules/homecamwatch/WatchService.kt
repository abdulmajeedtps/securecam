package expo.modules.homecamwatch

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

// Keeps HomeCam alive while another app is on screen, so camera alerts keep coming in.
class WatchService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Camera watch", NotificationManager.IMPORTANCE_MIN).apply {
        description = "Shown while HomeCam watches your cameras in the background"
        setShowBadge(false)
      })
    }
    val n = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this))
      .setContentTitle("HomeCam is watching your cameras")
      .setContentText("Intruder pop-ups appear over other apps")
      .setSmallIcon(android.R.drawable.ic_menu_view)
      .setOngoing(true)
      .build()
    try {
      if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
      else startForeground(1, n)
    } catch (_: Exception) {
      stopSelf()
      return START_NOT_STICKY
    }
    if (HomeCamWatchModule.hasReact()) HomeCamWatchModule.keepJsAwake()
    else BootReceiver.launchApp(this) // restarted after the app was closed: bring HomeCam back (in the background)
    return START_STICKY
  }

  override fun onDestroy() {
    HomeCamWatchModule.releaseKeepAlive()
    super.onDestroy()
  }

  companion object { const val CHANNEL = "homecam-watch" }
}
