package expo.modules.homecamwatch

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout

// Live camera cards stacked on the right side of the screen, on top of whatever app is playing.
// The window never takes focus or touches, so the remote keeps controlling the app underneath.
object Overlay {
  private const val MAX_CARDS = 3

  private class Card(
    val root: FrameLayout,
    val badge: TextView,
    val title: TextView,
    val detail: TextView,
    val status: TextView,
    val border: View,
    var url: String,
    var player: MediaPlayer?,
    var pulse: ValueAnimator?,
  )

  private var wm: WindowManager? = null
  private var column: LinearLayout? = null
  private var vlc: LibVLC? = null
  private val cards = LinkedHashMap<String, Card>()

  private fun dp(ctx: Context, v: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, ctx.resources.displayMetrics)
  private fun parse(c: String) = try { Color.parseColor(c) } catch (_: Exception) { Color.parseColor("#EF4444") }

  private fun ensureWindow(ctx: Context): LinearLayout? {
    column?.let { return it }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(ctx)) return null
    val w = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val col = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; clipChildren = false; clipToPadding = false }
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
    val lp = WindowManager.LayoutParams(
      WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT, type,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
        WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
      PixelFormat.TRANSLUCENT,
    ).apply {
      gravity = Gravity.END or Gravity.CENTER_VERTICAL
      x = dp(ctx, 28f).toInt()
      title = "HomeCam pop-up"
    }
    return try {
      w.addView(col, lp)
      wm = w
      column = col
      col
    } catch (_: Exception) { null }
  }

  private fun libVlc(ctx: Context): LibVLC =
    vlc ?: LibVLC(ctx, arrayListOf("--rtsp-tcp", "--network-caching=400", "--no-audio", "--drop-late-frames", "--skip-frames")).also { vlc = it }

  fun show(ctx: Context, info: PopupInfo) {
    val existing = cards[info.id]
    if (existing != null) { update(ctx, existing, info); return }
    val col = ensureWindow(ctx) ?: return
    while (cards.size >= MAX_CARDS) hide(cards.keys.first())

    val screenW = ctx.resources.displayMetrics.widthPixels
    val w = (screenW * 0.25f).toInt()
    val h = w * 9 / 16
    val radius = dp(ctx, 18f)

    val root = FrameLayout(ctx).apply {
      background = GradientDrawable().apply { setColor(Color.BLACK); cornerRadius = radius }
      clipToOutline = true
      elevation = dp(ctx, 12f)
    }
    val video = VLCVideoLayout(ctx)
    root.addView(video, FrameLayout.LayoutParams(-1, -1))

    val status = TextView(ctx).apply {
      text = "Connecting…"
      setTextColor(Color.argb(200, 255, 255, 255))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      gravity = Gravity.CENTER
    }
    root.addView(status, FrameLayout.LayoutParams(-1, -1))

    // Transparent gradient scrims keep the text readable without hiding the picture.
    val topScrim = View(ctx).apply {
      background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(Color.argb(200, 0, 0, 0), Color.TRANSPARENT))
    }
    root.addView(topScrim, FrameLayout.LayoutParams(-1, dp(ctx, 64f).toInt(), Gravity.TOP))
    val bottomScrim = View(ctx).apply {
      background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(Color.argb(190, 0, 0, 0), Color.TRANSPARENT))
    }
    root.addView(bottomScrim, FrameLayout.LayoutParams(-1, dp(ctx, 48f).toInt(), Gravity.BOTTOM))

    val pad = dp(ctx, 12f).toInt()
    val header = LinearLayout(ctx).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(pad, pad, pad, 0)
    }
    val badge = TextView(ctx).apply {
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      letterSpacing = 0.08f
      setPadding(dp(ctx, 8f).toInt(), dp(ctx, 3f).toInt(), dp(ctx, 8f).toInt(), dp(ctx, 3f).toInt())
    }
    val title = TextView(ctx).apply {
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      setShadowLayer(4f, 0f, 1f, Color.BLACK)
      maxLines = 1
    }
    val live = TextView(ctx).apply {
      text = "● LIVE"
      setTextColor(Color.parseColor("#FF5A5A"))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    header.addView(badge)
    header.addView(title, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(ctx, 8f).toInt() })
    header.addView(live)
    root.addView(header, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))

    val detail = TextView(ctx).apply {
      setTextColor(Color.argb(230, 255, 255, 255))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      setShadowLayer(4f, 0f, 1f, Color.BLACK)
      setPadding(pad, 0, pad, dp(ctx, 10f).toInt())
      maxLines = 1
    }
    root.addView(detail, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))

    val border = View(ctx)
    root.addView(border, FrameLayout.LayoutParams(-1, -1))

    val card = Card(root, badge, title, detail, status, border, info.url, null, null)
    cards[info.id] = card
    col.addView(root, 0, LinearLayout.LayoutParams(w, h).apply { bottomMargin = dp(ctx, 14f).toInt() })
    update(ctx, card, info)

    // Slide in from the right edge.
    root.translationX = w.toFloat() + dp(ctx, 40f)
    root.alpha = 0f
    root.animate().translationX(0f).alpha(1f).setDuration(350).setInterpolator(DecelerateInterpolator()).start()

    // Attach the video once the card has its real size, so VLC scales the whole picture into it.
    root.post {
      if (cards[info.id] !== card) return@post
      try {
        val mp = MediaPlayer(libVlc(ctx))
        mp.attachViews(video, null, false, true)
        mp.videoScale = MediaPlayer.ScaleType.SURFACE_FILL // whole picture, like the tiles in the app (sub-stream may be 4:3)
        mp.setEventListener { e ->
          when (e.type) {
            MediaPlayer.Event.Vout -> if (e.voutCount > 0) status.visibility = View.GONE
            MediaPlayer.Event.EncounteredError -> { status.visibility = View.VISIBLE; status.text = "Camera not reachable" }
          }
        }
        val media = Media(libVlc(ctx), Uri.parse(info.url))
        media.setHWDecoderEnabled(false, false)
        media.addOption(":network-caching=400")
        media.addOption(":no-audio")
        mp.media = media
        media.release()
        mp.play()
        card.player = mp
      } catch (e: Throwable) {
        status.text = "Video unavailable"
      }
    }
  }

  private fun update(ctx: Context, card: Card, info: PopupInfo) {
    val color = parse(info.color)
    card.badge.text = info.badge.uppercase()
    card.badge.background = GradientDrawable().apply { setColor(color); cornerRadius = dp(ctx, 6f) }
    card.title.text = info.title
    card.detail.text = info.detail
    card.border.background = GradientDrawable().apply {
      setColor(Color.TRANSPARENT)
      cornerRadius = dp(ctx, 18f)
      setStroke(dp(ctx, 3f).toInt(), color)
    }
    card.pulse?.cancel()
    card.pulse = null
    card.border.alpha = 1f
    if (info.pulse) {
      card.pulse = ValueAnimator.ofFloat(1f, 0.25f).apply {
        duration = 650
        repeatMode = ValueAnimator.REVERSE
        repeatCount = ValueAnimator.INFINITE
        addUpdateListener { card.border.alpha = it.animatedValue as Float }
        start()
      }
    }
  }

  fun hide(id: String) {
    val card = cards.remove(id) ?: return
    card.pulse?.cancel()
    try { card.player?.stop(); card.player?.detachViews(); card.player?.release() } catch (_: Throwable) {}
    card.player = null
    val root = card.root
    root.animate().translationX(root.width.toFloat() + 80f).alpha(0f).setDuration(280).withEndAction {
      column?.removeView(root)
      if (cards.isEmpty()) removeWindow()
    }.start()
  }

  fun hideAll() {
    cards.keys.toList().forEach { hide(it) }
    if (cards.isEmpty() && column?.childCount == 0) removeWindow()
  }

  private fun removeWindow() {
    val col = column ?: return
    if (cards.isNotEmpty()) return
    try { wm?.removeView(col) } catch (_: Exception) {}
    column = null
    wm = null
  }
}
