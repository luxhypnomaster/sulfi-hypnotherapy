import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/ui/admin22_screen.dart';
import 'package:sulfi_hypnotherapy/ui/diary_home.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';
import 'support/task21_server.dart';
import 'task22_runtime_test.dart' show script22;

void main() {
  test('ADM approved overview slots do not reinterpret legacy metrics', () {
    expect(admin22Sections.length, 7);
    expect(adminSlots22['publications']!.length, 5);
    expect(adminSlots22['catalog']!.map((s) => s.id),
      ['programs', 'drafts', 'catalogErrors', 'lastIntegrityCheck']);
    expect(adminSlots22['statistics']!.length, 3);
    expect(adminSlots22['server']!.any((s) => s.id == 'kv'), true);
    expect(adminSlots22['backups']!.length, 4);
    final legacy = {'metrics': {
      'published': {'state': 'verified', 'value': 15},
      'consentedFeedback': {'state': 'verified', 'value': 10},
      'verifiedIdentities': {'state': 'verified', 'value': 30},
      'restoreVerified': {'state': 'verified', 'value': 'date'},
      'queued': {'state': 'verified', 'value': 0},
    }};
    expect(adminSlotMetric22('catalog', 'programs', legacy), isNull);
    expect(adminSlotMetric22('statistics', 'receivedRatings', legacy), isNull);
    expect(adminSlotMetric22('users', 'registeredAccounts', legacy), isNull);
    expect(adminSlotMetric22('backups', 'lastRestoreTest', legacy), isNull);
    expect(adminSlotMetric22('operations', 'queued', legacy)?['value'], 0);
    expect(adminApprovedState22('operations', legacy, stale: false), 'unknown');
  });

  test('ADM stale red, verified green, incomplete yellow and quota thresholds', () {
    final metrics = <String, Map>{
      for (final s in adminSlots22['publications']!)
        s.id: {'state': 'verified', 'value': 0},
    };
    expect(adminObservationState22('publications', metrics, stale: false), 'healthy');
    expect(adminObservationState22('publications', metrics, stale: true), 'unknown');
    metrics['showcaseErrors'] = {'state': 'verified', 'value': 1};
    expect(adminObservationState22('publications', metrics, stale: true), 'problem');
    expect(adminObservationState22('statistics', {
      'unseenContactTransitions': {'state': 'verified', 'value': 1},
    }, stale: true), 'problem');
    expect(adminResourceColor22(null, 16), 'unknown');
    expect(adminResourceColor22(1, 0), 'unknown');
    expect(adminResourceColor22(79, 100), 'healthy');
    expect(adminResourceColor22(80, 100), 'warning');
    expect(adminResourceColor22(95, 100), 'problem');
    expect(adminResourceAlert22(80, 100), true);
    expect(adminObservationState22('server', {
      'kv': {'state': 'verified', 'value': {'used': 8, 'limit': 10}},
    }, stale: true), 'problem');
    final now = DateTime.utc(2026, 12, 1, 19);
    final overview = {
      'updatedAt': now.subtract(const Duration(hours: 2)).toIso8601String(),
      'sections': [
        for (final s in admin22Sections)
          {'id': s.$1, 'state': 'healthy', 'metrics': <String, dynamic>{}},
      ],
    };
    expect(ManagementSignal.fromOverview(overview, now), ManagementSignal.unknown);
    final sections = overview['sections'] as List<Map<String, Object>>;
    sections.first['state'] = 'problem';
    expect(ManagementSignal.fromOverview(overview, now), ManagementSignal.problem);
  });

  testWidgets('ADM seven routes, approved tabs and disabled commands without server', (t) async {
    final f = (await t.runAsync(() => Fixture15.open()))!;
    Future<void> open(String id) async {
      final row = find.byKey(Key('admin22-$id'));
      // Return the overview to its top before seeking the next row.
      await t.drag(find.byType(Scrollable).first, const Offset(0, 3000));
      await t.pumpAndSettle();
      await t.scrollUntilVisible(row, 200, scrollable: find.byType(Scrollable).first);
      await Scrollable.ensureVisible(t.element(row), alignment: .5);
      await t.pumpAndSettle();
      expect(row.hitTestable(), findsOneWidget);
      await t.tap(row.hitTestable());
      await io15(t);
    }
    Future<void> back() async {
      final backButton = find.byType(BackButton).hitTestable();
      expect(backButton, findsOneWidget);
      await t.tap(backButton);
      await io15(t);
      expect(find.text('Управление'), findsOneWidget);
    }
    try {
      await show15(t, f, Admin22Screen(controller: f.c),
        size: const Size(360, 640), scale: 2);
      final refresh = t.widget<IconButton>(find.byWidgetPredicate(
        (w) => w is IconButton && w.tooltip == 'Обновить всё',
      ));
      expect(refresh.onPressed, isNull);
      await open('publications');
      expect(find.text('Дневник недоступен'), findsOneWidget);
      await back();
      await open('catalog');
      expect(find.text('Материалы'), findsOneWidget);
      expect(find.text('Структура каталога'), findsOneWidget);
      await back();
      await open('statistics');
      expect(find.byType(TabBar), findsNothing);
      expect(find.text('Статистика и оценки'), findsOneWidget);
      await t.scrollUntilVisible(find.text('Запись к мастеру'), 180, scrollable: find.byType(Scrollable).first);
      expect(find.text('Запись к мастеру'), findsOneWidget);
      await back();
      await open('operations');
      expect(find.text('Операции'), findsOneWidget);
      expect(find.text('Журнал и диагностика'), findsOneWidget);
      expect(find.text('Локальная очередь Android'), findsOneWidget);
      await back();
      await open('server');
      expect(find.byType(TabBar), findsNothing);
      expect(find.text('KV: Нет данных'), findsOneWidget);
      await back();
      await open('users');
      expect(find.text('Роли и права'), findsOneWidget);
      final userScroll = find.descendant(of: find.byType(AdminUsersScaffold22), matching: find.byType(Scrollable)).first;
      await t.scrollUntilVisible(find.byType(TextField), 180, scrollable: userScroll);
      expect(t.widget<TextField>(find.byType(TextField)).enabled, false);
      await t.scrollUntilVisible(find.widgetWithText(OutlinedButton, 'Найти аккаунт'), 180, scrollable: userScroll);
      expect(t.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Найти аккаунт')).onPressed, isNull);
      await t.ensureVisible(find.text('Роли и права'));
      await t.tap(find.text('Роли и права').hitTestable());
      await io15(t);
      await t.scrollUntilVisible(find.widgetWithText(OutlinedButton, 'Назначить роль'), 180,
        scrollable: find.descendant(of: find.byType(AdminRolesScaffold22), matching: find.byType(Scrollable)).first);
      expect(t.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, 'Назначить роль')).onPressed, isNull);
      await back();
      await open('backups');
      expect(find.text('Настройки и восстановление'), findsOneWidget);
      await t.ensureVisible(find.text('Настройки и восстановление'));
      await t.tap(find.text('Настройки и восстановление').hitTestable());
      await io15(t);
      final gas = find.byKey(const Key('admin22-gas6'));
      final recoveryScroll = find.descendant(of: find.byType(AdminRecoveryScaffold22), matching: find.byType(Scrollable)).first;
      await t.scrollUntilVisible(gas, 180, scrollable: recoveryScroll);
      expect(gas, findsOneWidget);
      for (final id in ['gas6-list', 'gas6-start', 'gas6-status', 'gas6-ack']) {
        final finder = find.byKey(Key(id));
        await t.scrollUntilVisible(finder, 180, scrollable: recoveryScroll);
        expect(t.widget<OutlinedButton>(finder).onPressed, isNull);
      }
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });

  testWidgets('ADM address search and GAS6 never invoke synthetic mutation or full user list', (t) async {
    final server = (await t.runAsync(() => Server21.open(script: script22)))!;
    final app = (await t.runAsync(() => App21.open(server, projectEnabled: true)))!;
    try {
      await t.runAsync(() async {
        await app.c.project22!.refresh(app.c.cloudQueue);
        await app.drain();
      });
      await show15(t, app.f, Admin22Screen(controller: app.c));
      Future<void> open(String id) async {
        final row = find.byKey(Key('admin22-$id'));
        await t.scrollUntilVisible(row, 200, scrollable: find.byType(Scrollable).first);
        await Scrollable.ensureVisible(t.element(row), alignment: .5);
        await t.pumpAndSettle();
        expect(row.hitTestable(), findsOneWidget);
        await t.tap(row.hitTestable());
        await io15(t);
      }
      await open('users');
      expect(find.text('Адресный поиск не подключён. Полный реестр не запрашивается.'), findsOneWidget);
      await t.tap(find.text('Роли и права').hitTestable());
      await io15(t);
      final backButton = find.byType(BackButton).hitTestable();
      expect(backButton, findsOneWidget);
      await t.tap(backButton);
      await io15(t);
      expect(find.text('Управление'), findsOneWidget);
      await open('backups');
      await t.tap(find.text('Настройки и восстановление').hitTestable());
      await io15(t);
      final state = (await t.runAsync(() => server.call('control.state', {})))!;
      final counts = state['counts'] as Map;
      expect(counts['project.users'] ?? 0, 0);
      expect(counts['project.roleChange'] ?? 0, 0);
      expect(counts.keys.any((k) => k.toString().toLowerCase().contains('gas6')), false);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(() async { await app.close(); await server.close(); });
    }
  });
}
