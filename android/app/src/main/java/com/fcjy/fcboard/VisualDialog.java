package com.fcjy.fcboard;

import android.app.Activity;
import android.app.Dialog;
import android.view.MotionEvent;
import android.view.KeyEvent;

/** Keeps physical touch and agent touch on the same public Dialog input path. */
class VisualDialog extends Dialog {
    private final MainActivity board;
    private final AppVisualControl visual;

    VisualDialog(Activity activity) {
        super(activity);
        board = activity instanceof MainActivity ? (MainActivity) activity : null;
        visual = board != null ? board.visualControl
            : activity instanceof WebSandboxActivity ? ((WebSandboxActivity)activity).visual : null;
        if (visual != null) visual.track(this);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        return board != null && board.boardInput().dispatchKey(event) || super.dispatchKeyEvent(event);
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        return board != null && board.blocksPanelPointer(event) || super.dispatchGenericMotionEvent(event);
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (board != null && board.blocksPanelPointer(event)) return true;
        if (visual != null) visual.physicalTouch(getWindow(), event);
        return super.dispatchTouchEvent(event);
    }
}
