// Find RIP-relative disp32 sites in executable blocks that resolve to any of
// the given target VAs (target = siteOfDisp32 + 4 + signed disp32), including
// sites in undisassembled code. Reports whether the site is inside a function.
// Args: <targetVaHex> [targetVaHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;

import java.util.HashSet;
import java.util.Set;

public class RipScan extends GhidraScript {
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
            if (!b.isInitialized() || !b.isExecute()) continue;
            byte[] buf = new byte[(int) b.getSize()];
            int got = mem.getBytes(b.getStart(), buf);
            long start = b.getStart().getOffset();
            for (int off = 0; off + 4 <= got; off++) {
                long disp = ((buf[off] & 0xFFL))
                    | ((buf[off + 1] & 0xFFL) << 8)
                    | ((buf[off + 2] & 0xFFL) << 16)
                    | ((buf[off + 3] & 0xFFL) << 24);
                disp = (int) disp; // sign-extend
                long target = start + off + 4 + disp;
                if (!targets.contains(target)) continue;
                Address site = b.getStart().add(off);
                Function f = getFunctionContaining(site);
                Instruction ins = getInstructionContaining(site);
                println("SITE " + site + " (+0x"
                    + Long.toHexString(site.subtract(base)).toUpperCase()
                    + ") -> 0x" + Long.toHexString(target).toUpperCase()
                    + "  fn=" + (f != null ? f.getName() : "NONE")
                    + "  instr=" + (ins != null ? ins.toString() : "UNDISASSEMBLED"));
                hits++;
                if (hits > 100) { println("(cap)"); return; }
            }
        }
        println("total sites: " + hits);
    }
}
