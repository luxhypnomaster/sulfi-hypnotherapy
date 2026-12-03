import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_catalog_metadata.dart';
import 'package:sulfi_hypnotherapy/services/p22_catalog_metadata_batch.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/services/session_controller.dart';
import 'package:sulfi_hypnotherapy/ui/catalog22_batch_screen.dart';

import '../test/support/task15_fixture.dart';

const _accountA = 'fixture-owner-a';
const _accountB = 'fixture-owner-b';
const _reader = 'fixture-reader';
const _batchApply = '/_staging/catalog/metadata-batch-apply';
const _singleApply = '/_staging/catalog/metadata-apply';
const _ids = {'material-B', 'material-A'};

class _LoopbackHttp extends HttpOverrides {}

class _Wire {
  _Wire(this.child, this.output, this.drain, this.port, this.now);
  final Process child;
  final StreamIterator<String> output;
  final Future<void> drain;
  final int port, now;
  final http = _LoopbackHttp().createHttpClient(null)
    ..findProxy = (_) => 'DIRECT';
  final requests = <({String path, String body})>[];
  String account = _accountA;
  int epoch = 0;
  String? holdPath;
  final entered = Completer<void>();
  final release = Completer<void>();
  bool loseReply = false;

  static Future<_Wire> open() async {
    final child = await Process.start(
      'node',
      ['server/alchemist/onreza26/test/fixtures/metadata_flutter_k4.mjs'],
      environment: {'P22_TEST_FLUTTER': 'loopback-only'},
    );
    final output = StreamIterator(
      child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final drain = child.stderr.transform(utf8.decoder).forEach(stderr.write);
    try {
      if (!await output.moveNext().timeout(const Duration(seconds: 25))) {
        throw StateError('Metadata fixture did not start');
      }
      final params = jsonDecode(output.current) as Map;
      return _Wire(
        child,
        output,
        drain,
        params['port'] as int,
        params['now'] as int,
      );
    } catch (_) {
      child.kill();
      await output.cancel();
      await drain;
      rethrow;
    }
  }

  void switchAccount(String next) {
    account = next;
    epoch++;
  }

  Future<DiaryResponse> _send(
    String method,
    String path,
    Map<String, String> headers,
    String? body,
  ) async {
    final request = await http.openUrl(
      method,
      Uri.http('127.0.0.1:$port', path),
    );
    request.persistentConnection = false;
    request.followRedirects = false;
    headers.forEach(request.headers.set);
    final bytes = utf8.encode(body ?? '');
    request.contentLength = bytes.length;
    request.add(bytes);
    final response = await request.close();
    return DiaryResponse(
      response.statusCode,
      await response.transform(utf8.decoder).join(),
    );
  }

  Future<DiaryResponse> request(
    String method,
    Uri uri,
    Map<String, String> headers,
    String? body,
  ) async {
    expect(uri.host, P22StagingClient.host);
    expect(uri.scheme, 'https');
    expect(method, 'POST');
    expect(headers['Authorization'], startsWith('Bearer '));
    expect(
      uri.path,
      anyOf(
        '/_staging/session/google',
        '/_staging/catalog/sql-head',
        '/_staging/catalog/snapshot',
        '/_staging/catalog/metadata-preview',
        '/_staging/catalog/metadata-batch-preview',
        _batchApply,
        _singleApply,
      ),
    );
    requests.add((path: uri.path, body: body!));
    if (uri.path == holdPath) {
      holdPath = null;
      entered.complete();
      await release.future;
    }
    final result = await _send(method, uri.path, headers, body);
    if (loseReply &&
        (uri.path == _singleApply || uri.path == _batchApply) &&
        result.status == 200) {
      loseReply = false;
      throw const SocketException('controlled loss after SQL commit');
    }
    return result;
  }

  Future<Map<String, dynamic>> control(
    String path, {
    String method = 'GET',
  }) async {
    final result = await _send(method, '/fixture/$path', {}, null);
    expect(result.status, 200);
    return jsonDecode(result.body) as Map<String, dynamic>;
  }

  P22StagingClient client(Fixture15 f) => P22StagingClient(
    db: f.db,
    owner: () => account,
    epoch: () => epoch,
    googleCredential: () async => account,
    request: request,
    clock: () => DateTime.fromMillisecondsSinceEpoch(now, isUtc: true),
  );

  Future<void> close() async {
    http.close(force: true);
    await child.stdin.close();
    try {
      expect(
        await child.exitCode.timeout(
          const Duration(seconds: 10),
          onTimeout: () {
            child.kill(ProcessSignal.sigkill);
            return -1;
          },
        ),
        0,
      );
    } finally {
      await output.cancel();
      await drain;
    }
  }
}

P22MetadataBatchService _batchService(P22StagingClient client) =>
    P22MetadataBatchService(
      client,
      previewRpc: client.metadataBatchPreviewRaw,
      applyRpc: client.metadataBatchApplyRaw,
      allowed: () => true,
    );

Future<P22MetadataBatchIntent> _batch(
  P22MetadataBatchService service,
  String id, {
  String language = 'en',
}) async {
  final catalog = await service.client.metadataCatalog();
  final batch = P22MetadataBatch.fromSelection(catalog, _ids, {
    'language': language,
  });
  return P22MetadataBatchIntent(batch, await service.preview(batch), id);
}

Future<P22MetadataIntent> _single(
  P22StagingClient client,
  String id, {
  String language = 'de',
}) async {
  final catalog = await client.metadataCatalog();
  final row = catalog.items.singleWhere(
    (item) => item['contentId'] == 'material-A',
  );
  final edit = P22MetadataEdit.fromItem(
    row,
    catalog.head['catalogRevision'] as int,
    {...p22MetadataFields(row, defaults: true), 'language': language},
  );
  return P22MetadataIntent(edit, await client.metadataPreview(edit), id);
}

Matcher _serverError(int status, String code) => throwsA(
  isA<AlchemistFailure>()
      .having((error) => error.status, 'status', status)
      .having((error) => error.code, 'code', code),
);

final _pending = throwsA(
  isA<FormatException>().having(
    (error) => error.message,
    'message',
    'P22_METADATA_PENDING',
  ),
);

class _RouteController extends SessionController {
  _RouteController(Fixture15 f, this.p22Media)
    : super(repository: f.c.repository, library: f.c.library);

