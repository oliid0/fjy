package com.fcjy.fcboard;

import static org.junit.Assert.*;

import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public class RecordingPcmQueueTest {
    @Test public void retainsQueuedPcmInOrderWhileWaitingForReply() {
        RecordingPcmQueue queue = new RecordingPcmQueue();
        assertTrue(queue.offer(new byte[]{1, 2}));
        assertArrayEquals(new byte[]{1, 2}, queue.next());
        assertFalse(queue.offer(new byte[]{3, 4}));
        assertFalse(queue.offer(new byte[]{5, 6}));
        assertArrayEquals(new byte[]{3, 4, 5, 6}, queue.next());
        assertNull(queue.next());
        assertTrue(queue.offer(new byte[]{7, 8}));
    }

    @Test public void limitsTheBacklogAndFlushesTheTailInBoundedPackets() {
        RecordingPcmQueue queue = new RecordingPcmQueue();
        for (int i = 0; i < 40; i++) {
            byte[] block = new byte[3200];
            Arrays.fill(block, (byte) i);
            queue.offer(block);
        }
        List<byte[]> tail = queue.close(true);
        assertEquals(6, tail.size());
        assertEquals(RecordingPcmQueue.MAX_BYTES, tail.stream().mapToInt(block -> block.length).sum());
        assertEquals(10, tail.get(0)[0]);
        assertEquals(39, tail.get(5)[RecordingPcmQueue.PACKET_BYTES - 1]);
        for (byte[] packet : tail) assertEquals(RecordingPcmQueue.PACKET_BYTES, packet.length);
        assertFalse(queue.offer(new byte[]{1, 2}));
        assertNull(queue.next());
    }

    @Test public void dropsThePendingTailWhenTheRecordingIsDiscarded() {
        RecordingPcmQueue queue = new RecordingPcmQueue();
        queue.offer(new byte[]{1, 2});
        assertTrue(queue.close(false).isEmpty());
        assertNull(queue.next());
    }
}
