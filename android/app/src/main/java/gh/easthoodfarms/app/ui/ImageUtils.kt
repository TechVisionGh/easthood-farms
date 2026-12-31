package gh.easthoodfarms.app.ui

import android.content.ContentResolver
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.FileOutputStream

fun newPhotoUri(context: Context): Uri {
    val dir = File(context.cacheDir, "photos").apply { mkdirs() }
    val file = File.createTempFile("capture_", ".jpg", dir)
    return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
}

private const val MAX_SIDE = 1600

/**
 * Reads a picture the user took or chose — JPEG, PNG, WebP or a phone's HEIC/HEIF — straightens it by
 * its own rotation, shrinks it to at most 1600 pixels on the long side, and saves a JPEG that stays
 * well under the server's 5 MB limit. Returns null only when the file genuinely cannot be decoded.
 */
fun prepareJpeg(context: Context, uri: Uri, name: String): File? {
    val bitmap = decodeBitmap(context, uri) ?: return null
    val out = File.createTempFile("upload_${name}_", ".jpg", context.cacheDir)
    return try {
        FileOutputStream(out).use { bitmap.compress(Bitmap.CompressFormat.JPEG, 85, it) }
        if (out.length() == 0L) { out.delete(); null } else out
    } catch (e: Throwable) {
        out.delete()
        null
    } finally {
        bitmap.recycle()
    }
}

private fun decodeBitmap(context: Context, uri: Uri): Bitmap? {
    val resolver = context.contentResolver
    // Modern path (Android 9+): ImageDecoder reads JPEG, PNG, WebP and HEIF/HEIC and applies the
    // photo's own rotation. Ask for a software bitmap so it can be compressed, sized to at most MAX_SIDE.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        try {
            val source = ImageDecoder.createSource(resolver, uri)
            return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.isMutableRequired = true
                val longSide = maxOf(info.size.width, info.size.height)
                if (longSide > MAX_SIDE) {
                    val s = MAX_SIDE.toFloat() / longSide
                    decoder.setTargetSize(
                        (info.size.width * s).toInt().coerceAtLeast(1),
                        (info.size.height * s).toInt().coerceAtLeast(1),
                    )
                }
            }
        } catch (e: Throwable) {
            // Fall through to the older decoder below.
        }
    }
    return decodeWithBitmapFactory(resolver, uri)
}

/** Fallback for older devices (and if ImageDecoder refuses a file): sample down, then straighten by EXIF. */
private fun decodeWithBitmapFactory(resolver: ContentResolver, uri: Uri): Bitmap? {
    try {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        // A bounds-only decode intentionally returns null; test the stream and dimensions instead.
        val boundsStream = resolver.openInputStream(uri) ?: return null
        boundsStream.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2400) sample *= 2
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        var bitmap = resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null

        val rotation = resolver.openInputStream(uri)?.use {
            when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } ?: 0f
        if (rotation != 0f) {
            val m = Matrix().apply { postRotate(rotation) }
            bitmap = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, m, true)
        }
        val scale = MAX_SIDE.toFloat() / maxOf(bitmap.width, bitmap.height)
        if (scale < 1f) {
            bitmap = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt(), (bitmap.height * scale).toInt(), true)
        }
        return bitmap
    } catch (e: Throwable) {
        return null
    }
}
