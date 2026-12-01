import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/ui/course22_editor.dart';
import 'package:sulfi_hypnotherapy/ui/templates_modules_screen.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

void main() {
  testWidgets('MVP20 client creates and reopens a personal course offline',
      (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      final program = (await t.runAsync(
        () => f.c.saveAsTemplate('Локальная программа', ''),
      ))!;
      expect(f.c.project22, isNull);
      await show15(
        t,
        f,
        TemplatesModulesScreen(controller: f.c, player: f.player),
      );
      await t.tap(find.text('Личные курсы'));
      await io15(t);
      await t.tap(find.text('Создать свой курс'));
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
        find.byType(DropdownButton<String>),
        180,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(find.byType(DropdownButton<String>));
      await t.pumpAndSettle();
      await t.tap(find.text('Локальная программа').last);
      await t.pumpAndSettle();
      await t.scrollUntilVisible(
        find.text('Сохранить личный курс'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(find.text('Сохранить личный курс'));
      await io15(t);
      expect(find.text('Личный курс сохранён'), findsOneWidget);
      expect(find.text('Опубликовать курс'), findsNothing);

      final rows = (await t.runAsync(
        () => f.db.query('app_settings',
            where: 'name GLOB ?', whereArgs: ['course22_personal_draft:*']),
      ))!;
      final saved = jsonDecode(rows.single['value'] as String) as Map;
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
}
