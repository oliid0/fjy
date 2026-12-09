package com.fcjy.fcboard;

import com.fcjy.fcboard.IBoardInputListener;

interface IBoardInput {
    oneway void setListener(IBoardInputListener listener);
    oneway void setHostState(boolean visible, boolean foreground, boolean shortcutsEnabled);
    oneway void keyDown(long sequence, int device, int key, int scan, int modifiers, long eventTime);
    oneway void ping(long sequence);
    oneway void recheckTouchMapping();
}
