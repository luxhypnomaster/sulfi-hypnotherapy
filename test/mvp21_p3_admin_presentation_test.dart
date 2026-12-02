import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/admin22_presentation.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/p22_admin_signals.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/admin22_screen.dart' show AdminMetricGrid22, adminColor22;
import 'package:sulfi_hypnotherapy/ui/diary_home.dart';

import 'mvp21_admin_signals_test.dart' show SignalFixture;
import 'support/task15_fixture.dart';

class ApprovedFixture {
  ApprovedFixture(this.legacy);
  final SignalFixture legacy;
  int reads = 0;
  Object? failure;
  Completer<void>? hold, started;
  AdminObservationMap22 observations = {};

  AdminObservation22 metric(Object? value, {String state = 'verified', String? unit,
    DateTime? at, String? reason, String? period}) => AdminObservation22(
      state: state, value: value, source: 'fixture-sql', scope: 'client:public',
      observedAt: at ?? legacy.now, unit: unit, reason: reason, period: period,
    );

  Future<P22ApprovedOverview22> read() async {
    reads++;
    final captured = observations;
    final at = legacy.now;
    final error = failure;
    started?.complete();
    await hold?.future;
    if (error != null) throw error;
    return (overview: (observedAt: at, accounts: 99, blockedInstallations: 4,
      pendingProjectionEvents: 8, catalogRevision: 12, driveQuota: null),
      observations: captured);
  }

