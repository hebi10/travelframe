import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

private class Gate(val phase: String, val failure: IllegalStateException? = null) {
  val entered = CountDownLatch(1)
  val resume = CountDownLatch(1)
  fun visit(current: String) {
    if (phase != current) return
    entered.countDown()
    check(resume.await(5, TimeUnit.SECONDS)) { "Race was not released" }
    failure?.let { throw it }
  }
}

private class MediaFormat
private class MediaCodec {
  companion object {
    const val BUFFER_FLAG_CODEC_CONFIG = 2
    const val BUFFER_FLAG_END_OF_STREAM = 4
  }
  class CodecException : IllegalStateException("codec failure")
  class BufferInfo(var size: Int = 0, var flags: Int = 0) {
    var offset = 0
    var presentationTimeUs = 0L
    fun set(offset: Int, size: Int, time: Long, flags: Int) {
      this.offset = offset
      this.size = size
      presentationTimeUs = time
      this.flags = flags
    }
  }
  abstract class Callback {
    abstract fun onInputBufferAvailable(codec: MediaCodec, index: Int)
    abstract fun onOutputBufferAvailable(codec: MediaCodec, index: Int, info: BufferInfo)
    abstract fun onOutputFormatChanged(codec: MediaCodec, format: MediaFormat)
    abstract fun onError(codec: MediaCodec, e: CodecException)
  }
  @Volatile var stopped = false
  var gate: Gate? = null
  var reads = 0
  var releases = 0
  fun getOutputBuffer(index: Int): ByteBuffer {
    check(index == 7)
    reads++
    gate?.visit("read")
    check(!stopped) { "getOutputBuffer during stop" }
    return ByteBuffer.allocate(4)
  }
  fun releaseOutputBuffer(index: Int, render: Boolean) {
    check(index == 7 && !render)
    releases++
    gate?.visit("release")
    check(!stopped) { "releaseOutputBuffer during stop" }
  }
  fun stop() { stopped = true }
  fun release() { stopped = true }
}

private class MediaMuxer(private val codec: MediaCodec) {
  var started = false
  var writes = 0
  var formats = 0
  var releases = 0
  var closedBeforeCodec = false
  var gate: Gate? = null
  fun writeSampleData(track: Int, buf: ByteBuffer, info: MediaCodec.BufferInfo) {
    check(buf.capacity() == 4 && info.size == 4 && track == 0 && started)
    writes++
    gate?.visit("write")
    check(!codec.stopped && releases == 0) { "Output freed during MP4 write" }
  }
  fun addTrack(format: MediaFormat): Int {
    formats++
    gate?.visit("format")
    check(releases == 0) { "Track added after release" }
    return 0
  }
  fun start() { started = true }
  fun stop() { started = false }
  fun release() {
    releases++
    closedBeforeCodec = !started && !codec.stopped
  }
}

__RECORDER_MUXER_STATE__

private class Resource {
  fun release() {}
  fun releaseEgl() {}
  fun recycle() {}
  fun quitSafely() {}
}
private class Handler { fun post(action: () -> Unit) { action() } }
private class EncoderSession(
  val codecStopped: AtomicBoolean,
  val encoder: MediaCodec,
  val muxerState: MuxerState,
) {
  var audioStopped = false
  val audioEncoder: MediaCodec? = null
  val eglHandler = Handler()
  val egl = Resource()
  val muxer = muxerState.muxer
  val inputSurface = Resource()
  val bitmap = Resource()
  val callbackThread = Resource()
  val eglThread = Resource()
}
private object Log {
  fun d(tag: String, message: String) {}
  fun e(tag: String, message: String, error: Throwable) {}
}

private class RecorderHarness(started: Boolean = true) {
  val TAG = "fixture"
  val sessionId = "fixture"
  val codecStopped = AtomicBoolean(false)
  val codec = MediaCodec()
  val muxer = MediaMuxer(codec)
  val muxerState = MuxerState(muxer, 1)
  val eosLatch = CountDownLatch(1)
  var codecError: MediaCodec.CodecException? = null
  val session = EncoderSession(codecStopped, codec, muxerState)
  val callback = __RECORDER_CALLBACK__

  init { if (started) format() }

  __RELEASE_SESSION__

