import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/local_content_catalog.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/p22_package_transfer.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/alchemist_catalog_screen.dart';

import 'support/task15_harness.dart';
import 'support/task21_server.dart';
import 'task15_export_test.dart' show seed15;
import 'task22_runtime_test.dart' show script22;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('MASTER ordinary material becomes one exact selective P22 package with durable retry', () async {
    final server = await Server21.open(script: script22);
    final app = await App21.open(server, projectEnabled: true);
    try {
      final module = await seed15(app.f);
      final a = await app.c.saveAsTemplate(
        'Выбранная программа', 'Аннотация',
        plan: SessionPlan(steps: module.items),
      );
      await app.c.saveAsTemplate('Не публиковать', '');
      final catalog = app.c.catalog;
      final root = (await LocalCatalogSource.currentIndex(app.c.capsules!))
          .singleWhere((r) =>
              r.key.content.type == ContentType.template &&
              r.key.content.id == a.id);
      final draft = await catalog.prepare(root);
      expect(draft['card']['visibility'], 'private');
      await expectLater(
        catalog.prepareP22Publication(draft),
        throwsA(isA<FormatException>()),
      );
      expect(draft['p22Publication'], isNull);
      draft['card']['visibility'] = 'public';
      final first = await catalog.prepareP22Publication(draft);
      expect(first.item['contentId'], draft['catalogItemId']);
      expect(first.item['capsuleRoots'], [root.key.toMap()]);
      expect(first.item['sha256'], first.item['revisionId']);
      expect(await File(first.path).exists(), isTrue);
      final local = await LocalCatalogSource.open(app.c.capsules!, File(first.path));
      try {
        expect(local.preview.records['session_runs'], isEmpty);
        expect(local.preview.records['diary_author'], isEmpty);
        expect(local.preview.records['diary_public'], isEmpty);
        expect(local.preview.records.containsKey('app_settings'), isFalse);
        expect(local.revisions.where((r) => r.key.content.type == ContentType.template)
            .map((r) => r.key.content.id), [a.id]);
        expect(local.revisions.where((r) => r.key.content.type == ContentType.track),
            hasLength(3));
        expect(resolveContent(root.key, local.revisions).revisions.length,
            local.revisions.length);
      } finally {
        await local.close();
      }
      final reopened = (await catalog.drafts()).single;
      final repeat = await catalog.prepareP22Publication(reopened);
      expect(repeat.path, first.path);
      expect(repeat.item, first.item);
      expect(P22PackageTransfer.capsuleUpload(repeat.item),
          P22PackageTransfer.capsuleUpload(first.item));
      expect((await catalog.drafts()).length, 1);
      expect(app.c.templates.map((t) => t.id), contains(a.id));

      // No new public intent is silently generated for a changed title.
      reopened['card']['title'] = 'Новая карточка';
      await expectLater(
        catalog.prepareP22Publication(reopened),
        throwsA(isA<FormatException>()),
      );
      reopened['card']['title'] = first.item['title'];
      reopened['ownerBinding'] = 'different-owner';
      await expectLater(catalog.prepareP22Publication(reopened), throwsA(isA<AlchemistFailure>().having((e) => e.code, 'code', 'PACKAGE_PUBLISH_DENIED')));
      reopened['ownerBinding'] = app.c.transferOwner;
      await File(first.path).writeAsBytes([1, 2, 3]);
      await expectLater(
        catalog.prepareP22Publication(reopened),
        throwsA(isA<FormatException>()),
      );
      expect((await catalog.drafts()).single['status'], 'draft');
    } finally {
      await app.close();
      await server.close();
    }
  });

  testWidgets('ordinary MASTER card selects P22 only under existing media flag', (t) async {
    final server = (await t.runAsync(() => Server21.open(script: script22)))!;
    final app = (await t.runAsync(() => App21.open(server)))!;
    try {
      final draft = (await t.runAsync(() async {
        final a = await app.c.saveAsTemplate('Авторская программа', 'Аннотация');
        final root = (await LocalCatalogSource.currentIndex(app.c.capsules!))
            .singleWhere((r) => r.key.content.id == a.id);
        return app.c.catalog.prepare(root);
      }))!;
      await show15(t, app.f, CatalogCardEditor(service: app.c.catalog, draft: draft));
      final label = P22StagingClient.transferEnabled
          ? 'Добавить в каталог P22' : 'Добавить в каталог';
      await t.scrollUntilVisible(
        find.text(label), 250,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text(label), findsOneWidget);
      final button = t.widget<FilledButton>(find.widgetWithText(FilledButton, label));
      if (P22StagingClient.transferEnabled) {
        expect(button.onPressed, isNull); // default visibility is private
        expect(find.text('Добавить в каталог'), findsNothing);
      } else {
        expect(button.onPressed, isNotNull);
      }
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(() async {
        await app.close();
        await server.close();
      });
    }
  });
}
