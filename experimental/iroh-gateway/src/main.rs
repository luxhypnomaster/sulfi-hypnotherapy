use anyhow::{Result, Context};
use iroh::{Endpoint, SecretKey, endpoint::presets};
use std::{sync::Arc, time::Duration, net::SocketAddr};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout, io::AsyncWriteExt};
const ALPN: &[u8] = b"alchemic/https/1";
#[tokio::main]
async fn main() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--derive-endpoint-id") {
        use std::io::Read;
        let mut raw = [0u8;32];
        let mut input = std::io::stdin().lock();
        input.read_exact(&mut raw).context("invalid derive input")?;
        anyhow::ensure!(input.read(&mut [0u8;1])? == 0, "invalid derive input");
        let id = SecretKey::from_bytes(&raw).public();
        raw.fill(0);
        println!("{}", id);
        return Ok(());
    }
    if std::env::var("ALCHEMIC_IROH_ENABLED").as_deref() != Ok("1") { return Ok(()); }
    let origin: SocketAddr = std::env::var("ALCHEMIC_IROH_ORIGIN")?.parse()?;
    anyhow::ensure!(origin.ip().is_loopback(), "experimental origin must be loopback");
    let key_path = std::env::var("ALCHEMIC_IROH_KEY_FILE").context("identity path missing")?;
    let expected = std::env::var("ALCHEMIC_IROH_EXPECTED_ENDPOINT_ID").context("expected identity missing")?;
    let secret = load_identity(std::path::Path::new(&key_path), &expected)?;
    let endpoint = Endpoint::builder(presets::N0).secret_key(secret).alpns(vec![ALPN.to_vec()]).bind().await?;
    let limit = Arc::new(Semaphore::new(16));
    let streams = Arc::new(Semaphore::new(64));
    let mut connections = tokio::task::JoinSet::new();
    eprintln!("gateway ready; vpn_route=UNKNOWN");
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                let Ok(permit) = limit.clone().try_acquire_owned() else { drop(incoming); continue };
                let streams = streams.clone();
                connections.spawn(async move {
                    let _permit = permit;
                    let result: Result<()> = async {
                        let conn = timeout(Duration::from_secs(10), incoming).await??;
                        eprintln!("peer={} path=unknown vpn_route=UNKNOWN", conn.remote_id());
                        let local = Arc::new(Semaphore::new(8));
                        let mut active = tokio::task::JoinSet::new();
                        loop {
                            tokio::select! {
                                _ = conn.closed() => break,
                                _ = active.join_next(), if !active.is_empty() => {},
                                incoming = timeout(Duration::from_secs(120), conn.accept_bi()) => {
                                    let (mut send, mut recv) = match incoming {
                                        Ok(Ok(pair)) => pair,
                                        Ok(Err(_)) => break,
                                        Err(_) if !active.is_empty() => continue,
                                        Err(_) => break,
                                    };
                                    let (Ok(local_permit), Ok(global_permit)) = (local.clone().try_acquire_owned(), streams.clone().try_acquire_owned()) else {
                                        // Dropping unfinished streams resets the rejected stream.
                                        drop(send); drop(recv); continue
                                    };
                                    active.spawn(async move {
                                        let (_local, _global) = (local_permit, global_permit);
                                        let result: Result<()> = async {
                                            let tcp = timeout(Duration::from_secs(5), TcpStream::connect(origin)).await??;
                                            let (mut rd, mut wr) = tcp.into_split();
                                            let activity = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));
                                            let a = activity.clone();
                                            let b = activity.clone();
                                            let pump = async {
                                                tokio::try_join!(
                                                    async { copy_activity(&mut recv, &mut wr, a).await?; wr.shutdown().await?; Ok::<_, anyhow::Error>(()) },
                                                    async { copy_activity(&mut rd, &mut send, b).await?; send.finish().context("finish")?; Ok::<_, anyhow::Error>(()) }
                                                )
                                            };
                                            tokio::select! {
                                                result = timeout(Duration::from_secs(600), pump) => { result??; },
                                                _ = wait_idle(activity) => anyhow::bail!("stream idle"),
                                            }
                                            Ok(())
                                        }.await;
                                        if result.is_err() { eprintln!("gateway stream failed"); }
                                    });
                                }
                            }
                        }
                        active.shutdown().await;
                        Ok(())
                    }.await;
                    if result.is_err() { eprintln!("gateway connection failed"); }
                });
            }
        }
    }
    endpoint.close().await;
    connections.shutdown().await;
    Ok(())
}

