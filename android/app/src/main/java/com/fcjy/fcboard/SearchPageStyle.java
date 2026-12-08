package com.fcjy.fcboard;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebView;
import org.json.JSONObject;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.atomic.AtomicBoolean;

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
        if ((host.equals("www.baidu.com") || host.equals("m.baidu.com")) && (path.equals("/s") || path.equals("/sf/vsearch")) ||
            host.equals("image.baidu.com") && path.equals("/search/index") ||
            host.equals("video.baidu.com") && path.startsWith("/v")) {
            return "browser-search.css";
        }
        return null;
    }

    static void install(Context context, WebView view) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        WebViewCompat.addDocumentStartJavaScript(view,
            "if(window===top&&/^\\/(s$|sf\\/vsearch$|search\\/index$|v)/.test(location.pathname)){" +
                inject(WebResourceDialog.readAsset(context, "browser-search.css")) + "}",
            new HashSet<>(Arrays.asList("https://www.baidu.com", "https://m.baidu.com", "https://image.baidu.com", "https://video.baidu.com")));
        WebViewCompat.addDocumentStartJavaScript(view,
            "if(window===top&&location.pathname==='/search'){" +
                inject(WebResourceDialog.readAsset(context, "browser-search-google.css")) + "}",
            new HashSet<>(Arrays.asList("https://www.google.com", "https://google.com")));
    }

    private static String inject(String css) {
        return "(function(css){function put(){var parent=document.head||document.documentElement;" +
            "if(!parent)return false;if(!document.getElementById('fcboard-browser-style')){" +
            "var s=document.createElement('style');s.id='fcboard-browser-style';s.textContent=css;parent.appendChild(s);}" +
            "return true;}if(!put()){var observer=new MutationObserver(function(){if(put())observer.disconnect();});" +
            "observer.observe(document,{childList:true,subtree:true});}" +
            "if(!/(^|\\.)baidu\\.com$/.test(location.hostname)||window.__fcSearchAds)return;" +
            "window.__fcSearchAds=true;var scheduled=false;" +
            "function hideAds(){scheduled=false;document.querySelectorAll('#results > *,#content_left > *').forEach(function(card){" +
            "if(card.hasAttribute('data-fc-ad'))return;" +
            "var hint=(card.textContent||'').trim();" +
            "if(card.matches('[data-tuiguang],.ec_wise_ad,[tpl^=ecom]')||" +
            "card.querySelector('[data-tuiguang],.ec-tuiguang,.ec_wise_ad,[tpl^=ecom],a[href*=\"/baidu.php\"]')||" +
            "hint.indexOf('搜索结果涉及价格仅作参考')===0||/(^|[\\n\\r])\\s*(广告|商业推广)\\s*$/.test(hint)){" +
            "card.setAttribute('data-fc-ad','');}});}" +
            "function refresh(){if(!scheduled){scheduled=true;requestAnimationFrame(hideAds);}}" +
            "new MutationObserver(refresh).observe(document,{childList:true,subtree:true,characterData:true});" +
            "refresh();})(" + JSONObject.quote(css) + ");";
    }

    static void apply(WebView view, String css, Runnable ready) {
        AtomicBoolean delivered = new AtomicBoolean();
        Runnable show = () -> { if (delivered.compareAndSet(false, true)) ready.run(); };
        view.evaluateJavascript(inject(css), ignored -> view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) { show.run(); }
        }));
        // OEM WebViews may defer their visual callback while a window is hidden.
        view.postDelayed(show, 800);
    }
}
