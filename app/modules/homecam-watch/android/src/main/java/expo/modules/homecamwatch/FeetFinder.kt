package expo.modules.homecamwatch

import android.content.Context
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors

/** One person found in a frame, in the zone editor's 0..8191 picture coordinates. feetX/feetY = bottom centre of the box. */
data class Person(val feetX: Int, val feetY: Int, val left: Int, val top: Int, val right: Int, val score: Float)

// Feet-based zones: the cameras only say "person seen", not where. To know whether someone is
// standing *in* a zone (and not just in front of it), grab a few frames of the live stream and
// find the people with a small on-device model; their feet (bottom of the box) are what counts.
object FeetFinder {
  private const val W = 640
  private const val H = 360
  private const val MAX = 8191

  private val main = Handler(Looper.getMainLooper())
  private val work = Executors.newSingleThreadExecutor()
  private var vlc: LibVLC? = null
  private var detector: ObjectDetector? = null

  private fun libVlc(ctx: Context): LibVLC =
    vlc ?: LibVLC(ctx, arrayListOf("--rtsp-tcp", "--network-caching=300", "--no-audio")).also { vlc = it }

  /** The model, read into memory (works whether or not the build compressed the asset). */
  private fun model(ctx: Context): ByteBuffer {
    val bytes = ctx.assets.open("person_detector.tflite").use { it.readBytes() }
    return ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder()).apply { put(bytes); rewind() }
  }

  private fun detector(ctx: Context): ObjectDetector = detector ?: ObjectDetector.createFromOptions(
    ctx,
    ObjectDetector.ObjectDetectorOptions.builder()
      .setBaseOptions(BaseOptions.builder().setModelAssetBuffer(model(ctx)).build())
      .setRunningMode(RunningMode.IMAGE)
      .setScoreThreshold(0.3f)
      .setCategoryAllowlist(listOf("person"))
      .setMaxResults(8)
      .build(),
  ).also { detector = it }

  private fun findTexture(v: View): TextureView? {
    if (v is TextureView) return v
    if (v is ViewGroup) for (i in 0 until v.childCount) findTexture(v.getChildAt(i))?.let { return it }
    return null
  }

  /**
   * Looks at [frames] frames of [url] (about half a second apart) and reports every person seen.
   * Calls [done] on the main thread with the people (possibly empty), or null if no picture arrived in time.
   */
  fun find(ctx: Context, url: String, frames: Int, timeoutMs: Long, done: (List<Person>?) -> Unit) {
    main.post { start(ctx.applicationContext, url, frames.coerceIn(1, 6), timeoutMs, done) }
  }

  private fun start(ctx: Context, url: String, frames: Int, timeoutMs: Long, done: (List<Person>?) -> Unit) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(ctx)) { done(null); return }
    val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    // An invisible, untouchable window: the TextureView needs one to receive frames.
    val video = VLCVideoLayout(ctx)
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
    val lp = WindowManager.LayoutParams(
      W, H, type,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT,
    ).apply { gravity = Gravity.TOP or Gravity.START; alpha = 0f; title = "HomeCam detector" }
    try { wm.addView(video, lp) } catch (_: Exception) { done(null); return }

    val found = ArrayList<Person>()
    var finished = false
    var player: MediaPlayer? = null
    var taken = 0
    var busy = false

    fun finish(result: List<Person>?) {
      if (finished) return
      finished = true
      main.removeCallbacksAndMessages(video)
      val p = player
      try { p?.setEventListener(null); p?.detachViews() } catch (_: Throwable) {}
      try { wm.removeView(video) } catch (_: Exception) {}
      done(result)
      // Stopping an RTSP stream can block for seconds: never on the main thread.
      if (p != null) Thread { try { p.stop(); p.release() } catch (_: Throwable) {} }.start()
    }

    lateinit var grab: Runnable
    grab = Runnable {
      if (finished) return@Runnable
      if (busy) { main.postDelayed(grab, 100); return@Runnable }
      val bmp = findTexture(video)?.getBitmap(W, H)
      if (bmp == null) { main.postDelayed(grab, 250); return@Runnable }
      busy = true
      work.execute {
        val people = try {
          detector(ctx).detect(BitmapImageBuilder(bmp).build()).detections().map { d ->
            val b = d.boundingBox()
            fun sx(v: Float) = (v / W * MAX).toInt().coerceIn(0, MAX)
            fun sy(v: Float) = (v / H * MAX).toInt().coerceIn(0, MAX)
            Person(sx(b.centerX()), sy(b.bottom), sx(b.left), sy(b.top), sx(b.right), d.categories().firstOrNull()?.score() ?: 0f)
          }
        } catch (_: Throwable) { emptyList() }
        bmp.recycle()
        main.post {
          busy = false
          found.addAll(people)
          taken++
          if (taken >= frames) finish(found) else main.postDelayed(grab, 500)
        }
      }
    }

    try {
      val mp = MediaPlayer(libVlc(ctx))
      mp.attachViews(video, null, false, true)
      mp.videoScale = MediaPlayer.ScaleType.SURFACE_FILL // whole picture, same coordinates as the zone editor
      var started = false
      mp.setEventListener { e ->
        when (e.type) {
          // First picture: give the decoder a moment to settle, then start sampling.
          MediaPlayer.Event.Vout -> if (e.voutCount > 0 && !started) { started = true; main.postDelayed(grab, 600) }
          MediaPlayer.Event.EncounteredError -> finish(null)
        }
      }
      val media = Media(libVlc(ctx), Uri.parse(url))
      media.setHWDecoderEnabled(false, false)
      media.addOption(":network-caching=300")
      media.addOption(":no-audio")
      mp.media = media
      media.release()
      mp.play()
      player = mp
    } catch (_: Throwable) { finish(null); return }

    main.postDelayed({ finish(if (found.isEmpty() && taken == 0) null else found) }, timeoutMs)
  }
}
