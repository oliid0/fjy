package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.function.Consumer;

/** A separate browsing context over the result slot in the classroom sidebar. */
final class SearchBrowser {
    final String id;
    private final WebView host;
    private final WebView web;
    private final ViewGroup parent;
    private final Consumer<JSObject> listener;
    private boolean loading;
    private String error = "";

    SearchBrowser(WebView host, String id, Consumer<JSObject> listener) {
        this.host = host;
        this.id = id;
        this.listener = listener;
        parent = (ViewGroup) host.getParent();
        web = new WebView(host.getContext());
        web.setVisibility(View.GONE);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                try { WebResourceDialog.checkedUrl(request.getUrl().toString()); return false; }
                catch (IllegalArgumentException invalid) { return true; }
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                error = "";
                loading = true;
                publish();
            }

            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                publish();
            }

            @Override public void onPageFinished(WebView view, String url) {
                loading = false;
                // Only style the Baidu results document. Leave destination pages interactive.
                web.evaluateJavascript("(()=>{if(!['www.baidu.com','m.baidu.com'].includes(location.hostname)||location.pathname!='/s')return;"
                    + "if(!document.querySelector('#content_left,#results')||document.getElementById('fc-search-layout'))return;const s=document.createElement('style');s.id='fc-search-layout';"
                    + "s.textContent='#head,#s_tab,#content_right,#rs,#header,.se-head-tablink{display:none!important}"
                    + "body,#wrapper,#container,#content_left{min-width:0!important;width:100%!important;margin:0!important;padding:0!important;transform:none!important}"
                    + "#content_left>*{max-width:100%!important;box-sizing:border-box}';document.head.appendChild(s)})()", null);
                publish();
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError failure) {
                if (request.isForMainFrame()) {
                    error = failure.getDescription().toString();
                    loading = false;
                    publish();
                }
            }
        });
        parent.addView(web, new ViewGroup.LayoutParams(1, 1));
    }

    private void publish() {
        listener.accept(new JSObject().put("id", id).put("back", web.canGoBack())
            .put("url", web.getUrl()).put("forward", web.canGoForward()).put("loading", loading).put("error", error));
    }

    void apply(String action, PluginCall call) {
        switch (action) {
            case "layout":
                float scale = host.getWidth() / call.getFloat("viewportWidth", 1f);
                ViewGroup.LayoutParams bounds = web.getLayoutParams();
                bounds.width = Math.max(1, Math.round(call.getFloat("width", 0f) * scale));
                bounds.height = Math.max(1, Math.round(call.getFloat("height", 0f) * scale));
                web.setLayoutParams(bounds);
                web.setX(host.getX() + call.getFloat("x", 0f) * scale);
                web.setY(host.getY() + call.getFloat("y", 0f) * scale);
                web.setVisibility(View.VISIBLE);
                break;
            case "hide": web.setVisibility(View.GONE); break;
            case "navigate": web.loadUrl(WebResourceDialog.checkedUrl(call.getString("url"))); break;
            case "back": if (web.canGoBack()) web.goBack(); break;
            case "forward": if (web.canGoForward()) web.goForward(); break;
            case "reload": web.reload(); break;
            default: throw new IllegalArgumentException("Unknown search browser action");
        }
    }

    void close() {
        web.setWebViewClient(new WebViewClient());
        web.stopLoading();
        parent.removeView(web);
        web.destroy();
    }
}
