import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:archive/archive.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_catalog.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/capsule_service.dart';
import 'package:sulfi_hypnotherapy/services/session_engine.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_package_transfer.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import '../test/support/session_transport_fake.dart';
import '../test/support/task15_fixture.dart';

class _Loopback extends HttpOverrides {}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('P22 HTTP admission, protected resume, selective install and local playback', () async {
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
    final master = await Fixture15.open(),
        reader = await Fixture15.open(client: true);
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

    final firstTrack = (await master.c.library.prepareImport())!;
    await master.c.library.save(firstTrack);
    await master.c.reload();
    await master.c.addAudio(firstTrack);
    final program = await master.c.saveAsTemplate('Программа P22', '');
    final secondTrack = (await master.c.library.prepareImport())!;
    await master.c.library.save(secondTrack);
    final full = await master.c.capsules!.export();
    final source = ZipDecoder().decodeBytes(await full.readAsBytes());
    final manifest = jsonDecode(
      utf8.decode(source.findFile('manifest.json')!.content),
    ) as Map;
    final records = manifest['records'] as Map;
    for (final table in CapsuleService.tables.where(
      (table) => !const [
        'audio_assets',
        'session_templates',
        'module_definitions',
        'content_revisions',
      ].contains(table),
    )) {
      records[table] = [];
    }
    manifest['scope'] = 'catalog-selection';
    manifest.remove('id');
    manifest['id'] = CapsuleService.digest(manifest);
    final content = utf8.encode(jsonEncode(manifest));
    final archive = Archive()
      ..addFile(ArchiveFile('manifest.json', content.length, content));
    for (final blob in source.files.where((f) => f.name.startsWith('blobs/'))) {
      archive.addFile(blob);
    }
    final zip = await File('${master.root.path}/publication.zip')
        .writeAsBytes(ZipEncoder().encode(archive));
    final staged = await AlchemistCatalog(master.c).preparePackage(zip);
    final zipHash = staged['packageHash'] as String;
    final package = <String, dynamic>{
      'contentId': staged['logicalId'],
      'revisionId': zipHash,
      'sha256': zipHash,
      'mime': 'application/zip',
      'byteLength': staged['packageBytes'],
      'title': 'Капсула учебного курса',
      'dependencies': <dynamic>[],
      'capsuleRoots': staged['packageRoots'],
    };
    final packet = P22PackageTransfer.capsuleUpload(package);
    final packetSent = await masterTransfer.execute(
      packet,
      localFiles: {zipHash: staged['zipPath'] as String},
      interrupted: () => false,
      progress: (_, _) {},
    );
    final published = await masterTransfer.publishCapsule(
      package,
      packetSent.receipt,
      interrupted: () => false,
    );
    expect(published['catalogRevision'], 2);
    expect(
      await masterTransfer.publishCapsule(
        package,
        packetSent.receipt,
        interrupted: () => false,
      ),
      published,
    );
    final updated = {
      'head': published,
      'snapshot': await client.snapshot(
        P22StagingClient.scope,
        published['snapshotId'] as String,
      ),
    };
    final packetDownload = P22PackageTransfer.downloadCommand(updated, package);
    final packetReceived = await clientTransfer.execute(
      packetDownload,
      localFiles: {},
      interrupted: () => false,
      progress: (_, _) {},
    );
    final choices = (package['capsuleRoots'] as List)
        .map((raw) => RevisionKey.fromMap(Map<String, dynamic>.from(raw)))
        .toList();
    expect(
      choices.map((key) => key.content.id),
      unorderedEquals([program.id, secondTrack.id]),
    );
    final chosen = choices.singleWhere((key) => key.content.id == program.id);
    await expectLater(
      clientTransfer.installCapsule(
        packetDownload,
        [RevisionKey(chosen.content, 'a' * 64, 'a' * 64)],
        packetReceived.downloaded,
        interrupted: () => false,
      ),
      throwsFormatException,
    );
    expect(await reader.c.library.repository.list(), isEmpty);
    await clientTransfer.installCapsule(
      packetDownload,
      [chosen],
      packetReceived.downloaded,
      interrupted: () => false,
    );
    expect(reader.c.policy.isCatalogOriginal('template', program.id), isTrue);
    await reader.c.reload();
    expect(reader.c.assets.map((asset) => asset.id), [firstTrack.id]);
    expect(reader.c.templates.single.id, program.id);
    expect(
      await reader.c.library.fileFor(reader.c.assets.single).readAsBytes(),
      await master.c.library.fileFor(firstTrack).readAsBytes(),
    );

    final requestCount = calls.values.fold(0, (a, b) => a + b);
    await reader.c.loadTemplate(reader.c.templates.single);
    final transport = TestTransport();
    var clock = 0;
    final engine = SessionEngine(
      controller: reader.c,
      transport: transport,
      nowMs: () => clock,
    );
    try {
      await engine.start();
      clock += engine.phaseDurationMs ?? 0;
      engine.tick();
      await engine.flush();
      expect(transport.loaded, [
        reader.c.library.fileFor(reader.c.assets.single).path,
      ]);
      expect(transport.plays, 1);
      expect(calls.values.fold(0, (a, b) => a + b), requestCount);
    } finally {
      await engine.close();
    }
  });
}
