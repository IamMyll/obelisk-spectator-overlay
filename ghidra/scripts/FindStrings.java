// Search defined strings (ascii + utf16) for keywords and list referencing
// functions. Args: <keyword>[,<keyword>...] then optional maxRefsPerString.
// Keywords are matched case-insensitively as substrings.
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.DataIterator;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceIterator;

public class FindStrings extends GhidraScript {
    @Override
    public void run() throws Exception {
        String joined = String.join(",", getScriptArgs());
        if (joined.isEmpty()) {
            println("usage: FindStrings.java kw1,kw2,...");
            return;
        }
        String[] keywords = joined.toLowerCase().split(",");
        Address base = currentProgram.getImageBase();

        int matches = 0;
        DataIterator it = currentProgram.getListing().getDefinedData(true);
        while (it.hasNext() && !monitor.isCancelled()) {
            Data d = it.next();
            if (!d.hasStringValue()) continue;
            Object v = d.getValue();
            if (!(v instanceof String)) continue;
            String s = (String) v;
            if (s.length() > 200) continue;
            String lower = s.toLowerCase();
            boolean hit = false;
            for (String k : keywords) {
                if (lower.contains(k)) { hit = true; break; }
            }
            if (!hit) continue;
            matches++;
            StringBuilder refs = new StringBuilder();
            int n = 0;
            ReferenceIterator rit =
                currentProgram.getReferenceManager().getReferencesTo(d.getAddress());
            while (rit.hasNext() && n < 8) {
                Reference r = rit.next();
                Function f = getFunctionContaining(r.getFromAddress());
                refs.append(" <- ").append(f != null
                    ? f.getName() + "+0x"
                        + Long.toHexString(r.getFromAddress().subtract(f.getEntryPoint()))
                    : r.getFromAddress().toString());
                n++;
            }
            println(String.format("+0x%X \"%s\"%s",
                d.getAddress().subtract(base), s.replace("\n", "\\n"), refs));
            if (matches > 400) {
                println("(too many matches, stopping)");
                break;
            }
        }
        println("matches: " + matches);
    }
}
