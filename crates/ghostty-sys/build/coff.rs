//! Just enough of the `ar` archive and COFF object formats to repair the
//! MSVC static library: list members by name, find which objects define a
//! symbol externally, and turn such a definition into a local one in place
//! (the byte layout does not change, so the archive is patched as it is).
//!
//! Formats: the `!<arch>` container with GNU/COFF long names (Microsoft PE
//! and COFF specification, "Archive (Library) File Format") and the COFF
//! symbol table ("COFF Symbol Table"). Big-object COFF and short import
//! objects are left alone (Zig writes neither for this library).

use std::ops::Range;

const MAGIC: &[u8; 8] = b"!<arch>\n";
const HEADER_LEN: usize = 60;
const COFF_HEADER_LEN: usize = 20;
const SYMBOL_LEN: usize = 18;
const CLASS_EXTERNAL: u8 = 2;
const CLASS_STATIC: u8 = 3;

/// One archive member: its name as `ar t` prints it and where its bytes are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member {
    pub name: String,
    pub data: Range<usize>,
}

impl Member {
    /// The name without the folders Zig's cache paths put in front.
    pub fn file_name(&self) -> &str {
        self.name.rsplit(['/', '\\']).next().unwrap_or(&self.name)
    }
}

fn field(header: &[u8], at: Range<usize>) -> &str {
    std::str::from_utf8(&header[at]).unwrap_or("").trim_end()
}

/// The archive's members in order, without the linker members (`/`) and the
/// long-name table (`//`), whose names are resolved.
pub fn members(archive: &[u8]) -> Result<Vec<Member>, String> {
    if !archive.starts_with(MAGIC) {
        return Err("not an ar archive".into());
    }
    let mut long_names: &[u8] = &[];
    let mut out = Vec::new();
    let mut at = MAGIC.len();
    while at + HEADER_LEN <= archive.len() {
        let header = &archive[at..at + HEADER_LEN];
        if &header[58..60] != b"`\n" {
            return Err(format!("bad member header at byte {at}"));
        }
        let size: usize = field(header, 48..58).parse().map_err(|_| format!("bad member size at byte {at}"))?;
        let start = at + HEADER_LEN;
        let end = start.checked_add(size).filter(|e| *e <= archive.len()).ok_or_else(|| format!("member at byte {at} runs past the end"))?;
        let raw = field(header, 0..16);
        match raw {
            "//" => long_names = &archive[start..end],
            "/" | "/SYM64/" | "/<ECSYMBOLS>/" => {}
            _ => {
                let name = match raw.strip_prefix('/').and_then(|n| n.parse::<usize>().ok()) {
                    Some(offset) => {
                        let tail = long_names.get(offset..).ok_or_else(|| format!("long name offset {offset} out of range"))?;
                        let len = tail.iter().position(|b| *b == 0 || *b == b'\n').unwrap_or(tail.len());
                        String::from_utf8_lossy(&tail[..len]).trim_end_matches('/').to_owned()
                    }
                    None => raw.trim_end_matches('/').to_owned(),
                };
                out.push(Member { name, data: start..end });
            }
        }
        // Members start on even offsets.
        at = end + (end & 1);
    }
    Ok(out)
}

/// The symbols of a regular COFF object: (record offset, name) per primary
/// record; auxiliary records are skipped. Empty for anything else.
fn symbols(obj: &[u8]) -> Vec<(usize, &[u8])> {
    let u32_at = |at: usize| obj.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize);
    // Big-object COFF and import objects begin with machine 0, sections 0xffff.
    if obj.len() < COFF_HEADER_LEN || obj[..4] == [0, 0, 0xff, 0xff] {
        return Vec::new();
    }
    let (Some(table), Some(count)) = (u32_at(8), u32_at(12)) else { return Vec::new() };
    let Some(strings) = count.checked_mul(SYMBOL_LEN).and_then(|n| n.checked_add(table)) else { return Vec::new() };
    if table == 0 || strings > obj.len() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(count);
    let mut index = 0;
    while index < count {
        let record = table + index * SYMBOL_LEN;
        let short = &obj[record..record + 8];
        let name = if short[..4] == [0; 4] {
            let from = strings + u32_at(record + 4).unwrap_or(0);
            let tail = obj.get(from..).unwrap_or(&[]);
            &tail[..tail.iter().position(|b| *b == 0).unwrap_or(tail.len())]
        } else {
            &short[..short.iter().position(|b| *b == 0).unwrap_or(8)]
        };
        out.push((record, name));
        index += 1 + obj[record + 17] as usize;
    }
    out
}

