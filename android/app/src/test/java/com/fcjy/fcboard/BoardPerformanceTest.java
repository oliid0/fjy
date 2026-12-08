package com.fcjy.fcboard;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

public final class BoardPerformanceTest {
    private static final long GIB = 1024L * 1024 * 1024;

    @Test public void hardwareBudgetsRespectLowRamAndProcessorCapacity() {
        assertEquals(BoardPerformance.Tier.LIMITED, BoardPerformance.tier(8 * GIB, true, 8));
        assertEquals(BoardPerformance.Tier.LIMITED, BoardPerformance.tier(4 * GIB, false, 8));
        assertEquals(BoardPerformance.Tier.STANDARD, BoardPerformance.tier(8 * GIB, false, 2));
        assertEquals(BoardPerformance.Tier.FAST, BoardPerformance.tier(8 * GIB, false, 8));
    }

    @Test public void fastTierKeepsWarmerModels() {
        BoardPerformance.Tier fast = BoardPerformance.Tier.FAST;
        BoardPerformance.Tier limited = BoardPerformance.Tier.LIMITED;
        assertTrue(fast.handwritingIdleMs > limited.handwritingIdleMs);
        assertTrue(fast.recognitionSlots > limited.recognitionSlots);
    }
}
