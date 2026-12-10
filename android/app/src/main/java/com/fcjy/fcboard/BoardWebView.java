package com.fcjy.fcboard;

import android.content.Context;
import com.getcapacitor.CapacitorWebView;

/** Keep Capacitor and its activity-result registration in onCreate. The first
 * navigation can start once Android's own whiteboard has submitted a frame. */
final class BoardWebView extends CapacitorWebView {
    private boolean deferred;
    private String initialUrl;

    BoardWebView(Context context) {
        super(context, null);
    }

    void deferNavigation() { deferred = true; }

    @Override public void loadUrl(String url) {
        if (deferred) initialUrl = url;
        else super.loadUrl(url);
    }

    void startNavigation() {
        deferred = false;
        String url = initialUrl;
        initialUrl = null;
        if (url != null) super.loadUrl(url);
    }
}
