//! Pointer-chain walking. Memory is read through an
//! injected closure so this is fully unit-testable with a mock address space.

#[derive(Debug, PartialEq)]
pub struct ChainError {
    /// Which offset step failed (0-based).
    pub step: usize,
    /// The address whose dereference failed.
    pub at: u64,
}

/// Walk a pointer chain starting from `base`.
///
/// Semantics (matching the TS `PointerChain` schema):
///   addr = base
///   for each (i, off) in offsets:
///       addr += off
///       if not last step:            addr = read_u64(addr)   // deref intermediate
///       else if !final_is_address:   addr = read_u64(addr)   // deref final too
///
/// So with `final_is_address == true`, the returned address is where the value
/// lives (add the last offset but don't dereference it).
pub fn resolve_chain<R>(
    base: u64,
    offsets: &[i64],
    final_is_address: bool,
    read_u64: R,
) -> Result<u64, ChainError>
where
    R: Fn(u64) -> Option<u64>,
{
    let mut addr = base;
    let n = offsets.len();
    for (i, off) in offsets.iter().enumerate() {
        addr = (addr as i64).wrapping_add(*off) as u64;
        let is_last = i + 1 == n;
        let deref = !is_last || !final_is_address;
        if deref {
            match read_u64(addr) {
                // A null pointer is a dead chain, not an address. Without
                // this, a chain whose final slot went null "resolved" to 0x0
                // and every read through it silently failed.
                Some(0) => return Err(ChainError { step: i, at: addr }),
                Some(v) => addr = v,
                None => return Err(ChainError { step: i, at: addr }),
            }
        }
    }
    Ok(addr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn mem(pairs: &[(u64, u64)]) -> impl Fn(u64) -> Option<u64> + '_ {
        let map: HashMap<u64, u64> = pairs.iter().copied().collect();
        move |addr| map.get(&addr).copied()
    }

    #[test]
    fn a_null_pointer_fails_the_chain() {
        // A dead chain's final slot reads 0; that must be an error, not a
        // "resolved" address of 0x0 that every later read silently fails at.
        let read = mem(&[(0x1000, 0)]);
        let err = resolve_chain(0x1000, &[0x0], false, read).unwrap_err();
        assert_eq!(err.at, 0x1000);
    }

    #[test]
    fn single_offset_final_is_address() {
        // base=0x1000, offset 0x10, final address → returns 0x1010 (no deref).
        let r = resolve_chain(0x1000, &[0x10], true, mem(&[]));
        assert_eq!(r, Ok(0x1010));
    }

    #[test]
    fn single_offset_deref_final() {
        // base+0 dereferenced → 0xBEEF.
        let r = resolve_chain(0x1000, &[0x0], false, mem(&[(0x1000, 0xBEEF)]));
        assert_eq!(r, Ok(0xBEEF));
    }

    #[test]
    fn multi_hop_chain() {
        // [[base+0x8]+0x10]+0x4 (final is address)
        // base+0x8 = 0x1008 → 0x2000 ; 0x2000+0x10=0x2010 → 0x3000 ; +0x4 = 0x3004
        let r = resolve_chain(
            0x1000,
            &[0x8, 0x10, 0x4],
            true,
            mem(&[(0x1008, 0x2000), (0x2010, 0x3000)]),
        );
        assert_eq!(r, Ok(0x3004));
    }

    #[test]
    fn reports_failed_step() {
        // Second deref has no mapping → error at step 1.
        let r = resolve_chain(0x1000, &[0x8, 0x10], true, mem(&[(0x1008, 0x2000)]));
        // step 0 derefs 0x1008→0x2000; step 1 is last with final_is_address → no deref.
        assert_eq!(r, Ok(0x2010));

        let r2 = resolve_chain(0x1000, &[0x8, 0x10], false, mem(&[(0x1008, 0x2000)]));
        assert_eq!(r2, Err(ChainError { step: 1, at: 0x2010 }));
    }

    #[test]
    fn negative_offsets() {
        let r = resolve_chain(0x1000, &[-0x10], true, mem(&[]));
        assert_eq!(r, Ok(0xFF0));
    }
}
