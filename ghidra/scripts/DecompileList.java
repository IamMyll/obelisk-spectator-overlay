// Decompile a list of functions (by VA hex, e.g. 1417147d0) and list each
// function's callers. Args: <outPath> <vaHex> [vaHex...]
// @category Obelisk

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceIterator;

import java.io.PrintWriter;

public class DecompileList extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        Address base = currentProgram.getImageBase();

        DecompInterface ifc = new DecompInterface();
        ifc.setOptions(new DecompileOptions());
        ifc.toggleCCode(true);
        ifc.openProgram(currentProgram);

        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            for (int i = 1; i < args.length; i++) {
                Address a = toAddr(Long.parseLong(args[i], 16));
                Function f = getFunctionContaining(a);
                if (f == null) {
                    out.println("## " + a + " — NO FUNCTION");
                    continue;
                }
                long rva = f.getEntryPoint().subtract(base);
                println("decompiling " + f.getName());
                out.println("## `" + f.getName() + "` at +0x"
                    + Long.toHexString(rva).toUpperCase());
                out.println();
                out.println("Callers:");
                int n = 0;
                ReferenceIterator it = currentProgram.getReferenceManager()
                    .getReferencesTo(f.getEntryPoint());
                while (it.hasNext() && n < 30) {
                    Reference r = it.next();
                    if (!r.getReferenceType().isCall() && !r.getReferenceType().isData()) {
                        continue;
                    }
                    Function cf = getFunctionContaining(r.getFromAddress());
                    out.println("- " + r.getReferenceType() + " from "
                        + r.getFromAddress() + " (+0x"
                        + Long.toHexString(r.getFromAddress().subtract(base)).toUpperCase()
                        + ")" + (cf != null ? " in `" + cf.getName() + "`" : ""));
                    n++;
                }
                if (n == 0) out.println("- (none)");
                out.println();
                DecompileResults res = ifc.decompileFunction(f, 120, monitor);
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
        println("Report written to " + outPath);
    }
}
