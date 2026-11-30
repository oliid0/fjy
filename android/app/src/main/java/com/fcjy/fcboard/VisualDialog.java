package com.fcjy.fcboard;

import android.app.Activity;
import android.app.Dialog;
import android.view.MotionEvent;

/** Keeps physical touch and agent touch on the same public Dialog input path. */
class VisualDialog extends Dialog {
    private final AppVisualControl visualControl;

    VisualDialog(Activity activity) {
        super(activity);
        visualControl = activity instanceof MainActivity ? ((MainActivity) activity).visualControl : null;
        if (visualControl != null) {
            visualControl.track(this);
        }
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (visualControl != null) {
            visualControl.physicalTouch(getWindow(), event);
        }
        return super.dispatchTouchEvent(event);
    }
}
