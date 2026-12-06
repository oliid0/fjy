package com.airplay.util

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream

/** The process owner supplies only a local page and a narrow, session-specific bridge. */
class PeerWebRuntime(
    context: Context,
    private val handler: Handler,
    private val failed: Runnable,
) {
    fun interface Handler {
        fun invoke(method: String, payload: String): String
    }

    val view = WebView(context)
    private var closed = false

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    fun start() {
        if (closed) return
        view.setBackgroundColor(android.graphics.Color.BLACK)
        view.settings.javaScriptEnabled = true
        view.settings.allowFileAccess = false
        view.settings.allowContentAccess = false
        view.settings.mediaPlaybackRequiresUserGesture = false
        view.settings.setSupportMultipleWindows(false)
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                val local = uri.scheme == "https" && uri.host == "appassets.androidplatform.net"
                val file = uri.lastPathSegment.orEmpty()
                val mime = when (file) {
                    "native-peer.html" -> "text/html"
                    "nativePeerHost.js", "fileTransferHost.js", "fileTransferWire.js", "peerSignaling.js" -> "text/javascript"
                    else -> null
                }
                if (request.method != "GET" || !local || uri.path != "/$file" || mime == null) {
                    return webNotFound()
                }
                return try {
                    WebResourceResponse(mime, "UTF-8", 200, "OK",
                        mapOf("X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store"),
                        view.context.assets.open(file))
                } catch (_: Exception) {
                    webNotFound()
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                close(rendererGone = true)
                failed.run()
                return true
            }
        }
        view.addJavascriptInterface(object {
            @JavascriptInterface fun request(method: String, payload: String): String {
                return try { handler.invoke(method, payload) }
                catch (failure: Exception) { JSONObject().put("error", failure.message ?: "Peer service unavailable").toString() }
            }
        }, "FcboardPeer")
        view.loadUrl("https://appassets.androidplatform.net/native-peer.html")
    }

    fun command(name: String, value: JSONObject = JSONObject()) {
        if (!closed) {
            view.evaluateJavascript("window.fcboardPeerCommand?.(${JSONObject.quote(name)}, ${JSONObject.quote(value.toString())})", null)
        }
    }

    fun close(rendererGone: Boolean = false) {
        if (closed) return
        closed = true
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        if (!rendererGone) {
            view.stopLoading()
            view.removeJavascriptInterface("FcboardPeer")
        }
        view.destroy()
    }

    private fun webNotFound() = WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
        emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