/// Whether the record at `record` defines its symbol (a section, not
/// undefined/absolute/debug) with external linkage.
fn defines_externally(obj: &[u8], record: usize) -> bool {
    let section = i16::from_le_bytes([obj[record + 12], obj[record + 13]]);
    section > 0 && obj[record + 16] == CLASS_EXTERNAL
}

/// Whether `obj` defines `name` with external linkage.
pub fn exports(obj: &[u8], name: &[u8]) -> bool {
    symbols(obj).into_iter().any(|(record, n)| n == name && defines_externally(obj, record))
}

/// Make `obj`'s external definitions of `name` local (static). Returns how
/// many records changed.
pub fn make_local(obj: &mut [u8], name: &[u8]) -> usize {
    let hits: Vec<usize> = symbols(obj).into_iter().filter(|(record, n)| *n == name && defines_externally(obj, *record)).map(|(record, _)| record).collect();
    for record in &hits {
        obj[record + 16] = CLASS_STATIC;
    }
    hits.len()
}

/// [`make_local`] for every member object of `archive`; returns the names
/// of the members that changed.
pub fn make_local_in_archive(archive: &mut [u8], name: &[u8]) -> Result<Vec<String>, String> {
    let mut changed = Vec::new();
    for member in members(archive)? {
        if make_local(&mut archive[member.data.clone()], name) > 0 {
            changed.push(member.name);
        }
    }
    Ok(changed)
}

