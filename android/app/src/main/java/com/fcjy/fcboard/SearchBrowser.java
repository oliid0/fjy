package com.fcjy.fcboard;

import android.graphics.Bitmap;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.util.Objects;
import java.util.function.Consumer;

/** A separate browsing context over the result slot in the classroom sidebar. */
final class SearchBrowser {
    final String id;
    private final WebView host;
    private final WebView web;
    private final ViewGroup parent;
    private final Consumer<JSObject> listener;
    private boolean loading, positioned, closed;
    private long navigation;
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
        web.getSettings().setSupportMultipleWindows(false);
        SearchPageStyle.install(host.getContext(), web);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                try { WebResourceDialog.checkedUrl(request.getUrl().toString()); return false; }
                catch (IllegalArgumentException invalid) { return true; }
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                error = "";
                loading = true;
                long version = ++navigation;
                reveal();
                publish();
                web.postDelayed(() -> {
                    if (!closed && loading && version == navigation) {
                        reportFailure(host.getContext().getString(R.string.web_load_failed));
                    }
                }, 15000);
            }

            @Override public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                publish();
            }

            @Override public void onPageCommitVisible(WebView view, String url) {
                onPageFinished(view, url);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!loading || !Objects.equals(view.getUrl(), url)) return;
                long version = navigation;
                String style = SearchPageStyle.asset(url);
                Runnable show = () -> {
                    if (closed || !loading || version != navigation) return;
                    loading = false;
                    reveal();
                    publish();
                };
                if (style != null && error.isEmpty()) {
                    SearchPageStyle.apply(view, WebResourceDialog.readAsset(host.getContext(), style), show);
                } else {
                    show.run();
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError failure) {
                if (request.isForMainFrame()) reportFailure(failure.getDescription().toString());
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) reportFailure(response.getStatusCode() + " " + response.getReasonPhrase());
            }
        });
        parent.addView(web, new ViewGroup.LayoutParams(1, 1));
    }

    private void reportFailure(String message) {
        error = message;
        loading = false;
        reveal();
        publish();
    }

    private void reveal() {
        web.setVisibility(positioned ? View.VISIBLE : View.GONE);
        web.setAlpha(loading ? 0f : 1f);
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
                int width = Math.max(1, Math.round(call.getFloat("width", 0f) * scale));
                int height = Math.max(1, Math.round(call.getFloat("height", 0f) * scale));
                if (bounds.width != width || bounds.height != height) {
                    bounds.width = width;
                    bounds.height = height;
                    web.setLayoutParams(bounds);
                }
                web.setX(host.getX() + call.getFloat("x", 0f) * scale);
                web.setY(host.getY() + call.getFloat("y", 0f) * scale);
                positioned = true;
                reveal();
                break;
            case "hide": positioned = false; reveal(); break;
            case "navigate": web.loadUrl(WebResourceDialog.checkedUrl(call.getString("url"))); break;
            case "back": if (web.canGoBack()) web.goBack(); break;
            case "forward": if (web.canGoForward()) web.goForward(); break;
            case "reload": web.reload(); break;
            default: throw new IllegalArgumentException("Unknown search browser action");
        }
    }

    void close() {
        closed = true;
        web.setWebViewClient(new WebViewClient());
        web.stopLoading();
        parent.removeView(web);
        web.destroy();
    }
}
