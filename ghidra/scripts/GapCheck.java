// Measure disassembly coverage of executable blocks, and describe the gap
// around given addresses: nearest instruction/function before and after.
// Args: [vaHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.mem.MemoryBlock;

public class GapCheck extends GhidraScript {
    @Override
    public void run() throws Exception {
        Address base = currentProgram.getImageBase();

        long totalExec = 0;
        for (MemoryBlock b : currentProgram.getMemory().getBlocks()) {
            if (b.isExecute()) totalExec += b.getSize();
        }
        long covered = 0;
        ghidra.program.model.listing.InstructionIterator it =
            currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            covered += it.next().getLength();
        }
        println("exec bytes: " + totalExec + ", instruction bytes: " + covered
            + " (" + (100.0 * covered / totalExec) + "%)");

        for (String s : getScriptArgs()) {
            Address a = toAddr(Long.parseLong(s, 16));
            Instruction before = currentProgram.getListing().getInstructionBefore(a);
            Instruction after = currentProgram.getListing().getInstructionAfter(a);
            Function fb = before != null
                ? getFunctionContaining(before.getAddress()) : null;
            println("around " + a + " (+0x"
                + Long.toHexString(a.subtract(base)).toUpperCase() + "):");
            println("  prev instr: " + (before != null ? before.getAddress()
                + " " + before + (fb != null ? "  fn=" + fb.getName() : "  (no fn)")
                : "none"));
            println("  next instr: " + (after != null ? after.getAddress()
                + " " + after : "none"));
            if (before != null && after != null) {
                println("  gap size: 0x" + Long.toHexString(
                    after.getAddress().subtract(before.getAddress())));
            }
        }
    }
}
