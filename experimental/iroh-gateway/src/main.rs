use anyhow::{Result, Context};
use iroh::{Endpoint, SecretKey, endpoint::presets};
use std::{sync::Arc, time::Duration, net::SocketAddr};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout, io::AsyncWriteExt};
const ALPN: &[u8] = b"alchemic/https/1";
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(120);
const ORIGIN_TIMEOUT: Duration = Duration::from_secs(10);
const PROGRESS_IDLE: Duration = Duration::from_secs(120);
const CONNECTION_IDLE: Duration = Duration::from_secs(150);
const QUIC_IDLE: Duration = Duration::from_secs(150);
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
    let endpoint = Endpoint::builder(presets::N0).secret_key(secret).alpns(vec![ALPN.to_vec()]).transport_config(transport_limits()).bind().await?;
    serve(endpoint, origin, async {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            if let Ok(mut term) = signal(SignalKind::terminate()) {
                tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
                return;
            }
        }
        let _ = tokio::signal::ctrl_c().await;
    }).await;
    Ok(())
}

fn transport_limits() -> iroh::endpoint::QuicTransportConfig {
    iroh::endpoint::QuicTransportConfig::builder()
        .max_idle_timeout(Some(QUIC_IDLE.try_into().expect("bounded QUIC idle")))
        .max_concurrent_bidi_streams(8u32.into())
        .max_concurrent_uni_streams(0u32.into())
        .stream_receive_window(65536u32.into())
        .receive_window(524288u32.into())
        .send_window(524288)
        .build()
}

struct Rate { start: std::time::Instant, used: u32, max: u32 }
impl Rate {
    fn new(max: u32) -> Self { Self { start: std::time::Instant::now(), used: 0, max } }
    fn allow(&mut self) -> bool {
        if self.start.elapsed() >= Duration::from_secs(1) { self.start = std::time::Instant::now(); self.used = 0; }
        if self.used >= self.max { return false; }
        self.used += 1;
        true
    }
}

