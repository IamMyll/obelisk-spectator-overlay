// Scan initialized non-executable memory for aligned qword slots holding any
// of the given values, and dump 16 qwords of context around each hit, marking
// code pointers and strings. Args: <vaHex> [vaHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.Function;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;

import java.util.HashSet;
import java.util.Set;

public class FindPtrs extends GhidraScript {
    @Override
    public void run() throws Exception {
        Set<Long> targets = new HashSet<>();
        for (String a : getScriptArgs()) {
            targets.add(Long.parseLong(a, 16));
        }
        Memory mem = currentProgram.getMemory();
        Address base = currentProgram.getImageBase();

        for (MemoryBlock b : mem.getBlocks()) {
            if (!b.isInitialized() || b.isExecute()) continue;
            long start = b.getStart().getOffset();
            long size = b.getSize();
            byte[] buf = new byte[(int) Math.min(size, Integer.MAX_VALUE)];
            int got = mem.getBytes(b.getStart(), buf);
            for (int off = 0; off + 8 <= got; off += 8) {
                long v = 0;
                for (int i = 7; i >= 0; i--) {
                    v = (v << 8) | (buf[off + i] & 0xFFL);
                }
                if (!targets.contains(v)) continue;
                Address slot = b.getStart().add(off);
                println("HIT " + b.getName() + " slot " + slot + " (+0x"
                    + Long.toHexString(slot.subtract(base)).toUpperCase()
                    + ") holds 0x" + Long.toHexString(v).toUpperCase());
                for (int k = -6; k <= 9; k++) {
                    long o = (long) off + k * 8L;
                    if (o < 0 || o + 8 > got) continue;
                    long q = 0;
                    for (int i = 7; i >= 0; i--) {
                        q = (q << 8) | (buf[(int) o + i] & 0xFFL);
                    }
                    Address qa = b.getStart().add(o);
                    String note = describe(q);
                    println(String.format("  %s%s = 0x%016X %s",
                        k == 0 ? ">" : " ", qa, q, note));
                }
            }
        }
        println("done");
    }

    private String describe(long q) {
        try {
            Address a = toAddr(q);
            MemoryBlock blk = currentProgram.getMemory().getBlock(a);
            if (blk == null) return "";
            if (blk.isExecute()) {
                Function f = getFunctionContaining(a);
                return "-> CODE " + (f != null ? f.getName() : "(no fn)");
            }
            Data d = getDataContaining(a);
            if (d != null && d.hasStringValue()) {
                return "-> str \"" + d.getValue() + "\"";
            }
            return "-> " + blk.getName();
        } catch (Exception e) {
            return "";
        }
    }
}
