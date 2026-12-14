package com.fcjy.fcboard;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class BoardPerformanceTest {
    private static final long GIB = 1024L * 1024 * 1024;

    @Test public void hardwareBudgetsRespectLowRamAndProcessorCapacity() {
        assertEquals(BoardPerformance.Tier.LIMITED, BoardPerformance.tier(8 * GIB, true, 8));
        assertEquals(BoardPerformance.Tier.LIMITED, BoardPerformance.tier(4 * GIB, false, 8));
        assertEquals(BoardPerformance.Tier.STANDARD, BoardPerformance.tier(8 * GIB, false, 2));
        assertEquals(BoardPerformance.Tier.FAST, BoardPerformance.tier(8 * GIB, false, 8));
    }

    @Test public void reserveOneGiBForInteractionEvenOnSmallBoards() {
        assertTrue(BoardPerformance.lowMemory(4 * GIB, GIB, false));
        assertFalse(BoardPerformance.lowMemory(4 * GIB, GIB + 1, false));
        assertTrue(BoardPerformance.lowMemory(8 * GIB, 8 * GIB / 5, false));
        assertFalse(BoardPerformance.lowMemory(8 * GIB, 4 * GIB, false));
        assertTrue(BoardPerformance.lowMemory(8 * GIB, 4 * GIB, true));
        assertFalse(BoardPerformance.lowMemory(0, 0, false));
    }

    @Test public void fastTierAllowsMoreParallelRecognition() {
        BoardPerformance.Tier fast = BoardPerformance.Tier.FAST;
        BoardPerformance.Tier limited = BoardPerformance.Tier.LIMITED;
        assertTrue(fast.recognitionSlots > limited.recognitionSlots);
    }
}
