import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_catalog_metadata.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/p22_catalog_metadata_panel.dart';

import 'support/task15_fixture.dart';

class MetadataFixture {
  MetadataFixture(this.f);
  final Fixture15 f;
  final now = DateTime.utc(2026, 12, 1);
  String owner = 'verified-admin-A';
  int epoch = 1, revision = 1, commits = 0, previews = 0;
  bool deny = false, lostReply = false, badPreview = false, badReceipt = false,
      wrongSnapshot = false, changeAccount = false;
  final applied = <Map<String, dynamic>>[];
  final receipts = <String, Map<String, dynamic>>{};
  static const scope = P22MetadataEdit.scope;
  final item = <String, dynamic>{
    'contentId': 'catalog-A', 'revisionId': 'release-A',
    'sha256': 'a' * 64, 'title': 'Программа A', 'dependencies': <Map>[],
    'authorDisplayName': 'Прежний автор', 'categoryIds': ['training'],
    'tags': ['сон, фокус', 'спокойствие'], 'language': 'ru',
  };

  Map<String, dynamic> get snapshot => {
    'schemaVersion': 1, 'scope': scope, 'catalogRevision': revision,
    'createdAt': now.toIso8601String(), 'items': [Map<String, dynamic>.from(item)],
  };
  Map<String, dynamic> get head {
    final hash = contentDigest(snapshot);
    return {'schemaVersion': 1, 'scope': scope, 'catalogRevision': revision,
      'snapshotId': 'sha256-$hash', 'snapshotHash': hash,
      'createdAt': now.toIso8601String()};
  }

  P22StagingClient client() => P22StagingClient(
    db: f.db, owner: () => owner, epoch: () => epoch,
    clock: () => now, googleCredential: () async => 'fixture-google',
    request: (_, uri, _, body) async {
      final action = uri.path.split('/').last;
      final q = jsonDecode(body!) as Map<String, dynamic>;
      DiaryResponse response(Map<String, dynamic> value) =>
          DiaryResponse(200, jsonEncode(value));
      if (action == 'google') {
        return response({'token': 'fixture-session',
          'expiresAt': now.millisecondsSinceEpoch + 240000});
      }
      if (deny) return const DiaryResponse(403, '{"error":"PUBLISH_DENIED"}');
      if (action == 'sql-head') {
        return response({'source': 'authoritative-sql', 'head': head});
      }
      if (action == 'snapshot') {
        expect(q['snapshotId'], head['snapshotId']);
        return response({'snapshot': wrongSnapshot
          ? {...snapshot, 'catalogRevision': revision + 1} : snapshot});
      }
      if (action == 'metadata-preview') {
        previews++;
        expect(q['scope'], scope);
        expect(q['contentId'], item['contentId']);
        expect(q['revisionId'], item['revisionId']);
        final metadata = q['metadata'] as Map;
        return response({'previewId': 'b' * 64, 'preview': {
          ...q, 'sha256': badPreview ? 'c' * 64 : item['sha256'],
          'metadataRevisionId': contentDigest({'scope': scope,
            'contentId': item['contentId'], 'revisionId': item['revisionId'],
            'metadata': metadata}),
        }});
      }
      if (action != 'metadata-apply') throw StateError('Unexpected endpoint');
      applied.add(q);
      final prior = receipts[q['requestId']];
      if (prior != null) return response(prior);
      if (q['expectedCatalogRevision'] != revision ||
          q['expectedMetadataRevisionId'] != item['metadataRevisionId']) {
        return const DiaryResponse(409, '{"error":"REVISION_CONFLICT"}');
      }
      expect(q['previewId'], 'b' * 64);
      final metadata = q['metadata'] as Map<String, dynamic>;
      item.addAll(metadata);
      item['metadataRevisionId'] = contentDigest({'scope': scope,
        'contentId': item['contentId'], 'revisionId': item['revisionId'], 'metadata': metadata});
      revision++;
      commits++;
      final receipt = <String, dynamic>{'source': 'authoritative-sql',
        'contentId': item['contentId'], 'revisionId': item['revisionId'],
        'requestId': q['requestId'], 'metadataRevisionId': item['metadataRevisionId'],
        'head': head};
      receipts[q['requestId'] as String] = receipt;
      if (changeAccount) {
        owner = 'verified-admin-B';
        epoch++;
      }
      if (lostReply) {
        lostReply = false;
        throw TimeoutException('lost reply after commit');
      }
      return response(badReceipt ? {...receipt, 'revisionId': 'wrong'} : receipt);
    },
  );

  Future<P22MetadataIntent> prepare(P22StagingClient client, String requestId) async {
    final current = await client.metadataCatalog();
    final selected = current.items.single;
    final metadata = {...p22MetadataFields(selected, defaults: true), 'authorDisplayName': 'Новый автор'};
    final edit = P22MetadataEdit.fromItem(selected, current.head['catalogRevision'] as int, metadata);
    return P22MetadataIntent(edit, await client.metadataPreview(edit), requestId);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('P22 exact preview preserves unchanged fields and receipt does not change content hash', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final server = MetadataFixture(f);
    final client = server.client();
    final intent = await server.prepare(client, 'edit-1');
    expect(server.commits, 0);
    expect(intent.edit.metadata['tags'], ['сон, фокус', 'спокойствие']);
    expect(intent.edit.metadata['language'], 'ru');
    expect(intent.edit.expectedMetadataRevisionId, isNull);
    final result = await client.applyMetadataEdit(intent);
    expect(result.matchesReadback, isTrue);
    expect(result.catalog.items.single['authorDisplayName'], 'Новый автор');
    expect(result.catalog.items.single['revisionId'], 'release-A');
    expect(result.catalog.items.single['sha256'], 'a' * 64);
    expect(result.catalog.items.single['dependencies'], isEmpty);
    expect(server.commits, 1);
    expect(await client.pendingMetadataEdit(), isNull);
  });

