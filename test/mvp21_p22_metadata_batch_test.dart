import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_catalog_metadata.dart';
import 'package:sulfi_hypnotherapy/services/p22_catalog_metadata_batch.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/p22_catalog_metadata_batch_panel.dart';

import 'support/task15_fixture.dart';

class BatchFixture {
  BatchFixture(this.f);
  final Fixture15 f;
  final now = DateTime.utc(2026, 12, 2);
  String owner = 'admin-A';
  int epoch = 1, revision = 1, previews = 0, commits = 0;
  bool allowed = true, lose = false, corruptPreview = false,
    corruptReceipt = false, switchAccount = false, deny = false;
  final requests = <Map<String, dynamic>>[];
  final previewRequests = <Map<String, dynamic>>[];
  final receipts = <String, Map<String, dynamic>>{};
  final items = <Map<String, dynamic>>[
    for (final id in ['B', 'A']) {
      'contentId': 'catalog-$id', 'revisionId': 'release-$id',
      'sha256': (id == 'A' ? 'a' : 'b') * 64, 'title': 'Программа $id',
      'dependencies': <Map>[], 'authorDisplayName': 'Автор $id',
      'categoryIds': ['category-$id'], 'tags': ['тег $id'], 'language': 'ru',
    },
  ];
  Map<String, dynamic> get snapshot => {
    'schemaVersion': 1, 'scope': P22MetadataEdit.scope, 'catalogRevision': revision,
    'createdAt': now.toIso8601String(), 'items': items.map((i) => Map<String,dynamic>.from(i)).toList(),
  };
  Map<String, dynamic> get head {
    final hash = contentDigest(snapshot);
    return {'schemaVersion': 1, 'scope': P22MetadataEdit.scope, 'catalogRevision': revision,
      'snapshotId': 'sha256-$hash', 'snapshotHash': hash, 'createdAt': now.toIso8601String()};
  }
  P22StagingClient client() => P22StagingClient(
    db: f.db, owner: () => owner, epoch: () => epoch,
    clock: () => now, googleCredential: () async => 'fixture-google',
    request: (_, uri, _, body) async {
      final q = jsonDecode(body!) as Map<String, dynamic>;
      final action = uri.path.split('/').last;
      Map<String,dynamic> result;
      if (action == 'google') {
        result = {'token': 'fixture-session', 'expiresAt': now.millisecondsSinceEpoch + 240000};
      } else if (action == 'sql-head') {
        result = {'source': 'authoritative-sql', 'head': head};
      } else if (action == 'snapshot') {
        expect(q['snapshotId'], head['snapshotId']);
        result = {'snapshot': snapshot};
      } else {
        throw StateError('Unexpected RPC: $action');
      }
      return DiaryResponse(200, jsonEncode(result));
    });
  P22MetadataBatchService service() => P22MetadataBatchService(client(),
    previewRpc: preview, applyRpc: apply, allowed: () => allowed);

  List<Map<String,dynamic>> project(Map<String,dynamic> q) {
    if (q['expectedCatalogRevision'] != revision) {
      throw AlchemistFailure.server(409, 'REVISION_CONFLICT');
    }
    final targets = <Map<String,dynamic>>[];
    for (final raw in q['targets'] as List) {
      final t = Map<String,dynamic>.from(raw as Map);
      final item = items.firstWhere((v) => v['contentId'] == t['contentId']);
      if (t['expectedMetadataRevisionId'] != item['metadataRevisionId']) {
        throw AlchemistFailure.server(409, 'METADATA_REVISION_CONFLICT');
      }
      expect(t['revisionId'], item['revisionId']);
      final next = contentDigest({'scope': q['scope'], 'contentId': t['contentId'],
        'revisionId': t['revisionId'], 'metadata': t['metadata']});
      targets.add({...t, 'sha256': item['sha256'], 'metadataRevisionId': next,
        'changed': next != item['metadataRevisionId']});
    }
    targets.sort((a,b) => (a['contentId'] as String).compareTo(b['contentId'] as String));
    return targets;
  }

  Future<Map<String,dynamic>> preview(Map<String,dynamic> q) async {
    previews++;
    previewRequests.add(q);
    final targets = project(q);
    if (corruptPreview) targets.last['sha256'] = 'f' * 64;
    return {'source': 'authoritative-sql', 'previewId': 'c' * 64,
      'preview': {...q, 'snapshotId': head['snapshotId'], 'targets': targets}};
  }

