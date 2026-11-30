import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_package_transfer.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import '../test/support/task15_fixture.dart';

class _Loopback extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('MASTER upload receipt exposes a course; CLIENT downloads private bytes via P22 HTTP', () async {
    final process = await Process.start(
      'node',
      ['server/alchemist/onreza26/test/fixtures/package_flutter27.mjs'],
      environment: {'P22_TEST_FLUTTER': 'loopback-only'},
    );
    final output = StreamIterator(
      process.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final stderr = process.stderr.drain<void>();
    final http = _Loopback().createHttpClient(null)
      ..findProxy = (_) => 'DIRECT';
    addTearDown(() async {
      http.close(force: true);
      await process.stdin.close();
      final exit = await process.exitCode.timeout(
        const Duration(seconds: 15),
        onTimeout: () {
          process.kill(ProcessSignal.sigkill);
          return -1;
        },
      );
      await output.cancel();
      await stderr;
      expect(exit, 0);
    });
    expect(await output.moveNext().timeout(const Duration(seconds: 25)), true);
    final address = jsonDecode(output.current);
    final master = await Fixture15.open(), reader = await Fixture15.open();
    addTearDown(master.close);
    addTearDown(reader.close);
    final calls = <String, int>{};
    P22StagingClient connect(Fixture15 fixture, String account) =>
        P22StagingClient(
          db: fixture.db,
          owner: () => account,
          epoch: () => 1,
          googleCredential: () async => account,
          clock: () =>
              DateTime.fromMillisecondsSinceEpoch(address['now'] as int),
          request: (method, uri, headers, body) async {
            expect(uri.host, P22StagingClient.host);
            final req = await http.openUrl(
              method,
              Uri.http('127.0.0.1:${address['port']}', uri.path),
            );
            req.followRedirects = false;
            headers.forEach(req.headers.set);
            req.add(utf8.encode(body ?? ''));
            calls.update(uri.path, (count) => count + 1, ifAbsent: () => 1);
            final response = await req.close();
            return DiaryResponse(
              response.statusCode,
              await response.transform(utf8.decoder).join(),
            );
          },
        );
    final author = connect(master, 'fixture-master'),
        client = connect(reader, 'fixture-client');
    final material = List<int>.generate(262144 + 17, (i) => i % 131);
    final hash = sha256.convert(material).toString();
    final local = File('${master.root.path}/test.wav');
    await local.writeAsBytes(material);
    final file = <String, dynamic>{
      'contentId': 'track-1',
      'revisionId': 'r1',
      'sha256': hash,
      'mime': 'audio/wav',
      'byteLength': material.length,
    };
    final alias = {...file, 'contentId': 'track-alias'};
    Map<String, dynamic> ref(Map d) => {
      'contentId': d['contentId'],
      'revisionId': d['revisionId'],
      'sha256': d['sha256'],
    };
    final course = <String, dynamic>{
      'contentId': 'course-1',
      'revisionId': 'c1',
      'sha256': 'b' * 64,
      'title': 'Курс P22',
      'dependencies': [ref(file), ref(alias)],
    };
    final snapshot = <String, dynamic>{
      'schemaVersion': 1,
      'scope': P22StagingClient.scope,
      'catalogRevision': 1,
      'createdAt': '2026-11-30T00:00:00Z',
      'items': [
        course,
        {...file, 'title': 'Трек', 'dependencies': []},
        {...alias, 'title': 'Та же запись', 'dependencies': []},
      ],
    };
    Future<Map<String, dynamic>> publish() => author.publishCommitted(
      snapshot,
      requestId: 'stage-course',
      expectedRevision: 0,
    );
    await expectLater(
      publish(),
      throwsA(
        isA<AlchemistFailure>().having(
          (e) => e.code,
          'code',
          'PACKAGE_MEDIA_NOT_COMMITTED',
        ),
      ),
    );

    final uploadManifest = {
      'schemaVersion': 1,
      'files': [file, alias],
    };
    final upload = <String, dynamic>{
      'operationId': 'master-send',
      'direction': 'upload',
      'manifest': uploadManifest,
      'manifestHash': contentDigest(uploadManifest),
    };
    await expectLater(
      client.transfer(P22TransferAction.admit, upload),
      throwsA(
        isA<AlchemistFailure>().having(
          (e) => e.code,
          'code',
          'PACKAGE_PUBLISH_DENIED',
        ),
      ),
    );
    final masterTransfer = P22PackageTransfer(author, master.c.capsules!);
    final sent = await masterTransfer.execute(
      upload,
      localFiles: {hash: local.path},
      interrupted: () => false,
      progress: (_, _) {},
    );
    expect(sent.receipt['direction'], 'upload');
    expect(calls['/_staging/transfer/upload-chunk'], 2);
    expect(
      (await masterTransfer.execute(
        upload,
        localFiles: {hash: local.path},
        interrupted: () => false,
        progress: (_, _) {},
      )).receipt,
      sent.receipt,
    );
    expect(calls['/_staging/transfer/upload-chunk'], 2);

    final head = await publish();
    final view = {
      'head': await client.head(P22StagingClient.scope),
      'snapshot': await client.snapshot(
        P22StagingClient.scope,
        head['snapshotId'] as String,
      ),
    };
    final download = P22PackageTransfer.downloadCommand(view, course);
    final clientTransfer = P22PackageTransfer(client, reader.c.capsules!);
    var pause = false;
    final first = expectLater(
      clientTransfer.execute(
        download,
        localFiles: {},
        interrupted: () => pause,
        progress: (value, _) {
          if (value == 262144) pause = true;
        },
      ),
      throwsFormatException,
    );
    await first;
    expect(calls['/_staging/transfer/read-chunk'], 1);
    pause = false;
    final received = await P22PackageTransfer(client, reader.c.capsules!)
        .execute(
          download,
          localFiles: {},
          interrupted: () => false,
          progress: (_, _) {},
        );
    expect(received.receipt['direction'], 'download');
    expect(received.receipt['files'], 2);
    expect(calls['/_staging/transfer/read-chunk'], 2);
    expect(await File(received.downloaded[hash]!).readAsBytes(), material);
  });
}
