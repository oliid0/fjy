package com.fcjy.fcboard;

import org.junit.Test;
import static org.junit.Assert.*;

public class NativeBoardKeysTest {
    @Test public void matchesOnlyTheCapturedDeviceCapabilities() {
        assertNull(NativeBoardKeys.hidLayout("InfraredMultiTouch-61 Touch Device,94-50P", 0x0483, 0xba51));
        assertNull(NativeBoardKeys.hidLayout("Other Keyboard", 0x0483, 0xba51));
        assertTrue(NativeBoardKeys.mergedPanelKey(406, 206));
        assertTrue(NativeBoardKeys.mergedPanelKey(407, 209));
        assertTrue(NativeBoardKeys.mergedPanelKey(414, 230));
        assertFalse(NativeBoardKeys.mergedPanelKey(406, 209));
        assertFalse(NativeBoardKeys.mergedPanelKey(7, 206));
        assertTrue(NativeBoardKeys.bsd("BSD_UartTouch", 0, 0));
        assertTrue(NativeBoardKeys.bsdAlias("qwerty", 0, 0));
        assertFalse(NativeBoardKeys.bsdAlias("qwerty", 0x0483, 0xba51));
        assertTrue(NativeBoardKeys.bsd("BSD_TouchScreen", 0x003f, 0));
        assertFalse(NativeBoardKeys.bsd("Other keyboard", 0x003f, 0));
        assertFalse(NativeBoardKeys.bsd("BSD_TouchScreen", 0x1234, 0));
        assertEquals(NativeBoardKeys.HidLayout.TOUCH_PLANET,
            NativeBoardKeys.hidLayout("TouchPlanet ETDV3 Keyboard", 0x0483, 0xba50));
        assertEquals(NativeBoardKeys.HidLayout.TOUCH_PLANET,
            NativeBoardKeys.hidLayout("TouchPlanet ETDV3", 0, 0));
        assertNull(NativeBoardKeys.hidLayout("TouchPlanet ETDV3", 0x0483, 0x1234));
    }
    @Test public void capturedButtonsFollowEachPanelLayout() {
        NativeBoardKeys.HidLayout full = NativeBoardKeys.hidLayout(
            "InfraredMultiTouch-61 Touch Device,99-20P Keyboard", 0x0483, 0xba51);
        NativeBoardKeys.HidLayout compact = NativeBoardKeys.hidLayout(
            "InfraredMultiTouch-61 Touch Device,99-60P Keyboard", 0x0483, 0xba51);
        NativeBoardKeys.HidLayout companion = NativeBoardKeys.hidLayout(
            "InfraredMultiTouch-61 Touch Device,94-50P Keyboard", 0x0483, 0xba51);
        int[] keys = {7, 29, 30, 31, 14, 15, 16, 32};
        String[] actions = {"split", "tip", "red", "new", "toggleLock", "save", "share", "signal"};
        for (int i = 0; i < keys.length; i++) assertEquals(actions[i], NativeBoardKeys.chordAction(full, keys[i]));
        assertEquals("red", NativeBoardKeys.chordAction(compact, 14));
        assertEquals("new", NativeBoardKeys.chordAction(compact, 10));
        assertEquals("toggleLock", NativeBoardKeys.chordAction(compact, 11));
        assertNull(NativeBoardKeys.chordAction(compact, 7));
        assertNull(NativeBoardKeys.chordAction(compact, 29));
        assertNull(NativeBoardKeys.chordAction(full, 10));
        assertEquals("toggleLock", NativeBoardKeys.chordAction(companion, 14));
        assertEquals("red", NativeBoardKeys.chordAction(companion, 10));
        assertEquals("new", NativeBoardKeys.chordAction(companion, 11));
    }
    @Test public void xbhWindowKeysUseTheirDedicatedFirmwareActions() {
        String[] actions = {"new", "next", "previous", "xbhBlue", "xbhRed", "xbhBlack",
            "xbhMarker", "shapePen", "eraserMenu", "undo", null, "clear", "textPen",
            "image", null, null, null, null, "penMenu", null};
        for (int i = 0; i < actions.length; i++) assertEquals(actions[i], NativeBoardKeys.xbhAction(1001 + i));
    }
    @Test public void locksOnlyThePointerInterfaceOfTheSamePanel() {
        String keyboard = "InfraredMultiTouch-61 Touch Device,99-20P Keyboard";
        String touch = "InfraredMultiTouch-61 Touch Device,99-20P";
        assertTrue(NativeBoardKeys.pointerPeer(keyboard, 0x0483, 0xba50, touch, 0x0483, 0xba50));
        assertTrue(NativeBoardKeys.pointerPeer(keyboard, 0x0483, 0xba50, touch + " Stylus", 0x0483, 0xba50));
        assertFalse(NativeBoardKeys.pointerPeer(keyboard, 0x0483, 0xba50, "Dazzle Touch UART", 0, 0));
        assertFalse(NativeBoardKeys.pointerPeer(keyboard, 0x0483, 0xba50, touch, 0x0483, 0xba51));
        assertTrue(NativeBoardKeys.pointerPeer("New Panel Keyboard", 0x4321, 0x20,
            "New Panel Touchscreen", 0x4321, 0x20));
        assertTrue(NativeBoardKeys.pointerPeer("New Panel Keyboard", 0x4321, 0x20,
            "New Panel Stylus", 0x4321, 0x20));
        assertFalse(NativeBoardKeys.pointerPeer("New Panel Keyboard", 0x4321, 0x20,
            "Another Panel Touchscreen", 0x4321, 0x20));
    }
    @Test public void mirroredChannelsExecuteOnceInEitherArrivalOrderWithoutDroppingFastRealPresses() {
        NativeBoardKeys keys = new NativeBoardKeys();
        assertTrue(keys.accept("new", false, 1000));
        assertFalse(keys.accept("new", true, 1001));
        assertTrue(keys.accept("new", true, 1010));
        assertFalse(keys.accept("new", false, 1011));
        assertTrue(keys.accept("new", true, 1020));
        assertTrue(keys.accept("new", true, 1025));
        assertTrue(keys.accept("new", false, 1100));
        keys.reset();
        assertTrue(keys.accept("new", true, 1101));
    }
    @Test public void preservesSeparateLockUnlockAndPageActions() {
        assertEquals("lock", NativeBoardKeys.vendorAction(406));
        assertEquals("unlock", NativeBoardKeys.vendorAction(407));
        assertEquals("save", NativeBoardKeys.vendorAction(412));
        assertEquals("share", NativeBoardKeys.vendorAction(413));
        assertNull(NativeBoardKeys.vendorAction(7));
        assertEquals("signal", NativeBoardKeys.vendorAction(414));
        NativeBoardKeys keys = new NativeBoardKeys();
        assertTrue(keys.accept("lock", true, 1000));
        assertTrue(keys.accept("unlock", true, 1001));
    }
}
