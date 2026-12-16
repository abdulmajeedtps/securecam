package expo.modules.homecammic

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Streams raw microphone audio (16-bit mono PCM) to JS in ~40 ms chunks for camera talk-back.
class HomeCamMicModule : Module() {
  @Volatile private var running = false
  private var recorder: AudioRecord? = null
  private var thread: Thread? = null
  private var aec: AcousticEchoCanceler? = null
  private var ns: NoiseSuppressor? = null

  override fun definition() = ModuleDefinition {
    Name("HomeCamMic")
    Events("onAudio", "onMicError")

    Function("isAvailable") {
      val min = AudioRecord.getMinBufferSize(8000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      min > 0
    }

    // Returns the sample rate actually used.
    Function("start") { sampleRate: Int ->
      stopRecording()
      val rates = listOf(sampleRate, 16000, 44100, 48000).distinct()
      var rec: AudioRecord? = null
      var rate = sampleRate
      for (r in rates) {
        val min = AudioRecord.getMinBufferSize(r, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) continue
        // Not VOICE_COMMUNICATION: it switches the device into call mode, which silences the
        // camera's live sound and keeps it silent after talking. Echo is cancelled below instead.
        for (source in listOf(MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.DEFAULT, MediaRecorder.AudioSource.VOICE_RECOGNITION)) {
          try {
            @Suppress("MissingPermission")
            val candidate = AudioRecord(source, r, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, r / 5))
            if (candidate.state == AudioRecord.STATE_INITIALIZED) { rec = candidate; rate = r; break }
            candidate.release()
          } catch (e: Exception) { /* try next */ }
        }
        if (rec != null) break
      }
      val r = rec ?: throw Exception("Microphone not available")
      recorder = r
      try { if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(r.audioSessionId)?.also { it.enabled = true } } catch (_: Exception) {}
      try { if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(r.audioSessionId)?.also { it.enabled = true } } catch (_: Exception) {}
      running = true
      r.startRecording()
      val chunk = rate / 25 // 40 ms
      thread = Thread {
        val buf = ShortArray(chunk)
        val bytes = ByteArray(chunk * 2)
        try {
          while (running) {
            val n = r.read(buf, 0, chunk)
            if (n <= 0) { if (n < 0) throw Exception("Microphone read error $n"); continue }
            for (i in 0 until n) {
              bytes[i * 2] = (buf[i].toInt() and 0xff).toByte()
              bytes[i * 2 + 1] = ((buf[i].toInt() shr 8) and 0xff).toByte()
            }
            sendEvent("onAudio", mapOf("data" to Base64.encodeToString(bytes, 0, n * 2, Base64.NO_WRAP), "rate" to rate))
          }
        } catch (e: Exception) {
          if (running) sendEvent("onMicError", mapOf("message" to (e.message ?: "Microphone error")))
        }
      }.also { it.start() }
      rate
    }

    Function("stop") { stopRecording() }

    OnDestroy { stopRecording() }
  }

  private fun stopRecording() {
    running = false
    try { thread?.join(300) } catch (_: Exception) {}
    thread = null
    try { recorder?.stop() } catch (_: Exception) {}
    try { aec?.release() } catch (_: Exception) {}
    try { ns?.release() } catch (_: Exception) {}
    aec = null
    ns = null
    recorder?.release()
    recorder = null
  }
}
