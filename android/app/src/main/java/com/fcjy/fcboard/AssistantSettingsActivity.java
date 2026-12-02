package com.fcjy.fcboard;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public final class AssistantSettingsActivity extends Activity {
    private LinearLayout layout;
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(24 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, pad, pad, pad);
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.addView(layout);
        setContentView(scroll);
    }
    private void button(String text, Runnable action) {
        Button button = new Button(this);
        button.setText(text);
        button.setOnClickListener(v -> action.run());
        layout.addView(button);
    }
    @Override public void onResume() {
        super.onResume();
        layout.removeAllViews();
        TextView status = new TextView(this);
        status.setText(!VoiceOrbService.running ? "系统语音助手已关闭" :
            VoiceOrbService.wakeEnabled ? "语音球已开启，唤醒已启用" : "语音球已开启，点击说话");
        layout.addView(status);
        android.content.SharedPreferences prefs = getSharedPreferences("system-assistant", MODE_PRIVATE);
        android.widget.Switch language = new android.widget.Switch(this);
        language.setText("English voice commands · Hey, Xiaofang");
        language.setChecked(prefs.getBoolean("english", false));
        language.setOnCheckedChangeListener((button, enabled) -> prefs.edit().putBoolean("english", enabled).apply());
        layout.addView(language);
        button(VoiceAccessibilityService.isConnected() ? "管理无障碍语音控制" : "启用无障碍语音控制", () -> {
            try { startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); }
            catch (android.content.ActivityNotFoundException unavailable) {
                Toast.makeText(this, "设备未提供无障碍设置", Toast.LENGTH_LONG).show();
            }
        });
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            button("允许显示语音助手通知", () -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 3));
        }
        if (!Settings.canDrawOverlays(this)) {
            button("允许语音球显示在其他应用上方", () -> startActivity(new Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))));
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            button("允许麦克风", () -> requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 1));
        } else {
            if (Intent.ACTION_ASSIST.equals(getIntent().getAction())) {
                button("对小方说话", () -> enable(VoiceOrbService.wakeEnabled, true));
            }
            button("启用语音球，点击说话", () -> enable(false, false));
            button("启用语音球和唤醒词", () -> enable(true, false));
        }
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            android.app.role.RoleManager roles = getSystemService(android.app.role.RoleManager.class);
            if (roles != null && roles.isRoleAvailable(android.app.role.RoleManager.ROLE_ASSISTANT) &&
                    !roles.isRoleHeld(android.app.role.RoleManager.ROLE_ASSISTANT)) {
                button("设为默认数字助理", () -> startActivityForResult(
                    roles.createRequestRoleIntent(android.app.role.RoleManager.ROLE_ASSISTANT), 2));
            }
        }
        button("关闭系统语音助手", () -> {
            getSharedPreferences("system-assistant", MODE_PRIVATE).edit().remove("enabled").remove("wake").apply();
            stopService(new Intent(this, VoiceOrbService.class));
            finish();
        });
    }
    private void enable(boolean wake, boolean listen) {
        try {
            startForegroundService(new Intent(this, VoiceOrbService.class).putExtra("wake", wake).putExtra("listen", listen));
            finish();
        } catch (RuntimeException error) { Toast.makeText(this, error.toString(), Toast.LENGTH_LONG).show(); }
    }
}