/// The names the archive's first linker member (`/`) indexes: a big-endian
/// count, as many big-endian member offsets, then NUL-terminated names.
pub fn indexed_symbols(archive: &[u8]) -> Vec<String> {
    if !archive.starts_with(MAGIC) || archive.len() < MAGIC.len() + HEADER_LEN {
        return Vec::new();
    }
    let header = &archive[MAGIC.len()..MAGIC.len() + HEADER_LEN];
    if field(header, 0..16) != "/" {
        return Vec::new();
    }
    let Ok(size) = field(header, 48..58).parse::<usize>() else { return Vec::new() };
    let start = MAGIC.len() + HEADER_LEN;
    let Some(body) = archive.get(start..start + size) else { return Vec::new() };
    let Some(count) = body.get(..4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize) else { return Vec::new() };
    let names = body.get(4 + count * 4..).unwrap_or(&[]);
    names.split(|b| *b == 0).filter(|n| !n.is_empty()).take(count).map(|n| String::from_utf8_lossy(n).into_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A COFF object with one section and the given symbols: (name,
    /// section number, storage class, aux records).
    fn object(syms: &[(&str, i16, u8, u8)]) -> Vec<u8> {
        let mut obj = vec![0u8; COFF_HEADER_LEN];
        obj[0..2].copy_from_slice(&0x8664u16.to_le_bytes());
        obj[2..4].copy_from_slice(&1u16.to_le_bytes());
        let table = obj.len();
        let mut strings: Vec<u8> = vec![0; 4];
        let mut records = 0u32;
        for (name, section, class, aux) in syms {
            let mut rec = [0u8; SYMBOL_LEN];
            if name.len() <= 8 {
                rec[..name.len()].copy_from_slice(name.as_bytes());
            } else {
                rec[4..8].copy_from_slice(&(strings.len() as u32).to_le_bytes());
                strings.extend_from_slice(name.as_bytes());
                strings.push(0);
            }
            rec[12..14].copy_from_slice(&section.to_le_bytes());
            rec[16] = *class;
            rec[17] = *aux;
            obj.extend_from_slice(&rec);
            records += 1;
            for _ in 0..*aux {
                // An aux record whose bytes would read as the wanted name.
                let mut fake = [0u8; SYMBOL_LEN];
                fake[..8].copy_from_slice(b"_fltused");
                fake[12] = 1;
                fake[16] = CLASS_EXTERNAL;
                obj.extend_from_slice(&fake);
                records += 1;
            }
        }
        let len = strings.len() as u32;
        strings[..4].copy_from_slice(&len.to_le_bytes());
        obj.extend_from_slice(&strings);
        obj[8..12].copy_from_slice(&(table as u32).to_le_bytes());
        obj[12..16].copy_from_slice(&records.to_le_bytes());
        obj
    }

    fn header(name: &str, size: usize) -> Vec<u8> {
        let mut h = format!("{name:<16}{:<12}{:<6}{:<6}{:<8}{size:<10}", 0, 0, 0, 644).into_bytes();
        h.extend_from_slice(b"`\n");
        h
    }

    fn archive(members: &[(&str, Vec<u8>)]) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        // A COFF-style long-name table (NUL-terminated names).
        let mut long = Vec::new();
        let mut names = Vec::new();
        for (name, _) in members {
            if name.len() > 15 {
                names.push(format!("/{}", long.len()));
                long.extend_from_slice(name.as_bytes());
                long.push(0);
            } else {
                names.push(format!("{name}/"));
            }
        }
        let index = [&2u32.to_be_bytes()[..], &[0; 8], b"memcpy\0_fltused\0"].concat();
        for (name, body) in [("/".to_owned(), index), ("//".to_owned(), long)].into_iter().chain(names.into_iter().zip(members.iter().map(|m| m.1.clone()))) {
            out.extend(header(&name, body.len()));
            out.extend_from_slice(&body);
            if body.len() % 2 == 1 {
                out.push(b'\n');
            }
        }
        out
    }

    #[test]
    fn external_definitions_become_local_and_nothing_else_changes() {
        let mut obj = object(&[("_fltused", 1, CLASS_EXTERNAL, 0), ("memcpy", 0, CLASS_EXTERNAL, 0), ("a_long_symbol_name", 2, CLASS_EXTERNAL, 1)]);
        let before = obj.clone();
        assert!(exports(&obj, b"_fltused") && exports(&obj, b"a_long_symbol_name"));
        assert!(!exports(&obj, b"memcpy"), "undefined (section 0) is a reference, not a definition");
        assert_eq!(make_local(&mut obj, b"_fltused"), 1, "the aux record that looks like it is skipped");
        assert!(!exports(&obj, b"_fltused") && exports(&obj, b"a_long_symbol_name"));
        assert_eq!(obj.iter().zip(&before).filter(|(a, b)| a != b).count(), 1, "one storage-class byte");
        assert_eq!(make_local(&mut obj, b"_fltused"), 0);
        // Not COFF at all, or a big object: untouched.
        assert_eq!(make_local(&mut [0, 0, 0xff, 0xff, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], b"_fltused"), 0);
        assert_eq!(make_local(&mut [1, 2, 3], b"_fltused"), 0);
    }

    #[test]
    fn archives_list_members_and_patch_in_place() {
        let lib = object(&[("ghostty_terminal_new", 1, CLASS_EXTERNAL, 0), ("_fltused", 1, CLASS_EXTERNAL, 0)]);
        let rt = object(&[("memcpy", 1, CLASS_EXTERNAL, 0)]);
        let mut ar = archive(&[("C:/zig/cache/o/abc/ghostty-vt.obj", lib), ("compiler_rt.obj", rt), ("odd.obj", vec![7])]);
        let list = members(&ar).unwrap();
        assert_eq!(list.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["C:/zig/cache/o/abc/ghostty-vt.obj", "compiler_rt.obj", "odd.obj"]);
        assert_eq!(list[0].file_name(), "ghostty-vt.obj");
        assert_eq!(indexed_symbols(&ar), ["memcpy", "_fltused"]);
        let len = ar.len();
        assert_eq!(make_local_in_archive(&mut ar, b"_fltused").unwrap(), ["C:/zig/cache/o/abc/ghostty-vt.obj"]);
        assert_eq!(ar.len(), len);
        let list = members(&ar).unwrap();
        assert!(list.iter().all(|m| !exports(&ar[m.data.clone()], b"_fltused")));
        assert!(exports(&ar[list[0].data.clone()], b"ghostty_terminal_new"));
        assert!(members(b"not an archive").is_err());
    }
}
