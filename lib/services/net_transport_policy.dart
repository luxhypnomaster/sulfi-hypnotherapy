enum NetTransportMode {
  httpsOnly, irohOnly, auto;
  static NetTransportMode parse(String? value) => switch (value) {
    'IROH_ONLY' => irohOnly,
    'AUTO' => auto,
    _ => httpsOnly,
  };
  String get wire => switch (this) {
    httpsOnly => 'HTTPS_ONLY',
    irohOnly => 'IROH_ONLY',
    auto => 'AUTO',
  };
}
enum NetTransport { https, iroh }
enum NetPath { direct, relay, mixed, unknown }
enum VpnRouteEvidence { throughVpn, outsideVpn, mixed, unknown }
enum NetFailureStage { connect, tls, iam, request, unknown }

class NetTransportPolicy {
  const NetTransportPolicy(this.mode);
  final NetTransportMode mode;
  NetTransport get initial => mode == NetTransportMode.irohOnly
      ? NetTransport.iroh : NetTransport.https;
  bool get irohEnabled => mode != NetTransportMode.httpsOnly;
  bool canSwitch({required NetFailureStage stage,
      required bool networkAllowed, required bool provenNoRequestBytes}) =>
      mode == NetTransportMode.auto && networkAllowed &&
      stage == NetFailureStage.connect && provenNoRequestBytes;
}
