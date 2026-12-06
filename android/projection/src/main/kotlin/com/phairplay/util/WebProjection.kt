package com.airplay.util

import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.os.Handler
import android.os.Looper
import android.view.Surface
import org.json.JSONObject
import java.net.URI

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
            "Fcboard QR projection", 1280, 720, 160, surface,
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
                            if (!stopped) notify(
                                event.optString("state", "error"), event.optString("url"),
                                event.optInt("width"), event.optInt("height"),
                            )
                        }
                        "{}"
                    }
                    else -> JSONObject().put("error", "Unknown projection action").toString()
                }
            }, { if (!stopped) notify("error", "", 0, 0) })
            runtime = player
            presentation = Presentation(context, next.display).also {
                it.setContentView(player.view)
                it.show()
            }
            player.start()
        } catch (error: Exception) {
            close()
            throw error
        }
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
