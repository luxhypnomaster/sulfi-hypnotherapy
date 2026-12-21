import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import '../lib/services/net_tls_tunnel.dart';

void main() {
  test('rejects non HTTPS origin', () {
    expect(() => NetTlsTunnel(origin: Uri.parse('http://example.test'),
        openTunnel: () async => throw StateError('unexpected')), throwsArgumentError);
  });
  test('foreign origin cannot open tunnel', () async {
    var calls = 0;
    final client = NetTlsTunnel(origin: Uri.parse('https://example.test'),
        openTunnel: () async { calls++; throw StateError('unexpected'); }).createClient();
    try {
      await expectLater(client.getUrl(Uri.parse('https://other.test')), throwsA(isA<SocketException>()));
      expect(calls, 0);
    } finally { client.close(force: true); }
  });
  test('configured origin invokes raw tunnel factory', () async {
    var calls = 0;
    final client = NetTlsTunnel(origin: Uri.parse('https://example.test'),
        openTunnel: () async { calls++; throw const SocketException('synthetic'); }).createClient();
    try {
      await expectLater(client.getUrl(Uri.parse('https://example.test')), throwsA(isA<SocketException>()));
      expect(calls, greaterThan(0));
    } finally { client.close(force: true); }
  });
}
