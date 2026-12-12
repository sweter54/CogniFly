//! Supervision of the `heartwood daemon` child process.
//!
//! One supervisor task per launch restarts the daemon with
//! exponential backoff. Its state is shared with the commands for
//! `heartwood_info`; stopping ends the child (SIGTERM, then SIGKILL) and waits for the task.
//! Our child is recorded (`orphan`), so after a hard app kill its
//! orphan with a stale config is replaced on the next start.

use super::config::{self, socket_path, Resolved};
use super::orphan::{self, Answering, Ownership};
use super::socket::probe;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::async_runtime::{spawn, JoinHandle};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStderr, Command};
use tokio::sync::oneshot;

/// First restart delay; it doubles with every crash.
const BASE_DELAY: Duration = Duration::from_secs(1);
/// Longest restart delay.
const MAX_DELAY: Duration = Duration::from_secs(60);
/// Run time after which the restart counter starts again from 0.
const STABLE_RUN: Duration = Duration::from_secs(5 * 60);
/// Note shown when another process already serves our socket.
pub const EXTERNAL_NOTE: &str =
    "Heartwood działa już poza CogniFly (inny proces).";
/// How often an adopted external daemon is checked again.
const EXTERNAL_RECHECK: Duration = Duration::from_secs(10);
/// Pause between socket probes while our child starts.
const READY_POLL: Duration = Duration::from_millis(250);
/// Longest wait for our child's socket; after it the child is killed
/// and restarted like a crashed one.
const START_LIMIT: Duration = Duration::from_secs(30);
/// Pause between liveness probes of a running child.
const LIVENESS_EVERY: Duration = Duration::from_secs(30);
/// Failed liveness probes in a row after which the child is killed.
const LIVENESS_FAILS: u32 = 3;
/// Crashes in a row (each shorter than `STABLE_RUN`) after which the
/// supervisor gives up and reports `failed`.
const MAX_QUICK_CRASHES: u32 = 10;
/// `lastError` of a child that never opened its socket.
pub const NO_SOCKET_ERROR: &str =
    "Heartwood nie otworzył gniazda — uruchamiam ponownie.";
/// `lastError` of a child whose socket stopped answering.
pub const HUNG_ERROR: &str =
    "Heartwood przestał odpowiadać — uruchamiam ponownie.";
/// How long stopping waits for the supervisor task to finish.
const STOP_WAIT: Duration = Duration::from_secs(5);
/// How long our orphan gets to exit after SIGTERM (and again after
/// SIGKILL). Both waits plus `ps` checks stay well below `STOP_WAIT`,
/// so stopping an adopted own orphan finishes inside `halt`.
const ORPHAN_WAIT: Duration = Duration::from_secs(1);

/// Lifecycle phase reported to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Disabled,
    NotInstalled,
    Starting,
    Running,
    Restarting,
    /// Crashed `MAX_QUICK_CRASHES` times in a row; a new
    /// `heartwood_start` (manual refresh) tries again.
    Failed,
}

impl Phase {
    /// Phase that a start error code leaves behind.
    ///
    /// Call: `Phase::for_error(&code)` when `heartwood_start` fails.
    /// Expects: an error code string.
    /// Output: `Disabled` / `NotInstalled` for `DISABLED` /
    /// `NOT_INSTALLED`; `None` for errors that keep the daemon.
    pub fn for_error(code: &str) -> Option<Phase> {
        match code {
            "DISABLED" => Some(Phase::Disabled),
            "NOT_INSTALLED" => Some(Phase::NotInstalled),
            "BAD_ROOT" | "ROOT_TOO_LONG" => Some(Phase::Disabled),
            _ => None,
        }
    }
}

/// State returned by `heartwood_info` (camelCase for the UI).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartwoodInfo {
    pub state: Phase,
    pub root: String,
    pub restarts: u32,
    pub last_error: Option<String>,
}

/// What the daemon runs with; equal launches are not restarted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub bin: PathBuf,
    pub config: Resolved,
}

/// State shared between the commands and the supervisor task.
type Shared = Arc<Mutex<HeartwoodInfo>>;

/// A running supervisor task and the way to stop it.
struct Running {
    launch: Launch,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

/// How one daemon run ended.
enum Outcome {
    /// Stop was requested; the child is killed.
    Stopped,
    /// The child failed to start or exited on its own.
    Crashed { error: String, uptime: Duration },
    /// Another process already answers on the socket; not spawned.
    External,
    /// Our own earlier daemon with the same config answers; adopted.
    /// Stopped like our child when stop is requested.
    AdoptedOwn { pid: u32 },
}

/// Tauri-managed supervisor of the Heartwood daemon.
pub struct Supervisor {
    status: Shared,
    current: tokio::sync::Mutex<Option<Running>>,
}

impl Default for Supervisor {
    /// Call: `Supervisor::default()` in `manage`.
    /// Expects: nothing.
    /// Output: no daemon, state `disabled`, empty root.
    fn default() -> Self {
        let info = HeartwoodInfo {
            state: Phase::Disabled,
            root: String::new(),
            restarts: 0,
            last_error: None,
        };
        Supervisor {
            status: Arc::new(Mutex::new(info)),
            current: tokio::sync::Mutex::new(None),
        }
    }
}

/// Changes the shared state.
///
/// Call: `update(&status, |s| s.state = Phase::Running)`.
/// Expects: the shared state; a poisoned lock is recovered.
/// Output: none; the closure ran under the lock.
fn update(status: &Shared, change: impl FnOnce(&mut HeartwoodInfo)) {
    let mut guard = status.lock().unwrap_or_else(|e| e.into_inner());
    change(&mut guard);
}

impl Supervisor {
    /// Current state for `heartwood_info`.
    ///
    /// Call: `sup.info()`.
    /// Expects: nothing.
    /// Output: a snapshot of the shared state.
    pub fn info(&self) -> HeartwoodInfo {
        let guard = self.status.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone()
    }

