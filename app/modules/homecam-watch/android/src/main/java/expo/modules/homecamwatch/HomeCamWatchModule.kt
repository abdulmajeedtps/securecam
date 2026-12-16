package expo.modules.homecamwatch

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.lang.ref.WeakReference

class PopupInfo : Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var badge: String = ""
  @Field var detail: String = ""
  @Field var color: String = "#EF4444"
  @Field var url: String = ""
  @Field var pulse: Boolean = false
}

// Background watching (foreground service + an open JS task so timers keep running) and the
// live camera pop-up shown over other apps.
class HomeCamWatchModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val context: Context get() = appContext.reactContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("HomeCamWatch")

    OnCreate {
      (appContext.reactContext as? ReactContext)?.let { react = WeakReference(it) }
    }

    Function("canOverlay") {
      Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    }

    Function("openOverlaySettings") {
      val intents = listOf(
        Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}")),
        Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION),
      )
      for (i in intents) {
        try {
          i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          if (i.resolveActivity(context.packageManager) != null) { context.startActivity(i); return@Function true }
        } catch (_: Exception) {}
      }
      false
    }

    Function("startWatch") {
      val i = Intent(context, WatchService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(i) else context.startService(i)
      Unit
    }

    Function("stopWatch") {
      context.stopService(Intent(context, WatchService::class.java))
      releaseKeepAlive()
      Unit
    }

    Function("show") { info: PopupInfo ->
      val ctx = context.applicationContext
      main.post { Overlay.show(ctx, info) }
      Unit
    }

    Function("hide") { id: String ->
      main.post { Overlay.hide(id) }
      Unit
    }

    Function("hideAll") {
      main.post { Overlay.hideAll() }
      Unit
    }

    Function("moveToBack") {
      val a = appContext.currentActivity
      main.post { a?.moveTaskToBack(true) }
      Unit
    }

    Function("launchedAtBoot") {
      val a = appContext.currentActivity ?: return@Function false
      val boot = a.intent?.getBooleanExtra(BootReceiver.EXTRA_BOOT, false) == true
      a.intent?.removeExtra(BootReceiver.EXTRA_BOOT)
      boot
    }

    AsyncFunction("findPeople") { url: String, frames: Int, timeoutMs: Double, promise: Promise ->
      FeetFinder.find(context, url, frames, timeoutMs.toLong()) { people ->
        promise.resolve(people?.map {
          mapOf("feetX" to it.feetX, "feetY" to it.feetY, "left" to it.left, "top" to it.top, "right" to it.right, "score" to it.score.toDouble())
        })
      }
    }

    OnDestroy {
      main.post { Overlay.hideAll() }
    }
  }

  companion object {
    private var react: WeakReference<ReactContext>? = null
    private var taskId: Int? = null
    const val TASK = "HomeCamKeepAlive"

    fun hasReact(): Boolean = react?.get()?.hasActiveReactInstance() == true

    /** Opens a never-ending JS task: React Native keeps JS timers running while one is active. */
    fun keepJsAwake() {
      val ctx = react?.get() ?: return
      UiThreadUtil.runOnUiThread {
        try {
          val tasks = HeadlessJsTaskContext.getInstance(ctx)
          val id = taskId
          if (id != null && tasks.isTaskRunning(id)) return@runOnUiThread
          taskId = tasks.startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), 0, true))
        } catch (_: Throwable) {
          // JS not ready yet: the service asks again on its next start.
        }
      }
    }

    fun releaseKeepAlive() {
      val ctx = react?.get() ?: return
      val id = taskId ?: return
      taskId = null
      UiThreadUtil.runOnUiThread {
        try { HeadlessJsTaskContext.getInstance(ctx).finishTask(id) } catch (_: Throwable) {}
      }
    }
  }
}
