package com.fcjy.fcboard;

import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/** Bounded bridge chunks go to disk; video is never base64-encoded as one giant string. */
final class RecordingPackage implements Closeable {
    static final long MAX_BYTES = 512L * 1024 * 1024;
    final String id = UUID.randomUUID().toString();
    final File directory;
    final File media;
    final File archive;
    final File camera;
    final String mime;
    final String transcript;
    final String summary;
    private final long expected;
    private final FileOutputStream output;
    private final FileOutputStream cameraOutput;
    private final long cameraExpected;
    private long cameraReceived;
    private long received;
    private boolean complete;

    RecordingPackage(File cache, long size, String mime, String transcript, String summary) throws IOException {
        this(cache, size, mime, transcript, summary, 0, "", null, null);
    }

    RecordingPackage(File cache, long size, String mime, String transcript, String summary,
                     long cameraSize, String cameraMime, File storedMedia, File storedCamera) throws IOException {
        String normalized = mime.split(";", 2)[0];
        String normalizedCamera = cameraMime.split(";", 2)[0];
        if (size < 1 || size > MAX_BYTES || !java.util.Arrays.asList("audio/webm", "video/webm", "audio/mp4", "video/mp4").contains(normalized)) {
            throw new IOException("Invalid recording format or size");
        }
        if (cameraSize < 0 || cameraSize > MAX_BYTES || (cameraSize > 0 &&
            (!normalized.startsWith("video/") || !java.util.Arrays.asList("video/webm", "video/mp4").contains(normalizedCamera)))) {
            throw new IOException("Invalid camera track");
        }
        if (transcript == null || summary == null || transcript.length() > 2000000 || summary.length() > 2000000) throw new IOException("Invalid transcript or summary");
        this.mime = normalized;
        expected = size;
        cameraExpected = cameraSize;
        this.transcript = transcript;
        this.summary = summary;
        directory = new File(cache, "recording-export-" + id);
        if (!directory.mkdirs()) throw new IOException("Cannot create recording export directory");
        media = new File(directory, normalized.endsWith("mp4") ? "recording.mp4" : "recording.webm");
        camera = cameraSize > 0
            ? new File(directory, normalizedCamera.endsWith("mp4") ? "camera.mp4" : "camera.webm") : null;
        archive = new File(directory, "Fcboard-recording.zip");
        FileOutputStream mainOutput = null;
        try {
            mainOutput = stage(media, storedMedia);
            cameraOutput = camera == null ? null : stage(camera, storedCamera);
            output = mainOutput;
            if (storedMedia != null) received = size;
            if (storedCamera != null) cameraReceived = cameraSize;
        } catch (IOException error) {
            if (mainOutput != null) mainOutput.close();
            if (camera != null) camera.delete();
            media.delete();
            directory.delete();
            throw error;
        }
    }

    private static FileOutputStream stage(File target, File source) throws IOException {
        if (source == null) return new FileOutputStream(target);
        // The session owns a separate directory entry even when the library entry is deleted.
        try { Files.createLink(target.toPath(), source.toPath()); }
        catch (IOException | UnsupportedOperationException noLink) {
            Files.copy(source.toPath(), target.toPath());
        }
        return null;
    }

    synchronized void append(long offset, byte[] bytes) throws IOException {
        append(offset, bytes, false);
    }

    synchronized void append(long offset, byte[] bytes, boolean isCamera) throws IOException {
        long position = isCamera ? cameraReceived : received;
        long length = isCamera ? cameraExpected : expected;
        FileOutputStream target = isCamera ? cameraOutput : output;
        if (target == null || complete || offset != position || bytes.length < 1 ||
            bytes.length > 262144 || position + bytes.length > length) {
            throw new IOException("Invalid recording chunk order or length");
        }
        target.write(bytes);
        if (isCamera) cameraReceived += bytes.length;
        else received += bytes.length;
    }

    synchronized void finish() throws IOException {
        finish(false);
    }

    synchronized void finish(boolean playback) throws IOException {
        if (complete) return;
        if (received != expected || cameraReceived != cameraExpected) throw new IOException("Recording upload is incomplete");
        if (output != null) output.close();
        if (cameraOutput != null) cameraOutput.close();
        if (playback) {
            complete = true;
            return;
        }
        try (ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(archive))) {
            zip.setLevel(0);
            writeMedia(zip, media);
            if (camera != null) writeMedia(zip, camera);
            zip.setLevel(6);
            zip.putNextEntry(new ZipEntry("transcript.txt"));
            zip.write(transcript.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
            zip.putNextEntry(new ZipEntry("summary.md"));
            zip.write(summary.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        complete = true;
    }

    private static void writeMedia(ZipOutputStream zip, File file) throws IOException {
        zip.putNextEntry(new ZipEntry(file.getName()));
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            int count;
            while ((count = input.read(buffer)) != -1) zip.write(buffer, 0, count);
        }
        zip.closeEntry();
    }

    static File playbackTrack(File cache, String id, boolean camera) throws IOException {
        if (!validId(id)) {
            throw new IOException("Invalid recording playback id");
        }
        File folder = new File(cache, "recording-export-" + id);
        String track = camera ? "camera" : "recording";
        File mp4 = new File(folder, track + ".mp4");
        File webm = new File(folder, track + ".webm");
        return mp4.isFile() ? mp4 : webm.isFile() ? webm : null;
    }

    static boolean validId(String id) {
        return id != null && id.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    }

    synchronized boolean isComplete() { return complete && archive.isFile(); }

    @Override public synchronized void close() throws IOException {
        if (output != null) output.close();
        if (cameraOutput != null) cameraOutput.close();
        if (camera != null) camera.delete();
        media.delete();
        archive.delete();
        directory.delete();
    }
}
