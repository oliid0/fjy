package com.fcjy.fcboard;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.ContextWrapper;
import android.content.Intent;
import android.provider.MediaStore;
import android.provider.Settings;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

@RunWith(AndroidJUnit4.class)
public class SystemVoiceIntentsTest {
    private static final class CapturedActivity extends ContextWrapper {
        Intent last;

        CapturedActivity() {
            super(InstrumentationRegistry.getInstrumentation().getTargetContext());
        }

        @Override public void startActivity(Intent intent) {
            last = intent;
        }
    }

    @Test public void startsCameraSearchAndCatalogPagesWithoutAccessibility() throws Exception {
        CapturedActivity context = new CapturedActivity();
        assertEquals(SystemVoiceActions.Status.OPENED, SystemVoiceActions.execute(context, "帮我打开相机"));
        assertEquals(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA, context.last.getAction());
        assertEquals(SystemVoiceActions.Status.OPENED, SystemVoiceActions.execute(context, "浏览器搜索月球"));
        assertEquals("月球", context.last.getData().getQueryParameter("wd"));
        assertEquals(SystemVoiceActions.Status.SETTINGS_OPENED, SystemVoiceActions.execute(context, "前往默认应用"));
        assertEquals(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS, context.last.getAction());
        assertEquals(SystemVoiceActions.Status.SETTINGS_OPENED, SystemVoiceActions.execute(context, "show me data usage"));
        assertEquals(Settings.ACTION_DATA_USAGE_SETTINGS, context.last.getAction());
        assertSettingOrAlreadySet(context, "把蓝牙关闭", Settings.ACTION_BLUETOOTH_SETTINGS);
        assertSettingOrAlreadySet(context, "turn the airplane mode on", Settings.ACTION_AIRPLANE_MODE_SETTINGS);
        assertEquals(SystemVoiceActions.Status.OPENED, SystemVoiceActions.execute(context, "今天天气如何"));
        assertEquals("www.weather.com.cn", context.last.getData().getHost());
    }

    private static void assertSettingOrAlreadySet(CapturedActivity context, String text, String action) throws Exception {
        context.last = null;
        SystemVoiceActions.Status result = SystemVoiceActions.execute(context, text);
        if (result == SystemVoiceActions.Status.COMPLETED && context.last == null) return;
        assertEquals(SystemVoiceActions.Status.SETTINGS_OPENED, result);
        assertEquals(action, context.last.getAction());
    }

    @Test public void routesOfflineNavigationAndScreenshotsSeparatelyFromSearch() throws Exception {
        assertEquals(AccessibilityService.GLOBAL_ACTION_BACK, VoiceAccessibilityService.actionFor("关闭当前页面"));
        assertEquals(AccessibilityService.GLOBAL_ACTION_BACK, VoiceAccessibilityService.actionFor("go back"));
        assertEquals(AccessibilityService.GLOBAL_ACTION_HOME, VoiceAccessibilityService.actionFor("退出当前应用"));
        assertEquals(AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT, VoiceAccessibilityService.actionFor("截个图"));
        assertEquals(AccessibilityService.GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE, VoiceAccessibilityService.actionFor("close quick settings"));
        CapturedActivity context = new CapturedActivity();
        assertEquals(SystemVoiceActions.Status.OPENED, SystemVoiceActions.execute(context, "打开网页 https://example.com/one"));
        assertEquals("https://example.com/one", context.last.getDataString());
        assertEquals(SystemVoiceActions.Status.UNHANDLED, SystemVoiceActions.execute(context, "搜索月球然后打开相册"));
    }

    @Test public void matchesBrightnessValuesWithoutInterpretingThemAsSettingNames() throws Exception {
        CapturedActivity context = new CapturedActivity();
        assertEquals(65, SystemVoiceSettings.brightnessAmount("六十五"));
        assertEquals(100, SystemVoiceSettings.brightnessAmount("最亮"));
        assertEquals(0, SystemVoiceSettings.brightnessAmount("minimum"));
        assertEquals(SystemVoiceActions.Status.FAILED, SystemVoiceActions.execute(context, "把屏幕亮度调到130%"));
        assertNull(context.last);
        assertEquals(SystemVoiceActions.Status.FAILED, SystemVoiceActions.execute(context, "set screen brightness to 130 percent"));
        assertNull(context.last);
    }

    @Test public void requiresTheNamedAppAndUsesThePlatformContractForItsPage() throws Exception {
        CapturedActivity context = new CapturedActivity();
        assertEquals(SystemVoiceActions.Status.FAILED,
            SystemVoiceSettings.execute(context, "打开不存在的应用信息", name -> null));
        assertNull(context.last);
        assertEquals(SystemVoiceActions.Status.SETTINGS_OPENED,
            SystemVoiceSettings.execute(context, "open app info for Browser", name -> "example.browser"));
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, context.last.getAction());
        assertEquals("package:example.browser", context.last.getDataString());
        assertEquals(SystemVoiceActions.Status.SETTINGS_OPENED,
            SystemVoiceSettings.execute(context, "打开浏览器的通知设置", name -> "example.browser"));
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, context.last.getAction());
        assertEquals("example.browser", context.last.getStringExtra(Settings.EXTRA_APP_PACKAGE));
    }
}