  P22AdminSignals signals() => P22AdminSignals(legacy.client(),
    allowed: () => legacy.allowed, clock: () => legacy.now, readApprovedOverview: read);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('startup, restart and detail reads use cache only; entry and manual refresh are single flight', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    var signals = fixture.signals();
    addTearDown(() => signals.dispose());
    await signals.restoreCached();
    expect(fixture.reads, 0);
    expect(await signals.overviewForDetails(), isNull);
    expect(fixture.reads, 0);
    await Future.wait([signals.enterManagement(), signals.enterManagement(), signals.refresh(force: true)]);
    expect(fixture.reads, 1);
    expect(legacy.overviewCalls, 0);
    expect(legacy.backupCalls, 0);
    expect(signals.lastSuccessfulOverviewAt, legacy.now);
    expect(signals.overviewFresh, isTrue);
    signals.dispose();
    legacy.now = legacy.now.add(const Duration(minutes: 59));
    signals = fixture.signals();
    await signals.restoreCached();
    expect(signals.overviewFresh, isTrue);
    expect(await signals.overviewForDetails(), isNull);
    await signals.enterManagement();
    expect(fixture.reads, 1);
    legacy.now = legacy.now.add(const Duration(minutes: 1));
    expect(signals.overviewFresh, isFalse);
    expect(ManagementSignal.fromOverview(null, legacy.now, p22OverviewFresh: signals.overviewFresh), ManagementSignal.unknown);
    expect(fixture.reads, 1);
    await signals.enterManagement();
    expect(fixture.reads, 2);
    await signals.refresh(force: true);
    expect(fixture.reads, 3);
    expect(legacy.backupCalls, 0);
  });

  test('failed attempt is durable across restart and manual bypasses bounded retry', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    var signals = fixture.signals();
    addTearDown(() => signals.dispose());
    await signals.enterManagement();
    final success = signals.lastSuccessfulOverviewAt;
    legacy.now = legacy.now.add(const Duration(hours: 2));
    fixture.failure = TimeoutException('offline');
    await signals.enterManagement();
    final attempt = signals.lastAttemptAt;
    expect(signals.lastSuccessfulOverviewAt, success);
    expect(attempt, legacy.now);
    expect(signals.overviewLabel, contains('Последний опрос не подтверждён'));
    expect(legacy.backupCalls, 0);
    signals.dispose();
    signals = fixture.signals();
    await signals.restoreCached();
    expect(signals.lastAttemptAt, attempt);
    await signals.enterManagement();
    expect(fixture.reads, 2);
    await signals.refresh(force: true);
    expect(fixture.reads, 3);
    legacy.now = legacy.now.add(P22AdminSignals.failedAttemptInterval);
    fixture.failure = null;
    await signals.enterManagement();
    expect(fixture.reads, 4);
    expect(signals.overviewFresh, isTrue);
  });

  test('seven groups, exact resource thresholds, stale red and confirmed resolution', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    final signals = fixture.signals();
    addTearDown(signals.dispose);
    fixture.observations = {
      'publications': {'publicationErrors': fixture.metric(0), 'showcaseErrors': fixture.metric(1)},
      'catalog': {'catalogErrors': fixture.metric(0), 'programs': fixture.metric(3)},
      'statistics': {'unseenContactTransitions': fixture.metric(2), 'confirmedProgramInstalls': fixture.metric(1, period: 'all-time')},
      'operations': {'activeIncidents': fixture.metric(0), 'queued': fixture.metric(10)},
      'server': {'kv': fixture.metric({'used': '8000000000000000000', 'limit': '10000000000000000000'}, unit: 'bytes')},
      'users': {'iamErrors': fixture.metric(0), 'registeredAccounts': fixture.metric(2)},
      'backups': {'lastBackup': fixture.metric('2026-12-01T20:00:00Z')},
    };
    await signals.enterManagement();
    expect(signals.sectionState('publications'), 'problem');
    expect(signals.sectionState('catalog'), 'healthy');
    expect(signals.sectionState('statistics'), 'problem');
    expect(signals.sectionState('operations'), 'healthy');
    expect(signals.sectionState('users'), 'healthy');
    expect(signals.sectionState('server'), 'problem');
    expect(signals.sectionState('backups'), 'unknown');
    expect(signals.metric('server', 'kv'), startsWith('80%'));
    expect(signals.metricColor('server', 'kv'), 'warning');
    expect(signals.metricProvenance('statistics', 'confirmedProgramInstalls'), contains('all-time'));
    expect(signals.metric('users', 'newAccounts48h'), isNull);
    expect(signals.metric('statistics', 'receivedRatings'), isNull);
    legacy.now = legacy.now.add(const Duration(hours: 2));
    fixture.observations = {
      'publications': {'showcaseErrors': fixture.metric(null, state: 'unknown')},
      'statistics': {'unseenContactTransitions': fixture.metric(0, state: 'estimated')},
      'server': {'kv': fixture.metric({'used': '1', 'limit': null}, unit: 'bytes')},
    };
    await signals.enterManagement();
    expect(signals.sectionState('publications'), 'problem');
    expect(signals.sectionState('statistics'), 'problem');
    expect(signals.sectionState('server'), 'problem');
    expect(signals.metric('server', 'kv'), startsWith('Устарело'));
    expect(signals.sectionState('catalog'), 'unknown');
    fixture.observations = {
      'publications': {'publicationErrors': fixture.metric(0), 'showcaseErrors': fixture.metric(0)},
      'statistics': {'unseenContactTransitions': fixture.metric(0)},
      'server': {'kv': fixture.metric({'used': '9500000000000000000', 'limit': '10000000000000000000'}, unit: 'bytes')},
    };
    await signals.refresh(force: true);
    expect(signals.sectionState('publications'), 'healthy');
    expect(signals.sectionState('statistics'), 'unknown');
    expect(signals.metricColor('server', 'kv'), 'problem');
    fixture.observations['server'] = {'kv': fixture.metric({'used': '7999999999999999999', 'limit': '10000000000000000000'}, unit: 'bytes')};
    await signals.refresh(force: true);
    expect(signals.metricColor('server', 'kv'), 'healthy');
    expect(signals.hasProblem, isFalse);
    expect(ManagementSignal.fromOverview(null, legacy.now, p22OverviewFresh: signals.overviewFresh), ManagementSignal.healthy);
  });

  test('authority denial and A to B to A fence delayed result and persisted privileged cache', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    var signals = fixture.signals();
    addTearDown(() => signals.dispose());
    fixture.observations = {'users': {'iamErrors': fixture.metric(1)}};
    await signals.enterManagement();
    expect(signals.hasProblem, isTrue);
    fixture.hold = Completer<void>();
    fixture.started = Completer<void>();
    final waiting = signals.refresh(force: true);
    await fixture.started!.future;
    legacy.account = 'owner-B';
    legacy.epoch++;
    await signals.restoreCached();
    expect(signals.hasProblem, isFalse);
    expect(signals.metric('users', 'iamErrors'), isNull);
    legacy.account = 'owner-A';
    legacy.epoch++;
    await signals.restoreCached();
    expect(signals.hasProblem, isTrue);
    fixture.hold!.complete();
    await waiting;
    fixture.hold = null;
    fixture.started = null;
    fixture.failure = AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
    await signals.refresh(force: true);
    expect(signals.hasProblem, isFalse);
    expect(signals.lastSuccessfulOverviewAt, isNull);
    signals.dispose();
    signals = fixture.signals();
    await signals.restoreCached();
    expect(signals.metric('users', 'iamErrors'), isNull);
    final reads = fixture.reads;
    await signals.enterManagement();
    expect(fixture.reads, reads);
    fixture.failure = null;
    fixture.observations = {'users': {'iamErrors': fixture.metric(0)}};
    await signals.refresh(force: true);
    expect(signals.sectionState('users'), 'healthy');
  });

  test('backup status uses the same latest archive and never invents restore timestamps', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    final signals = fixture.signals();
    addTearDown(signals.dispose);
    await signals.restoreCached();
    final latest = (backupId: 'backup-${List.filled(64, 'a').join()}', manifestHash: List.filled(64, 'b').join(), bytes: 42,
      createdAt: legacy.now, pinned: false, integrity: 'PASS' as String?, restore: null as String?);
    final older = (backupId: 'backup-${List.filled(64, 'c').join()}', manifestHash: List.filled(64, 'd').join(), bytes: 40,
      createdAt: legacy.now.subtract(const Duration(days: 1)), pinned: false,
      integrity: 'PASS' as String?, restore: 'PASS' as String?);
    final event = (id: 'event-1', at: legacy.now, status: 'PASS');
    await signals.observeBackup((items: <P22BackupRecord>[older, latest], recoveryAlert: true,
      lastRecovery: 'PASS', unacknowledged: <P22RecoveryEvent>[event], policy: null));
    expect(signals.metric('backups', 'lastBackup'), contains(legacy.now.toLocal().toString()));
    expect(signals.metric('backups', 'integrity'), 'Подтверждено');
    expect(signals.metric('backups', 'lastRestoreTest'), isNull);
    expect(signals.metric('backups', 'lastRealRecovery'), contains('непросмотренное'));
    expect(signals.backupProblem, isTrue);
    expect(fixture.reads, 0);
    await signals.observeBackup((items: <P22BackupRecord>[older, latest], recoveryAlert: false,
      lastRecovery: 'PASS', unacknowledged: <P22RecoveryEvent>[], policy: null));
    expect(signals.backupProblem, isFalse);
  });

  testWidgets('approved metric display has explicit unknown and individual quota color', (t) async {
    final f = (await t.runAsync(Fixture15.open))!;
    final legacy = SignalFixture(f);
    final fixture = ApprovedFixture(legacy);
    final signals = fixture.signals();
    try {
      fixture.observations = {'server': {'kv': fixture.metric({'used': 8, 'limit': 10}, unit: 'bytes')}};
      await t.runAsync(signals.enterManagement);
      await t.pumpWidget(MaterialApp(home: Scaffold(body: AdminMetricGrid22(id: 'server', signals: signals, detailed: true))));
      expect(find.text('KV: 80% · 8 / 10 bytes'), findsOneWidget);
      expect(t.widget<Text>(find.text('KV: 80% · 8 / 10 bytes')).style?.color, adminColor22('unknown'));
      expect(find.text('Расходы: Нет данных'), findsOneWidget);
      expect(find.textContaining('fixture-sql'), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      signals.dispose();
      await t.runAsync(f.close);
    }
  });
}