  @override
  final P22StagingClient p22Media;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  for (final batchFirst in [true, false]) {
    test(
      '${batchFirst ? 'batch' : 'single'} excludes the other writer across clients, then replays after lost response',
      () async {
        final wire = await _Wire.open();
        addTearDown(wire.close);
        final f = await Fixture15.open();
        addTearDown(f.close);
        final singleClient = wire.client(f);
        final batchService = _batchService(wire.client(f));
        final single = await _single(singleClient, 'single-contender');
        final batch = await _batch(batchService, 'batch-contender');
        final winningPath = batchFirst ? _batchApply : _singleApply;
        final losingPath = batchFirst ? _singleApply : _batchApply;
        wire.holdPath = winningPath;
        wire.loseReply = true;
        final inFlight = batchFirst
            ? batchService.apply(batch)
            : singleClient.applyMetadataEdit(single);
        final lost = expectLater(inFlight, throwsA(isA<SocketException>()));
        try {
          await wire.entered.future.timeout(const Duration(seconds: 5));
          if (batchFirst) {
            expect((await batchService.pending())!.encode(), batch.encode());
            await expectLater(singleClient.applyMetadataEdit(single), _pending);
          } else {
            expect(
              (await singleClient.pendingMetadataEdit())!.encode(),
              single.encode(),
            );
            await expectLater(batchService.apply(batch), _pending);
          }
          expect(wire.requests.where((r) => r.path == losingPath), isEmpty);
          expect((await wire.control('status'))['revision'], 1);
        } finally {
          wire.release.complete();
        }
        await lost;
        expect((await wire.control('status'))['revision'], 2);

        final restartedClient = wire.client(f);
        final restartedBatch = _batchService(restartedClient);
        if (batchFirst) {
          final saved = (await restartedBatch.pending())!;
          expect(saved.encode(), batch.encode());
          wire.switchAccount(_accountB);
          expect(await restartedBatch.pending(), isNull);
          expect(await restartedClient.pendingMetadataEdit(), isNull);
          final noOp = await _batch(restartedBatch, 'noop-b');
          expect(noOp.batch.changed, isFalse);
          expect((await restartedBatch.apply(noOp)).matchesReadback, isTrue);
          expect(await restartedBatch.pending(), isNull);

          wire.switchAccount(_accountA);
          expect((await restartedBatch.pending())!.encode(), batch.encode());
          expect((await restartedBatch.apply(saved)).matchesReadback, isTrue);
          expect(await restartedBatch.pending(), isNull);
          expect((await wire.control('status'))['batchReceipts'], 2);
        } else {
          final saved = (await restartedClient.pendingMetadataEdit())!;
          expect(saved.encode(), single.encode());
          expect(
            (await restartedClient.applyMetadataEdit(saved)).matchesReadback,
            isTrue,
          );
          expect(await restartedClient.pendingMetadataEdit(), isNull);
        }
        final repeated = wire.requests
            .where((r) => r.path == winningPath)
            .where(
              (r) =>
                  jsonDecode(r.body)['requestId'] ==
                  (batchFirst ? batch.requestId : single.requestId),
            )
            .toList();
        expect(repeated, hasLength(2));
        expect(repeated.last.body, repeated.first.body);
        final state = await wire.control('status');
        expect(state['revision'], 2);
        expect(state['snapshots'], 2);
      },
    );
  }

