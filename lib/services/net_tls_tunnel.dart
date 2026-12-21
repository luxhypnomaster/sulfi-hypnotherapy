import 'dart:io';

/// Opens a raw byte tunnel to the configured origin. The HttpClient retains
/// ownership of TLS, including hostname validation and SNI.
typedef OpenOriginTunnel = Future<ConnectionTask<Socket>> Function();

class NetTlsTunnel {
  NetTlsTunnel({required this.origin, required this.openTunnel}) {
    if (origin.scheme != 'https' || origin.host.isEmpty ||
        origin.userInfo.isNotEmpty) {
      throw ArgumentError('HTTPS origin required');
    }
  }

  final Uri origin;
  final OpenOriginTunnel openTunnel;

  HttpClient createClient({SecurityContext? context}) {
    final client = HttpClient(context: context)
      ..findProxy = ((_) => 'DIRECT')
      ..connectionTimeout = const Duration(seconds: 30)
      ..idleTimeout = const Duration(seconds: 30)
      ..maxConnectionsPerHost = 2;
    client.connectionFactory = (uri, proxyHost, proxyPort) async {
      if (proxyHost != null || proxyPort != null ||
          uri.scheme != 'https' || uri.host != origin.host ||
          uri.port != origin.port) {
        throw const SocketException('NET_ORIGIN_MISMATCH');
      }
      return openTunnel();
    };
    return client;
  }
}