    /// Socket of the current root, if any root is known.
    ///
    /// Call: `sup.socket()` before a local API call.
    /// Expects: nothing.
    /// Output: `<root>/.heartwood/heartwood.sock`, `None` before the
    /// first start.
    pub fn socket(&self) -> Option<PathBuf> {
        let root = self.info().root;
        (!root.is_empty()).then(|| socket_path(&PathBuf::from(root)))
    }

    /// Starts (or restarts) the daemon for a launch.
    ///
    /// Call: `sup.start(launch).await` from `heartwood_start`.
    /// Expects: a resolved launch; its config file is not written yet.
    /// Output: the new state. The same launch as the running one is
    /// a no-op; a different one stops the old daemon first and only
    /// then writes the config file (atomically). `Err("CONFIG_WRITE")`
    /// when that fails: nothing runs and the state is `disabled`.
    pub async fn start(&self, launch: Launch) -> Result<HeartwoodInfo, String> {
        let mut current = self.current.lock().await;
        let same = current.as_ref().is_some_and(|r| r.launch == launch);
        if same && self.info().state != Phase::Failed {
            return Ok(self.info());
        }
        if let Some(old) = current.take() {
            halt(old).await;
        }
        if let Err(code) = config::write(&launch.config) {
            update(&self.status, |s| {
                s.state = Phase::Disabled;
                s.restarts = 0;
                s.last_error = Some(code.clone());
            });
            return Err(code);
        }
        update(&self.status, |s| {
            s.state = Phase::Starting;
            s.root = launch.config.root.to_string_lossy().into_owned();
            s.restarts = 0;
            s.last_error = None;
        });
        let (stop, stopped) = oneshot::channel();
        let status = self.status.clone();
        let task = spawn(supervise(launch.clone(), status, stopped));
        *current = Some(Running { launch, stop, task });
        Ok(self.info())
    }

    /// Stops the daemon, if any, and sets the reported phase.
    ///
    /// Call: `sup.stop(Phase::Disabled).await` on logout or when a
    /// start finds the integration disabled or not installed.
    /// Expects: the phase to report afterwards.
    /// Output: none; the child is stopped and the task has ended
    /// (or `STOP_WAIT` passed). The root is forgotten, so
    /// `socket()` is `None` and no call reaches a daemon of the
    /// folder left behind.
    pub async fn stop(&self, phase: Phase) {
        if let Some(old) = self.current.lock().await.take() {
            halt(old).await;
        }
        update(&self.status, |s| {
            s.state = phase;
            s.root.clear();
            s.restarts = 0;
            s.last_error = None;
        });
    }

    /// Remembers why the daemon is not running.
    ///
    /// Call: `sup.note_error("ROOT_TOO_LONG")` after `stop`.
    /// Expects: a refusal code of `heartwood_start`.
    /// Output: none; `heartwood_info.lastError` shows the code.
    pub fn note_error(&self, code: &str) {
        update(&self.status, |s| s.last_error = Some(code.to_string()));
    }

