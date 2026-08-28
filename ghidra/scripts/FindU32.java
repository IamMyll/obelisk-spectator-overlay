// Scan ALL initialized memory (including .text) for 4-byte-aligned u32 slots
// holding any of the given values; dump hits with context.
// Args: <valueHex> [valueHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;

import java.util.HashSet;
import java.util.Set;

public class FindU32 extends GhidraScript {
    @Override
    public void run() throws Exception {
        Set<Long> targets = new HashSet<>();
        for (String a : getScriptArgs()) {
            targets.add(Long.parseLong(a, 16));
        }
        Memory mem = currentProgram.getMemory();
        Address base = currentProgram.getImageBase();
        int hits = 0;

        for (MemoryBlock b : mem.getBlocks()) {
            if (!b.isInitialized()) continue;
            if (b.getStart().getOffset() > 0xFF00000000L) continue; // skip tdb
            byte[] buf = new byte[(int) b.getSize()];
            int got = mem.getBytes(b.getStart(), buf);
            for (int off = 0; off + 4 <= got; off += 4) {
                long v = ((buf[off] & 0xFFL))
                    | ((buf[off + 1] & 0xFFL) << 8)
                    | ((buf[off + 2] & 0xFFL) << 16)
                    | ((buf[off + 3] & 0xFFL) << 24);
                if (!targets.contains(v)) continue;
                Address slot = b.getStart().add(off);
                println("HIT " + b.getName() + " " + slot + " (+0x"
                    + Long.toHexString(slot.subtract(base)).toUpperCase()
                    + ") = 0x" + Long.toHexString(v).toUpperCase());
                hits++;
                if (hits > 200) { println("(cap reached)"); return; }
            }
        }
        println("total hits: " + hits);
    }
}
