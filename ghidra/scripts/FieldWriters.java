// Find the code that WRITES a set of struct fields, given only their offsets.
//
// Scans every instruction for memory operands of the form [reg + disp] whose
// disp is one of the requested offsets, keyed by (function, base register) so
// that a function touching several of the offsets through the SAME register is
// ranked first -- that pairing is what distinguishes a real writer of one
// object from the noise of two unrelated fields that happen to share offsets.
//
// Args: <outPath> <offHex> [offHex...]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.lang.Register;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.scalar.Scalar;
import ghidra.program.model.symbol.RefType;

import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

public class FieldWriters extends GhidraScript {

    static class Site {
        Function fn;
        String reg;
        TreeSet<Long> writes = new TreeSet<>();
        TreeSet<Long> reads = new TreeSet<>();
        List<String> samples = new ArrayList<>();
    }

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = args[0];
        TreeSet<Long> targets = new TreeSet<>();
        for (int i = 1; i < args.length; i++) {
            String s = args[i].toLowerCase().startsWith("0x") ? args[i].substring(2) : args[i];
            targets.add(Long.parseLong(s, 16));
        }
        println("targets: " + targets);

        Address base = currentProgram.getImageBase();
        Map<String, Site> sites = new LinkedHashMap<>();

        long n = 0;
        InstructionIterator it = currentProgram.getListing().getInstructions(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Instruction ins = it.next();
            n++;
            if ((n % 2000000) == 0) println(n + " instructions scanned...");
            int ops = ins.getNumOperands();
            for (int op = 0; op < ops; op++) {
                Register reg = null;
                Scalar sc = null;
                int regs = 0;
                for (Object o : ins.getOpObjects(op)) {
                    if (o instanceof Register) { reg = (Register) o; regs++; }
                    else if (o instanceof Scalar) sc = (Scalar) o;
                }
                // [reg + disp] only -- an index register means an array, not a field
                if (reg == null || sc == null || regs != 1) continue;
                long v = sc.getUnsignedValue();
                if (!targets.contains(v)) continue;

                Function f = getFunctionContaining(ins.getAddress());
                if (f == null) continue;
                RefType rt = ins.getOperandRefType(op);
                boolean isWrite = rt != null && rt.isWrite();

                String key = f.getEntryPoint() + "|" + reg.getName();
                Site s = sites.get(key);
                if (s == null) {
                    s = new Site();
                    s.fn = f;
                    s.reg = reg.getName();
                    sites.put(key, s);
                }
                if (isWrite) s.writes.add(v); else s.reads.add(v);
                if (s.samples.size() < 16) {
                    s.samples.add(ins.getAddress() + "  " + ins + (isWrite ? "   [W]" : ""));
                }
            }
        }
        println("scanned " + n + " instructions; " + sites.size() + " (function, register) sites");

        List<Site> ranked = new ArrayList<>(sites.values());
        ranked.sort((a, b) -> {
            int c = Integer.compare(b.writes.size(), a.writes.size());
            if (c != 0) return c;
            return Integer.compare(b.writes.size() + b.reads.size(),
                                   a.writes.size() + a.reads.size());
        });

        try (PrintWriter out = new PrintWriter(outPath, "UTF-8")) {
            out.println("# Field writers for " + hexList(targets));
            out.println();
            out.println("Sites are keyed by (function, base register); a site that "
                + "WRITES several of the requested offsets through one register is "
                + "writing one object.");
            out.println();

            emit(out, base, ranked, "Writes ALL requested offsets", targets.size(), true);
            if (targets.size() > 2) {
                emit(out, base, ranked, "Writes at least 2", 2, true);
            }
            emit(out, base, ranked, "Writes at least 1 (capped at 60)", 1, true);
        }
        println("Report written to " + outPath);
    }

    private String hexList(TreeSet<Long> t) {
        StringBuilder sb = new StringBuilder();
        for (long v : t) sb.append(String.format("+0x%X ", v));
        return sb.toString().trim();
    }

    private void emit(PrintWriter out, Address base, List<Site> ranked,
            String title, int minWrites, boolean cap) {
        out.println("## " + title);
        out.println();
        int shown = 0;
        for (Site s : ranked) {
            if (s.writes.size() < minWrites) continue;
            if (cap && minWrites == 1 && shown >= 60) break;
            if (minWrites > 1 && shown >= 60) break;
            out.println("### `" + s.fn.getName() + "` at +0x"
                + Long.toHexString(s.fn.getEntryPoint().subtract(base)).toUpperCase()
                + "  via " + s.reg);
            out.println();
            out.println("writes " + hexList(s.writes)
                + (s.reads.isEmpty() ? "" : " | reads " + hexList(s.reads)));
            out.println();
            for (String x : s.samples) out.println("    " + x);
            out.println();
            shown++;
        }
        if (shown == 0) out.println("*(none)*");
        out.println();
    }
}
