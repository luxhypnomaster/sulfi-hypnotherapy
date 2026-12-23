use anyhow::{Result, Context};
use iroh::{Endpoint, SecretKey, endpoint::presets};
use std::{sync::Arc, time::Duration, net::SocketAddr};
use tokio::{net::TcpStream, sync::Semaphore, time::timeout, io::AsyncWriteExt};
const ALPN: &[u8] = b"alchemic/https/1";
#[tokio::main]
async fn main() -> Result<()> {
    if std::env::var("ALCHEMIC_IROH_ENABLED").as_deref() != Ok("1") { return Ok(()); }
    let origin: SocketAddr = std::env::var("ALCHEMIC_IROH_ORIGIN")?.parse()?;
    anyhow::ensure!(origin.ip().is_loopback(), "experimental origin must be loopback");
    let key_path = std::env::var("ALCHEMIC_IROH_KEY_FILE")?;
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        anyhow::ensure!(std::fs::metadata(&key_path)?.permissions().mode() & 0o077 == 0, "key permissions");
    }
    let raw: [u8;32] = std::fs::read(key_path)?.try_into().map_err(|_| anyhow::anyhow!("invalid key length"))?;
    let endpoint = Endpoint::builder(presets::N0).secret_key(SecretKey::from_bytes(&raw)).alpns(vec![ALPN.to_vec()]).bind().await?;
    let limit = Arc::new(Semaphore::new(16));
    eprintln!("gateway ready; vpn_route=UNKNOWN");
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                let Ok(permit) = limit.clone().try_acquire_owned() else { drop(incoming); continue };
                tokio::spawn(async move {
                    let _permit = permit;
                    let result: Result<()> = async {
                        let conn = timeout(Duration::from_secs(10), incoming).await??;
                        eprintln!("peer={} path=unknown vpn_route=UNKNOWN", conn.remote_id());
                        let (mut send, mut recv) = timeout(Duration::from_secs(10), conn.accept_bi()).await??;
                        let tcp = timeout(Duration::from_secs(5), TcpStream::connect(origin)).await??;
                        let (mut rd, mut wr) = tcp.into_split();
                        timeout(Duration::from_secs(120), async {
                            tokio::try_join!(
                                async { tokio::io::copy(&mut recv, &mut wr).await?; wr.shutdown().await?; Ok::<_, anyhow::Error>(()) },
                                async { tokio::io::copy(&mut rd, &mut send).await?; send.finish().context("finish")?; Ok::<_, anyhow::Error>(()) }
                            )
                        }).await??;
                        let _ = timeout(Duration::from_secs(5), conn.closed()).await;
                        Ok(())
                    }.await;
                    if result.is_err() { eprintln!("gateway connection failed"); }
                });
            }
        }
    }
    endpoint.close().await;
    Ok(())
}
