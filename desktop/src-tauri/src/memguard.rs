//! Stops a command that is eating the machine's memory. A runaway program started by a chat counts as
//! Harnesser's own memory, and can take the whole computer down with it.
//! macOS only: it reads each process's footprint, the same number Activity Monitor shows.
use std::{collections::HashMap, mem};

pub struct Stopped { pub name: String, pub bytes: u64 }

#[derive(Clone, Copy)]
struct Proc { pid: i32, parent: i32, group: i32 }

/// The most one chat's processes may hold between them: half the computer's memory.
pub fn limit() -> u64 {
    let mut bytes = 0u64;
    let mut size = mem::size_of::<u64>();
    let ok = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), (&mut bytes as *mut u64).cast(), &mut size, std::ptr::null_mut(), 0) };
    if ok == 0 && bytes > 0 { bytes / 2 } else { 8 << 30 }
}

fn all() -> Vec<Proc> {
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let mut pids = vec![0i32; count.max(0) as usize + 64];
    let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * 4) as i32) };
    pids.truncate(count.max(0) as usize);
    pids.into_iter().filter_map(|pid| {
        let mut info: libc::proc_bsdinfo = unsafe { mem::zeroed() };
        let size = mem::size_of::<libc::proc_bsdinfo>() as i32;
        let got = unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size) };
        (got == size).then(|| Proc { pid, parent: info.pbi_ppid as i32, group: info.pbi_pgid as i32 })
    }).collect()
}

fn footprint(pid: i32) -> u64 {
    let mut usage: libc::rusage_info_v2 = unsafe { mem::zeroed() };
    let ok = unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, (&mut usage as *mut libc::rusage_info_v2).cast()) };
    if ok == 0 { usage.ri_phys_footprint } else { 0 }
}

fn name(pid: i32) -> String {
    let mut buf = [0u8; 256];
    let n = unsafe { libc::proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    String::from_utf8_lossy(&buf[..n.max(0) as usize]).into_owned()
}

/// Looks at everything each root has started. Where that is over the limit, the biggest processes are
/// stopped first, sparing the root (the assistant itself) so it can carry on and say what happened.
pub fn sweep(roots: &[u32], limit: u64) -> Vec<(u32, Stopped)> {
    let procs = all();
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    for p in &procs { children.entry(p.parent).or_default().push(p.pid); }
    let mut out = Vec::new();
    for &root in roots {
        let top = root as i32;
        // by descent, and by process group for those whose parent has already gone
        let mut tree: Vec<i32> = procs.iter().filter(|p| p.pid == top || p.group == top).map(|p| p.pid).collect();
        let mut i = 0;
        while i < tree.len() {
            for &c in children.get(&tree[i]).into_iter().flatten() {
                if !tree.contains(&c) { tree.push(c); }
            }
            i += 1;
        }
        let mut sized: Vec<(u64, i32)> = tree.iter().map(|&pid| (footprint(pid), pid)).collect();
        let mut total: u64 = sized.iter().map(|s| s.0).sum();
        if total <= limit { continue; }
        sized.sort_by_key(|&(bytes, pid)| (pid == top, std::cmp::Reverse(bytes)));
        for (bytes, pid) in sized {
            if total <= limit { break; }
            let stopped = Stopped { name: name(pid), bytes };
            unsafe { libc::kill(pid, libc::SIGKILL); }
            total = total.saturating_sub(bytes);
            out.push((root, stopped));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::process::CommandExt, process::{Command, Stdio}, time::{Duration, Instant}};

    #[test]
    fn stops_the_hog_and_leaves_what_started_it() {
        let script = "python3 -c 'import time; x = bytearray(b\"1\") * (600 << 20); time.sleep(60)'; echo survived";
        let child = Command::new("sh").args(["-c", script]).process_group(0).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let start = Instant::now();
        let mut stopped = Vec::new();
        while stopped.is_empty() && start.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(100));
            stopped = sweep(&[child.id()], 300 << 20);
        }
        let said = child.wait_with_output().unwrap();
        assert_eq!(String::from_utf8_lossy(&said.stdout).trim(), "survived");
        assert!(stopped[0].1.bytes > 300 << 20);
        assert!(limit() >= 1 << 30);
    }
}
