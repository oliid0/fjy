package com.fcjy.fcboard;

import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import androidx.appcompat.widget.AppCompatImageView;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

/** Shows the physical sideboard's lock status independently of the document. */
final class PanelTouchLockView extends AppCompatImageView {
    PanelTouchLockView(Context context) {
        super(context);
        FrameLayout.LayoutParams bounds = new FrameLayout.LayoutParams(dp(40), dp(40),
            Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        int top = dp(12);
        bounds.topMargin = top;
        setLayoutParams(bounds);
        ViewCompat.setOnApplyWindowInsetsListener(this, (view, insets) -> {
            int margin = top + insets.getInsets(WindowInsetsCompat.Type.displayCutout()).top;
            if (bounds.topMargin != margin) {
                bounds.topMargin = margin;
                view.requestLayout();
            }
            return insets;
        });
        int padding = dp(8);
        setPadding(padding, padding, padding, padding);
        GradientDrawable background = new GradientDrawable();
        background.setColor(Color.rgb(252, 252, 254));
        background.setCornerRadius(dp(8));
        setBackground(background);
        setElevation(dp(2));
        setImageResource(R.drawable.panel_touch_lock);
        setFocusable(false);
        setClickable(false);
        setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        setVisibility(GONE);
    }

    void setLocked(boolean locked) {
        setVisibility(locked ? VISIBLE : GONE);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
