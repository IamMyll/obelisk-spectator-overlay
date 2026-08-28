// Sanity-check that the imported AoMRT_s.exe matches build 100.19.17020.0
// before trusting any RVA from docs/retold-findings.md. Prints program
// metadata, memory blocks, and probes known-good statics for references.
// @category Obelisk

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceIterator;

public class VerifyBuild extends GhidraScript {

    static final long[] PROBES = {
        0x53E5500L,  // gameRoot — best-tested static we have
        0x5496BF8L,  // match clock, AoB-anchored to a movsxd read
        0x5496C7CL,  // the clock's twin 0x84 later
        0x4789AF0L,  // playerRecordVtable — must hold code pointers
        0x472EB28L,  // viewed-player age widget vtable
        0x46FA998L,  // per-player age object vtable
        0x46A7050L,  // singleton stats vtable (the one that failed)
    };

    @Override
    public void run() throws Exception {
        println("Executable path: " + currentProgram.getExecutablePath());
        println("Format: " + currentProgram.getExecutableFormat());
        println("MD5: " + currentProgram.getExecutableMD5());
        println("SHA256: " + currentProgram.getExecutableSHA256());
        println("Compiler: " + currentProgram.getCompiler());
        println("Image base: " + currentProgram.getImageBase());
        println("Metadata: " + currentProgram.getMetadata());
        println("");
        println("Memory blocks:");
        for (MemoryBlock b : currentProgram.getMemory().getBlocks()) {
            println(String.format("  %-10s %s..%s  init=%b exec=%b",
                b.getName(), b.getStart(), b.getEnd(), b.isInitialized(), b.isExecute()));
        }
        println("");
        Address base = currentProgram.getImageBase();
        for (long rva : PROBES) {
            Address a = base.add(rva);
            MemoryBlock blk = currentProgram.getMemory().getBlock(a);
            long q = 0;
            boolean readable = true;
            try {
                q = getLong(a);
            } catch (Exception e) {
                readable = false;
            }
            int refs = 0;
            String firstRef = "";
            ReferenceIterator it = currentProgram.getReferenceManager().getReferencesTo(a);
            while (it.hasNext()) {
                Reference r = it.next();
                if (refs == 0) {
                    Function f = getFunctionContaining(r.getFromAddress());
                    firstRef = " first: " + r.getReferenceType() + " from "
                        + r.getFromAddress()
                        + (f != null ? " in " + f.getName() : "");
                }
                refs++;
            }
            println(String.format("+0x%X  block=%s  qword=%s  refs=%d%s",
                rva,
                blk == null ? "(none)" : blk.getName(),
                readable ? String.format("0x%016X", q) : "(unreadable)",
                refs, firstRef));
        }
    }
}