  fun stop() = releaseSession(session)
  fun output(flags: Int = 0, size: Int = 4) =
    callback.onOutputBufferAvailable(codec, 7, MediaCodec.BufferInfo(size, flags))
  fun format() = callback.onOutputFormatChanged(codec, MediaFormat())
}

private fun expectFailure(expected: Throwable, block: () -> Unit) {
  var actual: Throwable? = null
  try { block() } catch (error: Throwable) { actual = error }
  check(actual === expected) { "Active/codec error was swallowed or changed: $actual" }
}

fun main() {
  RecorderHarness().apply {
    output()
    check(codec.reads == 1 && codec.releases == 1 && muxer.writes == 1)
    check(eosLatch.count == 1L)
    check(muxer.formats == 1)
    stop()
    check(muxer.closedBeforeCodec && codec.stopped) { "Codec freed before MP4 writer finished" }
    muxerState.writeOrBuffer(ByteBuffer.allocate(4), MediaCodec.BufferInfo(4), false)
    check(muxer.writes == 1 && muxer.releases == 1)
  }
  RecorderHarness().apply {
    output(MediaCodec.BUFFER_FLAG_CODEC_CONFIG)
    check(codec.reads == 0 && codec.releases == 1 && muxer.writes == 0)
  }
  RecorderHarness().apply {
    output(MediaCodec.BUFFER_FLAG_END_OF_STREAM, 0)
    check(codec.releases == 1 && eosLatch.count == 0L)
  }
  RecorderHarness().apply {
    val error = MediaCodec.CodecException()
    callback.onError(codec, error)
    check(codecError === error && eosLatch.count == 0L)
  }
  for (phase in listOf("read", "release", "write", "format")) {
    RecorderHarness(started = phase != "format").apply {
      val error = IllegalStateException("active failure")
      val gate = Gate(phase, error)
      gate.resume.countDown()
      codec.gate = gate
      muxer.gate = gate
      expectFailure(error) { if (phase == "format") format() else output() }
    }
  }
  for (phase in listOf("release", "read", "write", "format")) {
    for (codecFailure in listOf(false, true)) {
      val recorder = RecorderHarness(started = phase != "format")
      val error = if (codecFailure) MediaCodec.CodecException() else null
      val gate = Gate(phase, error)
      recorder.codec.gate = gate
      recorder.muxer.gate = gate
      val failure = AtomicReference<Throwable?>()
      val callbackThread = Thread {
        try {
          if (phase == "format") recorder.format() else recorder.output()
        } catch (caught: Throwable) { failure.set(caught) }
      }
      callbackThread.start()
      check(gate.entered.await(5, TimeUnit.SECONDS)) { "Callback did not reach $phase" }
      if (phase == "write" || phase == "format") {
        val teardown = Thread { recorder.stop() }
        teardown.start()
        try {
          val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
          while (teardown.isAlive && teardown.state != Thread.State.BLOCKED && System.nanoTime() < deadline) {
            Thread.sleep(1)
          }
          check(teardown.state == Thread.State.BLOCKED && !recorder.codec.stopped && recorder.muxer.releases == 0)
        } finally {
          gate.resume.countDown()
          teardown.join(5000)
        }
        check(!teardown.isAlive && recorder.muxer.closedBeforeCodec && recorder.codec.stopped)
      } else {
        recorder.stop()
        gate.resume.countDown()
      }
      callbackThread.join(5000)
      check(!callbackThread.isAlive) { "Callback did not finish" }
      if (codecFailure) check(failure.get() === error) { "CodecException was swallowed during stop" }
      else check(failure.get() == null) { "Stop race escaped from $phase: ${failure.get()}" }
    }
  }
  RecorderHarness(started = false).apply {
    stop()
    muxerState.registerTrack(MediaFormat(), false)
    output()
    output(MediaCodec.BUFFER_FLAG_CODEC_CONFIG)
    output(MediaCodec.BUFFER_FLAG_END_OF_STREAM, 0)
    format()
    check(codec.reads == 0 && codec.releases == 0 && muxer.writes == 0 && muxer.formats == 0)
  }
  println("ok - recorder callbacks preserve normal output, EOS and real errors while surviving queued/in-flight teardown races")
}
