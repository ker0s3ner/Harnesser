//! Harnesser Team: same-network sync for the shared task board, project folders and memory.
//! No separate server and no single host: every device keeps a full copy, finds the others with a UDP
//! beacon, and pulls their latest snapshot over plain HTTP, protected by a secret shared only in the invite
//! code. All merging happens in the window (team.ts); this side only moves bytes between devices on the
//! same LAN. If a device goes offline the rest keep syncing with each other, so nothing waits on one host.
//!
//! The invite code alone only gets a device as far as being *seen*: a new device shows up as a pending
//! request until someone already in the workspace approves it (`team_approve`). Once any one member does,
//! that approval rides along in the next reply any of them send (the `approved` list in `Envelope`), so it
//! spreads to the rest of the mesh without everyone having to click it separately.
use std::{
    collections::{HashMap, HashSet},
    fs,
    net::{SocketAddr, UdpSocket},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tiny_http::{Header, Method, Response, Server};

const PORT: u16 = 4282;
const BEACON_PORT: u16 = 42820;
const STALE: Duration = Duration::from_secs(15); // a peer not heard from in this long is treated as gone

#[derive(Serialize)]
pub struct Peer { device: String, addr: String }

#[derive(Serialize, Deserialize, Clone)]
struct Saved { id: String, secret: String, name: String }

#[derive(Serialize)]
pub struct Info { on: bool, id: String, name: String, code: String, device: String }

#[derive(Serialize, Debug)]
pub struct Pulled { device: String, ok: bool, body: String }

/// What a request for `/snapshot` gets back: the data itself, plus whoever this device currently trusts —
/// so a newly approved device learns about it from the very next reply, from any member, not just the one
/// that approved it.
#[derive(Serialize)]
struct OutEnvelope<'a> { approved: Vec<String>, snapshot: &'a str }
#[derive(Deserialize)]
struct InEnvelope { approved: Vec<String>, snapshot: String }

#[derive(Default)]
pub struct Team {
    server: Mutex<Option<(Arc<Server>, thread::JoinHandle<()>)>>,
    stop: Mutex<Option<Arc<AtomicBool>>>,
    snapshot: Arc<Mutex<String>>,
    peers: Arc<Mutex<HashMap<String, (String, Instant)>>>, // device id -> (addr, last seen), from the beacon
    approved: Arc<Mutex<HashSet<String>>>, // devices this device will serve data to, and trusts in return
    pending: Arc<Mutex<HashMap<String, (String, Instant)>>>, // asked for data but isn't approved yet
}

fn config_path() -> std::path::PathBuf { crate::store::dir().join("team.json") }
fn device_path() -> std::path::PathBuf { crate::store::dir().join("team-device") }
fn approved_path() -> std::path::PathBuf { crate::store::dir().join("team-approved.json") }

