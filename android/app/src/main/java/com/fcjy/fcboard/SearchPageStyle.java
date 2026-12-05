package com.fcjy.fcboard;

import android.net.Uri;
import android.webkit.WebView;
import org.json.JSONObject;

/** Restyles provider-owned result markup in its original browsing context. */
final class SearchPageStyle {
    static String asset(String url) {
        Uri uri = Uri.parse(url);
        String host = uri.getHost();
        String path = uri.getPath();
        if (host == null || path == null) return null;
        if (host.matches("(?:www\\.)?google\\.(?:com|[a-z]{2}|com\\.[a-z]{2}|co\\.[a-z]{2})") && path.equals("/search")) {
            return "browser-search-google.css";
        }
        if ((host.equals("www.baidu.com") || host.equals("m.baidu.com")) && path.equals("/s") ||
            host.equals("image.baidu.com") && path.equals("/search/index") ||
            host.equals("video.baidu.com") && path.startsWith("/v")) {
            return "browser-search.css";
        }
        return null;
    }

    static void apply(WebView view, String css, Runnable ready) {
        view.evaluateJavascript("(function(css){var sty=document.getElementById('fcboard-browser-style');" +
            "if(!sty){sty=document.createElement('style');sty.id='fcboard-browser-style';" +
            "sty.textContent=css;(document.head||document.documentElement).appendChild(sty);}})(" +
            JSONObject.quote(css) + ")", ignored -> view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override public void onComplete(long requestId) { ready.run(); }
            }));
    }
}
