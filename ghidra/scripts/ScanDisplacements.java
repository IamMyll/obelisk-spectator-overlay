// Whole-image scan for instructions using displacement/immediate values that
// match the live-stats structures (docs/retold-findings.md deep-hunt plan):
//   singleton sampled quad: head+0x2B0..0x2BC (f32 [gold][wood][food][favor])
//   live blob quads:        +0x37C.. (start-exclusive), +0x210.. (inclusive)
//   postgame array route:   root+0x248 -> +0x500, row stride 0x150
// Groups hits by function and ranks functions that hit several offsets of one
// group -- those are sampler / postgame-builder candidates.
// Args: <reportOutPath>
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;

import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

public class ScanDisplacements extends GhidraScript {

    static final long[] HEAD_QUAD = {0x2B0, 0x2B4, 0x2B8, 0x2BC};
    static final long[] BLOB_EXCL = {0x37C, 0x380, 0x384, 0x388};
    static final long[] BLOB_INCL = {0x210, 0x214, 0x218, 0x21C};
    static final long[] POSTGAME  = {0x248, 0x500, 0x150};

    static class FnHits {
        Set<Long> values = new TreeSet<>();
        List<String> samples = new ArrayList<>();
        int count = 0;
    }

    @Override
    public void run() throws Exception {
        String outPath = getScriptArgs().length > 0
            ? getScriptArgs()[0] : "scan-displacements.md";

        Set<Long> targets = new HashSet<>();
        for (long v : HEAD_QUAD) targets.add(v);
        for (long v : BLOB_EXCL) targets.add(v);
        for (long v : BLOB_INCL) targets.add(v);
        for (long v : POSTGAME) targets.add(v);

        Address base = currentProgram.getImageBase();
        Map<Function, FnHits> byFn = new LinkedHashMap<>();

        long n = 0;
        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            n++;
            if ((n % 1000000) == 0) println(n + " instructions scanned...");
            int ops = ins.getNumOperands();
            for (int op = 0; op < ops; op++) {
                for (Object o : ins.getOpObjects(op)) {
                    if (!(o instanceof Scalar)) continue;
                    long v = ((Scalar) o).getUnsignedValue();
                    if (!targets.contains(v)) continue;
                    Function f = getFunctionContaining(ins.getAddress());
                    if (f == null) continue;
                    FnHits h = byFn.computeIfAbsent(f, k -> new FnHits());
                    h.values.add(v);
                    h.count++;
                    if (h.samples.size() < 12) {
                        h.samples.add(ins.getAddress() + "  " + ins);
                    }
                }
            }
        }
        println("Scanned " + n + " instructions; " + byFn.size()
            + " functions with hits.");

        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            out.println("# Displacement scan — live-stats structure offsets");
            out.println();
            emitGroup(out, base, byFn, "Singleton head quad 0x2B0..0x2BC (>=3 distinct)",
                HEAD_QUAD, 3);
            emitGroup(out, base, byFn, "Blob exclusive quad 0x37C..0x388 (>=3 distinct)",
                BLOB_EXCL, 3);
            emitGroup(out, base, byFn, "Blob inclusive quad 0x210..0x21C (>=3 distinct)",
                BLOB_INCL, 3);
            emitPostgame(out, base, byFn);
        }
        println("Report written to " + outPath);
    }

    private void emitGroup(PrintWriter out, Address base, Map<Function, FnHits> byFn,
            String title, long[] group, int minDistinct) {
        out.println("## " + title);
        out.println();
        int shown = 0;
        for (Map.Entry<Function, FnHits> e : byFn.entrySet()) {
            int distinct = 0;
            for (long g : group) {
                if (e.getValue().values.contains(g)) distinct++;
            }
            if (distinct < minDistinct) continue;
            emitFn(out, base, e.getKey(), e.getValue(), distinct + "/" + group.length);
            shown++;
        }
        if (shown == 0) out.println("*(none)*");
        out.println();
    }

    private void emitPostgame(PrintWriter out, Address base, Map<Function, FnHits> byFn) {
        out.println("## Postgame route: functions using BOTH 0x500 and 0x150, or 0x248+0x150");
        out.println();
        int shown = 0;
        for (Map.Entry<Function, FnHits> e : byFn.entrySet()) {
            Set<Long> v = e.getValue().values;
            boolean match = (v.contains(0x500L) && v.contains(0x150L))
                || (v.contains(0x248L) && v.contains(0x150L));
            if (!match) continue;
            emitFn(out, base, e.getKey(), e.getValue(), "postgame combo");
            shown++;
        }
        if (shown == 0) out.println("*(none)*");
        out.println();
    }

    private void emitFn(PrintWriter out, Address base, Function f, FnHits h, String why) {
        StringBuilder vals = new StringBuilder();
        for (long v : h.values) vals.append(String.format("0x%X ", v));
        out.println("### `" + f.getName() + "` at +0x"
            + Long.toHexString(f.getEntryPoint().subtract(base)).toUpperCase()
            + " — " + why);
        out.println();
        out.println("Distinct values: " + vals + " (" + h.count + " hits)");
        out.println();
        for (String s : h.samples) {
            out.println("    " + s);
        }
        out.println();
    }
}
