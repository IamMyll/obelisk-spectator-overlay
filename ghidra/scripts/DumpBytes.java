// Dump a region around an RVA as hex+ASCII, and list refs to the enclosing
// string's start if one is found. Args: <rvaHex> [backHex] [fwdHex]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Data;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceIterator;
import ghidra.program.model.listing.Function;

public class DumpBytes extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] a = getScriptArgs();
        long rva = Long.parseLong(a[0], 16);
        long back = a.length > 1 ? Long.parseLong(a[1], 16) : 0x80;
        long fwd = a.length > 2 ? Long.parseLong(a[2], 16) : 0x80;
        Address base = currentProgram.getImageBase();
        Address start = base.add(rva - back);
        int len = (int) (back + fwd);
        byte[] bytes = new byte[len];
        currentProgram.getMemory().getBytes(start, bytes);
        for (int off = 0; off < len; off += 16) {
            StringBuilder hex = new StringBuilder();
            StringBuilder asc = new StringBuilder();
            for (int i = off; i < Math.min(off + 16, len); i++) {
                hex.append(String.format("%02X ", bytes[i]));
                char c = (char) (bytes[i] & 0xFF);
                asc.append(c >= 0x20 && c < 0x7F ? c : '.');
            }
            println(String.format("+0x%X  %-48s %s", rva - back + off, hex, asc));
        }
        // Defined data at/containing the target
        Data d = getDataContaining(base.add(rva));
        if (d != null) {
            println("Defined data containing target: " + d.getDataType().getName()
                + " at " + d.getAddress() + " value=" + d.getDefaultValueRepresentation());
            int refs = 0;
            ReferenceIterator it =
                currentProgram.getReferenceManager().getReferencesTo(d.getAddress());
            while (it.hasNext() && refs < 20) {
                Reference r = it.next();
                Function f = getFunctionContaining(r.getFromAddress());
                println("  ref " + r.getReferenceType() + " from " + r.getFromAddress()
                    + (f != null ? " in " + f.getName() : ""));
                refs++;
            }
            if (refs == 0) println("  (no refs to data start)");
        } else {
            println("No defined data at target.");
        }
    }
}
