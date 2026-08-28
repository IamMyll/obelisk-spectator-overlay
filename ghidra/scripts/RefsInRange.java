// List every address inside [fromVA, toVA) that has incoming references,
// with the referencing functions. Args: <fromVaHex> <toVaHex>
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceManager;

import java.util.Iterator;

public class RefsInRange extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        Address from = toAddr(Long.parseLong(args[0], 16));
        Address to = toAddr(Long.parseLong(args[1], 16));
        Address base = currentProgram.getImageBase();
        ReferenceManager rm = currentProgram.getReferenceManager();

        AddressSet set = new AddressSet(from, to);
        Iterator<Address> it = rm.getReferenceDestinationIterator(set, true);
        int n = 0;
        while (it.hasNext() && !monitor.isCancelled()) {
            Address dest = it.next();
            StringBuilder sb = new StringBuilder();
            for (Reference r : rm.getReferencesTo(dest)) {
                Function f = getFunctionContaining(r.getFromAddress());
                sb.append(" <- ").append(r.getReferenceType()).append(" ")
                  .append(f != null ? f.getName() : r.getFromAddress().toString());
                if (sb.length() > 300) break;
            }
            Data d = getDataContaining(dest);
            String val = (d != null && d.hasStringValue())
                ? " \"" + d.getValue() + "\"" : "";
            println("+0x" + Long.toHexString(dest.subtract(base)).toUpperCase()
                + val + sb);
            n++;
            if (n > 150) { println("(cap)"); return; }
        }
        println("destinations with refs: " + n);
    }
}
