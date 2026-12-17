package expo.modules.bodyframealbum

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream

class BodyFrameAlbumModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BodyFrameAlbum")

    AsyncFunction("saveAsync") { fileUri: String, kind: String ->
      check(Build.VERSION.SDK_INT == Build.VERSION_CODES.Q)
      val context = checkNotNull(appContext.reactContext?.applicationContext)
      val source = privateFile(context, fileUri)
      val mime = mediaType(source, kind)
      val collection = if (kind == "video") {
        MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
      } else {
        MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
      }
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, source.name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DCIM}/Body Frame/")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val resolver = context.contentResolver
      val item = checkNotNull(resolver.insert(collection, values))
      try {
        source.inputStream().use { input ->
          val expected = input.channel.size()
          check(expected > 0)
          validateMedia(input, mime)
          input.channel.position(0)
          checkNotNull(resolver.openOutputStream(item, "w")).use { output ->
            check(input.copyTo(output) == expected)
            output.flush()
          }
        }
        val publish = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        check(resolver.update(item, publish, null, null) == 1)
      } catch (error: Exception) {
        // Never remove a published copy, even if the response to update() was lost.
        runCatching {
          resolver.delete(item, "${MediaStore.MediaColumns.IS_PENDING} = ?", arrayOf("1"))
        }
        throw error
      }
      item.toString()
    }
  }

  private fun privateFile(context: Context, fileUri: String): File {
    val uri = Uri.parse(fileUri)
    require(uri.scheme == ContentResolver.SCHEME_FILE && uri.authority.isNullOrEmpty())
    require(uri.query == null && uri.fragment == null)
    val file = File(requireNotNull(uri.path))
    require(file.isAbsolute)
    val source = file.canonicalFile
    require(listOf(context.filesDir, context.cacheDir).any {
      source.toPath().startsWith(it.canonicalFile.toPath())
    })
    require(source.isFile && source.length() > 0)
    require(source.name.matches(Regex("[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,199}")))
    return source
  }

  private fun mediaType(source: File, kind: String): String {
    val mime = when (source.extension.lowercase()) {
      "mp4" -> "video/mp4"
      "jpg", "jpeg" -> "image/jpeg"
      "png" -> "image/png"
      "webp" -> "image/webp"
      else -> throw IllegalArgumentException("Unsupported media format")
    }
    require(kind == if (mime == "video/mp4") "video" else "photo")
    return mime
  }

  private fun validateMedia(input: FileInputStream, mime: String) {
    if (mime == "video/mp4") {
      val metadata = MediaMetadataRetriever()
      try {
        metadata.setDataSource(input.fd)
        require(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE) == mime)
        require(metadata.extractMetadata(MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO) == "yes")
      } finally {
        metadata.release()
      }
    } else {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFileDescriptor(input.fd, null, bounds)
      require(bounds.outWidth > 0 && bounds.outHeight > 0 && bounds.outMimeType == mime)
    }
  }
}
