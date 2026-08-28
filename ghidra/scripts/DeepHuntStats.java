// Deep-hunt continuation (docs/retold-findings.md): trace the live per-player
// stats container that feeds the singleton sampler.
//
// The singleton stats class has its vtable at AoMRT_s.exe+0x46A7050 and holds
// the sampled gathered quad (f32 [gold][wood][food][favor]) at head+0x2B0.
// This script collects every function that could be the sampler or touch the
// per-player container -- vtable methods, constructors (vtable xrefs), and
// xref'ers of the statics found by the live pointer scan -- decompiles them,
// and writes a markdown report flagging functions that mention the offsets of
// interest (0x2B0 quad, blob +0x37C / +0x210, hub stride 0x1A40, postgame
// row offsets 0x248/0x500/0x150).
//
// Usage (headless):
//   analyzeHeadless <projDir> obelisk -process AoMRT_s.exe -noanalysis -readOnly
//     -scriptPath <thisDir> -postScript DeepHuntStats.java <reportOutPath>
//
// @category Obelisk

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceIterator;
import ghidra.program.model.symbol.Symbol;

import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public class DeepHuntStats extends GhidraScript {

    static final long VTABLE_RVA = 0x46A7050L;

    // Statics that point at (objects pointing at) the singleton, from the live
    // pointer scan, plus the two postgame-route statics whose writers are the
    // other road to the live container.
    static final long[] STATIC_RVAS = {
        0x53E5330L,                          // -> manager, +0x428 -> singleton inner head+0x50
        0x5147D18L, 0x5147D28L, 0x5147D30L,  // offsets 0x28/0xB8/0xB4
        0x551EFA0L,                          // offset 0x140
        0x5144210L, 0x5144218L, 0x5144220L, 0x5144228L, 0x5144230L,
        0x5144238L, 0x5144240L, 0x5144248L, 0x5144250L, 0x5144258L,
        0x5144260L, 0x5144268L, 0x5144270L,  // cluster, offsets 0xB88..0xBA4
        0x5490210L,                          // postgame statsTracker singleton-style copy
        0x5DA4860L,                          // postgame array route -> +0x248 -> +0x500
    };

    // Substrings hunted for in the decompiled C. Hex is how the decompiler
    // renders displacements; a few decimal forms are included as a fallback.
    static final String[] NEEDLES = {
        "0x2b0", "0x2b4", "0x2b8", "0x2bc",  // sampled quad at singleton head
        "0x37c",                             // exclusive-convention quad in the blob
        "0x1a40",                            // per-player hub row stride
        "0x248", "0x500", "0x150",           // postgame array route / row stride
        "688,", "688)", "[688]",             // 0x2B0 decimal, common renderings
    };

    static final int VTABLE_MAX_SLOTS = 128;
    static final int DECOMPILE_TIMEOUT_S = 120;

    private final Map<Function, String> candidates = new LinkedHashMap<>();

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0
            ? getScriptArgs()[0]
            : "deep-hunt-report.md";

        Address base = currentProgram.getImageBase();
        println("Image base: " + base);

        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            out.println("# Deep-hunt report — singleton stats sampler");
            out.println();
            out.println("Build " + currentProgram.getName()
                + ", image base `" + base + "`.");
            out.println("Module offsets below are RVAs (`AoMRT_s.exe+X`).");
            out.println();

            List<Address> methods = dumpVtable(out, base);
            collectVtableMethods(methods);
            collectVtableXrefs(out, base);
            collectStaticXrefs(out, base);
            decompileCandidates(out, base);
        }
        println("Report written to " + outPath);
    }

    private String rva(Address base, Address a) {
        return String.format("+0x%X", a.subtract(base));
    }

    // ---- Phase A: dump the vtable ------------------------------------------

    private List<Address> dumpVtable(PrintWriter out, Address base) throws Exception {
        Address vt = base.add(VTABLE_RVA);
        out.println("## Vtable at `" + rva(base, vt) + "` (" + vt + ")");
        out.println();
        out.println("| slot | vtable addr | target | RVA | function |");
        out.println("| --- | --- | --- | --- | --- |");

        List<Address> methods = new ArrayList<>();
        for (int i = 0; i < VTABLE_MAX_SLOTS; i++) {
            Address slot = vt.add(i * 8L);
            long raw;
            try {
                raw = getLong(slot);
            } catch (Exception e) {
                break;
            }
            Address target;
            try {
                target = toAddr(raw);
            } catch (Exception e) {
                break;
            }
            MemoryBlock blk = currentProgram.getMemory().getBlock(target);
            if (blk == null || !blk.isExecute()) {
                out.println();
                out.println("Stopped at slot " + i + ": `"
                    + String.format("0x%X", raw) + "` is not executable.");
                break;
            }
            // A label on a later slot means another vtable begins there.
            if (i > 0) {
                Symbol s = getSymbolAt(slot);
                if (s != null && !s.isDynamic()) {
                    out.println();
                    out.println("Stopped at slot " + i + ": symbol `"
                        + s.getName() + "` marks a new table.");
                    break;
                }
            }
            Function f = getFunctionContaining(target);
            out.println("| " + i + " | " + rva(base, slot) + " | " + target
                + " | " + rva(base, target) + " | "
                + (f == null ? "(no function)" : f.getName()) + " |");
            methods.add(target);
        }
        out.println();
        return methods;
    }

    private void collectVtableMethods(List<Address> methods) {
        for (int i = 0; i < methods.size(); i++) {
            Function f = getFunctionContaining(methods.get(i));
            if (f != null) {
                candidates.merge(f, "vtable slot " + i, (a, b) -> a + "; " + b);
            }
        }
    }

    // ---- Phase B: constructors (xrefs to the vtable address) ---------------

    private void collectVtableXrefs(PrintWriter out, Address base) {
        Address vt = base.add(VTABLE_RVA);
        out.println("## Xrefs to the vtable (constructors/destructors)");
        out.println();
        int n = 0;
        ReferenceIterator it = currentProgram.getReferenceManager().getReferencesTo(vt);
        while (it.hasNext()) {
            Reference r = it.next();
            Address from = r.getFromAddress();
            Function f = getFunctionContaining(from);
            out.println("- from " + from + " (" + rva(base, from) + ") in "
                + (f == null ? "(no function)" : "`" + f.getName() + "` at "
                + rva(base, f.getEntryPoint())));
            if (f != null) {
                candidates.merge(f, "vtable xref", (a, b) -> a.contains(b) ? a : a + "; " + b);
            }
            n++;
        }
        if (n == 0) {
            out.println("*(none — vtable address never referenced from code?)*");
        }
        out.println();
    }

    // ---- Phase C: functions referencing the statics ------------------------

    private void collectStaticXrefs(PrintWriter out, Address base) {
        out.println("## Xrefs to the pointer-scan statics");
        out.println();
        for (long rva : STATIC_RVAS) {
            Address a = base.add(rva);
            Symbol sym = getSymbolAt(a);
            out.println("### Static `" + String.format("+0x%X", rva) + "` (" + a
                + (sym != null ? ", `" + sym.getName() + "`" : "") + ")");
            out.println();
            int n = 0;
            ReferenceIterator it = currentProgram.getReferenceManager().getReferencesTo(a);
            while (it.hasNext()) {
                Reference r = it.next();
                Address from = r.getFromAddress();
                Function f = getFunctionContaining(from);
                out.println("- " + r.getReferenceType() + " from " + from + " ("
                    + rva(base, from) + ") in "
                    + (f == null ? "(no function)" : "`" + f.getName() + "` at "
                    + rva(base, f.getEntryPoint())));
                if (f != null) {
                    String tag = "static " + String.format("+0x%X", rva);
                    candidates.merge(f, tag, (x, y) -> x.contains(y) ? x : x + "; " + y);
                }
                n++;
            }
            if (n == 0) {
                out.println("*(no references)*");
            }
            out.println();
        }
    }

    // ---- Phase D: decompile everything, flag needle hits -------------------

    private void decompileCandidates(PrintWriter out, Address base) {
        out.println("## Candidate functions (" + candidates.size() + ")");
        out.println();

        DecompInterface ifc = new DecompInterface();
        ifc.setOptions(new DecompileOptions());
        ifc.toggleCCode(true);
        if (!ifc.openProgram(currentProgram)) {
            out.println("**Decompiler failed to open program: "
                + ifc.getLastMessage() + "**");
            return;
        }

        List<String> flagged = new ArrayList<>();
        StringBuilder bodies = new StringBuilder();

        int idx = 0;
        for (Map.Entry<Function, String> e : candidates.entrySet()) {
            idx++;
            Function f = e.getKey();
            String label = f.getName() + " at " + rva(base, f.getEntryPoint());
            println("[" + idx + "/" + candidates.size() + "] decompiling " + label);

            String c;
            DecompileResults res = ifc.decompileFunction(f, DECOMPILE_TIMEOUT_S, monitor);
            if (res != null && res.decompileCompleted()) {
                c = res.getDecompiledFunction().getC();
            } else {
                c = "/* decompile FAILED: "
                    + (res == null ? "null result" : res.getErrorMessage()) + " */";
            }

            String lower = c.toLowerCase();
            List<String> hits = new ArrayList<>();
            for (String needle : NEEDLES) {
                if (lower.contains(needle)) {
                    hits.add(needle);
                }
            }
            if (!hits.isEmpty()) {
                flagged.add("`" + label + "` (" + e.getValue() + ") — hits: "
                    + String.join(", ", hits));
            }

            bodies.append("### ")
                  .append(hits.isEmpty() ? "" : "⚑ ")
                  .append('`').append(label).append('`')
                  .append(" — ").append(e.getValue()).append('\n');
            if (!hits.isEmpty()) {
                bodies.append("Needle hits: ").append(String.join(", ", hits)).append('\n');
            }
            bodies.append("\n```c\n").append(c).append("```\n\n");
        }
        ifc.dispose();

        out.println("### Flagged (mention an offset of interest)");
        out.println();
        if (flagged.isEmpty()) {
            out.println("*(none)*");
        } else {
            for (String s : flagged) {
                out.println("- " + s);
            }
        }
        out.println();
        out.println("## Decompiled bodies");
        out.println();
        out.print(bodies);
    }
}
