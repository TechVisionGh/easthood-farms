package gh.easthoodfarms.app.ui

import android.content.Context
import android.graphics.Color
import android.graphics.pdf.PdfDocument
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.print.pdf.PrintedPdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.SpannableString
import android.text.Spanned
import android.text.style.TabStopSpan
import java.io.FileOutputStream

internal enum class ReceiptPaper(val label: String, val media: PrintAttributes.MediaSize, val fontPoints: Float) {
    A4("A4 (210 × 297 mm)", PrintAttributes.MediaSize.ISO_A4, 12f),
    A5("A5 (148 × 210 mm)", PrintAttributes.MediaSize.ISO_A5, 11f),
    THERMAL_80("80 mm thermal receipt", PrintAttributes.MediaSize("receipt_80", "80 mm receipt", 3150, 7874), 10f),
    THERMAL_58("58 mm thermal receipt", PrintAttributes.MediaSize("receipt_58", "58 mm receipt", 2283, 7874), 9f),
}

internal fun printSaleReceipt(context: Context, reference: String, text: String, paper: ReceiptPaper) {
    val manager = context.getSystemService(PrintManager::class.java)
        ?: error("Print service unavailable")
    val attributes = PrintAttributes.Builder()
        .setMediaSize(paper.media)
        .setMinMargins(PrintAttributes.Margins(79, 79, 79, 79))
        .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
        .build()
    manager.print("Receipt $reference", ReceiptPrintAdapter(context, text, paper), attributes)
}

/** Uses the actual printer's negotiated printable area, wraps all text and paginates long receipts. */
private class ReceiptPrintAdapter(
    private val context: Context,
    private val text: String,
    private val paper: ReceiptPaper,
) : PrintDocumentAdapter() {
    private var attributes: PrintAttributes? = null
    private var layout: StaticLayout? = null
    private var slices: List<Pair<Int, Int>> = emptyList()

    override fun onLayout(
        oldAttributes: PrintAttributes?,
        newAttributes: PrintAttributes,
        cancellationSignal: CancellationSignal,
        callback: LayoutResultCallback,
        extras: Bundle?,
    ) {
        if (cancellationSignal.isCanceled) {
            callback.onLayoutCancelled()
            return
        }
        try {
            val document = PrintedPdfDocument(context, newAttributes)
            try {
                val area = document.pageContentRect
                val width = area.width()
                require(width > 0 && area.height() > 0)
                val paint = TextPaint().apply { color = Color.BLACK; textSize = paper.fontPoints; isAntiAlias = true }
                // Wide paper uses the printable width for amount columns. Thermal paper
                // keeps the compact, wrapped receipt. Printer-provided margins always win.
                val source = SpannableString(text).apply {
                    if (text.contains('\t')) setSpan(TabStopSpan.Standard((width * 0.70f).toInt()), 0, length, Spanned.SPAN_PARAGRAPH)
                }
                val wrapped = StaticLayout.Builder.obtain(source, 0, source.length, paint, width)
                    .setAlignment(Layout.Alignment.ALIGN_NORMAL)
                    .setLineSpacing(0f, 1.2f)
                    .build()
                val pages = mutableListOf<Pair<Int, Int>>()
                var first = 0
                while (first < wrapped.lineCount) {
                    val top = wrapped.getLineTop(first)
                    var next = first + 1
                    require(wrapped.getLineBottom(first) - top <= area.height())
                    while (next < wrapped.lineCount && wrapped.getLineBottom(next) - top <= area.height()) next++
                    pages.add(top to wrapped.getLineBottom(next - 1))
                    first = next
                }
                attributes = newAttributes
                layout = wrapped
                slices = pages
                callback.onLayoutFinished(
                    PrintDocumentInfo.Builder("receipt.pdf")
                        .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                        .setPageCount(pages.size)
                        .build(),
                    oldAttributes != newAttributes,
                )
            } finally {
                document.close()
            }
        } catch (_: Exception) {
            callback.onLayoutFailed("The selected paper is too small or unsupported. Choose another size.")
        }
    }

    override fun onWrite(
        pages: Array<out PageRange>,
        destination: ParcelFileDescriptor,
        cancellationSignal: CancellationSignal,
        callback: WriteResultCallback,
    ) {
        val attrs = attributes
        val wrapped = layout
        if (attrs == null || wrapped == null) {
            callback.onWriteFailed("Receipt layout is not available.")
            return
        }
        try {
            val document = PrintedPdfDocument(context, attrs)
            try {
                val written = mutableListOf<PageRange>()
                for ((index, slice) in slices.withIndex()) {
                    if (cancellationSignal.isCanceled) {
                        callback.onWriteCancelled()
                        return
                    }
                    if (pages.none { index in it.start..it.end }) continue
                    val page: PdfDocument.Page = document.startPage(index)
                    val area = page.info.contentRect
                    page.canvas.save()
                    page.canvas.clipRect(area.left, area.top, area.left + wrapped.width, area.top + slice.second - slice.first)
                    page.canvas.translate(area.left.toFloat(), (area.top - slice.first).toFloat())
                    wrapped.draw(page.canvas)
                    page.canvas.restore()
                    document.finishPage(page)
                    written.add(PageRange(index, index))
                }
                if (cancellationSignal.isCanceled) {
                    callback.onWriteCancelled()
                    return
                }
                FileOutputStream(destination.fileDescriptor).use { document.writeTo(it) }
                callback.onWriteFinished(written.toTypedArray())
            } finally {
                document.close()
            }
        } catch (_: Exception) {
            callback.onWriteFailed("The receipt could not be generated. Please try again.")
        }
    }
}
