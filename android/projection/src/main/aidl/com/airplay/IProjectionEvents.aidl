package com.airplay;

oneway interface IProjectionEvents {
    void browserUrl(String url);
    void changed(String state, String name, int width, int height, boolean audio, String title, boolean mirrorFrame);
    void authorization(String token, String sender, String pin, boolean accepted);
}
