package com.fcjy.fcboard;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

/** App-private tracks outlive temporary playback and export sessions. */
final class RecordingStorage {
    private final File folder;

    RecordingStorage(File files) {
        folder = new File(files, "board-recordings");
    }

    File start(File cache) throws IOException {
        Files.createDirectories(folder.toPath());
        return File.createTempFile("board-capture-", ".partial", cache);
    }

    File finish(File partial, String id, String mime) throws IOException {
        File target = track(id, mime);
        Files.move(partial.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE);
        return target;
    }

    File open(String id, String mime, long size) throws IOException {
        File file = track(id, mime);
        if (!file.isFile() || size < 1 || size > RecordingPackage.MAX_BYTES || file.length() != size) {
            throw new IOException("Recording files are unavailable");
        }
        return file;
    }

    void delete(String id, String mime) throws IOException {
        Files.deleteIfExists(track(id, mime).toPath());
    }

    private File track(String id, String mime) throws IOException {
        if (!RecordingPackage.validId(id)) throw new IOException("Invalid recording track id");
        return new File(folder, id + extension(mime));
    }

    static String extension(String mime) throws IOException {
        switch (mime.split(";", 2)[0]) {
            case "audio/mp4":
            case "video/mp4": return ".mp4";
            case "audio/webm":
            case "video/webm": return ".webm";
            default: throw new IOException("Invalid recording format");
        }
    }
}