    /// Blocking stop for app exit.
    ///
    /// Call: `sup.shutdown()` from `RunEvent::Exit`.
    /// Expects: called outside the async runtime (main thread).
    /// Output: none; the daemon is killed before the app quits.
    pub fn shutdown(&self) {
        tauri::async_runtime::block_on(self.stop(Phase::Disabled));
    }
}

/// Signals a supervisor task to stop and waits for it.
///
/// Call: `halt(running).await`.
/// Expects: a running supervisor.
/// Output: none; waits at most `STOP_WAIT`, then aborts the task
/// (its child, if any, is killed on drop) and settles the record
/// the task could not clear (see `halt_within`).
async fn halt(running: Running) {
    halt_within(running, STOP_WAIT).await;
}

/// `halt` with a chosen wait.
///
/// Call: `halt_within(running, wait).await`.
/// Expects: a running supervisor and the longest wait for its task.
/// Output: none; when the task does not end in time it is aborted
/// and the PID record of its launch is settled: a daemon of ours
/// still named there is terminated, then the record is removed
/// (otherwise a stale `heartwood.pid` would stay).
async fn halt_within(running: Running, wait: Duration) {
    let config = running.launch.config.clone();
    let _ = running.stop.send(());
    let mut task = running.task;
    if tokio::time::timeout(wait, &mut task).await.is_err() {
        task.abort();
        if config.text.is_some() {
            orphan::reap(&config.path, ORPHAN_WAIT).await;
        }
    }
}

/// Restart delay after a number of earlier restarts.
///
/// Call: `next_delay(restarts)`.
/// Expects: the restart count before this restart.
/// Output: `min(1 s · 2^restarts, 60 s)`.
pub fn next_delay(restarts: u32) -> Duration {
    2u32.checked_pow(restarts)
        .and_then(|factor| BASE_DELAY.checked_mul(factor))
        .map_or(MAX_DELAY, |d| d.min(MAX_DELAY))
}

/// Restart count and delay after a crash.
///
/// Call: `after_crash(restarts, uptime)`.
/// Expects: the current count and how long the child ran.
/// Output: the new count and the delay; a run of `STABLE_RUN` or
/// longer counts as recovered, so the count restarts from 0.
fn after_crash(restarts: u32, uptime: Duration) -> (u32, Duration) {
    let before = if uptime >= STABLE_RUN { 0 } else { restarts };
    (before.saturating_add(1), next_delay(before))
}

/// Starts the daemon child process.
///
/// Call: `spawn_daemon(&launch)`.
/// Expects: an existing binary and config file.
/// Output: `heartwood --config <path> daemon` with stderr piped and
/// killed when dropped, or the spawn error text.
fn spawn_daemon(launch: &Launch) -> Result<Child, String> {
    Command::new(&launch.bin)
        .arg("--config")
        .arg(&launch.config.path)
        .arg("daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| e.to_string())
}

/// Forwards the daemon's stderr to the app log.
///
/// Call: `forward_stderr(stderr)` right after spawning.
/// Expects: the child's stderr pipe.
/// Output: none; each line (decoded lossily, so the pipe is never
/// closed early) becomes a `log::warn!` until EOF. The daemon never
/// prints tokens.
fn forward_stderr(stderr: ChildStderr) {
    spawn(async move {
        let mut lines = BufReader::new(stderr).split(b'\n');
        while let Ok(Some(line)) = lines.next_segment().await {
            log::warn!("heartwood: {}", String::from_utf8_lossy(&line));
        }
    });
}

/// Timing of the liveness check of our child.
#[derive(Debug, Clone, Copy)]
struct Timing {
    /// Longest wait for the first answer.
    start_limit: Duration,
    /// Pause between probes while starting.
    poll: Duration,
    /// Pause between probes once running.
    check_every: Duration,
    /// Failed probes in a row that end the child.
    max_fails: u32,
}

/// The timing used by the app.
const TIMING: Timing = Timing {
    start_limit: START_LIMIT,
    poll: READY_POLL,
    check_every: LIVENESS_EVERY,
    max_fails: LIVENESS_FAILS,
};

/// Watches the socket of our child: `running` only once it answers.
///
/// Call: raced against the child's exit in `watch_child`.
/// Expects: the socket of the launch, the shared state, the spawn
/// time and the timing.
/// Output: returns only when the child is not usable: `Crashed` when
/// the socket never answered within `start_limit` or `max_fails`
/// probes in a row failed (the caller kills the child, so the normal
/// restart follows). Meanwhile the state is `starting` until the
/// first answer, then `running` with `lastError` cleared (a
/// healthy daemon shows no old error).
async fn keep_alive(
    socket: &Path,
    status: &Shared,
    started: Instant,
    timing: Timing,
) -> Outcome {
    let deadline = Instant::now() + timing.start_limit;
    while !probe(socket).await {
        if Instant::now() >= deadline {
            let error = NO_SOCKET_ERROR.to_string();
            return Outcome::Crashed { error, uptime: started.elapsed() };
        }
        tokio::time::sleep(timing.poll).await;
    }
    update(status, |s| {
        s.state = Phase::Running;
        s.last_error = None;
    });
    let mut fails = 0;
    loop {
        tokio::time::sleep(timing.check_every).await;
        if probe(socket).await {
            fails = 0;
            continue;
        }
        fails += 1;
        if fails >= timing.max_fails {
            let error = HUNG_ERROR.to_string();
            return Outcome::Crashed { error, uptime: started.elapsed() };
        }
    }
}

/// Handles a socket that already answers before we spawn.
///
/// Call: `on_answering(&launch).await` after `probe` is true.
/// Expects: the launch (binary and resolved config).
/// Output: `Some(External)` for a daemon not provably ours (also
/// the user's own config), `Some(AdoptedOwn)` for our orphan with
/// the same launch, `None` once our stale orphan is terminated (so
/// the caller spawns ours). A failed termination drops the record
/// and adopts it, so later re-checks never signal it again.
async fn on_answering(launch: &Launch) -> Option<Outcome> {
    let config = &launch.config.path;
    let digest = launch_digest(launch);
    let record = orphan::load(config);
    let ours = match &record {
        Some(r) => orphan::ownership(r.pid, config).await == Ownership::Ours,
        None => false,
    };
    match (orphan::decide(record.as_ref(), ours, digest.as_deref()), record) {
        (Answering::AdoptOwn, Some(r)) => {
            Some(Outcome::AdoptedOwn { pid: r.pid })
        }
        (Answering::ReplaceOrphan, Some(r)) => {
            log::warn!("heartwood: stopping stale daemon pid {}", r.pid);
            let ended = orphan::terminate(r.pid, config, ORPHAN_WAIT).await;
            orphan::clear_if(config, r.pid);
            (!ended).then_some(Outcome::External)
        }
        _ => Some(Outcome::External),
    }
}

/// Digest of a launch for the orphan record.
///
/// Call: `launch_digest(&launch)`.
/// Expects: a launch.
/// Output: `orphan::launch_digest` of binary and config text;
/// `None` for the user's own config (never recorded).
fn launch_digest(launch: &Launch) -> Option<String> {
    let text = launch.config.text.as_deref()?;
    Some(orphan::launch_digest(&launch.bin, text))
}

/// Records our freshly spawned child for the orphan check.
///
/// Call: `remember(&launch, pid)` right after spawning.
/// Expects: the launch and its child's PID.
/// Output: none; only a generated config (`text` set) is recorded.
fn remember(launch: &Launch, pid: u32) {
    if let Some(digest) = launch_digest(launch) {
        orphan::save(&launch.config.path, pid, &digest);
    }
}

/// Forgets a daemon of ours once it has ended.
///
/// Call: `forget(&launch, pid)` after our child or adopted own
/// orphan ended.
/// Expects: the launch and that daemon's PID.
/// Output: none; the record is removed only while it still names
/// this PID (a newer record is kept).
fn forget(launch: &Launch, pid: u32) {
    if launch.config.text.is_some() {
        orphan::clear_if(&launch.config.path, pid);
    }
}

/// Whether stop was requested (or its sender dropped).
///
/// Call: `stop_requested(&mut stopped)` right before spawning.
/// Expects: the stop receiver, not yet completed.
/// Output: `true` when the caller must stop; the receiver must not
/// be polled again then.
fn stop_requested(stopped: &mut oneshot::Receiver<()>) -> bool {
    !matches!(stopped.try_recv(), Err(oneshot::error::TryRecvError::Empty))
}

/// Runs the daemon once, until it exits or stop is requested.
///
/// Call: `run_once(&launch, &status, &mut stopped, adopted).await`.
/// Expects: the stop receiver of this supervisor and the PID of the
/// own orphan adopted by the previous run, if any.
/// Output: `External` / `AdoptedOwn` when a daemon already answers
/// on the socket (nothing spawned; see `on_answering`), `Stopped`
/// (child killed) or `Crashed` with the reason and how long the
/// child ran. Our child is recorded while it runs; a stop requested
/// while an orphan was handled spawns nothing. A recorded daemon of
/// ours that does not answer on this socket (another company or
/// folder, or hung) is terminated before the spawn.
async fn run_once(
    launch: &Launch,
    status: &Shared,
    stopped: &mut oneshot::Receiver<()>,
    adopted: Option<u32>,
) -> Outcome {
    let socket = socket_path(&launch.config.root);
    let answering = probe(&socket).await;
    if let (Some(pid), true) = (adopted, answering) {
        // Already checked once: no `ps` again, only the probe (O-8).
        return Outcome::AdoptedOwn { pid };
    }
    if answering {
        if let Some(outcome) = on_answering(launch).await {
            return outcome;
        }
    } else if launch.config.text.is_some() {
        // Our daemon of an earlier root or config may still run
        // without answering here: it must not outlive its successor.
        orphan::reap(&launch.config.path, ORPHAN_WAIT).await;
    }
    if stop_requested(stopped) {
        return Outcome::Stopped;
    }
    let started = Instant::now();
    let mut child = match spawn_daemon(launch) {
        Ok(child) => child,
        Err(e) => {
            let error = format!("Nie udało się uruchomić Heartwood: {e}");
            return Outcome::Crashed { error, uptime: Duration::ZERO };
        }
    };
    let pid = child.id();
    if let Some(pid) = pid {
        remember(launch, pid);
    }
    if let Some(stderr) = child.stderr.take() {
        forward_stderr(stderr);
    }
    let outcome =
        watch_child(&mut child, &socket, status, stopped, started).await;
    if let Some(pid) = pid {
        forget(launch, pid);
    }
    outcome
}

/// Stops our child politely: SIGTERM, a grace period, then SIGKILL.
///
/// Call: `stop_child(&mut child).await` when stop is requested.
/// Expects: our spawned child (it may have exited already).
/// Output: none; the child is reaped. SIGTERM lets the daemon finish
/// a write and release its locks; only a child still alive after
/// `ORPHAN_WAIT` gets SIGKILL.
async fn stop_child(child: &mut Child) {
    if let Some(pid) = child.id() {
        orphan::request_stop(pid).await;
        if tokio::time::timeout(ORPHAN_WAIT, child.wait()).await.is_ok() {
            return;
        }
    }
    let _ = child.kill().await;
}

/// Waits for our running child to exit or for stop.
///
/// Call: `watch_child(&mut child, &socket, status, stopped, started)`.
/// Expects: the spawned child, its socket, the shared state, the
/// stop receiver and the spawn time.
/// Output: `Crashed` when the child exits, never answers or hangs
/// (then it is stopped first), `Stopped` (child stopped) on stop;
/// marks `running` meanwhile (see `keep_alive`).
async fn watch_child(
    child: &mut Child,
    socket: &Path,
    status: &Shared,
    stopped: &mut oneshot::Receiver<()>,
    started: Instant,
) -> Outcome {
    tokio::select! {
        exit = child.wait() => {
            let error = match exit {
                Ok(code) => format!("Heartwood zakończył pracę ({code})."),
                Err(e) => format!("Nie można sprawdzić procesu Heartwood: {e}"),
            };
            Outcome::Crashed { error, uptime: started.elapsed() }
        }
        outcome = keep_alive(socket, status, started, TIMING) => {
            stop_child(child).await;
            outcome
        }
        _ = stopped => {
            stop_child(child).await;
            Outcome::Stopped
        }
    }
}

/// Records a crash and picks the restart delay.
///
/// Call: `record_crash(&status, error, uptime)` after a crash.
/// Expects: the reason and how long the child ran.
/// Output: `Some(delay)`; the state is `restarting` with `lastError`
/// and the updated restart count. `None` once `MAX_QUICK_CRASHES`
/// short runs followed each other: the state is `failed` (error kept)
/// and the supervisor stops trying.
fn record_crash(
    status: &Shared,
    error: String,
    uptime: Duration,
) -> Option<Duration> {
    log::warn!("heartwood: {error}");
    let mut delay = None;
    update(status, |s| {
        let (restarts, wait) = after_crash(s.restarts, uptime);
        s.restarts = restarts;
        s.last_error = Some(error);
        if restarts >= MAX_QUICK_CRASHES {
            s.state = Phase::Failed;
        } else {
            s.state = Phase::Restarting;
            delay = Some(wait);
        }
    });
    delay
}

/// Records an adopted external daemon.
///
/// Call: `record_external(&status)` when the socket already answers.
/// Expects: the shared state.
/// Output: `EXTERNAL_RECHECK`; the state is `running` with
/// `EXTERNAL_NOTE` as `lastError`.
fn record_external(status: &Shared) -> Duration {
    update(status, |s| {
        s.state = Phase::Running;
        s.last_error = Some(EXTERNAL_NOTE.to_string());
    });
    EXTERNAL_RECHECK
}

/// Records our own earlier daemon adopted with the same config.
///
/// Call: `record_own(&status)` for `Outcome::AdoptedOwn`.
/// Expects: the shared state.
/// Output: `EXTERNAL_RECHECK`; the state is `running` and any old
/// error or note is dropped (the daemon is ours and answers).
fn record_own(status: &Shared) -> Duration {
    update(status, |s| {
        s.state = Phase::Running;
        s.last_error = None;
    });
    EXTERNAL_RECHECK
}

/// Stops our adopted orphan like our own child.
///
/// Call: `stop_own(&launch, pid).await` when stop is requested
/// while an `AdoptedOwn` daemon runs.
/// Expects: the launch and the PID from the record.
/// Output: none; the PID is terminated only while the record still
/// names it and `ownership` says `Ours`, then that record is
/// removed.
async fn stop_own(launch: &Launch, pid: u32) {
    let config = &launch.config.path;
    let recorded = orphan::load(config).is_some_and(|r| r.pid == pid);
    if recorded && orphan::ownership(pid, config).await == Ownership::Ours {
        orphan::terminate(pid, config, ORPHAN_WAIT).await;
    }
    forget(launch, pid);
}

/// Supervisor loop: runs the daemon and restarts it with backoff.
///
/// Call: spawned by `Supervisor::start`.
/// Expects: the launch, the shared state and the stop receiver.
/// Output: none; ends when stop is requested (or its sender is
/// dropped), with our child or adopted own orphan stopped. An
/// external daemon on the socket is adopted, re-checked and left
/// running; ours starts once it stops answering. After
/// `MAX_QUICK_CRASHES` short runs in a row it ends too, with state
/// `failed`.
async fn supervise(
    launch: Launch,
    status: Shared,
    mut stopped: oneshot::Receiver<()>,
) {
    let mut adopted = None;
    loop {
        let mut own = None;
        let wait = match run_once(&launch, &status, &mut stopped, adopted).await {
            Outcome::Stopped => return,
            Outcome::External => record_external(&status),
            Outcome::AdoptedOwn { pid } => {
                own = Some(pid);
                record_own(&status)
            }
            Outcome::Crashed { error, uptime } => {
                match record_crash(&status, error, uptime) {
                    Some(wait) => wait,
                    None => return,
                }
            }
        };
        adopted = own;
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = &mut stopped => {
                if let Some(pid) = own {
                    stop_own(&launch, pid).await;
                }
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_and_caps() {
        assert_eq!(next_delay(0), Duration::from_secs(1));
        assert_eq!(next_delay(3), Duration::from_secs(8));
        assert_eq!(next_delay(10), Duration::from_secs(60));
        assert_eq!(next_delay(u32::MAX), Duration::from_secs(60));
    }

    #[test]
    fn stable_run_resets_restart_count() {
        let short = Duration::from_secs(1);
        assert_eq!(after_crash(0, short), (1, Duration::from_secs(1)));
        assert_eq!(after_crash(3, short), (4, Duration::from_secs(8)));
        assert_eq!(after_crash(3, STABLE_RUN), (1, Duration::from_secs(1)));
    }

    #[test]
    fn crash_loop_gives_up_after_the_limit() {
        let status: Shared = Arc::new(Mutex::new(HeartwoodInfo {
            state: Phase::Starting,
            root: String::new(),
            restarts: 0,
            last_error: None,
        }));
        let short = Duration::from_secs(1);
        for n in 1..MAX_QUICK_CRASHES {
            let wait = record_crash(&status, format!("e{n}"), short);
            assert!(wait.is_some(), "gave up too early at {n}");
            assert_eq!(update_state(&status), Phase::Restarting);
        }
        assert_eq!(record_crash(&status, "last".into(), short), None);
        assert_eq!(update_state(&status), Phase::Failed);
        let kept = status.lock().unwrap().last_error.clone();
        assert_eq!(kept.as_deref(), Some("last"));
    }

    #[test]
    fn a_stable_run_does_not_count_towards_the_limit() {
        let status: Shared = Arc::new(Mutex::new(HeartwoodInfo {
            state: Phase::Running,
            root: String::new(),
            restarts: MAX_QUICK_CRASHES - 1,
            last_error: None,
        }));
        assert!(record_crash(&status, "e".into(), STABLE_RUN).is_some());
        assert_eq!(update_state(&status), Phase::Restarting);
    }

    /// Phase in a shared state.
    ///
    /// Call: `update_state(&status)`.
    /// Expects: the shared state.
    /// Output: its current phase.
    fn update_state(status: &Shared) -> Phase {
        status.lock().unwrap().state
    }

    #[test]
    fn info_serializes_camel_case_and_snake_phase() {
        let info = HeartwoodInfo {
            state: Phase::NotInstalled,
            root: "/r".into(),
            restarts: 2,
            last_error: Some("x".into()),
        };
        assert_eq!(
            serde_json::to_value(&info).unwrap(),
            serde_json::json!({
                "state": "not_installed",
                "root": "/r",
                "restarts": 2,
                "lastError": "x"
            })
        );
    }
}

#[cfg(all(test, unix))]
mod process_tests {
    use super::*;
    use crate::heartwood::testutil::{answer_forever, temp_dir, wait_until};

    /// Writes an executable shell script used as the daemon binary.
    ///
    /// Call: `script(&dir, "exit 1")`.
    /// Expects: an existing directory and a shell body.
    /// Output: the script path (mode 0755).
    fn script(dir: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("hw.sh");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        let mode = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(&path, mode).unwrap();
        path
    }

    /// Launch of a script daemon with `dir` as the sync root.
    ///
    /// Call: `launch(&dir, bin)`.
    /// Expects: a temp directory and the script.
    /// Output: the launch (config file is never read by scripts).
    fn launch(dir: &Path, bin: PathBuf) -> Launch {
        let config = Resolved {
            path: dir.join("hw.toml"),
            text: None,
            root: dir.to_path_buf(),
        };
        Launch { bin, config }
    }

    /// Launch with a generated config text (orphan check active).
    ///
    /// Call: `own_launch(&dir, bin, "text")`.
    /// Expects: a temp directory, the script and a config text.
    /// Output: the launch; the config path is `dir/hw.toml`.
    fn own_launch(dir: &Path, bin: PathBuf, text: &str) -> Launch {
        let mut l = launch(dir, bin);
        l.config.text = Some(text.to_string());
        l
    }

    /// A detached fake daemon process, killed when dropped.
    struct Fake {
        pid: u32,
    }

    impl Drop for Fake {
        /// Call: implicit at the end of a test.
        /// Expects: nothing.
        /// Output: none; its `sleep` child and the process get
        /// SIGKILL (errors ignored).
        fn drop(&mut self) {
            let _ = std::process::Command::new("/usr/bin/pkill")
                .args(["-KILL", "-P", &self.pid.to_string()])
                .status();
            let _ = std::process::Command::new("/bin/kill")
                .args(["-KILL", &self.pid.to_string()])
                .stderr(Stdio::null())
                .status();
        }
    }

    /// Starts a detached process that looks like a daemon in `ps`.
    ///
    /// Call: `fake_daemon(&dir, "heartwood", &config)`.
    /// Expects: a temp directory, the name for `argv[0]` and the
    /// config path for its command line.
    /// Output: `/bin/sh` run through a symlink `<dir>/<name>` (so its
    /// name is `<name>` on macOS and Linux), waiting ~60 s, with
    /// args ending in `--config <config> daemon`; returned only once
    /// `ps` shows that (no exec race); reparented away from the test
    /// so it is reaped.
    fn fake_daemon(dir: &Path, name: &str, config: &Path) -> Fake {
        let bin = dir.join(name);
        std::os::unix::fs::symlink("/bin/sh", &bin).unwrap();
        let pid_file = dir.join(format!("{name}.fakepid"));
        let cmd = format!(
            "'{}' -c 'sleep 60; :' sh --config '{}' daemon \
             & echo $! > '{}'",
            bin.display(),
            config.display(),
            pid_file.display()
        );
        // No pipes: `output()` could wait for the background child.
        std::process::Command::new("/bin/sh")
            .args(["-c", &cmd])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        let text = std::fs::read_to_string(&pid_file).unwrap();
        let pid = text.trim().parse().unwrap();
        let fake = Fake { pid };
        for _ in 0..100 {
            if cmdline(pid).trim_end().ends_with("daemon") {
                return fake;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("fake daemon {pid} did not start: {:?}", cmdline(pid));
    }

    /// Command line of a PID, as the ownership check sees it.
    ///
    /// Call: `cmdline(pid)`.
    /// Expects: any PID.
    /// Output: the args joined with spaces (`/proc` on Linux,
    /// `/bin/ps -o args=` elsewhere); empty when unreadable.
    fn cmdline(pid: u32) -> String {
        if cfg!(target_os = "linux") {
            let raw = std::fs::read(format!("/proc/{pid}/cmdline"))
                .unwrap_or_default();
            return String::from_utf8_lossy(&raw).replace('\0', " ");
        }
        let ps = std::process::Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "args="])
            .output()
            .unwrap();
        String::from_utf8_lossy(&ps.stdout).into_owned()
    }

    /// Whether a PID is alive.
    ///
    /// Call: `alive(pid)`.
    /// Expects: any PID.
    /// Output: `kill -0` success.
    fn alive(pid: u32) -> bool {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    }

    /// Serves a fake daemon on the socket of `dir`.
    ///
    /// Call: `fake_socket(&dir)` inside a Tokio runtime.
    /// Expects: a temp directory used as the sync root.
    /// Output: none; the socket answers until the runtime ends.
    fn fake_socket(dir: &Path) {
        let sock = socket_path(dir);
        std::fs::create_dir_all(sock.parent().unwrap()).unwrap();
        answer_forever(tokio::net::UnixListener::bind(&sock).unwrap());
    }

    /// Digest the supervisor records for a launch with that text.
    ///
    /// Call: `digest_of(&launch)`.
    /// Expects: a launch with a config text.
    /// Output: `orphan::launch_digest` of its binary and text.
    fn digest_of(l: &Launch) -> String {
        orphan::launch_digest(&l.bin, l.config.text.as_deref().unwrap())
    }

    /// Adopted-or-external check for a recorded fake that must live.
    ///
    /// Call: `assert_untouched(&dir, "sleepy", &other_cfg).await`.
    /// Expects: the fake's name and the config on its command line.
    /// Output: none; panics unless the fake survives and the socket
    /// is adopted as external.
    async fn assert_untouched(dir: &Path, name: &str, fake_cfg: &Path) {
        fake_socket(dir);
        let fake = fake_daemon(dir, name, fake_cfg);
        let l = own_launch(dir, script(dir, "exit 1"), "new");
        orphan::save(&l.config.path, fake.pid, "0000000000000000");
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        let adopted = wait_until(Duration::from_secs(5), || {
            sup.info().last_error.as_deref() == Some(EXTERNAL_NOTE)
        })
        .await;
        assert!(adopted, "{:?}", sup.info());
        assert!(alive(fake.pid), "a process that is not ours was killed");
        sup.stop(Phase::Disabled).await;
        assert!(alive(fake.pid), "stop killed a process that is not ours");
    }

    #[tokio::test]
    async fn stale_orphan_is_replaced_and_ours_recorded() {
        let dir = temp_dir();
        fake_socket(&dir);
        let cfg = dir.join("hw.toml");
        let fake = fake_daemon(&dir, "heartwood", &cfg);
        orphan::save(&cfg, fake.pid, "0000000000000000");
        let marker = dir.join("spawned");
        let body = format!("touch '{}'\nexec sleep 30", marker.display());
        let l = own_launch(&dir, script(&dir, &body), "new");
        let want = digest_of(&l);
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        let up = wait_until(Duration::from_secs(10), || marker.exists()).await;
        assert!(up, "{:?}", sup.info());
        assert!(!alive(fake.pid), "stale orphan still running");
        let rec = orphan::load(&cfg).expect("record of our child");
        assert_eq!(rec.digest, want);
        assert_ne!(rec.pid, fake.pid);
        sup.stop(Phase::Disabled).await;
        assert!(orphan::load(&cfg).is_none(), "record kept after stop");
    }

    #[tokio::test]
    async fn same_config_orphan_is_adopted_without_note() {
        let dir = temp_dir();
        fake_socket(&dir);
        let cfg = dir.join("hw.toml");
        let fake = fake_daemon(&dir, "heartwood", &cfg);
        let marker = dir.join("spawned");
        let body = format!("touch '{}'", marker.display());
        let l = own_launch(&dir, script(&dir, &body), "same");
        orphan::save(&cfg, fake.pid, &digest_of(&l));
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        let running = wait_until(Duration::from_secs(5), || {
            sup.info().state == Phase::Running
        })
        .await;
        assert!(running, "{:?}", sup.info());
        assert_eq!(sup.info().last_error, None);
        assert!(!marker.exists(), "own daemon must not be spawned");
        assert!(alive(fake.pid));
    }

    #[tokio::test]
    async fn adopted_own_orphan_is_stopped_like_our_child() {
        let dir = temp_dir();
        fake_socket(&dir);
        let cfg = dir.join("hw.toml");
        let fake = fake_daemon(&dir, "heartwood", &cfg);
        let l = own_launch(&dir, script(&dir, "exit 1"), "same");
        orphan::save(&cfg, fake.pid, &digest_of(&l));
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        let running = wait_until(Duration::from_secs(5), || {
            sup.info().state == Phase::Running
        })
        .await;
        assert!(running, "{:?}", sup.info());
        sup.stop(Phase::Disabled).await;
        let gone = wait_until(Duration::from_secs(5), || !alive(fake.pid)).await;
        assert!(gone, "adopted own orphan still running after stop");
        assert!(orphan::load(&cfg).is_none(), "record kept after stop");
    }

    #[tokio::test]
    async fn orphan_of_another_root_is_stopped_before_ours_starts() {
        // The orphan served root A; now root B (nothing answers) starts.
        let dir = temp_dir();
        let cfg = dir.join("hw.toml");
        let fake = fake_daemon(&dir, "heartwood", &cfg);
        orphan::save(&cfg, fake.pid, "0000000000000000");
        let root_b = dir.join("b");
        std::fs::create_dir_all(&root_b).unwrap();
        let marker = dir.join("spawned");
        let body = format!("touch '{}'\nexec sleep 30", marker.display());
        let mut l = own_launch(&dir, script(&dir, &body), "root b");
        l.config.root = root_b;
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        assert!(wait_until(Duration::from_secs(10), || marker.exists()).await);
        assert!(!alive(fake.pid), "orphan of the other root still runs");
        sup.stop(Phase::Disabled).await;
    }

    #[tokio::test]
    async fn stale_record_of_a_foreign_program_is_dropped_not_signalled() {
        let dir = temp_dir();
        let cfg = dir.join("hw.toml");
        let fake = fake_daemon(&dir, "sleepy", &cfg);
        orphan::save(&cfg, fake.pid, "0000000000000000");
        assert!(orphan::reap(&cfg, Duration::from_millis(200)).await);
        assert!(alive(fake.pid), "a foreign process was signalled");
        assert!(orphan::load(&cfg).is_none());
    }

    #[tokio::test]
    async fn recorded_pid_of_other_program_is_never_killed() {
        let dir = temp_dir();
        let cfg = dir.join("hw.toml");
        assert_untouched(&dir, "sleepy", &cfg).await;
    }

    #[tokio::test]
    async fn heartwood_with_other_config_is_never_killed() {
        let dir = temp_dir();
        let other = dir.join("other.toml");
        assert_untouched(&dir, "heartwood", &other).await;
    }

    #[tokio::test]
    async fn crashing_daemon_is_restarting() {
        let dir = temp_dir();
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, "exit 1"))).await.unwrap();
        let crashed = wait_until(Duration::from_secs(5), || {
            let i = sup.info();
            i.state == Phase::Restarting && i.restarts >= 1
        })
        .await;
        assert!(crashed, "{:?}", sup.info());
        assert!(sup.info().last_error.is_some());
        sup.stop(Phase::Disabled).await;
    }

    /// Timing with short waits for the liveness tests.
    const FAST: Timing = Timing {
        start_limit: Duration::from_millis(400),
        poll: Duration::from_millis(20),
        check_every: Duration::from_millis(50),
        max_fails: 2,
    };

    /// Shared state of a starting daemon with an old crash error.
    ///
    /// Call: `starting_status()`.
    /// Expects: nothing.
    /// Output: a state `restarting` with `lastError` set.
    fn starting_status() -> Shared {
        Arc::new(Mutex::new(HeartwoodInfo {
            state: Phase::Restarting,
            root: String::new(),
            restarts: 2,
            last_error: Some("old crash".into()),
        }))
    }

    #[tokio::test]
    async fn silent_child_is_not_running_and_is_given_up_on() {
        let dir = temp_dir();
        let status = starting_status();
        let out = keep_alive(&socket_path(&dir), &status, Instant::now(), FAST).await;
        match out {
            Outcome::Crashed { error, .. } => assert_eq!(error, NO_SOCKET_ERROR),
            _ => panic!("a child without a socket must count as crashed"),
        }
        assert_ne!(status.lock().unwrap().state, Phase::Running);
    }

    #[tokio::test]
    async fn answering_child_is_running_and_old_error_is_cleared() {
        let dir = temp_dir();
        fake_socket(&dir);
        let status = starting_status();
        let task = {
            let (dir, status) = (dir.clone(), status.clone());
            tokio::spawn(async move {
                keep_alive(&socket_path(&dir), &status, Instant::now(), FAST).await
            })
        };
        let up = wait_until(Duration::from_secs(2), || {
            status.lock().unwrap().state == Phase::Running
        })
        .await;
        assert!(up);
        assert_eq!(status.lock().unwrap().last_error, None);
        task.abort();
    }

    #[tokio::test]
    async fn child_whose_socket_goes_silent_is_given_up_on() {
        let dir = temp_dir();
        let sock = socket_path(&dir);
        std::fs::create_dir_all(sock.parent().unwrap()).unwrap();
        let listener = tokio::net::UnixListener::bind(&sock).unwrap();
        let serving = tokio::spawn(async move {
            // Answers the first probe only, then hangs up on everyone.
            if let Ok((stream, _)) = listener.accept().await {
                crate::heartwood::testutil::answer_one(stream).await;
            }
            drop(listener);
        });
        let status = starting_status();
        let out = keep_alive(&sock, &status, Instant::now(), FAST).await;
        serving.abort();
        match out {
            Outcome::Crashed { error, .. } => assert_eq!(error, HUNG_ERROR),
            _ => panic!("a hung child must count as crashed"),
        }
    }

    #[tokio::test]
    async fn failed_supervisor_starts_again_on_the_same_launch() {
        let dir = temp_dir();
        let marker = dir.join("runs");
        let body = format!("echo x >> '{}'\nexit 1", marker.display());
        let l = launch(&dir, script(&dir, &body));
        let sup = Supervisor::default();
        sup.start(l.clone()).await.unwrap();
        update(&sup.status, |s| s.state = Phase::Failed);
        let runs = || std::fs::read_to_string(&marker).unwrap_or_default().lines().count();
        let before = runs();
        sup.start(l).await.unwrap();
        assert_eq!(sup.info().state, Phase::Starting);
        assert!(wait_until(Duration::from_secs(3), || runs() > before).await);
        sup.stop(Phase::Disabled).await;
    }

    #[tokio::test]
    async fn stop_forgets_the_root_so_no_call_reaches_the_old_socket() {
        let dir = temp_dir();
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, "exec sleep 30"))).await.unwrap();
        assert_eq!(sup.socket(), Some(socket_path(&dir)));
        sup.stop(Phase::Disabled).await;
        assert_eq!(sup.socket(), None);
        assert_eq!(sup.info().root, "");
    }

    #[tokio::test]
    async fn aborted_stop_does_not_leave_a_stale_record() {
        let dir = temp_dir();
        let cfg = dir.join("hw.toml");
        let pid_file = dir.join("pid");
        let body = format!("echo $$ > '{}'\nexec sleep 30", pid_file.display());
        let l = own_launch(&dir, script(&dir, &body), "t");
        let sup = Supervisor::default();
        sup.start(l).await.unwrap();
        assert!(wait_until(Duration::from_secs(5), || {
            pid_file.exists() && orphan::load(&cfg).is_some()
        })
        .await);
        let running = sup.current.lock().await.take().unwrap();
        // No time to finish: the task is aborted mid-stop.
        halt_within(running, Duration::ZERO).await;
        assert!(orphan::load(&cfg).is_none(), "stale record after abort");
        let pid: u32 = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(wait_until(Duration::from_secs(3), || !alive(pid)).await);
    }

    #[tokio::test]
    async fn stop_kills_the_daemon() {
        let dir = temp_dir();
        let pid_file = dir.join("pid");
        let body = format!("echo $$ > '{}'\nexec sleep 30", pid_file.display());
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, &body))).await.unwrap();
        let up = wait_until(Duration::from_secs(5), || pid_file.exists()).await;
        assert!(up);
        assert_eq!(sup.info().state, Phase::Starting);
        let pid = std::fs::read_to_string(&pid_file).unwrap();
        sup.stop(Phase::Disabled).await;
        let alive = std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success();
        assert!(!alive, "daemon still running after stop");
        assert_eq!(sup.info().state, Phase::Disabled);
    }

    #[tokio::test]
    async fn stop_sends_sigterm_before_any_kill() {
        let dir = temp_dir();
        let started = dir.join("started");
        let term = dir.join("got-term");
        let body = format!(
            "trap 'touch \'{}\'; exit 0' TERM\ntouch '{}'\nsleep 30 &\nwait",
            term.display(),
            started.display()
        );
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, &body))).await.unwrap();
        assert!(wait_until(Duration::from_secs(5), || started.exists()).await);
        sup.stop(Phase::Disabled).await;
        assert!(term.exists(), "the daemon was killed without SIGTERM");
    }

    #[tokio::test]
    async fn daemon_ignoring_sigterm_is_killed_after_the_grace_period() {
        let dir = temp_dir();
        let pid_file = dir.join("pid");
        let body = format!(
            "trap '' TERM\necho $$ > '{}'\nwhile :; do sleep 1; done",
            pid_file.display()
        );
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, &body))).await.unwrap();
        assert!(wait_until(Duration::from_secs(5), || pid_file.exists()).await);
        // Let the script reach `trap` and the loop.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let pid: u32 = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        sup.stop(Phase::Disabled).await;
        assert!(!alive(pid), "a daemon ignoring SIGTERM must still be killed");
    }

    #[tokio::test]
    async fn config_is_replaced_only_after_the_old_daemon_stopped() {
        let dir = temp_dir();
        let cfg = dir.join("hw.toml");
        let seen = dir.join("seen-at-term");
        let started = dir.join("started");
        let body = format!(
            "trap 'cat \'{}\' > \'{}\'; exit 0' TERM\ntouch '{}'\nsleep 30 &\nwait",
            cfg.display(),
            seen.display(),
            started.display()
        );
        let bin = script(&dir, &body);
        let sup = Supervisor::default();
        sup.start(own_launch(&dir, bin.clone(), "old\n")).await.unwrap();
        assert!(wait_until(Duration::from_secs(5), || started.exists()).await);
        sup.start(own_launch(&dir, bin, "new\n")).await.unwrap();
        assert_eq!(std::fs::read_to_string(&seen).unwrap(), "old\n");
        assert_eq!(std::fs::read_to_string(&cfg).unwrap(), "new\n");
        sup.stop(Phase::Disabled).await;
    }

    #[tokio::test]
    async fn unwritable_config_starts_nothing() {
        let dir = temp_dir();
        let blocker = dir.join("file");
        std::fs::write(&blocker, "x").unwrap();
        let mut l = own_launch(&dir, script(&dir, "exit 1"), "t");
        l.config.path = blocker.join("hw.toml");
        let sup = Supervisor::default();
        assert_eq!(sup.start(l).await, Err("CONFIG_WRITE".to_string()));
        assert_eq!(sup.info().state, Phase::Disabled);
        assert_eq!(sup.info().last_error.as_deref(), Some("CONFIG_WRITE"));
    }

    #[tokio::test]
    async fn external_daemon_is_adopted_not_spawned() {
        let dir = temp_dir();
        let sock = socket_path(&dir);
        std::fs::create_dir_all(sock.parent().unwrap()).unwrap();
        answer_forever(tokio::net::UnixListener::bind(&sock).unwrap());
        let marker = dir.join("spawned");
        let body = format!("touch '{}'", marker.display());
        let sup = Supervisor::default();
        sup.start(launch(&dir, script(&dir, &body))).await.unwrap();
        let adopted = wait_until(Duration::from_secs(5), || {
            sup.info().last_error.as_deref() == Some(EXTERNAL_NOTE)
        })
        .await;
        assert!(adopted, "{:?}", sup.info());
        assert_eq!(sup.info().state, Phase::Running);
        assert_eq!(sup.info().restarts, 0);
        assert!(!marker.exists(), "own daemon must not be spawned");
        sup.stop(Phase::Disabled).await;
    }
}
