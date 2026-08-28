// Pre-script: seed disassembly at probable virtual-method entry points.
// The game's classes carry no RTTI, so Ghidra's analyzers never recognized
// their vtables and most virtual methods were left undisassembled (28% .text
// coverage). This scans non-executable initialized sections for runs of >=3
// consecutive qwords pointing into .text, filters targets that look like
// function starts, and creates functions there. Run with analysis ENABLED so
// call flow cascades from the seeds.
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

public class SeedVtables extends GhidraScript {

    @Override
    public void run() throws Exception {
        Memory mem = currentProgram.getMemory();
        MemoryBlock text = mem.getBlock(".text");
        long textStart = text.getStart().getOffset();
        long textEnd = text.getEnd().getOffset();
        byte[] textBytes = new byte[(int) text.getSize()];
        mem.getBytes(text.getStart(), textBytes);

        Set<Long> targets = new HashSet<>();

        for (MemoryBlock b : mem.getBlocks()) {
            if (!b.isInitialized() || b.isExecute()) continue;
            if (b.getStart().getOffset() > 0xFF00000000L) continue;
            println("scanning " + b.getName());
            byte[] buf = new byte[(int) b.getSize()];
            int got = mem.getBytes(b.getStart(), buf);
            int run = 0;
            List<Long> runTargets = new ArrayList<>();
            for (int off = 0; off + 8 <= got; off += 8) {
                long v = 0;
                for (int i = 7; i >= 0; i--) {
                    v = (v << 8) | (buf[off + i] & 0xFFL);
                }
                if (v >= textStart && v <= textEnd - 4 && looksLikeStart(v, textStart, textBytes)) {
                    run++;
                    runTargets.add(v);
                } else {
                    if (run >= 3) targets.addAll(runTargets);
                    run = 0;
                    runTargets.clear();
                }
            }
            if (run >= 3) targets.addAll(runTargets);
        }
        println("candidate function starts from pointer runs: " + targets.size());

        int created = 0, existed = 0, failed = 0, n = 0;
        for (long t : targets) {
            n++;
            if ((n % 20000) == 0) {
                println(n + "/" + targets.size() + " (created " + created + ")");
            }
            if (monitor.isCancelled()) break;
            Address a = toAddr(t);
            Function f = getFunctionAt(a);
            if (f != null) { existed++; continue; }
            if (getFunctionContaining(a) != null) { continue; }
            try {
                if (getInstructionAt(a) == null) {
                    disassemble(a);
                }
                if (createFunction(a, null) != null) {
                    created++;
                } else {
                    failed++;
                }
            } catch (Exception e) {
                failed++;
            }
        }
        println("done: created " + created + ", already existed " + existed
            + ", failed " + failed);
    }

    // A virtual method entry: 16-aligned, or preceded by INT3/RET/NOP padding.
    private boolean looksLikeStart(long va, long textStart, byte[] textBytes) {
        int off = (int) (va - textStart);
        if (off <= 0 || off >= textBytes.length) return false;
        int b = textBytes[off] & 0xFF;
        if (b == 0xCC || b == 0x00) return false;   // padding is not code
        if ((va & 0xF) == 0) return true;
        int prev = textBytes[off - 1] & 0xFF;
        return prev == 0xCC || prev == 0xC3 || prev == 0x90;
    }
}
