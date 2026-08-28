// Decompile every function whose entry lies in [fromVA, toVA) and write all
// bodies to a report. Args: <outPath> <fromVaHex> <toVaHex>
// @category Obelisk

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.FunctionIterator;

import java.io.PrintWriter;

public class RegionSurvey extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        long from = Long.parseLong(args[1], 16);
        long to = Long.parseLong(args[2], 16);
        Address base = currentProgram.getImageBase();

        DecompInterface ifc = new DecompInterface();
        ifc.setOptions(new DecompileOptions());
        ifc.toggleCCode(true);
        ifc.openProgram(currentProgram);

        int n = 0;
        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            FunctionIterator it = currentProgram.getFunctionManager()
                .getFunctions(toAddr(from), true);
            while (it.hasNext() && !monitor.isCancelled()) {
                Function f = it.next();
                if (f.getEntryPoint().getOffset() >= to) break;
                n++;
                long rva = f.getEntryPoint().subtract(base);
                long size = f.getBody().getNumAddresses();
                println("decompiling " + f.getName() + " size 0x"
                    + Long.toHexString(size));
                out.println("## `" + f.getName() + "` at +0x"
                    + Long.toHexString(rva).toUpperCase()
                    + " (size 0x" + Long.toHexString(size).toUpperCase() + ")");
                out.println();
                DecompileResults res = ifc.decompileFunction(f, 60, monitor);
                String c = (res != null && res.decompileCompleted())
                    ? res.getDecompiledFunction().getC()
                    : "/* decompile failed */";
                out.println("```c");
                out.print(c);
                out.println("```");
                out.println();
            }
        }
        ifc.dispose();
        println("Decompiled " + n + " functions. Report: " + outPath);
    }
}
