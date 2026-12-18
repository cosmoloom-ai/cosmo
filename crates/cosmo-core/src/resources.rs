//! CPU and memory of sessions (the resources view):
//! a session's process with everything it started (its process tree), the
//! app itself, and the computer's total memory. One [`Sampler`] keeps the
//! process table between samples, as CPU use is measured between two
//! refreshes. Blocking (it reads the process table): sample off the UI thread.

use std::collections::{HashMap, HashSet};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// CPU (percent of one core, summed over the tree's processes) and resident memory.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Usage {
    pub cpu: f32,
    pub memory: u64,
    /// Processes counted.
    pub processes: usize,
}

impl Usage {
    pub fn add(&mut self, o: Usage) {
        self.cpu += o.cpu;
        self.memory += o.memory;
        self.processes += o.processes;
    }
}

/// The process table, refreshed on [`Sampler::refresh`].
pub struct Sampler {
    sys: System,
    children: HashMap<u32, Vec<u32>>,
}

impl Default for Sampler {
    fn default() -> Self {
        Self::new()
    }
}

impl Sampler {
    pub fn new() -> Sampler {
        let mut s = Sampler { sys: System::new(), children: HashMap::new() };
        s.refresh();
        s
    }

    /// Read every process's CPU and memory now.
    pub fn refresh(&mut self) {
        self.sys.refresh_memory();
        self.sys.refresh_processes_specifics(ProcessesToUpdate::All, ProcessRefreshKind::new().with_cpu().with_memory());
        self.children.clear();
        for (pid, p) in self.sys.processes() {
            // Linux lists a process's threads too, each with the whole
            // process's memory: counted, 70 threads made 400 MB look like 30 GB.
            if p.thread_kind().is_some() {
                continue;
            }
            if let Some(parent) = p.parent() {
                self.children.entry(parent.as_u32()).or_default().push(pid.as_u32());
            }
        }
    }

    /// `pid` and every process under it.
    pub fn tree(&self, pid: u32) -> Vec<u32> {
        tree_of(pid, &self.children)
    }

    /// The use of `pid` and its descendants (zero when it is gone).
    pub fn usage(&self, pid: u32) -> Usage {
        let mut u = Usage::default();
        for p in self.tree(pid) {
            if let Some(proc_) = self.sys.process(Pid::from_u32(p)).filter(|p| p.thread_kind().is_none()) {
                u.add(Usage { cpu: proc_.cpu_usage(), memory: proc_.memory(), processes: 1 });
            }
        }
        u
    }

    /// This app's own process tree.
    pub fn app(&self) -> Usage {
        self.usage(std::process::id())
    }

    /// The computer's memory: (used, total) bytes.
    pub fn memory(&self) -> (u64, u64) {
        (self.sys.used_memory(), self.sys.total_memory())
    }

    /// A process's name ("" when gone).
    pub fn name(&self, pid: u32) -> String {
        self.sys.process(Pid::from_u32(pid)).map(|p| p.name().to_string_lossy().to_string()).unwrap_or_default()
    }
}

/// `root` and its descendants in a parent → children map (cycles cut).
pub fn tree_of(root: u32, children: &HashMap<u32, Vec<u32>>) -> Vec<u32> {
    let mut out = vec![root];
    let mut seen: HashSet<u32> = HashSet::from([root]);
    let mut i = 0;
    while i < out.len() {
        for &c in children.get(&out[i]).map(Vec::as_slice).unwrap_or(&[]) {
            if seen.insert(c) {
                out.push(c);
            }
        }
        i += 1;
    }
    out
}

/// "1.2 GB" / "340 MB".
pub fn human_memory(bytes: u64) -> String {
    crate::cleanup::human_size(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trees_follow_children_and_cut_cycles() {
        let mut m: HashMap<u32, Vec<u32>> = HashMap::new();
        m.insert(1, vec![2, 3]);
        m.insert(3, vec![4]);
        m.insert(4, vec![1]);
        let mut t = tree_of(1, &m);
        t.sort();
        assert_eq!(t, vec![1, 2, 3, 4]);
        assert_eq!(tree_of(9, &m), vec![9]);
    }

    #[test]
    fn the_app_itself_is_sampled() {
        let mut s = Sampler::new();
        s.refresh();
        let me = s.app();
        assert!(me.processes >= 1 && me.memory > 0, "{me:?}");
        // Threads are not processes: this test's own threads add nothing.
        let _threads: Vec<_> = (0..4).map(|_| std::thread::spawn(|| std::thread::sleep(std::time::Duration::from_millis(400)))).collect();
        s.refresh();
        let again = s.app();
        assert!(again.memory < me.memory.max(1) * 3, "threads counted as processes: {me:?} -> {again:?}");
        let (used, total) = s.memory();
        assert!(total > 0 && used <= total);
        assert_eq!(s.usage(u32::MAX - 7).processes, 0);
    }
}
