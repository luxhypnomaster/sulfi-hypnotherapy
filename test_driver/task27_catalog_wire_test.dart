import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/catalog_snapshot_sync.dart';

import '../test/support/task15_fixture.dart';

// Flutter widget tests install a fake HttpClient globally. Keep the real
// connection local to this harness and the URI pinned to loopback below.
class LoopbackHttpOverrides extends HttpOverrides {}

class LoopbackP22 implements CatalogSnapshotTransport {
  LoopbackP22(this.port, this.token);
  final int port;
  final String token;
  final http = LoopbackHttpOverrides().createHttpClient(null)
    ..findProxy = (_) => 'DIRECT';
  int reads = 0;

  Future<Map<String, dynamic>> _call(
    String action,
    Map<String, dynamic> body,
  ) async {
    final request = await http.postUrl(
      Uri.http('127.0.0.1:$port', '/_staging/catalog/$action'),
    );
    request.followRedirects = false;
    request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $token');
    request.headers.contentType = ContentType.json;
    request.write(jsonEncode(body));
    final response = await request.close();
    if (response.statusCode != 200) {
      await response.drain<void>();
      throw StateError('SQL catalogue probe HTTP ${response.statusCode}');
    }
    return jsonDecode(await response.transform(utf8.decoder).join())
        as Map<String, dynamic>;
  }

  @override
  Future<Map<String, dynamic>> head(String scope) async {
    final data = await _call('sql-head', {'scope': scope});
    expect(data['source'], 'authoritative-sql');
    return data['head'] as Map<String, dynamic>;
  }

  @override
  Future<Map<String, dynamic>> snapshot(String scope, String id) async {
    reads++;
    final data = await _call('snapshot', {'scope': scope, 'snapshotId': id});
    return data['snapshot'] as Map<String, dynamic>;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('P22 SQL HTTP snapshots pass Flutter verification and survive offline restore', () async {
    final process = await Process.start(
      'node',
      ['server/alchemist/onreza26/test/fixtures/catalog_flutter27.mjs'],
      environment: {'P22_TEST_FLUTTER': 'loopback-only'},
    );
    final stdout = StreamIterator(
      process.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final drain = process.stderr.drain<void>();
    Fixture15? fixture;
    LoopbackP22? transport;
    CatalogSnapshotSync? sync;
    String? owner = 'controlled-p22-owner';
    try {
      fixture = await Fixture15.open();
      expect(
        await stdout.moveNext().timeout(const Duration(seconds: 25)),
        true,
      );
      final wire = jsonDecode(stdout.current) as Map;
      transport = LoopbackP22(wire['port'] as int, wire['token'] as String);
      sync = CatalogSnapshotSync(
        db: fixture.db,
        transport: transport,
        owner: () => owner,
      );
      const scope = 'client:public';
      final task = {
        'ownerBinding': owner,
        'download': {'scope': scope},
      };
      await sync.execute(task, () => false);
      await sync.execute(task, () => false);
      expect(
        transport.reads,
        1,
        reason: 'Equal HEAD requires no second snapshot fetch',
      );
      transport.http.close(force: true);
      final view = await sync.lastGood(scope);
      expect(view!['head']['catalogRevision'], 1);
      expect(view['snapshot']['items'].single['contentId'], 'synthetic-track');
      owner = 'unrelated-account';
      expect(await sync.lastGood(scope), isNull);
    } finally {
      sync?.dispose();
      transport?.http.close(force: true);
      await fixture?.close();
      await process.stdin.close();
      try {
        final code = await process.exitCode.timeout(
          const Duration(seconds: 10),
          onTimeout: () {
            process.kill(ProcessSignal.sigkill);
            return -1;
          },
        );
        expect(code, 0);
      } finally {
        await stdout.cancel();
        await drain;
      }
    }
  });
}