// The provisioner, not the serving process, owns generation. Every startup
// must compare the loaded key with an independently retained public ID.
fn load_identity(path: &std::path::Path, expected: &str) -> Result<SecretKey> {
    use std::{fs, io::Read};
    let before = fs::symlink_metadata(path).context("identity missing")?;
    anyhow::ensure!(before.is_file(), "identity is not a regular file");
    let mut file = fs::File::open(path).context("identity unavailable")?;
    let actual = file.metadata()?;
    anyhow::ensure!(actual.is_file() && actual.len() == 32, "invalid identity length");
    #[cfg(unix)] {
        use std::os::unix::fs::MetadataExt;
        anyhow::ensure!(actual.mode() & 0o077 == 0, "identity permissions");
        anyhow::ensure!(before.dev() == actual.dev() && before.ino() == actual.ino(), "identity changed during open");
    }
    let mut raw = [0u8; 32];
    file.read_exact(&mut raw)?;
    anyhow::ensure!(file.read(&mut [0u8; 1])? == 0, "invalid identity length");
    let secret = SecretKey::from_bytes(&raw);
    raw.fill(0);
    anyhow::ensure!(!expected.is_empty() && secret.public().to_string() == expected, "identity mismatch");
    Ok(secret)
}

#[cfg(all(test, unix))]
mod identity_tests {
    use super::*;
    use std::{fs, io::Write, os::unix::fs::OpenOptionsExt, path::PathBuf};
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("alchemic-identity-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn key(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::OpenOptions::new().create_new(true).write(true).mode(0o600).open(&path).unwrap().write_all(bytes).unwrap();
            path
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }

    #[test]
    fn restart_update_rollback_and_synthetic_restore_keep_identity() {
        let f = Fixture::new();
        let seed = [42u8; 32];
        let expected = SecretKey::from_bytes(&seed).public().to_string();
        let path = f.key("installed", &seed);
        for _ in 0..3 {
            assert_eq!(load_identity(&path, &expected).unwrap().public().to_string(), expected);
        }
        let restored = f.key("restored", &fs::read(path).unwrap());
        assert_eq!(load_identity(&restored, &expected).unwrap().public().to_string(), expected);
    }
    #[test]
    fn missing_corrupt_and_wrong_identity_fail_closed_without_creation() {
        let f = Fixture::new();
        let expected = SecretKey::from_bytes(&[42u8;32]).public().to_string();
        let missing = f.0.join("missing");
        assert!(load_identity(&missing, &expected).is_err());
        assert!(!missing.exists());
        assert!(load_identity(&f.key("short", &[1u8;31]), &expected).is_err());
        assert!(load_identity(&f.key("long", &[1u8;33]), &expected).is_err());
        assert!(load_identity(&f.key("replaced", &[43u8;32]), &expected).is_err());
    }
    #[test]
    fn unsafe_permissions_and_symlinks_rejected() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let f = Fixture::new();
        let expected = SecretKey::from_bytes(&[42u8;32]).public().to_string();
        let path = f.key("seed", &[42u8;32]);
        let link = f.0.join("link");
        symlink(&path, &link).unwrap();
        assert!(load_identity(&link, &expected).is_err());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(load_identity(&path, &expected).is_err());
    }
}

async fn copy_activity<R: tokio::io::AsyncRead + Unpin, W: tokio::io::AsyncWrite + Unpin>(
    reader: &mut R, writer: &mut W, activity: Arc<std::sync::Mutex<std::time::Instant>>,
) -> Result<()> {
    use tokio::io::AsyncReadExt;
    let mut buf = [0u8;8192];
    loop {
        let n = reader.read(&mut buf).await?;
        if n == 0 { return Ok(()); }
        let mut offset = 0;
        while offset < n {
            let count = writer.write(&buf[offset..n]).await?;
            anyhow::ensure!(count > 0, "write stalled");
            offset += count;
            *activity.lock().unwrap() = std::time::Instant::now();
        }
    }
}

async fn wait_idle(activity: Arc<std::sync::Mutex<std::time::Instant>>) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if activity.lock().unwrap().elapsed() >= Duration::from_secs(60) { return; }
    }
}