async fn serve(endpoint: Endpoint, origin: SocketAddr, stop: impl std::future::Future<Output=()>) {
    tokio::pin!(stop);
    let mut admission = Rate::new(32);
    let limit = Arc::new(Semaphore::new(16));
    let streams = Arc::new(Semaphore::new(64));
    let mut connections = tokio::task::JoinSet::new();
    eprintln!("gateway ready; vpn_route=UNKNOWN");
    loop {
        tokio::select! {
            _ = &mut stop => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                if !admission.allow() { drop(incoming); continue; }
                let Ok(permit) = limit.clone().try_acquire_owned() else { drop(incoming); continue };
                let streams = streams.clone();
                connections.spawn(async move {
                    let _permit = permit;
                    let result: Result<()> = async {
                        let conn = timeout(HANDSHAKE_TIMEOUT, incoming).await.context("handshake timeout")?.context("handshake failed")?;
                        let mut rate = Rate::new(16);
                        let mut prior = "";
                        let mut last_stream = std::time::Instant::now();
                        let mut samples = tokio::time::interval(Duration::from_secs(2));
                        let local = Arc::new(Semaphore::new(8));
                        let mut active = tokio::task::JoinSet::new();
                        loop {
                            tokio::select! {
                                _ = conn.closed() => { eprintln!("gateway connection closed: transport_terminal"); break; },
                                _ = samples.tick() => {
                                    if active.is_empty() && last_stream.elapsed() >= CONNECTION_IDLE {
                                        conn.close(0u32.into(), b"idle");
                                        eprintln!("gateway connection closed: idle");
                                        break;
                                    }
                                    let paths = conn.paths();
                                    let direct = paths.iter().any(|p| p.is_selected() && p.is_ip());
                                    let relay = paths.iter().any(|p| p.is_selected() && p.is_relay());
                                    let current = match (direct, relay) { (true,true) => "mixed", (true,false) => "direct", (false,true) => "relay", _ => "unknown" };
                                    if current != prior {
                                        eprintln!("peer={} selected_path={} vpn_route=UNKNOWN", conn.remote_id(), current);
                                        prior = current;
                                    }
                                },
                                _ = active.join_next(), if !active.is_empty() => { last_stream = std::time::Instant::now(); },
                                incoming = conn.accept_bi() => {
                                    let (mut send, mut recv) = match incoming { Ok(pair) => pair, Err(_) => break };
                                    last_stream = std::time::Instant::now();
                                    if !rate.allow() {
                                        let _ = send.reset(1u32.into()); let _ = recv.stop(1u32.into());
                                        continue;
                                    }
                                    let (Ok(local_permit), Ok(global_permit)) = (local.clone().try_acquire_owned(), streams.clone().try_acquire_owned()) else {
                                        let _ = send.reset(1u32.into()); let _ = recv.stop(1u32.into()); continue
                                    };
                                    active.spawn(async move {
                                        let (_local, _global) = (local_permit, global_permit);
                                        let result: Result<()> = async {
                                            let tcp = timeout(ORIGIN_TIMEOUT, TcpStream::connect(origin)).await.context("origin connect timeout")?.context("origin connect failed")?;
                                            let (mut rd, mut wr) = tcp.into_split();
                                            let activity = Arc::new(std::sync::Mutex::new(tokio::time::Instant::now()));
                                            let a = activity.clone();
                                            let b = activity.clone();
                                            let pump = async {
                                                tokio::try_join!(
                                                    async { copy_activity(&mut recv, &mut wr, a).await?; wr.shutdown().await?; Ok::<_, anyhow::Error>(()) },
                                                    async { copy_activity(&mut rd, &mut send, b).await?; send.finish().context("finish")?; Ok::<_, anyhow::Error>(()) }
                                                )
                                            };
                                            tokio::select! {
                                                result = pump => { result.context("stream pump failed")?; },
                                                _ = wait_idle(activity, PROGRESS_IDLE) => anyhow::bail!("stream idle"),
                                            }
                                            Ok(())
                                        }.await;
                                        if let Err(error) = result { let _ = send.reset(2u32.into()); let _ = recv.stop(2u32.into()); eprintln!("gateway stream failed: {error}"); }
                                    });
                                }
                            }
                        }
                        active.shutdown().await;
                        Ok(())
                    }.await;
                    if let Err(error) = result { eprintln!("gateway connection failed: {error}"); }
                });
            }
        }
    }
    endpoint.close().await;
    connections.shutdown().await;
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
    reader: &mut R, writer: &mut W, activity: Arc<std::sync::Mutex<tokio::time::Instant>>,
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
            *activity.lock().unwrap() = tokio::time::Instant::now();
        }
    }
}

