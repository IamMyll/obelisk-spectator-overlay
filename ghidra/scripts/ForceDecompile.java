// Disassemble at an address the analysis pass never reached, create a
// function there and decompile it — in memory only, so a -readOnly run
// discards the change. Args: <vaHex> [maxInstr]
// @category Obelisk

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;

public class ForceDecompile extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        Address addr = toAddr(Long.parseLong(args[0], 16));
        int max = args.length > 1 ? Integer.parseInt(args[1]) : 200;
        Address base = currentProgram.getImageBase();
        println(String.format("force-decompile at %s (+0x%X)", addr, addr.subtract(base)));

        DisassembleCommand cmd = new DisassembleCommand(addr, null, true);
        cmd.applyTo(currentProgram, monitor);

        Instruction ins = getInstructionAt(addr);
        int n = 0;
        while (ins != null && n < max) {
            println(String.format("  %s  %s", ins.getAddress(), ins.toString()));
            if (ins.getMnemonicString().equalsIgnoreCase("RET")) break;
            ins = ins.getNext();
            n++;
        }

        Function f = getFunctionAt(addr);
        if (f == null) f = createFunction(addr, "FUN_forced_" + Long.toHexString(addr.getOffset()));
        if (f == null) {
            println("could not create a function at " + addr);
            return;
        }
        DecompInterface ifc = new DecompInterface();
        ifc.setOptions(new DecompileOptions());
        ifc.toggleCCode(true);
        ifc.openProgram(currentProgram);
        DecompileResults r = ifc.decompileFunction(f, 120, monitor);
        if (r != null && r.decompileCompleted()) {
            println("```c");
            println(r.getDecompiledFunction().getC());
            println("```");
        } else {
            println("decompile failed: " + (r == null ? "null" : r.getErrorMessage()));
        }
        ifc.dispose();
    }
}
