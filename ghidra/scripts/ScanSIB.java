// Scan all instructions for scaled-index memory operands with specific
// displacements (e.g. [base + idx*4 + 0x37C]) — the shape of per-resource
// accumulator access. Args: <dispHex> [dispHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;

import java.util.HashSet;
import java.util.Set;

public class ScanSIB extends GhidraScript {
    @Override
    public void run() throws Exception {
        Set<String> pats = new HashSet<>();
        for (String a : getScriptArgs()) {
            long v = Long.parseLong(a, 16);
            pats.add("*0x4 + 0x" + Long.toHexString(v) + "]");
            pats.add("*0x8 + 0x" + Long.toHexString(v) + "]");
        }
        Address base = currentProgram.getImageBase();
        long n = 0;
        int hits = 0;
        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            n++;
            if ((n % 1000000) == 0) println(n + " scanned...");
            String s = ins.toString();
            for (String p : pats) {
                if (s.contains(p)) {
                    Function f = getFunctionContaining(ins.getAddress());
                    println("HIT " + ins.getAddress() + " (+0x"
                        + Long.toHexString(ins.getAddress().subtract(base)).toUpperCase()
                        + ") " + s + "  fn="
                        + (f != null ? f.getName() + " at +0x"
                            + Long.toHexString(f.getEntryPoint().subtract(base)).toUpperCase()
                          : "NONE"));
                    hits++;
                    break;
                }
            }
            if (hits > 120) { println("(cap)"); return; }
        }
        println("hits: " + hits);
    }
}