async fn wait_idle(activity: Arc<std::sync::Mutex<tokio::time::Instant>>, limit: Duration) {
    loop {
        let remaining = limit.saturating_sub(activity.lock().unwrap().elapsed());
        if remaining.is_zero() { return; }
        tokio::time::sleep(remaining).await;
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use tokio::{net::TcpListener, io::{AsyncReadExt, AsyncWriteExt}};
    #[test]
    fn bounded_rate() {
        let mut r = Rate::new(2);
        assert!(r.allow()); assert!(r.allow()); assert!(!r.allow());
        r.start -= Duration::from_secs(1);
        assert!(r.allow());
    }

    #[tokio::test(start_paused = true)]
    async fn idle_deadline_tracks_progress() {
        use tokio::time::{advance, Instant};
        let activity = Arc::new(std::sync::Mutex::new(Instant::now()));
        let watchdog = tokio::spawn(wait_idle(activity.clone(), PROGRESS_IDLE));
        tokio::task::yield_now().await;
        // Advance the actual production watchdog past the former 600s cap.
        for delay in [10, 30, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60, 60] {
            advance(Duration::from_secs(delay)).await;
            assert!(!watchdog.is_finished());
            *activity.lock().unwrap() = Instant::now();
            tokio::task::yield_now().await;
        }
        advance(Duration::from_secs(119)).await;
        assert!(!watchdog.is_finished());
        advance(Duration::from_secs(1)).await;
        watchdog.await.unwrap();
    }

    #[tokio::test]
    async fn direct_multiplex_independent_clients_half_close_and_wrong_id() -> Result<()> {
        timeout(Duration::from_secs(30), async {
            let origin = TcpListener::bind("127.0.0.1:0").await?;
            let origin_addr = origin.local_addr()?;
            let origin_task = tokio::spawn(async move {
                while let Ok((mut tcp,_)) = origin.accept().await {
                    tokio::spawn(async move {
                        let mut data = Vec::new();
                        if tcp.read_to_end(&mut data).await.is_ok() {
                            let _ = tcp.write_all(&data).await;
                            let _ = tcp.shutdown().await;
                        }
                    });
                }
            });
            let server = Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled)
                .alpns(vec![ALPN.to_vec()]).transport_config(transport_limits()).bind().await?;
            let addr = server.addr();
            let client1 = Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled).bind().await?;
            let client2 = Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled).bind().await?;
            assert_ne!(client1.id(), client2.id());
            let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
            let gateway = tokio::spawn(serve(server, origin_addr, async move { let _ = stop_rx.await; }));
            let c1 = client1.connect(addr.clone(), ALPN).await?;
            let c2 = client2.connect(addr.clone(), ALPN).await?;
            let exchange = |(conn, n): (iroh::endpoint::Connection, u8)| async move {
                let (mut send, mut recv) = conn.open_bi().await?;
                let data = vec![n; 100000];
                send.write_all(&data).await?;
                send.finish()?;
                let reply = recv.read_to_end(100001).await?;
                assert_eq!(reply, data);
                Ok::<_, anyhow::Error>(())
            };
            tokio::try_join!(exchange((c1.clone(),11)), exchange((c1.clone(),22)), exchange((c2.clone(),33)))?;
            assert!(c1.paths().iter().any(|p| p.is_ip()));
            // Sequential streams reuse the same connection; cancellation is stream-local.
            exchange((c1.clone(),44)).await?;
            let (mut abandoned_send, mut abandoned_recv) = c1.open_bi().await?;
            abandoned_send.write_all(b"cancelled").await?;
            let _ = abandoned_send.reset(3u32.into());
            let _ = abandoned_recv.stop(3u32.into());
            exchange((c1.clone(),55)).await?;
            c2.close(0u32.into(), b"reconnect");
            for n in 60..63 {
                let again = client2.connect(addr.clone(), ALPN).await?;
                exchange((again.clone(),n)).await?;
                again.close(0u32.into(), b"reconnect");
            }
            exchange((c1.clone(),66)).await?;
            let wrong = iroh::EndpointAddr::new(client2.id()).with_addrs(addr.addrs.clone());
            assert!(!matches!(timeout(Duration::from_secs(3), client1.connect(wrong, ALPN)).await, Ok(Ok(_))));
            stop_tx.send(()).map_err(|_| anyhow::anyhow!("stop failed"))?;
            gateway.await?;
            let mut plain = TcpStream::connect(origin_addr).await?;
            plain.write_all(b"origin remains open").await?;
            plain.shutdown().await?;
            let mut reply = Vec::new(); plain.read_to_end(&mut reply).await?;
            assert_eq!(reply, b"origin remains open");
            client1.close().await; client2.close().await;
            origin_task.abort();
            Ok::<_, anyhow::Error>(())
        }).await??;
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tls_fixture_tests {
    use super::*;
    use tokio::{net::TcpListener, io::{AsyncBufReadExt, BufReader}, process::Command};
    use std::process::Stdio;

    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

    // Synthetic HTTPS service. This does not substitute for ONREZA IAM;
    // it demonstrates that TLS identity, Host, and authorization headers
    // survive the real Iroh gateway unchanged.
    #[tokio::test]
    async fn tls_hostname_trust_and_synthetic_authorization() -> Result<()> {
        timeout(Duration::from_secs(60), async {
            let folder = Scratch(std::env::temp_dir().join(format!("alchemic-tls-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_nanos())));
            std::fs::create_dir(&folder.0)?;
            let cert=folder.0.join("cert.pem"); let key=folder.0.join("key.pem");
            let result=Command::new("openssl").args(["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=test.local","-addext","subjectAltName=DNS:test.local","-keyout"]).arg(&key).arg("-out").arg(&cert).output().await?;
            anyhow::ensure!(result.status.success(),"synthetic cert creation failed");
            let script=r#"const https=require('node:https'),fs=require('node:fs');
const s=https.createServer({key:fs.readFileSync(process.argv[1]),cert:fs.readFileSync(process.argv[2])},(req,res)=>{
 if(!req.headers.host?.startsWith('test.local:')){res.writeHead(400);res.end('bad host');return;}
 const allowed=req.headers.authorization==='Bearer synthetic-fixture';
 res.writeHead(allowed?200:401,{'Connection':'close'});res.end(allowed?'synthetic-ok':'denied');
});s.listen(0,'127.0.0.1',()=>console.log(s.address().port));"#;
            let mut origin=Command::new("node").arg("-e").arg(script).arg(&key).arg(&cert).stdout(Stdio::piped()).stderr(Stdio::null()).kill_on_drop(true).spawn()?;
            let mut line=String::new();
            BufReader::new(origin.stdout.take().context("origin stdout missing")?).read_line(&mut line).await?;
            let addr: SocketAddr=format!("127.0.0.1:{}",line.trim()).parse()?;
            let server=Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled).alpns(vec![ALPN.to_vec()]).transport_config(transport_limits()).bind().await?;
            let server_addr=server.addr();
            let client=Endpoint::builder(presets::Minimal).relay_mode(iroh::RelayMode::Disabled).bind().await?;
            let (stop_tx,stop_rx)=tokio::sync::oneshot::channel();
            let gateway=tokio::spawn(serve(server,addr,async move {let _=stop_rx.await;}));
            let conn=client.connect(server_addr,ALPN).await?;
            let proxy=TcpListener::bind("127.0.0.1:0").await?;
            let port=proxy.local_addr()?.port();
            let proxy_task=tokio::spawn(async move {
                while let Ok((tcp,_))=proxy.accept().await {
                    let conn=conn.clone();
                    tokio::spawn(async move {
                        let Ok((mut send,mut recv))=conn.open_bi().await else{return};
                        let (mut rd,mut wr)=tcp.into_split();
                        let _=tokio::try_join!(
                            async {tokio::io::copy(&mut rd,&mut send).await?;send.finish().context("finish")?;Ok::<_,anyhow::Error>(())},
                            async {tokio::io::copy(&mut recv,&mut wr).await?;wr.shutdown().await?;Ok::<_,anyhow::Error>(())}
                        );
                    });
                }
            });
            async fn request(cert: &std::path::Path, host: &str, port:u16, auth:bool, trust:bool)->Result<std::process::Output> {
                let mut cmd=Command::new("curl");
                cmd.args(["--noproxy","*","--silent","--show-error","--max-time","8","--http1.1","--write-out","\n%{http_code}"]);
                if trust {cmd.arg("--cacert").arg(cert);}
                if auth {cmd.args(["-H","Authorization: Bearer synthetic-fixture"]);}
                cmd.arg("--resolve").arg(format!("{host}:{port}:127.0.0.1")).arg(format!("https://{host}:{port}/"));
                Ok(cmd.output().await?)
            }
            let valid=request(&cert,"test.local",port,true,true).await?;
            assert!(valid.status.success(),"trusted TLS fixture failed: {}",String::from_utf8_lossy(&valid.stderr));
            assert_eq!(String::from_utf8_lossy(&valid.stdout),"synthetic-ok\n200");
            let denied=request(&cert,"test.local",port,false,true).await?;
            assert!(denied.status.success()); assert_eq!(String::from_utf8_lossy(&denied.stdout),"denied\n401");
            let wrong=request(&cert,"wrong.local",port,true,true).await?;
            assert_eq!(wrong.status.code(),Some(60));
            let untrusted=request(&cert,"test.local",port,true,false).await?;
            assert_eq!(untrusted.status.code(),Some(60));
            stop_tx.send(()).map_err(|_|anyhow::anyhow!("stop failed"))?;
            gateway.await?;
            let direct=request(&cert,"test.local",addr.port(),true,true).await?;
            assert!(direct.status.success()); assert_eq!(String::from_utf8_lossy(&direct.stdout),"synthetic-ok\n200");
            proxy_task.abort();client.close().await;origin.kill().await?;
            Ok::<_,anyhow::Error>(())
        }).await??;
        Ok(())
    }
}
