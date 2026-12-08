package com.fcjy.fcboard;

oneway interface IBoardInputListener {
    void onAction(String action);
    void onKeyRoutes(in int[] routes);
    void onLocksChanged(boolean locked, in int[] devices);
    void onDeviceRemoved(int id);
    void onAcknowledged(long sequence);
    void onPenState(boolean connected, int battery, String error);
    void onPenAction(String action);
}
