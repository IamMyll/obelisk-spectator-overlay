// Enumerate RTTI/vftable symbols, filter by keyword, and name the classes
// behind known-good vtable RVAs. Args: <keyword1,keyword2,...> (case-insens.)
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolIterator;

public class ListClasses extends GhidraScript {

    static final long[] KNOWN_VTABLES = {
        0x4789AF0L,  // playerRecordVtable (HUD economy record)
        0x472EB28L,  // viewed-player age widget
        0x46FA998L,  // per-player age object (player number at +0x8, age +0x20)
    };

    @Override
    public void run() throws Exception {
        String joined = String.join(",", getScriptArgs());
        String[] keywords = (joined.isEmpty()
            ? "stat,track,timeline,sample,score,gather" : joined)
            .toLowerCase().split(",");
        Address base = currentProgram.getImageBase();

        println("== Known vtable classes ==");
        for (long rva : KNOWN_VTABLES) {
            Address a = base.add(rva);
            Symbol[] syms = currentProgram.getSymbolTable().getSymbols(a);
            StringBuilder sb = new StringBuilder();
            for (Symbol s : syms) {
                sb.append(s.getName(true)).append("  ");
            }
            println(String.format("+0x%X : %s", rva,
                sb.length() == 0 ? "(no symbol)" : sb.toString()));
        }

        println("");
        println("== vftable symbols matching keywords ==");
        int total = 0, matched = 0;
        SymbolIterator it = currentProgram.getSymbolTable().getSymbolIterator("*vftable*", false);
        while (it.hasNext() && !monitor.isCancelled()) {
            Symbol s = it.next();
            total++;
            String full = s.getName(true);
            String lower = full.toLowerCase();
            for (String k : keywords) {
                if (lower.contains(k)) {
                    long rva = s.getAddress().subtract(base);
                    println(String.format("+0x%X : %s", rva, full));
                    matched++;
                    break;
                }
            }
        }
        println("vftable symbols scanned: " + total + ", matched: " + matched);
    }
}