  test(
    'stale batch is all-or-none and SQL revocation keeps its saved intent',
    () async {
      final wire = await _Wire.open();
      addTearDown(wire.close);
      final f = await Fixture15.open();
      addTearDown(f.close);
      final client = wire.client(f);
      final service = _batchService(client);
      final before = await client.metadataCatalog();
      final stale = await _batch(service, 'stale');
      wire.switchAccount(_accountB);
      await client.applyMetadataEdit(
        await _single(client, 'different-device-head'),
      );
      wire.switchAccount(_accountA);
      await expectLater(
        service.apply(stale),
        _serverError(409, 'REVISION_CONFLICT'),
      );
      expect(await service.pending(), isNull);
      final current = await client.metadataCatalog();
      expect(
        current.items.where((row) => row['contentId'] != 'material-A'),
        before.items.where((row) => row['contentId'] != 'material-A'),
      );
      expect((await wire.control('status'))['batchReceipts'], 0);

      final revoked = await _batch(service, 'revoked');
      expect(
        (await wire.control('revoke-a', method: 'POST'))['revoked'],
        greaterThan(0),
      );
      await expectLater(
        service.apply(revoked),
        _serverError(403, 'SESSION_REVOKED'),
      );
      expect((await service.pending())!.encode(), revoked.encode());
      wire.switchAccount(_reader);
      expect(await service.pending(), isNull);
      await expectLater(
        service.preview(revoked.batch),
        _serverError(403, 'PUBLISH_DENIED'),
      );
      expect((await wire.control('status'))['batchReceipts'], 0);
      wire.switchAccount(_accountA);
      expect((await service.pending())!.encode(), revoked.encode());
    },
  );

  testWidgets(
    'management route sends the real preview and applies only confirmed fields',
    (t) async {
      expect(P22StagingClient.transferEnabled, isTrue);
      await t.binding.setSurfaceSize(const Size(800, 1200));
      addTearDown(() => t.binding.setSurfaceSize(null));
      final wire = (await t.runAsync(_Wire.open))!;
      final f = (await t.runAsync(Fixture15.open))!;
      final client = wire.client(f);
      final controller = _RouteController(f, client);
      try {
        final before = (await t.runAsync(client.metadataCatalog))!;
        Future<void> waitFor(Finder finder) async {
          for (var i = 0; i < 80; i++) {
            await t.pump(const Duration(milliseconds: 100));
            if (finder.evaluate().isNotEmpty) return;
            await t.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 30)),
            );
          }
          expect(finder, findsOneWidget);
        }

        Future<void> tap(Finder finder) async {
          await t.ensureVisible(finder);
          await t.pump(const Duration(milliseconds: 300));
          expect(finder.hitTestable(), findsOneWidget);
          await t.runAsync(() async {
            await t.tap(finder.hitTestable());
            await Future<void>.delayed(const Duration(milliseconds: 100));
          });
          await t.pump(const Duration(milliseconds: 400));
        }

        await t.runAsync(
          () => t.pumpWidget(
            MaterialApp(home: Catalog22BatchScreen(controller: controller)),
          ),
        );
        await waitFor(find.byKey(const ValueKey('p22-metadata-material-A')));
        await tap(find.text('Пакетное редактирование P22'));
        final a = find.byKey(const ValueKey('p22-batch-item-material-A'));
        final b = find.byKey(const ValueKey('p22-batch-item-material-B'));
        await waitFor(a);
        await tap(b);
        await tap(a);
        await tap(find.byKey(const ValueKey('p22-batch-enable-language')));
        final field = find.byKey(const ValueKey('p22-batch-field-language'));
        await t.ensureVisible(field);
        await t.enterText(field, 'en');
        await tap(find.text('Предпросмотр пакета P22'));
        await waitFor(find.text('Предпросмотр P22 · 2 материалов'));
        expect(wire.requests.where((r) => r.path == _batchApply), isEmpty);

        await tap(find.text('Применить пакет P22'));
        await waitFor(
          find.text('Пакет подтверждён квитанцией P22 и текущим снимком.'),
        );
        final state = (await t.runAsync(() => wire.control('status')))!;
        expect(state, {'revision': 2, 'snapshots': 2, 'batchReceipts': 1});
        final after = (await t.runAsync(client.metadataCatalog))!;
        for (final item in before.items) {
          final updated = after.items.singleWhere(
            (row) => row['contentId'] == item['contentId'],
          );
          if (_ids.contains(item['contentId'])) {
            expect(updated, {
              ...item,
              'language': 'en',
              'metadataRevisionId': isA<String>(),
            });
          } else {
            expect(updated, item);
          }
        }
        final applied = wire.requests.singleWhere((r) => r.path == _batchApply);
        expect(
          (jsonDecode(applied.body)['targets'] as List).map(
            (row) => row['contentId'],
          ),
          ['material-A', 'material-B'],
        );
      } finally {
        await t.pumpWidget(const SizedBox());
        controller.dispose();
        await t.runAsync(f.close);
        await t.runAsync(wire.close);
      }
    },
  );
}
