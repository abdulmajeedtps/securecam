package expo.modules.homecamwatch

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// Starts HomeCam when the TV boots; the app then moves itself behind the home screen and watches.
class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val a = intent.action ?: return
    if (a == Intent.ACTION_BOOT_COMPLETED || a == "android.intent.action.QUICKBOOT_POWERON") launchApp(context)
  }

  companion object {
    const val EXTRA_BOOT = "homecamBoot"

    fun launchApp(context: Context) {
      val pm = context.packageManager
      val i = pm.getLaunchIntentForPackage(context.packageName) ?: pm.getLeanbackLaunchIntentForPackage(context.packageName) ?: return
      i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      i.putExtra(EXTRA_BOOT, true)
      try { context.startActivity(i) } catch (_: Exception) {}
    }
  }
}
