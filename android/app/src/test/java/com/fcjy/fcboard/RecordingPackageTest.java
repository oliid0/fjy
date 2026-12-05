package com.fcjy.fcboard;

import static org.junit.Assert.*;
import java.io.File;
import java.nio.file.Files;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.zip.ZipFile;
import org.junit.Test;

public class RecordingPackageTest {
    @Test public void exportsAndPlaysStoredTracksWithoutUploadingOrDeletingTheOriginals() throws Exception {
        File cache = Files.createTempDirectory("fcboard-recording-test").toFile();
        RecordingStorage storage = new RecordingStorage(cache);
        String primaryId = UUID.randomUUID().toString();
        String cameraId = UUID.randomUUID().toString();
        byte[] boardBytes = {1, 2, 3};
        byte[] cameraBytes = {4, 5};
        File board = storage.finish(Files.write(storage.start(cache).toPath(), boardBytes).toFile(), primaryId, "video/mp4");
        File camera = storage.finish(Files.write(storage.start(cache).toPath(), cameraBytes).toFile(), cameraId, "video/webm");
        try {
            assertThrows(java.io.IOException.class, () -> storage.open(primaryId, "video/mp4", 2));
            assertThrows(java.io.IOException.class, () -> storage.delete("../outside", "video/mp4"));
            try (RecordingPackage item = new RecordingPackage(cache, boardBytes.length, "video/mp4", "Words", "Summary",
                    cameraBytes.length, "video/webm", board, camera)) {
                item.finish();
                try (ZipFile zip = new ZipFile(item.archive)) {
                    assertArrayEquals(boardBytes, zip.getInputStream(zip.getEntry("recording.mp4")).readAllBytes());
                    assertArrayEquals(cameraBytes, zip.getInputStream(zip.getEntry("camera.webm")).readAllBytes());
                }
            }
            assertEquals(board, storage.open(primaryId, "video/mp4", boardBytes.length));
            try (RecordingPackage playback = new RecordingPackage(cache, boardBytes.length, "video/mp4", "", "",
                    cameraBytes.length, "video/webm", board, camera)) {
                playback.finish(true);
                storage.delete(primaryId, "video/mp4");
                assertFalse(board.exists());
                assertFalse(playback.archive.exists());
                assertArrayEquals(boardBytes, Files.readAllBytes(RecordingPackage.playbackTrack(cache, playback.id, false).toPath()));
                assertArrayEquals(cameraBytes, Files.readAllBytes(RecordingPackage.playbackTrack(cache, playback.id, true).toPath()));
            }
        } finally {
            storage.delete(primaryId, "video/mp4");
            storage.delete(cameraId, "video/webm");
            camera.getParentFile().delete();
            cache.delete();
        }
    }

    @Test public void preservesMediaWhenRecognitionAndSummaryAreUnavailable() throws Exception {
        File cache = Files.createTempDirectory("fcboard-recording-test").toFile();
        RecordingPackage item = new RecordingPackage(cache, 2, "video/webm", "", "");
        try {
            item.append(0, new byte[]{1,2});item.finish();
            try (ZipFile zip = new ZipFile(item.archive)) {
                assertArrayEquals(new byte[]{1,2}, zip.getInputStream(zip.getEntry("recording.webm")).readAllBytes());
                assertEquals(0, zip.getInputStream(zip.getEntry("transcript.txt")).readAllBytes().length);
                assertEquals(0, zip.getInputStream(zip.getEntry("summary.md")).readAllBytes().length);
            }
        } finally { item.close();cache.delete(); }
    }
    @Test public void savesExactlyThreeFilesWithRealMediaAndUnicodeText() throws Exception {
        File cache = Files.createTempDirectory("fcboard-recording-test").toFile();
        RecordingPackage item = new RecordingPackage(cache, 4, "video/webm;codecs=vp8,opus", "[00:01] Newton: F=ma", "# Summary\nAcceleration changes with force.");
        try {
            item.append(0, new byte[]{1,2});item.append(2, new byte[]{3,4});item.finish();
            try (ZipFile zip = new ZipFile(item.archive)) {
                assertEquals(3, zip.size());
                assertArrayEquals(new byte[]{1,2,3,4}, zip.getInputStream(zip.getEntry("recording.webm")).readAllBytes());
                assertEquals(item.transcript, new String(zip.getInputStream(zip.getEntry("transcript.txt")).readAllBytes(), StandardCharsets.UTF_8));
                assertEquals(item.summary, new String(zip.getInputStream(zip.getEntry("summary.md")).readAllBytes(), StandardCharsets.UTF_8));
            }
        } finally { item.close();assertFalse(item.directory.exists());cache.delete(); }
    }
    @Test public void rejectsReorderedOverflowAndIncompleteChunksWithoutPublishingPartialFiles() throws Exception {
        File cache = Files.createTempDirectory("fcboard-recording-test").toFile();
        RecordingPackage item = new RecordingPackage(cache, 2, "audio/webm", "Words", "Summary");
        try {
            assertThrows(java.io.IOException.class, () -> item.append(1, new byte[]{1}));
            assertThrows(java.io.IOException.class, () -> item.append(0, new byte[]{1,2,3}));
            item.append(0, new byte[]{1});
            assertThrows(java.io.IOException.class, item::finish);
            assertFalse(item.isComplete());
            item.append(1, new byte[]{2});item.finish();
            assertThrows(java.io.IOException.class, () -> item.append(2, new byte[]{3}));
        } finally { item.close();cache.delete(); }
    }
}
