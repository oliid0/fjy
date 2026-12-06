package com.fcjy.fcboard;

import android.view.DragEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import java.util.function.Consumer;

/** Receives only the private, empty drag marker belonging to this browser window. */
final class BrowserDropTarget implements AutoCloseable {
    private final View target;

    BrowserDropTarget(WebView board, String token, Consumer<JSObject> complete) {
        ViewGroup parent = (ViewGroup) board.getParent();
        target = new View(board.getContext());
        target.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        target.setOnDragListener(new View.OnDragListener() {
            private boolean dropped;

            @Override public boolean onDrag(View view, DragEvent event) {
                switch (event.getAction()) {
                    case DragEvent.ACTION_DRAG_STARTED:
                        dropped = false;
                        return event.getClipDescription() != null && token.contentEquals(event.getClipDescription().getLabel());
                    case DragEvent.ACTION_DROP:
                        int[] position = new int[2], origin = new int[2];
                        view.getLocationOnScreen(position);
                        board.getLocationOnScreen(origin);
                        float scale = Math.max(0.1f, board.getScale());
                        dropped = true;
                        complete.accept(new JSObject().put("x", (position[0] + event.getX() - origin[0]) / scale)
                            .put("y", (position[1] + event.getY() - origin[1]) / scale));
                        return true;
                    case DragEvent.ACTION_DRAG_ENDED:
                        if (!dropped) complete.accept(null);
                        return true;
                    default: return true;
                }
            }
        });
        parent.addView(target, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    @Override public void close() {
        target.setOnDragListener(null);
        if (target.getParent() instanceof ViewGroup) ((ViewGroup)target.getParent()).removeView(target);
    }
}