  Future<Map<String,dynamic>> apply(Map<String,dynamic> q) async {
    requests.add(q);
    if (deny) throw AlchemistFailure.server(403, 'PUBLISH_DENIED');
    final key = q['requestId'] as String;
    if (receipts.containsKey(key)) return receipts[key]!;
    expect(q['previewId'], 'c' * 64);
    final targets = project(q);
    if (targets.any((t) => t['changed'] == true)) {
      for (final t in targets) {
        final item = items.firstWhere((v) => v['contentId'] == t['contentId']);
        item.addAll(Map<String,dynamic>.from(t['metadata'] as Map));
        item['metadataRevisionId'] = t['metadataRevisionId'];
      }
      revision++;
      commits++;
    }
    final receipt = <String,dynamic>{'source': 'authoritative-sql',
      'receiptId': 'catalog-metadata-batch:${'d' * 64}', 'requestId': key,
      'head': head, 'targets': targets};
    receipts[key] = receipt;
    if (switchAccount) { owner = 'admin-B'; epoch++; }
    if (lose) {
      lose = false;
      throw TimeoutException('lost reply after commit');
    }
    return corruptReceipt ? {...receipt, 'targets': targets.take(1).toList()} : receipt;
  }

  Future<P22MetadataBatchIntent> prepare(P22MetadataBatchService service, String id,
      {Map<String,dynamic> patch = const {'language': 'en'}}) async {
    final catalog = await service.client.metadataCatalog();
    final batch = P22MetadataBatch.fromSelection(catalog, {'catalog-A','catalog-B'}, patch);
    return P22MetadataBatchIntent(batch, await service.preview(batch), id);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('batch exact ordered targets preserve each untouched field and physical pin; no-op receipt', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f);
    final s = fixture.service();
    final intent = await fixture.prepare(s, 'one');
    expect(intent.batch.edits.map((e) => e.contentId), ['catalog-A','catalog-B']);
    expect(intent.batch.edits.first.metadata['tags'], ['тег A']);
    expect(intent.batch.edits.last.metadata['tags'], ['тег B']);
    expect(P22MetadataBatchIntent.decode(intent.encode()).encode(), intent.encode());
    expect(fixture.commits, 0);
    expect((await s.apply(intent)).matchesReadback, isTrue);
    expect(fixture.commits, 1);
    expect(fixture.items.map((v) => v['sha256']), ['b' * 64, 'a' * 64]);
    final noop = await fixture.prepare(s, 'two');
    expect(noop.batch.changed, isFalse);
    expect((await s.apply(noop)).matchesReadback, isTrue);
    expect(fixture.commits, 1);
    expect(await s.pending(), isNull);
  });

  test('lost batch receipt survives reopen and blocks different request', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f)..lose = true;
    final s = fixture.service();
    final intent = await fixture.prepare(s, 'lost');
    await expectLater(s.apply(intent), throwsA(isA<TimeoutException>()));
    final reopened = fixture.service();
    final saved = (await reopened.pending())!;
    expect(saved.encode(), intent.encode());
    await expectLater(reopened.apply(P22MetadataBatchIntent(saved.batch, saved.previewId, 'other')),
      throwsFormatException);
    expect((await reopened.apply(saved)).matchesReadback, isTrue);
    expect(fixture.commits, 1);
    expect(fixture.requests.first, fixture.requests.last);
  });

  test('corrupt preview and receipt fail closed; explicit CAS conflict clears only noncommit', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f)..corruptPreview = true;
    final s = fixture.service();
    await expectLater(fixture.prepare(s, 'bad'), throwsFormatException);
    expect(fixture.requests, isEmpty);
    fixture.corruptPreview = false;
    final stale = await fixture.prepare(s, 'stale');
    fixture.revision++;
    await expectLater(s.apply(stale), throwsA(isA<AlchemistFailure>()));
    expect(await s.pending(), isNull);
    expect(fixture.commits, 0);
    final fresh = await fixture.prepare(s, 'fresh');
    fixture.corruptReceipt = true;
    await expectLater(s.apply(fresh), throwsFormatException);
    expect((await s.pending())!.encode(), fresh.encode());
    expect((await s.apply(fresh)).matchesReadback, isTrue);
    expect(fixture.commits, 1);
  });

  test('role denial and account switch during apply isolate unresolved intent', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f);
    final s = fixture.service();
    final intent = await fixture.prepare(s, 'identity');
    fixture.deny = true;
    await expectLater(s.apply(intent), throwsA(isA<AlchemistFailure>()));
    expect((await s.pending())!.encode(), intent.encode());
    fixture.deny = false;
    fixture.switchAccount = true;
    await expectLater(s.apply(intent), throwsA(isA<AlchemistFailure>()));
    expect(await s.pending(), isNull);
    fixture.owner = 'admin-A';
    fixture.epoch++;
    fixture.switchAccount = false;
    expect((await s.pending())!.encode(), intent.encode());
    expect((await s.apply(intent)).matchesReadback, isTrue);
    expect(fixture.commits, 1);
  });

  test('unknown targets, forbidden field patch and pending single journal reject batch', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f);
    final s = fixture.service();
    final catalog = await s.client.metadataCatalog();
    expect(() => P22MetadataBatch.fromSelection(catalog, {'missing'}, {'language':'en'}), throwsFormatException);
    expect(() => P22MetadataBatch.fromSelection(catalog, {'catalog-A'}, {'title':'x'}), throwsFormatException);
    final intent = await fixture.prepare(s, 'batch');
    final single = P22MetadataIntent(intent.batch.edits.first, 'a' * 64, 'single');
    await f.db.insert('app_settings', {
      'name': 'p22-metadata-command:${contentDigest([P22StagingClient.host, fixture.owner])}',
      'value': single.encode(),
    });
    await expectLater(s.apply(intent), throwsFormatException);
    expect(fixture.requests, isEmpty);
    expect(await s.pending(), isNull);
  });

  test('pending batch blocks single commit through a separate client', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BatchFixture(f)..lose = true;
    final batch = fixture.service();
    final intent = await fixture.prepare(batch, 'batch');
    final single = P22MetadataIntent(intent.batch.edits.first, 'a' * 64, 'single');

    await expectLater(batch.apply(intent), throwsA(isA<TimeoutException>()));
    final otherClient = fixture.client();
    await expectLater(otherClient.applyMetadataEdit(single), throwsFormatException);
    expect(await otherClient.pendingMetadataEdit(), isNull);
    expect((await batch.pending())!.encode(), intent.encode());
  });

  testWidgets('batch UI requires selected fields, materials and explicit confirmation', (t) async {
    await t.binding.setSurfaceSize(const Size(800, 1200));
    addTearDown(() => t.binding.setSurfaceSize(null));
    final f = (await t.runAsync(Fixture15.open))!;
    final changes = ValueNotifier<int>(0);
    try {
      final fixture = BatchFixture(f);
      Future<void> waitFor(Finder target) async {
        for (var attempt = 0; attempt < 100; attempt++) {
          await t.pump(const Duration(milliseconds: 100));
          if (target.evaluate().isNotEmpty) {
            await t.pump(const Duration(milliseconds: 400));
            return;
          }
          await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
        }
        final status = find.byKey(const ValueKey('p22-batch-status'));
        final detail = status.evaluate().isEmpty ? 'status unavailable' : t.widget<Text>(status).data;
        final dialogs = find.byType(AlertDialog).evaluate().map((e) => (e.widget as AlertDialog).title).toList();
        expect(target, findsOneWidget, reason: 'Batch status: $detail; previews=${fixture.previewRequests}; requests=${fixture.requests.length}; commits=${fixture.commits}; dialogs=$dialogs');
      }
      await t.runAsync(() async {
        await t.pumpWidget(MaterialApp(home: P22CatalogMetadataBatchPanel(
          service: fixture.service(), identityChanges: changes)));
      });
      final a = find.byKey(const ValueKey('p22-batch-item-catalog-A'));
      await waitFor(a);
      Future<void> tap(Finder target) async {
        await t.ensureVisible(target);
        await t.pump(const Duration(milliseconds: 300));
        expect(target.hitTestable(), findsOneWidget);
        await t.runAsync(() async {
          await t.tap(target.hitTestable());
          await Future<void>.delayed(const Duration(milliseconds: 100));
        });
        await t.pump(const Duration(milliseconds: 300));
      }
      final b = find.byKey(const ValueKey('p22-batch-item-catalog-B'));
      await tap(a);
      expect(t.widget<CheckboxListTile>(a).value, isTrue);
      await tap(b);
      expect(t.widget<CheckboxListTile>(b).value, isTrue);
      expect(find.text('Выбрано: 2 / 20'), findsOneWidget);
      final mask = find.byKey(const ValueKey('p22-batch-enable-language'));
      await tap(mask);
      expect(t.widget<CheckboxListTile>(mask).value, isTrue);
      final field = find.byKey(const ValueKey('p22-batch-field-language'));
      await t.ensureVisible(field);
      await t.enterText(field, 'en');
      await tap(find.text('Предпросмотр пакета P22'));
      await waitFor(find.text('Предпросмотр P22 · 2 материалов'));
      expect(fixture.previews, 1);
      expect((fixture.previewRequests.single['targets'] as List).map((v) => v['contentId']), ['catalog-A', 'catalog-B']);
      expect(fixture.commits, 0);
      await tap(find.text('Применить пакет P22'));
      final success = find.text('Пакет подтверждён квитанцией P22 и текущим снимком.');
      await waitFor(success);
      expect(success.hitTestable(), findsOneWidget);
      expect(fixture.requests.length, 1);
      expect(fixture.commits, 1);
      expect(fixture.items.every((v) => v['language'] == 'en'), isTrue);
      expect(fixture.items.map((v) => v['authorDisplayName']), ['Автор B','Автор A']);
    } finally {
      await t.pumpWidget(const SizedBox());
      changes.dispose();
      await t.runAsync(f.close);
    }
  });
}
