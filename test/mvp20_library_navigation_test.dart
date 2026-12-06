import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';
import 'package:sulfi_hypnotherapy/ui/alchemist_store_screen.dart';
import 'package:sulfi_hypnotherapy/ui/course22_editor.dart';
import 'package:sulfi_hypnotherapy/ui/home_screen.dart';
import 'package:sulfi_hypnotherapy/ui/library_screen.dart';
import 'package:sulfi_hypnotherapy/ui/product_library_screen.dart';
import 'package:sulfi_hypnotherapy/ui/templates_modules_screen.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

void main() {
  testWidgets('APP CLIENT personal and official libraries are separate, legacy course and constructor stay accessible', (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      final owner = f.c.transferOwner;
      final program = (await t.runAsync(() async {
        final p = await f.c.saveAsTemplate('Локальная программа', 'Описание программы');
        final prefix = Course22PlanStore.personalPrefix(owner);
        await f.db.insert('app_settings', {
          'name': '${prefix}library-course',
          'value': jsonEncode({
            'contentId': 'library-course',
            'origin': 'personal',
            'title': 'Личный тестовый курс',
            'description': 'Описание курса',
            'annotation': 'Аннотация курса',
            'programRefs': [{
              'contentId': p.id,
              'revisionId': 'local:${p.version}',
              'sha256': digest22(p.plan.toMap()),
            }],
          }),
        });
        return p;
      }))!;
      final plan = Course22PlanStore(f.db, owner: () => f.c.transferOwner);
      await show15(t, f, HomeScreen(controller: f.c, player: f.player));

      final nav = find.byKey(const Key('home-navigation'));
      await t.tap(find.descendant(of: nav, matching: find.text('Моё')));
      await io15(t);
      expect(find.byType(PersonalLibraryScreen), findsOneWidget);
      expect(find.byType(Course22Drafts), findsOneWidget);
      expect(find.text('Создать свой курс'), findsNothing);
      await t.tap(find.text('Личные курсы'));
      await io15(t);
      expect(find.text('Личный тестовый курс'), findsOneWidget);
      expect(find.textContaining('Аннотация курса'), findsOneWidget);
      expect(find.text('Официальные курсы'), findsNothing);
      await t.tap(find.byTooltip('Добавить в мои курсы'));
      await io15(t);
      expect(await t.runAsync(plan.load), ['library-course']);
      await t.tap(find.text('Мои курсы'));
      await io15(t);
      expect(find.text('Личный тестовый курс'), findsOneWidget);
      expect(find.text('0 из 1 завершено'), findsOneWidget);
      expect(find.text('Аннотация курса'), findsOneWidget);

      await t.tap(find.text('Добавить курс'));
      await io15(t);
      expect(find.byType(ProductLibraryScreen), findsOneWidget);
      expect(find.text('Официальные курсы'), findsOneWidget);
      expect(find.text('Личный тестовый курс'), findsNothing);
      expect(find.byKey(const Key('product-library-constructor')), findsNothing);
      Navigator.of(t.element(find.byType(ProductLibraryScreen))).pop();
      await io15(t);

      await t.tap(find.text('Программы'));
      await io15(t);
      expect(find.byKey(ValueKey('product-program-${program.id}')), findsOneWidget);
      expect(find.text('Официальные программы'), findsNothing);
      expect(find.text('Модули'), findsNothing);
      await t.tap(find.byKey(const Key('product-library-constructor')));
      await io15(t);
      expect(find.byType(TemplatesModulesScreen), findsOneWidget);
      expect(find.text('Модули'), findsOneWidget);
      await t.tap(find.text('Треки и аудио'));
      await io15(t);
      expect(find.byType(LibraryScreen), findsOneWidget);
      expect(f.c.templates.map((p) => p.id), [program.id]);
      expect(await t.runAsync(plan.load), ['library-course']);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });

  testWidgets('CA W01 active program is separate from personal plan; absent local candidates open programs showcase', (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      await show15(t, f, HomeScreen(controller: f.c, player: f.player));
      await t.tap(find.byKey(const Key('active-template')));
      await io15(t);
      expect(find.byType(ProductLibraryScreen), findsOneWidget);
      expect(find.text('Официальные программы'), findsOneWidget);
      expect(find.byType(PersonalLibraryScreen), findsNothing);
      Navigator.of(t.element(find.byType(ProductLibraryScreen))).pop();
      await io15(t);

      final good = (await t.runAsync(() => f.c.saveAsTemplate('Локальная пауза', '',
        plan: SessionPlan(steps: const [
          SessionStep(id: 'pause', kind: StepKind.silence, title: 'Пауза', durationMs: 1000),
        ]))))!;
      final missing = (await t.runAsync(() => f.c.saveAsTemplate('Нет аудио', '',
        plan: SessionPlan(steps: const [
          SessionStep(id: 'missing', kind: StepKind.audio, title: 'Нет файла',
              audioAssetId: 'absent', durationMs: 1000),
        ]))))!;
      await io15(t);
      await t.tap(find.byKey(const Key('active-template')));
      await io15(t);
      expect(find.text('Локальные программы'), findsOneWidget);
      expect(find.byKey(ValueKey('home-local-program-${good.id}')), findsOneWidget);
      expect(find.byKey(ValueKey('home-local-program-${missing.id}')), findsNothing);
      await t.tap(find.byKey(ValueKey('home-local-program-${good.id}')));
      await io15(t);
      // A modified existing draft must still use the existing confirmation.
      if (find.text('Переключить без сохранения').evaluate().isNotEmpty) {
        await t.tap(find.text('Переключить без сохранения'));
        await io15(t);
      }
      expect(f.c.draft.baseTemplateId, good.id);
      final nav = find.byKey(const Key('home-navigation'));
      await t.tap(find.descendant(of: nav, matching: find.text('Моё')));
      await io15(t);
      expect(find.byType(PersonalLibraryScreen), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });

  testWidgets('MVP20 official library entry uses fixed product type, not an unrestricted material list', (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      await show15(t, f, ProductLibraryScreen(controller: f.c, player: f.player));
      await t.tap(find.byKey(const Key('product-library-official-courses')));
      await io15(t);
      expect(t.widget<AlchemistStoreScreen>(find.byType(AlchemistStoreScreen)).productKind, 'course');
      expect(find.text('ОФИЦИАЛЬНЫЕ КУРСЫ'), findsOneWidget);
      expect(find.text('Все материалы'), findsNothing);
      Navigator.of(t.element(find.byType(AlchemistStoreScreen))).pop();
      await io15(t);
      await t.tap(find.text('Программы'));
      await io15(t);
      await t.tap(find.byKey(const Key('product-library-official-programs')));
      await io15(t);
      expect(t.widget<AlchemistStoreScreen>(find.byType(AlchemistStoreScreen)).productKind, 'template');
      expect(find.text('ОФИЦИАЛЬНЫЕ ПРОГРАММЫ'), findsOneWidget);
      expect(find.text('Все материалы'), findsNothing);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
}