fn rand_hex(bytes: usize) -> Result<String, String> {
    let mut b = vec![0u8; bytes];
    getrandom::fill(&mut b).map_err(|e| e.to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Persisted once, so the same device keeps its identity across restarts.
fn device_id() -> Result<String, String> {
    let path = device_path();
    if let Ok(t) = fs::read_to_string(&path) {
        let t = t.trim();
        if t.len() == 16 { return Ok(t.into()); }
    }
    let id = rand_hex(8)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(&path, &id).map_err(|e| e.to_string())?;
    Ok(id)
}

fn load() -> Option<Saved> { fs::read_to_string(config_path()).ok().and_then(|t| serde_json::from_str(&t).ok()) }

fn save(cfg: &Saved) -> Result<(), String> {
    let path = config_path();
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    fs::write(&path, serde_json::to_string(cfg).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn load_approved() -> HashSet<String> {
    fs::read_to_string(approved_path()).ok().and_then(|t| serde_json::from_str::<Vec<String>>(&t).ok())
        .map(|v| v.into_iter().collect()).unwrap_or_default()
}

fn save_approved(set: &HashSet<String>) {
    if let Ok(text) = serde_json::to_string(&set.iter().collect::<Vec<_>>()) { let _ = fs::write(approved_path(), text); }
}

fn header(name: &str, value: &str) -> Header { Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("plain header") }

/// Compared in the same time whether the first letter is wrong or the last.
fn same(a: &str, b: &str) -> bool { a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0 }

/// Only ever talk to a private address, whatever a beacon packet or a stored peer claims.
fn private_v4(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback() || o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168) || (o[0] == 169 && o[1] == 254)
}

/// A plain `UdpSocket::bind` refuses a port already in use. On unix this instead sets SO_REUSEADDR (and,
/// where it exists, SO_REUSEPORT) first, so two Harnesser processes on the same machine — the two-device
/// test there's no second computer for — can each run their own beacon without one failing to start.
/// Real teammates are on different machines, so this only ever matters for that local test.
#[cfg(unix)]
fn reusable_udp_bind(port: u16) -> std::io::Result<UdpSocket> {
    use std::os::unix::io::FromRawFd;
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0);
        if fd < 0 { return Err(std::io::Error::last_os_error()); }
        let one: libc::c_int = 1;
        let set = |name: libc::c_int| libc::setsockopt(fd, libc::SOL_SOCKET, name, &one as *const _ as *const libc::c_void, std::mem::size_of::<libc::c_int>() as u32);
        set(libc::SO_REUSEADDR);
        #[cfg(any(target_os = "macos", target_os = "freebsd", target_os = "linux", target_os = "android"))]
        set(libc::SO_REUSEPORT);
        let addr = libc::sockaddr_in {
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd"))]
            sin_len: std::mem::size_of::<libc::sockaddr_in>() as u8,
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: port.to_be(),
            sin_addr: libc::in_addr { s_addr: 0 },
            sin_zero: [0; 8],
        };
        let ret = libc::bind(fd, &addr as *const _ as *const libc::sockaddr, std::mem::size_of::<libc::sockaddr_in>() as u32);
        if ret < 0 { let e = std::io::Error::last_os_error(); libc::close(fd); return Err(e); }
        Ok(UdpSocket::from_raw_fd(fd))
    }
}
#[cfg(not(unix))]
fn reusable_udp_bind(port: u16) -> std::io::Result<UdpSocket> { UdpSocket::bind(("0.0.0.0", port)) }

fn stop_locked(team: &Team) {
    if let Some(flag) = team.stop.lock().unwrap().take() { flag.store(true, Ordering::Relaxed); }
    if let Some((server, thread)) = team.server.lock().unwrap().take() {
        server.unblock();
        let _ = thread.join();
    }
}

/// Listens for teammates and answers their pulls; broadcasts this device's own presence.
fn beacon(id: String, device: String, port: u16, peers: Arc<Mutex<HashMap<String, (String, Instant)>>>, stop: Arc<AtomicBool>) {
    let Ok(sock) = reusable_udp_bind(BEACON_PORT) else { return };
    let _ = sock.set_broadcast(true);
    let _ = sock.set_read_timeout(Some(Duration::from_millis(400)));
    let msg = format!("HARN1 {id} {device} {port}");
    let mut buf = [0u8; 512];
    let mut last_send = Instant::now() - Duration::from_secs(10);
    while !stop.load(Ordering::Relaxed) {
        if last_send.elapsed() > Duration::from_millis(1500) {
            let _ = sock.send_to(msg.as_bytes(), ("255.255.255.255", BEACON_PORT));
            // also straight to loopback: a broadcast doesn't always reach another process on the same host
            let _ = sock.send_to(msg.as_bytes(), ("127.0.0.1", BEACON_PORT));
            last_send = Instant::now();
        }
        if let Ok((n, from)) = sock.recv_from(&mut buf) {
            let Ok(text) = std::str::from_utf8(&buf[..n]) else { continue };
            let parts: Vec<&str> = text.split(' ').collect();
            let [tag, their_id, their_device, their_port] = parts[..] else { continue };
            if tag != "HARN1" || their_id != id || their_device == device { continue }
            let SocketAddr::V4(from4) = from else { continue };
            if !private_v4(*from4.ip()) { continue }
            if let Ok(p) = their_port.parse::<u16>() {
                peers.lock().unwrap().insert(their_device.to_string(), (format!("{}:{p}", from4.ip()), Instant::now()));
            }
        }
    }
}

/// `port` is always `PORT` in the app; a test gives each simulated device its own, since two real devices
/// never share a machine but a same-machine test has to.
fn start(team: &Team, id: String, secret: String, device: String, port: u16) -> Result<(), String> {
    stop_locked(team);
    let server = Arc::new(Server::http(("0.0.0.0", port)).map_err(|e| format!("Port {port}: {e}"))?);
    let mut approved_set = load_approved();
    approved_set.insert(device.clone()); // every device trusts itself
    save_approved(&approved_set);
    *team.approved.lock().unwrap() = approved_set;
    team.pending.lock().unwrap().clear();
    let (snap, approved, pending) = (team.snapshot.clone(), team.approved.clone(), team.pending.clone());
    let (listener, auth) = (server.clone(), secret);
    let http_thread = thread::spawn(move || {
        for request in listener.incoming_requests() {
            let given = request.headers().iter().find(|h| h.field.equiv("Authorization")).map(|h| h.value.as_str().to_string()).unwrap_or_default();
            if !given.strip_prefix("Bearer ").is_some_and(|t| same(t, &auth)) {
                thread::sleep(Duration::from_millis(250));
                let _ = request.respond(Response::from_string("Not paired").with_status_code(401));
                continue;
            }
            if *request.method() != Method::Get || request.url() != "/snapshot" {
                let _ = request.respond(Response::from_string("No").with_status_code(404));
                continue;
            }
            let who = request.headers().iter().find(|h| h.field.equiv("X-Device")).map(|h| h.value.as_str().to_string()).unwrap_or_default();
            if who.is_empty() {
                let _ = request.respond(Response::from_string("Missing device").with_status_code(400));
                continue;
            }
            if !approved.lock().unwrap().contains(&who) {
                let addr = request.remote_addr().map(|a| a.to_string()).unwrap_or_default();
                pending.lock().unwrap().insert(who, (addr, Instant::now()));
                let _ = request.respond(Response::from_string("Not approved yet").with_status_code(403));
                continue;
            }
            let body = snap.lock().unwrap().clone();
            let env = OutEnvelope { approved: approved.lock().unwrap().iter().cloned().collect(), snapshot: &body };
            let mut r = Response::from_string(serde_json::to_string(&env).unwrap_or_default()).with_status_code(200);
            r.add_header(header("Content-Type", "application/json"));
            let _ = request.respond(r);
        }
    });
    let stop_flag = Arc::new(AtomicBool::new(false));
    let (beacon_stop, peers) = (stop_flag.clone(), team.peers.clone());
    thread::spawn(move || beacon(id, device, port, peers, beacon_stop));
    *team.stop.lock().unwrap() = Some(stop_flag);
    *team.server.lock().unwrap() = Some((server, http_thread));
    Ok(())
}

/// Called once at launch: if this device already belongs to a team, start syncing again without asking.
pub fn resume(app: AppHandle) {
    if let Some(cfg) = load() {
        if let Ok(device) = device_id() {
            let _ = start(&app.state::<Team>(), cfg.id, cfg.secret, device, PORT);
        }
    }
}

#[tauri::command]
pub fn team_device() -> Result<String, String> { device_id() }

#[tauri::command]
pub fn team_info(team: State<Team>) -> Result<Option<Info>, String> {
    let Some(cfg) = load() else { return Ok(None) };
    let on = team.server.lock().unwrap().is_some();
    let device = device_id()?;
    let code = B64.encode(serde_json::to_string(&cfg).map_err(|e| e.to_string())?);
    Ok(Some(Info { on, id: cfg.id, name: cfg.name, code, device }))
}

/// Devices currently seen on the network that this device already trusts, and is syncing with.
#[tauri::command]
pub fn team_peers(team: State<Team>) -> Vec<Peer> {
    let now = Instant::now();
    let approved = team.approved.lock().unwrap();
    team.peers.lock().unwrap().iter().filter(|(d, (_, seen))| now.duration_since(*seen) < STALE && approved.contains(*d))
        .map(|(device, (addr, _))| Peer { device: device.clone(), addr: addr.clone() }).collect()
}

/// Devices that have asked this one for its data but haven't been let in yet.
#[tauri::command]
pub fn team_pending(team: State<Team>) -> Vec<Peer> {
    let now = Instant::now();
    let approved = team.approved.lock().unwrap();
    team.pending.lock().unwrap().iter().filter(|(d, (_, seen))| now.duration_since(*seen) < STALE && !approved.contains(*d))
        .map(|(device, (addr, _))| Peer { device: device.clone(), addr: addr.clone() }).collect()
}

/// Lets a device in. From here it can pull this device's data, and the approval itself spreads to the
/// rest of the workspace the next time anyone syncs with anyone.
#[tauri::command]
pub fn team_approve(team: State<Team>, device: String) {
    let mut approved = team.approved.lock().unwrap();
    approved.insert(device.clone());
    save_approved(&approved);
    drop(approved);
    team.pending.lock().unwrap().remove(&device);
}

#[tauri::command]
pub fn team_create(team: State<Team>, name: String) -> Result<Info, String> {
    let name: String = name.trim().chars().take(60).collect();
    if name.is_empty() { return Err("Give the workspace a name".into()); }
    let cfg = Saved { id: rand_hex(8)?, secret: rand_hex(24)?, name };
    save(&cfg)?;
    let device = device_id()?;
    start(&team, cfg.id.clone(), cfg.secret.clone(), device.clone(), PORT)?;
    *team.snapshot.lock().unwrap() = String::new();
    let code = B64.encode(serde_json::to_string(&cfg).map_err(|e| e.to_string())?);
    Ok(Info { on: true, id: cfg.id, name: cfg.name, code, device })
}

#[tauri::command]
pub fn team_join(team: State<Team>, code: String) -> Result<Info, String> {
    let bad = || "That code doesn't look right".to_string();
    let bytes = B64.decode(code.trim()).map_err(|_| bad())?;
    let text = String::from_utf8(bytes).map_err(|_| bad())?;
    let cfg: Saved = serde_json::from_str(&text).map_err(|_| bad())?;
    if cfg.id.len() != 16 || cfg.secret.len() != 48 { return Err(bad()); }
    save(&cfg)?;
    let device = device_id()?;
    start(&team, cfg.id.clone(), cfg.secret.clone(), device.clone(), PORT)?;
    *team.snapshot.lock().unwrap() = String::new();
    Ok(Info { on: true, id: cfg.id, name: cfg.name, code: code.trim().to_string(), device })
}

#[tauri::command]
pub fn team_leave(team: State<Team>) -> Result<(), String> {
    stop_locked(&team);
    team.peers.lock().unwrap().clear();
    team.approved.lock().unwrap().clear();
    team.pending.lock().unwrap().clear();
    *team.snapshot.lock().unwrap() = String::new();
    let _ = fs::remove_file(config_path());
    let _ = fs::remove_file(approved_path());
    Ok(())
}

/// The window hands over its merged copy so this device can answer the next pull with it.
#[tauri::command]
pub fn team_publish(team: State<Team>, snapshot: String) { *team.snapshot.lock().unwrap() = snapshot; }

/// Pulls every teammate's current snapshot. Merging it with the local copy is the window's job; whatever
/// comes back approved is folded straight into this device's own trust, no window involvement needed.
/// Split out from the `#[tauri::command]` below so a test can drive two `Team`s directly, with no app.
async fn sync_with(team: &Team, cfg: &Saved) -> Result<Vec<Pulled>, String> {
    let device = device_id()?;
    let now = Instant::now();
    let wanted: Vec<(String, String)> = team.peers.lock().unwrap().iter().filter(|(_, (_, seen))| now.duration_since(*seen) < STALE)
        .map(|(device, (addr, _))| (device.clone(), addr.clone())).collect();
    let approved = team.approved.clone();
    let client = reqwest::Client::new();
    let mut out = Vec::with_capacity(wanted.len());
    for (peer_device, addr) in wanted {
        let ok_addr = addr.rsplit_once(':').and_then(|(host, _)| host.parse::<std::net::Ipv4Addr>().ok()).is_some_and(private_v4);
        if !ok_addr { continue }
        let reply = client.get(format!("http://{addr}/snapshot")).header("Authorization", format!("Bearer {}", cfg.secret))
            .header("X-Device", &device).timeout(Duration::from_millis(2500)).send().await;
        out.push(match reply {
            Ok(r) if r.status().is_success() => match serde_json::from_str::<InEnvelope>(&r.text().await.unwrap_or_default()) {
                Ok(env) => {
                    let mut a = approved.lock().unwrap();
                    let before = a.len();
                    a.extend(env.approved);
                    a.insert(peer_device.clone()); // it just served us, so it already trusts us back
                    if a.len() != before { save_approved(&a); }
                    drop(a);
                    Pulled { device: peer_device, ok: true, body: env.snapshot }
                }
                Err(_) => Pulled { device: peer_device, ok: false, body: String::new() },
            },
            _ => Pulled { device: peer_device, ok: false, body: String::new() },
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn team_sync(app: AppHandle) -> Result<Vec<Pulled>, String> {
    let Some(cfg) = load() else { return Ok(vec![]) };
    sync_with(&app.state::<Team>(), &cfg).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_addresses() {
        assert!(private_v4("192.168.1.4".parse().unwrap()));
        assert!(private_v4("10.0.0.9".parse().unwrap()));
        assert!(private_v4("127.0.0.1".parse().unwrap()));
        assert!(!private_v4("8.8.8.8".parse().unwrap()));
        assert!(!private_v4("1.2.3.4".parse().unwrap()));
    }

    #[test]
    fn token_comparison() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }

    #[test]
    fn two_local_sockets_can_share_the_beacon_port() {
        let a = reusable_udp_bind(BEACON_PORT + 100).expect("first bind");
        let b = reusable_udp_bind(BEACON_PORT + 100).expect("second bind, same port");
        drop(a);
        drop(b);
    }

    /// There's no second computer here, so this is as close as a test gets to the real thing: two
    /// `Team`s, each with its own on-disk identity (a separate `AITERM_HOME`), talking over real loopback
    /// sockets with the real beacon and the real HTTP endpoint — not a mock of either. It walks through the
    /// whole trust story: a stranger's pull is refused until approved, the approval then lets it through,
    /// and that approval spreads to the second device on its very next pull, with nobody else clicking it.
    #[tokio::test]
    async fn two_devices_discover_and_sync_over_loopback() {
        let base = std::env::temp_dir().join(format!("harnesser-team-test-{}", rand_hex(6).unwrap()));
        let (dir_a, dir_b) = (base.join("a"), base.join("b"));
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();
        let cfg = Saved { id: rand_hex(8).unwrap(), secret: rand_hex(24).unwrap(), name: "Test".into() };

        std::env::set_var("AITERM_HOME", &dir_a);
        let team_a = Team::default();
        let device_a = device_id().unwrap();
        save(&cfg).unwrap();
        start(&team_a, cfg.id.clone(), cfg.secret.clone(), device_a.clone(), PORT + 1).unwrap();
        *team_a.snapshot.lock().unwrap() = r#"{"hello":"from-a"}"#.into();

        std::env::set_var("AITERM_HOME", &dir_b);
        let team_b = Team::default();
        let device_b = device_id().unwrap();
        save(&cfg).unwrap();
        start(&team_b, cfg.id.clone(), cfg.secret.clone(), device_b.clone(), PORT + 2).unwrap();

        // give the beacons a few rounds to find each other over loopback
        let mut found = false;
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(300)).await;
            if team_a.peers.lock().unwrap().contains_key(&device_b) && team_b.peers.lock().unwrap().contains_key(&device_a) { found = true; break; }
        }
        assert!(found, "A and B should have found each other's beacon over loopback");

        // B pulls before being approved: every reply is a refusal, nothing is handed over
        let first = sync_with(&team_b, &cfg).await.unwrap();
        assert!(!first.is_empty(), "B should have tried to reach a peer");
        assert!(first.iter().all(|p| !p.ok), "an unapproved device gets nothing: {first:?}");

        // A approves B — exactly what clicking "Approve" in the Team dialog does
        team_a.approved.lock().unwrap().insert(device_b.clone());

        // now B's pull succeeds, and carries A's data
        let mut second = Vec::new();
        for _ in 0..10 {
            second = sync_with(&team_b, &cfg).await.unwrap();
            if second.iter().any(|p| p.ok) { break; }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        assert!(second.iter().any(|p| p.ok && p.body.contains("from-a")), "B should now receive A's snapshot: {second:?}");

        // and the approval itself spread to B, with nobody telling it directly
        assert!(team_b.approved.lock().unwrap().contains(&device_a), "the approval should have spread to B too");

        stop_locked(&team_a);
        stop_locked(&team_b);
        std::env::remove_var("AITERM_HOME");
        let _ = fs::remove_dir_all(&base);
    }
}
