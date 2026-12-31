import crypto from "node:crypto";

const ORIGINAL_SHA256 = "976f9e085017cd2068eff051f3c7c0ce81c3856ce363d52dbd5aed1232e83330";
const PATCHED_SHA256 = "754536391dfc509051271ff97aacbdd70fcbcb8524602c761bb7088171291b7a";
const CALLBACKS_SHA256 = "7818196330a0f0a587123625b5c91031680d5a8c4de52e7d4832bff81c115ba7";

export function patchViewRecorderAndroidCallbacks(source, version) {
  if (version !== "0.4.1") throw new Error("ViewRecorder callback patch requires reviewed version 0.4.1");
  const digest = crypto.createHash("sha256").update(source).digest("hex");
  if (digest === PATCHED_SHA256) return source;
  if (digest !== ORIGINAL_SHA256 && digest !== CALLBACKS_SHA256) throw new Error("ViewRecorder callback patch found unsupported native source");

  const replaceOnce = (search, replacement) => {
    if (source.split(search).length !== 2) throw new Error("ViewRecorder callback patch anchor is missing or ambiguous");
    source = source.replace(search, () => replacement);
  };
  // Close the writer under the same lock as track registration and sample writes.
  // Stopping the codec first can unmap a buffer still used by Android's MPEG4Writer.
  replaceOnce(`    session.audioStopped = true
    runCatching { session.audioEncoder?.stop() }`, `    session.audioStopped = true
    session.muxerState.close()
    runCatching { session.audioEncoder?.stop() }`);
  replaceOnce(`    runCatching { if (session.muxerState.started) session.muxer.stop() }
    runCatching { session.muxer.release() }
`, "");

  // Failed startup also owns the muxer, even before a session has been published.
  replaceOnce("      var muxer: MediaMuxer? = null\n", `      var muxer: MediaMuxer? = null
      var muxerOwner: MuxerState? = null
`);
  replaceOnce(`        val muxerState = MuxerState(muxer!!, expectedTrackCount = if (hasAnyAudio) 2 else 1)
`, `        val muxerState = MuxerState(muxer!!, expectedTrackCount = if (hasAnyAudio) 2 else 1)
        muxerOwner = muxerState
`);
  replaceOnce("        runCatching { muxer?.release() }\n", "");
  replaceOnce("        runCatching { audioEncoderInst?.stop() }", `        muxerOwner?.close() ?: runCatching { muxer?.release() }
        runCatching { audioEncoderInst?.stop() }`);

  replaceOnce("  private var registeredTrackCount = 0", `  private var closed = false
  private var registeredTrackCount = 0`);
  replaceOnce("  fun registerTrack(\n", `  // A codec buffer must stay valid until the MP4 writer has finished reading it.
  fun close() {
    synchronized(lock) {
      if (closed) return
      closed = true
      if (started) runCatching { muxer.stop() }
      started = false
      runCatching { muxer.release() }
    }
  }

  fun registerTrack(
`);
  replaceOnce("      if (started) return", "      if (closed || started) return");
  replaceOnce("      val trackIdx = if (isAudio) audioTrackIndex else videoTrackIndex", `      if (closed) return
      val trackIdx = if (isAudio) audioTrackIndex else videoTrackIndex`);

  // Also upgrade installations that already contain the callback guards.
  if (digest === CALLBACKS_SHA256) return source;

  replaceOnce("import java.util.concurrent.TimeUnit\n", "import java.util.concurrent.TimeUnit\nimport java.util.concurrent.atomic.AtomicBoolean\n");
  replaceOnce("  private fun releaseSession(session: EncoderSession) {\n", "  private fun releaseSession(session: EncoderSession) {\n    session.codecStopped.set(true)\n");
  replaceOnce("      var audioEncoderInst: MediaCodec? = null\n", "      var audioEncoderInst: MediaCodec? = null\n      val codecStopped = AtomicBoolean(false)\n");
  replaceOnce("            eosLatch = eosLatch,\n", "            eosLatch = eosLatch,\n            codecStopped = codecStopped,\n");
  replaceOnce("  val eosLatch: CountDownLatch,\n", "  val eosLatch: CountDownLatch,\n  val codecStopped: AtomicBoolean,\n");
  replaceOnce('        Log.e(TAG, "startSession failed", t)\n', '        Log.e(TAG, "startSession failed", t)\n        codecStopped.set(true)\n');

  for (const method of ["onOutputBufferAvailable", "onOutputFormatChanged"]) {
    const signature = `            override fun ${method}(`;
    if (source.split(signature).length !== 2) throw new Error("ViewRecorder callback method is missing or ambiguous");
    const opening = "            ) {\n";
    const start = source.indexOf(opening, source.indexOf(signature)) + opening.length;
    const end = source.indexOf("\n            }", start);
    if (start < opening.length || end < start) throw new Error("ViewRecorder callback body is unsupported");
    const body = source.slice(start, end).split("\n").map((line) => line ? `  ${line}` : line).join("\n");
    source = `${source.slice(0, start)}              if (codecStopped.get()) return
              try {
${body}
              } catch (e: IllegalStateException) {
                if (e is MediaCodec.CodecException || !codecStopped.get()) throw e
              }${source.slice(end)}`;
  }
  return source;
}
