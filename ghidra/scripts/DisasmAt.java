// Print instructions around an address, resolving each operand reference to a
// function name or string so a call/registration site can be read directly.
// Args: <vaHex> [instrBefore] [instrAfter]
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.symbol.Reference;

import java.util.ArrayList;
import java.util.List;

public class DisasmAt extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] a = getScriptArgs();
        Address at = toAddr(Long.parseLong(a[0], 16));
        long back = a.length > 1 ? Long.parseLong(a[1], 16) : 0x40;
        long fwd = a.length > 2 ? Long.parseLong(a[2], 16) : 0x40;
        Address base = currentProgram.getImageBase();

        Function f = getFunctionContaining(at);
        println("in function: " + (f == null ? "(none)" : f.getName() + " at +0x"
            + Long.toHexString(f.getEntryPoint().subtract(base)).toUpperCase()));

        // Iterate an explicit address range: chaining getInstructionAfter
        // stops dead at the data islands (jump tables) inside big functions.
        List<Instruction> window = new ArrayList<>();
        ghidra.program.model.address.AddressSet set = new ghidra.program.model.address.AddressSet(
            at.subtract(back), at.add(fwd));
        ghidra.program.model.listing.InstructionIterator ii =
            currentProgram.getListing().getInstructions(set, true);
        while (ii.hasNext()) {
            window.add(ii.next());
        }
        if (window.isEmpty()) {
            println("(no instructions in the window — undisassembled?)");
        }

        for (Instruction ins : window) {
            StringBuilder notes = new StringBuilder();
            for (Reference r : ins.getReferencesFrom()) {
                Address to = r.getToAddress();
                if (!to.getAddressSpace().equals(base.getAddressSpace())) continue;
                Function tf = getFunctionAt(to);
                if (tf != null) {
                    notes.append("  -> fn ").append(tf.getName()).append(" (+0x")
                        .append(Long.toHexString(to.subtract(base)).toUpperCase()).append(")");
                    continue;
                }
                Data d = getDataAt(to);
                if (d != null && d.hasStringValue()) {
                    notes.append("  -> \"").append(d.getValue()).append('"');
                    continue;
                }
                if (r.getReferenceType().isData()) {
                    notes.append("  -> data +0x")
                        .append(Long.toHexString(to.subtract(base)).toUpperCase());
                }
            }
            println(String.format("%s%s  %-44s%s",
                ins.getAddress().equals(at) ? "> " : "  ",
                ins.getAddress(), ins, notes));
        }
    }
}