  test('lost reply, process restart, and duplicate request do not repeat metadata mutation', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final server = MetadataFixture(f)..lostReply = true;
    final client = server.client();
    final intent = await server.prepare(client, 'original');
    await expectLater(client.applyMetadataEdit(intent), throwsA(isA<TimeoutException>()));
    final reopened = server.client();
    final saved = (await reopened.pendingMetadataEdit())!;
    expect(saved.encode(), intent.encode());
    final other = P22MetadataIntent(intent.edit, intent.previewId, 'new');
    await expectLater(reopened.applyMetadataEdit(other), throwsFormatException);
    final result = await reopened.applyMetadataEdit(saved);
    expect(result.matchesReadback, isTrue);
    expect(server.commits, 1);
    expect(server.applied.length, 2);
    expect(server.applied.first, server.applied.last);
    expect(await reopened.pendingMetadataEdit(), isNull);
  });

  test('bad preview/snapshot rejected, CAS conflict permits only a new explicit preview', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final server = MetadataFixture(f)..badPreview = true;
    final client = server.client();
    await expectLater(server.prepare(client, 'bad'), throwsFormatException);
    expect(server.applied, isEmpty);
    server.badPreview = false;
    server.wrongSnapshot = true;
    await expectLater(client.metadataCatalog(), throwsFormatException);
    server.wrongSnapshot = false;
    final intent = await server.prepare(client, 'stale');
    server.revision++;
    await expectLater(client.applyMetadataEdit(intent), throwsA(isA<AlchemistFailure>()));
    expect(await client.pendingMetadataEdit(), isNull);
    expect(server.commits, 0);
    final next = await server.prepare(client, 'fresh');
    expect((await client.applyMetadataEdit(next)).matchesReadback, isTrue);
    expect(server.commits, 1);
  });

  test('role denial, forged receipt and identity change preserve exact unresolved request', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final server = MetadataFixture(f);
    final client = server.client();
    final intent = await server.prepare(client, 'protected');
    server.deny = true;
    await expectLater(client.applyMetadataEdit(intent), throwsA(isA<AlchemistFailure>()));
    expect((await client.pendingMetadataEdit())!.encode(), intent.encode());
    expect(server.commits, 0);
    server.deny = false;
    server.badReceipt = true;
    await expectLater(client.applyMetadataEdit(intent), throwsFormatException);
    expect((await client.pendingMetadataEdit())!.encode(), intent.encode());
    expect(server.commits, 1);
    server.owner = 'verified-admin-B';
    server.epoch++;
    expect(await client.pendingMetadataEdit(), isNull);
    server.owner = 'verified-admin-A';
    server.epoch++;
    expect((await client.pendingMetadataEdit())!.encode(), intent.encode());
    expect((await client.applyMetadataEdit(intent)).matchesReadback, isTrue);
    expect(server.commits, 1);
  });

  testWidgets('P22 published editor uses server preview, explicit confirmation and no legacy RPC', (t) async {
    final f = (await t.runAsync(Fixture15.open))!;
    final changes = ValueNotifier<int>(0);
    try {
      final fixture = MetadataFixture(f);
      final client = fixture.client();
      await t.runAsync(() async {
        await t.pumpWidget(MaterialApp(home: P22CatalogMetadataPanel(
          client: client, allowed: () => true, identityChanges: changes)));
        await Future<void>.delayed(const Duration(milliseconds: 300));
      });
      await t.pumpAndSettle(const Duration(milliseconds: 100), EnginePhase.sendSemanticsUpdate, const Duration(seconds: 10));
      await t.runAsync(() async {
        await t.tap(find.byKey(const ValueKey('p22-metadata-catalog-A')));
      });
      await t.pumpAndSettle();
      final author = find.byKey(const ValueKey('p22-field-authorDisplayName'));
      expect(author, findsOneWidget);
      await t.enterText(author, 'Новый автор');
      // Dialog completion runs in Flutter's fake clock, while SQLite and
      // platform replies run on real isolates. Alternate frames and real I/O
      // rather than waiting for an indeterminate progress animation to settle.
      Future<void> waitFor(Finder target) async {
        for (var attempt = 0; attempt < 100; attempt++) {
          await t.pump(const Duration(milliseconds: 100));
          if (target.evaluate().isNotEmpty) {
            await t.pump(const Duration(milliseconds: 400));
            return;
          }
          await t.runAsync(() => Future<void>.delayed(
            const Duration(milliseconds: 50)));
        }
        expect(target, findsOneWidget, reason: 'Expected UI state after real I/O and dialog frames');
      }

      final preview = find.text('Предпросмотр P22');
      await t.ensureVisible(preview);
      await t.runAsync(() async { await t.tap(preview); });
      final confirmation = find.text('Предпросмотр P22 подтверждён сервером');
      await waitFor(confirmation);
      expect(fixture.previews, 1);
      expect(fixture.commits, 0);
      expect(confirmation, findsOneWidget);
      final apply = find.text('Применить правку P22');
      await t.ensureVisible(apply);
      await t.runAsync(() async { await t.tap(apply); });
      final success = find.text('Метаданные подтверждены квитанцией P22 и текущим снимком.');
      await waitFor(success);
      expect(fixture.commits, 1);
      expect(success, findsOneWidget);
      expect(fixture.item['tags'], ['сон, фокус', 'спокойствие']);
    } finally {
      await t.pumpWidget(const SizedBox());
      changes.dispose();
      await t.runAsync(f.close);
    }
  });
}
