import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:crypto/crypto.dart';
import 'package:sulfi_hypnotherapy/models/diary_entry.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/ui/course22_editor.dart';
import 'package:sulfi_hypnotherapy/data/diary_repository.dart';
import 'package:sulfi_hypnotherapy/services/diary_controller.dart';
import 'package:sulfi_hypnotherapy/services/diary_media_store.dart';
import 'package:sulfi_hypnotherapy/services/cover_lifecycle.dart';
import 'package:sulfi_hypnotherapy/services/session_controller.dart';
import 'package:sulfi_hypnotherapy/ui/templates_modules_screen.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

// Widget tests exercise the real editor, SQLite and retained file reference.
// Native image decoding is tested separately in a non-widget async test.
class _PreparedCoverStore extends DiaryMediaStore {
  _PreparedCoverStore(super.directory, this.blocks)
    : super(pick: (_) async => null, probe: (_) async => null);
  final List<DiaryBlock> blocks;
  @override
  Future<DiaryBlock?> import(DiaryBlockType type, {String? blockId}) async {
    if (type != DiaryBlockType.image) throw StateError('Expected image');
    return blocks.isEmpty ? null : blocks.removeAt(0);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('MVP20 cover bytes decode and copy through existing image importer', () async {
    final dir = await Directory.systemTemp.createTemp('course-cover');
    final source = File('test/fixtures/task16b_cover.png');
    try {
      final store = DiaryMediaStore(dir, pick: (_) async =>
        (name: 'cover.png', path: source.path), probe: (_) async => null);
      final result = (await store.import(DiaryBlockType.image))!;
      final bytes = await source.readAsBytes();
      expect(result.media!.hash, sha256.convert(bytes).toString());
      expect(result.width, greaterThan(0));
      expect(result.height, greaterThan(0));
      expect(await store.file(result.media)!.readAsBytes(), bytes);
      expect(await source.exists(), true);
    } finally {
      await dir.delete(recursive: true);
    }
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('APP CLIENT cannot create courses from navigation but retains existing personal courses offline',
      (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      final program = (await t.runAsync(
        () => f.c.saveAsTemplate('Локальная программа', ''),
      ))!;
      expect(f.c.project22, isNull);
      // A course saved by a previous version must survive the removal of
      // the CLIENT creation action. Keep the existing editor and data path.
      await t.runAsync(() => f.db.insert('app_settings', {
        'name': '${Course22PlanStore.personalPrefix(f.c.transferOwner)}legacy-course',
        'value': jsonEncode({
          'contentId': 'legacy-course',
          'origin': 'personal',
          'title': 'Ранее созданный курс',
          'description': '',
          'programRefs': [{
            'contentId': program.id,
            'revisionId': 'local:${program.version}',
            'sha256': digest22(program.plan.toMap()),
          }],
        }),
      }));
      await show15(
        t,
        f,
        TemplatesModulesScreen(controller: f.c, player: f.player),
      );
      await t.tap(find.text('Личные курсы'));
      await io15(t);
      expect(find.text('Создать свой курс'), findsNothing);
      expect(find.text('Создать курс'), findsNothing);
      expect(find.byType(Course22Editor), findsNothing);
      await t.tap(find.text('Ранее созданный курс'));
      await io15(t);
      expect(find.byType(Course22Editor), findsOneWidget);
      await t.enterText(
        find.byKey(const Key('course22-title')),
        'Мой первый курс',
      );
      await t.enterText(
        find.widgetWithText(TextField, 'Аннотация'),
        'Краткое описание',
      );

      await t.scrollUntilVisible(
        find.text('Сохранить личный курс'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      await t.ensureVisible(find.text('Сохранить личный курс'));
      await t.pumpAndSettle();
      await t.tap(find.text('Сохранить личный курс'));
      await io15(t);
      expect(find.text('Личный курс сохранён'), findsOneWidget);
      expect(find.text('Опубликовать курс'), findsNothing);

      final rows = (await t.runAsync(
        () => f.db.query('app_settings',
            where: 'name GLOB ?', whereArgs: ['course22_personal_draft:*']),
      ))!;
      final saved = jsonDecode(rows.single['value'] as String) as Map;
      expect(saved['contentId'], 'legacy-course');
      expect(saved['origin'], 'personal');
      expect(saved['title'], 'Мой первый курс');
      expect(saved['annotation'], 'Краткое описание');
      expect((saved['programRefs'] as List).single['contentId'], program.id);
      expect(f.c.templates.map((v) => v.id), [program.id]);

      await t.tap(find.byType(BackButton));
      await io15(t);
      await t.tap(find.text('Мой первый курс'));
      await io15(t);
      expect(
        t.widget<TextField>(find.byKey(const Key('course22-title')))
            .controller!.text,
        'Мой первый курс',
      );
      expect(find.text('Опубликовать курс'), findsNothing);

      await t.tap(find.byType(BackButton));
      await io15(t);
      await t.tap(find.byTooltip('Добавить в мои курсы'));
      await io15(t);
      await t.tap(find.text('Мои курсы'));
      await io15(t);
      expect(find.text('Мой первый курс'), findsOneWidget);
      await t.tap(find.byTooltip('Убрать из плана'));
      await io15(t);
      expect(find.text('В плане пока нет курсов.'), findsOneWidget);
      await t.tap(find.text('Добавить курс'));
      await io15(t);
      expect(find.text('Мой первый курс'), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
  testWidgets('MVP20 MASTER enters author course constructor, not personal mode',
      (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: false)))!;
    try {
      await show15(
        t,
        f,
        TemplatesModulesScreen(controller: f.c, player: f.player),
      );
      await t.tap(find.text('Конструктор курсов'));
      await io15(t);
      await t.tap(find.text('Создать курс'));
      await io15(t);
      await t.enterText(find.byKey(const Key('course22-title')), 'Авторский курс');
      await t.enterText(find.widgetWithText(TextField, 'Аннотация'), 'Аннотация MASTER');
      await t.scrollUntilVisible(find.text('Сохранить черновик'), 180,
          scrollable: find.byType(Scrollable).first);
      await t.ensureVisible(find.text('Сохранить черновик'));
      await t.pumpAndSettle();
      await t.tap(find.text('Сохранить черновик'));
      await io15(t);
      final rows = (await t.runAsync(() => f.db.query('app_settings',
          where: 'name GLOB ?', whereArgs: ['course22_draft:*'])))!;
      final saved = jsonDecode(rows.single['value'] as String) as Map;
      expect(saved['annotation'], 'Аннотация MASTER');
      expect(saved['title'], 'Авторский курс');
      await t.scrollUntilVisible(find.text('Опубликовать курс'), 120,
          scrollable: find.byType(Scrollable).first);
      expect(find.text('Опубликовать курс'), findsOneWidget);
      expect(find.text('Сохранить личный курс'), findsNothing);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
  for (final client in [true, false]) {
    testWidgets('MVP21 ${client ? 'CLIENT' : 'MASTER'} cover replacement and persisted lifecycle', (t) async {
      final source = File('test/fixtures/task16b_cover.png');
      // Construct the controller and its async tail in the same real async
      // zone that runs reload/saveAsTemplate. Do not await a FakeAsync future
      // from runAsync while its owning zone is suspended.
      final fixture = (await t.runAsync(() async {
        final f = await Fixture15.open(client: client);
        final dir = Directory('${f.root.path}/diary');
        await dir.create(recursive: true);
        final bytes = await source.readAsBytes();
        final blocks = <DiaryBlock>[];
        for (final id in ['a' * 32, 'b' * 32]) {
          final file = await source.copy('${dir.path}/$id.png');
          blocks.add(DiaryBlock(
            id: 'block-$id',
            type: DiaryBlockType.image,
            media: DiaryMedia(assetId: id, mime: 'image/png',
              bytes: bytes.length, localPath: file.path,
              hash: sha256.convert(bytes).toString()),
          ));
        }
        final media = _PreparedCoverStore(dir, List.of(blocks));
        final diary = DiaryController(
          DiaryRepository(f.db), policy: f.c.policy, mediaStore: media,
        );
        final c = SessionController(
          repository: f.c.repository, library: f.c.library,
          modules: f.c.modules, capsules: f.c.capsules, diary: diary,
        );
        await c.reload();
        if (client) {
          await c.saveAsTemplate('Программа с обложкой', '');
          await c.reload();
        }
        return (f: f, c: c, diary: diary, blocks: blocks);
      }))!;
      final f = fixture.f, c = fixture.c;
      final saveLabel = client ? 'Сохранить личный курс' : 'Сохранить черновик';
      final savedLabel = client ? 'Личный курс сохранён' : 'Черновик сохранён';
      Future<Map<String, dynamic>> saved() async {
        final rows = (await t.runAsync(() => f.db.query('app_settings',
          where: 'name GLOB ?', whereArgs: [client ? 'course22_personal_draft:*' : 'course22_draft:*'])))!;
        return Map<String, dynamic>.from(jsonDecode(rows.single['value'] as String));
      }
      Future<void> scrollTo(Finder finder) async {
        await t.scrollUntilVisible(finder, 180,
          scrollable: find.byType(Scrollable).first);
        await t.ensureVisible(finder);
        await t.pumpAndSettle();
      }
      Future<void> save({bool succeed = true}) async {
        await scrollTo(find.text(saveLabel));
        await t.tap(find.text(saveLabel));
        // Reference scanning and file hash verification are real async I/O.
        for (var i = 0; i < 12; i++) {
          await io15(t);
          final button = t.widget<OutlinedButton>(
            find.widgetWithText(OutlinedButton, saveLabel));
          if (button.onPressed != null) break;
        }
        expect(find.text(succeed ? savedLabel : (client ? 'Не удалось сохранить личный курс.' : 'Не удалось сохранить черновик.')), findsOneWidget);
      }
      Future<void> reopen(String id) async {
        await t.pumpWidget(const SizedBox());
        await show15(t, f, Course22Editor(controller: c, personal: client, contentId: id));
      }
      try {
        debugPrint('MVP21 cover: fixture ready');
        await show15(t, f, Course22Editor(controller: c, personal: client));
        await t.enterText(find.byKey(const Key('course22-title')), 'Курс с обложкой');
        await scrollTo(find.text('Добавить обложку'));
        await t.tap(find.text('Добавить обложку'));
        await io15(t);
        expect(find.text('Заменить обложку'), findsOneWidget);
        expect(find.text('Убрать обложку'), client ? findsOneWidget : findsNothing);
        if (client) {
          await scrollTo(find.byType(DropdownButton<String>));
          await t.tap(find.byType(DropdownButton<String>));
          await t.pumpAndSettle();
          await t.tap(find.text('Программа с обложкой').last);
          await t.pumpAndSettle();
        }
        await save();
        final initial = await saved();
        final id = initial['contentId'] as String;
        final first = initial['localCover'] as Map;
        final firstPath = first['localPath'] as String;
        expect(first['assetId'], fixture.blocks.first.media!.assetId);
        expect(await t.runAsync(() => File(firstPath).exists()), true);
        debugPrint('MVP21 cover: initial saved');

        await reopen(id);
        expect(find.byType(Course22Cover), findsOneWidget);
        expect(find.byType(Image), findsWidgets);
        await scrollTo(find.text('Заменить обложку'));
        await t.tap(find.text('Заменить обложку'));
        await io15(t);
        expect(await t.runAsync(() => File(firstPath).exists()), true);
        expect((await saved())['localCover'], first);
        await t.runAsync(() => f.db.execute(
          "CREATE TRIGGER reject_cover_save BEFORE INSERT ON app_settings "
          "WHEN NEW.name GLOB 'course22_*draft:*' "
          "BEGIN SELECT RAISE(ABORT, 'test write failure'); END",
        ));
        await save(succeed: false);
        expect((await saved())['localCover'], first);
        expect(await t.runAsync(() => File(firstPath).exists()), true);
        await t.runAsync(() => f.db.execute('DROP TRIGGER reject_cover_save'));
        await save();
        final second = (await saved())['localCover'] as Map;
        final secondPath = second['localPath'] as String;
        expect(second['assetId'], fixture.blocks.last.media!.assetId);
        expect(second['hash'], first['hash']);
        expect(await t.runAsync(() => File(firstPath).exists()), false);
        expect(await t.runAsync(() => File(secondPath).exists()), true);
        debugPrint('MVP21 cover: replacement saved');

        await reopen(id);
        await scrollTo(find.text('Заменить обложку'));
        await t.tap(find.text('Заменить обложку')); // picker cancellation
        await io15(t);
        expect((await saved())['localCover'], second);
        expect(await t.runAsync(() => File(secondPath).exists()), true);
        if (client) {
          await scrollTo(find.text('Убрать обложку'));
          await t.tap(find.text('Убрать обложку'));
          await io15(t);
          expect(await t.runAsync(() => File(secondPath).exists()), true);
          await save();
          expect((await saved()).containsKey('localCover'), false);
          expect(await t.runAsync(() => File(secondPath).exists()), false);
        } else {
          expect(find.text('Убрать обложку'), findsNothing);
        }
        expect(await t.runAsync(source.exists), true);
        expect(t.takeException(), isNull);
      } finally {
        await t.pumpWidget(const SizedBox());
        c.dispose();
        fixture.diary.dispose();
        await t.runAsync(f.close);
      }
    }, timeout: const Timeout(Duration(seconds: 60)));
  }

  testWidgets('MVP21 CLIENT cannot turn a factory course ID into an editable course', (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      await show15(t, f, Course22Editor(controller: f.c, contentId: 'official-course'));
      expect(find.text('Редактирование курса недоступно'), findsOneWidget);
      expect(find.text('Добавить обложку'), findsNothing);
      final rows = (await t.runAsync(() => f.db.query('app_settings',
        where: 'name GLOB ?', whereArgs: ['course22_personal_draft:*'])))!;
      expect(rows, isEmpty);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });

  test('MVP21 cover release protects shared references and original source', () async {
    final f = await Fixture15.open();
    final source = File('test/fixtures/task16b_cover.png');
    try {
      final dir = Directory('${f.root.path}/diary');
      final store = DiaryMediaStore(dir, pick: (_) async =>
        (name: 'cover.png', path: source.path), probe: (_) async => null);
      final media = (await store.import(DiaryBlockType.image))!.media!;
      final file = store.file(media)!;
      await f.db.insert('app_settings', {
        'name': 'shared-cover-reference',
        'value': jsonEncode({'cover': media.toMap()}),
      });
      expect(await releaseUnreferencedCover(f.db, store, media.toMap()), false);
      expect(await file.exists(), true);
      await f.db.delete('app_settings', where: 'name=?', whereArgs: ['shared-cover-reference']);
      expect(await releaseUnreferencedCover(f.db, store, media.toMap()), true);
      expect(await file.exists(), false);
      expect(await source.exists(), true);
    } finally {
      await f.close();
    }
  }, timeout: const Timeout(Duration(seconds: 30)));
}
