// Decompile every caller of a given function and report those whose C body
// matches simple filters. Args: <outPath> <calleeVaHex> [mustContain...]
// A caller is reported if its body contains ALL of the mustContain strings
// (case-insensitive). All caller names+RVAs are listed regardless.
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
import java.util.LinkedHashSet;
import java.util.Set;

public class CallerFilter extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        Address callee = toAddr(Long.parseLong(args[1], 16));
        String[] needles = new String[args.length - 2];
        for (int i = 2; i < args.length; i++) {
            needles[i - 2] = args[i].toLowerCase();
        }
        Address base = currentProgram.getImageBase();

        Set<Function> callers = new LinkedHashSet<>();
        ReferenceIterator it = currentProgram.getReferenceManager().getReferencesTo(callee);
        while (it.hasNext()) {
            Reference r = it.next();
            Function f = getFunctionContaining(r.getFromAddress());
            if (f != null) callers.add(f);
        }
        println("callers: " + callers.size());

        DecompInterface ifc = new DecompInterface();
        ifc.setOptions(new DecompileOptions());
        ifc.toggleCCode(true);
        ifc.openProgram(currentProgram);

        int matched = 0, i = 0;
        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            for (Function f : callers) {
                i++;
                if ((i % 25) == 0) println(i + "/" + callers.size() + "...");
                DecompileResults res = ifc.decompileFunction(f, 60, monitor);
                if (res == null || !res.decompileCompleted()) continue;
                String c = res.getDecompiledFunction().getC();
                String lower = c.toLowerCase();
                boolean ok = true;
                for (String n : needles) {
                    if (!lower.contains(n)) { ok = false; break; }
                }
                if (!ok) continue;
                matched++;
                out.println("## `" + f.getName() + "` at +0x"
                    + Long.toHexString(f.getEntryPoint().subtract(base)).toUpperCase());
                out.println();
                out.println("```c");
                out.print(c);
                out.println("```");
                out.println();
            }
        }
        ifc.dispose();
        println("matched " + matched + " of " + callers.size()
            + " callers. Report: " + outPath);
    }
}
