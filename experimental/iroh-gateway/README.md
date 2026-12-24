# NET-RPD-01/B02 r3 — experimental candidate, not production
Default disabled (ALCHEMIC_IROH_ENABLED absent or not 1). Fixed loopback
origin only, one bidirectional Iroh stream per TCP/TLS socket. The origin
is not selected by clients; TLS and IAM are not terminated or replaced.
Never enable on an actual ONREZA service until its existing IP-based
admission/rate-limit semantics have been qualified through this gateway.

## Runtime
- ALCHEMIC_IROH_ENABLED=1 (isolated host only)
- ALCHEMIC_IROH_ORIGIN=127.0.0.1:<fixed TLS listener port>
- ALCHEMIC_IROH_KEY_FILE=<protected regular raw 32-byte file, mode 0600>
- ALCHEMIC_IROH_EXPECTED_ENDPOINT_ID=<independently retained trusted pin>

Serving process never generates or replaces a key. Missing, malformed,
substituted or insecure key fails before binding. Disable/stop the
independent gateway process; do not restart or reconfigure HTTPS to do so.
Keep private key outside release tree and APK, separate from IAM/OAuth.
Do not place a private key in command arguments, diagnostics or artifacts.

Transport limits: 16 accepted connections, 8 active streams per connection,
64 global streams, QUIC receive/send windows, no uni streams, fixed-window
admission 32 incoming attempts/s and 16 bidirectional accepts/s per connection;
5s TCP connection deadline, 60s progress-based stream idle deadline, 600s
absolute cap, 120s idle connection cap, bounded 8 KiB copy buffers. FIN
propagates half-close; errors cause stream reset and TCP disposal. Limits
are candidate engineering defaults, not admission policy or proof of
production abuse resistance. Diagnostics report selected path snapshots
(direct/relay/mixed/unknown), not VPN bypass or per-packet routing.

## P22 integration candidate
p22-identity.mjs provides a narrow lifecycle contract for existing scoped
protected configuration and independently verified recovery ports.
FIRST_INSTALL requires positively confirmed virgin scope and explicit
admission; installs via atomic create-if-virgin and verified independent
custody receipt, never automatically retries an ambiguous write. Every later
read requires independently verified durable custody evidence. UPDATE,
RESTART and ROLLBACK read the same secret and compare the derived pin.
EXISTING_AUTHORIZED_RECOVERY only restores missing secret via an authorized
independent receipt and CAS; corrupt existing secret is not overwritten.
Use separate ONREZA protected configuration, not drive_oauth_vault or
a new DB/service. No actual provider port or recovery qualification yet.

prepareRuntimeIdentity materializes the verified injected protected secret
into a 0600 file in a 0700 private runtime directory and returns only the
runtime environment (path and public pin), with a disposal hook. The native
P22 executor must bind actual protected secret custody and process startup. Do not mount a writable release directory for
persistent secret custody. Failure disables gateway only; HTTPS is unchanged.
The artifact is public: version, endpointId, environment, origin (canonical
HTTPS URL origin), alpn, generation, validUntil (Unix milliseconds),
revocationPolicy=SIGNED_APK_REPLACEMENT, discovery.mode=IROH_N0_DEFAULT.
DRAFT pending 80.00/80.1 agreement. The runtime binary derives the ID using
its actual Iroh version via --derive-endpoint-id (raw synthetic seed on stdin,
public ID only on stdout). Never pass real seed on command line.
Artifact is not a signature: trusted delivery through existing signed APK
required. Do not bootstrap via TOFU or unsigned discovery.

NI-05: ordinary relay/address changes retain endpoint ID. Planned rotation
requires coordinator-approved new generation and signed APK delivery;
overlap/compatibility of old IDs requires distinct qualified endpoint routing
and explicit cutoff. Emergency compromise requires revocation and independent
signed APK with new pin; never trust old compromised key to attest new pin.
Rotation and client stale/tamper rejection not yet qualified. Never rotate
a real key in this branch.

## Evidence and outstanding gates
CI workflow builds/tests isolated gateway on push. Rust tests check secret
readback, missing/corrupt/replaced secret, permission/symlink rejection,
direct multiplexing with independent clients, half-close, wrong ID and origin
independence on shutdown. Node tests use synthetic protected-port fixtures
with actual binary derivation. They do not prove hosted secret persistence
or independent recovery. A separate real TLS fixture uses an ephemeral synthetic cert and HTTPS origin:
valid trust/hostname, denied wrong cert/hostname, synthetic valid/invalid
Authorization, and ordinary HTTPS after gateway stop. It does not qualify
production ONREZA IAM or IP rate-limit semantics.
NET-Q01–12 / NET-V01–10 / NI-06: record exact SHA, job, conditions and
PASS/FAIL/NOT_RUN. Relay, Android FFI, actual ONREZA TLS/IAM, controlled VPN,
real P22 provider lifecycle, recovery and signed APK delivery remain NOT_RUN
until separately evidenced. Do not infer VPN bypass from active VPN or direct
route. No deploy/APK/main changes. READY_HANDOFF withheld until applicable
server qualification and integration boundaries are established.

## Existing P22 protected execution boundary
MAIN 5d837ce4f4e804b608e875f860674d1a16a080c8:
scripts/alchemist/deployment-gateway-ports.mjs readEnvironment checks scope
and secret metadata. Its writeMissingAtomically intentionally rejects
GATEWAY_CONFIG_NOT_PREPARED; CI does not write provider configuration.
scripts/alchemist/p22-execution-material.mjs requires native scoped staging,
exclusive config writer, no independent auto and protected readback.
These files are absent on the B02 baseline. Integration must bind the native
protected stage, NOT bypass that guard, and qualify independent recovery.
The OAuth-only scripts/alchemist/sql/p22-clean-vault.sql is not a key store.
The pin and secret must be atomically created only for an explicitly proven
virgin gateway installation, never inferred from missing variables.

Cargo.lock captured from successful isolated CI 51684464685 and pinned.
Actual Rust iroh 1.4.1, resolved iroh-relay 1.7.0 and noq 1.7.0 differ from
the previously inspected FFI 1.2.0 upstream lock (relay 1.4.1/noq 1.4.0).
This is a tested Rust candidate lock, NOT proof of FFI/relay compatibility.
APP-NET/NET-APP must qualify the exact pair; do not silently change the lock.
