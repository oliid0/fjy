package com.airplay.util

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Handler
import android.os.Looper
import android.view.Surface
import android.view.Window
import android.view.ViewGroup
import android.view.WindowManager
import com.airplay.airplay.PictureSize
import kotlin.math.roundToInt
import org.json.JSONObject
import java.net.URI

private const val WEB_DENSITY_DPI = 160
internal val initialWebProjectionSize = PictureSize(1280, 720)

internal fun webProjectionBufferSize(width: Int, height: Int): PictureSize {
    if (width <= 0 || height <= 0) return initialWebProjectionSize
    val scale = minOf(1.0, 1920.0 / maxOf(width, height))
    return PictureSize((width * scale).roundToInt().coerceAtLeast(1),
        (height * scale).roundToInt().coerceAtLeast(1))
}

/** QR projection is decoded by the media process WebView and composed into the existing board surface. */
internal class WebProjection(
    private val context: Context,
    origin: String,
    private val notify: (state: String, url: String, width: Int, height: Int) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private val endpoint = URI(origin).let {
        require(it.scheme == "https" && it.host != null && it.userInfo == null) { "A trusted HTTPS signaling origin is required" }
        origin
    }
    private var display: VirtualDisplay? = null
    private var presentation: Presentation? = null
    private var runtime: PeerWebRuntime? = null
    private var stopped = false
    private var output = initialWebProjectionSize

    fun attach(surface: Surface?) {
        if (stopped) return
        val existing = display
        if (existing != null) {
            existing.surface = surface
            return
        }
        if (surface == null) return
        val manager = context.getSystemService(DisplayManager::class.java)
            ?: error("Projection display unavailable")
        val next = manager.createVirtualDisplay(
            "Fcboard QR projection", output.width, output.height, WEB_DENSITY_DPI, surface,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY or DisplayManager.VIRTUAL_DISPLAY_FLAG_PRESENTATION,
        ) ?: error("Projection display unavailable")
        display = next
        try {
            val player = PeerWebRuntime(context, { method, payload ->
                when (method) {
                    "init" -> JSONObject().put("mode", "cast").put("origin", endpoint).toString()
                    "event" -> {
                        val event = JSONObject(payload)
                        main.post {
                            if (!stopped) {
                                val state = event.optString("state", "error")
                                val width = event.optInt("width")
                                val height = event.optInt("height")
                                if (state == "connected") {
                                    val size = webProjectionBufferSize(width, height)
                                    if (size != output) {
                                        next.resize(size.width, size.height, WEB_DENSITY_DPI)
                                        output = size
                                    }
                                }
                                notify(state, event.optString("url"), width, height)
                            }
                        }
                        "{}"
                    }
                    else -> JSONObject().put("error", "Unknown projection action").toString()
                }
            }, { if (!stopped) notify("error", "", 0, 0) })
            runtime = player
            show(player, next)
            player.start()
        } catch (error: Exception) {
            close()
            throw error
        }
    }

    private fun show(player: PeerWebRuntime, target: VirtualDisplay) {
        val dialog = Presentation(context, target.display)
        presentation = dialog
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        dialog.setContentView(player.view)
        dialog.setOnDismissListener {
            // Earlier Android releases dismiss Presentation on a metrics
            // change. Move the same WebView to the new display window.
            if (!stopped && presentation === dialog && display === target) {
                (player.view.parent as? ViewGroup)?.removeView(player.view)
                try {
                    show(player, target)
                } catch (error: RuntimeException) {
                    android.util.Log.e("FcboardProjection", "Cannot resize QR projection output", error)
                    notify("error", "", 0, 0)
                    close()
                }
            }
        }
        dialog.show()
        dialog.window?.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
    }

    fun disconnect() { runtime?.command("disconnect") }

    fun close() {
        stopped = true
        runCatching { runtime?.close() }
        runtime = null
        runCatching { presentation?.dismiss() }
        presentation = null
        display?.release()
        display = null
    }
}
