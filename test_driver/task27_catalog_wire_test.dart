import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/catalog_snapshot_sync.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import '../test/support/task15_fixture.dart';

class LoopbackHttpOverrides extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('P22 application client exchanges a device credential and verifies actual SQL HTTP snapshots and admin authority', () async {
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
    CatalogSnapshotSync? sync;
    final http = LoopbackHttpOverrides().createHttpClient(null)
      ..findProxy = (_) => 'DIRECT';
    var owner = 'controlled-p22-owner';
    var snapshotReads = 0, exchanges = 0;
    var credential = 'fixture-google-device-token';
    try {
      fixture = await Fixture15.open();
      expect(
        await stdout.moveNext().timeout(const Duration(seconds: 25)),
        true,
      );
      final wire = jsonDecode(stdout.current) as Map;
      final port = wire['port'] as int, now = wire['now'] as int;
      final transport = P22StagingClient(
        db: fixture.db,
        owner: () => owner,
        epoch: () => 0,
        googleCredential: () async => credential,
        clock: () => DateTime.fromMillisecondsSinceEpoch(now),
        request: (method, uri, headers, body) async {
          expect(uri.scheme, 'https');
          expect(uri.host, P22StagingClient.host);
          if (uri.path.endsWith('/session/google')) exchanges++;
          if (uri.path.endsWith('/catalog/snapshot')) snapshotReads++;
          final outgoing = await http.openUrl(
            method,
            Uri.http('127.0.0.1:$port', uri.path),
          );
          outgoing.followRedirects = false;
          headers.forEach(outgoing.headers.set);
          outgoing.write(body ?? '');
          final response = await outgoing.close();
          return DiaryResponse(
            response.statusCode,
            await response.transform(utf8.decoder).join(),
          );
        },
      );
      sync = CatalogSnapshotSync(
        db: fixture.db,
        transport: transport,
        owner: () => owner,
        cacheDomain: 'catalog-p22-staging',
      );
      const scope = P22StagingClient.scope;
      final task = {
        'ownerBinding': owner,
        'download': {'scope': scope},
      };
      await sync.execute(task, () => false);
      await sync.execute(task, () => false);
      expect(exchanges, 1);
      expect(
        snapshotReads,
        1,
        reason: 'Equal HEAD requires no second snapshot fetch',
      );
      await expectLater(
        transport.adminOverview(),
        throwsA(
          isA<AlchemistFailure>().having(
            (failure) => failure.code,
            'code',
            'ADMIN_SCOPE_DENIED',
          ),
        ),
      );
      owner = 'controlled-p22-admin';
      credential = 'fixture-google-admin-token';
      final overview = await transport.adminOverview();
      expect(overview.catalogRevision, 1);
      expect(overview.accounts, greaterThanOrEqualTo(2));
      expect(exchanges, 2);
      owner = 'controlled-p22-owner';
      http.close(force: true);
      final view = await sync.lastGood(scope);
      expect(view!['head']['catalogRevision'], 1);
      expect(view['snapshot']['items'].single['contentId'], 'synthetic-track');
      owner = 'unrelated-account';
      expect(await sync.lastGood(scope), isNull);
    } finally {
      sync?.dispose();
      http.close(force: true);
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
