import 'dart:convert';
import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_admin_signals.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/diary_home.dart';

import 'support/task15_fixture.dart';

class SignalFixture {
  SignalFixture(this.f);
  final Fixture15 f;
  DateTime now = DateTime.utc(2026, 12, 1, 21);
  String account = 'owner-A';
  int epoch = 1, overviewCalls = 0, backupCalls = 0;
  bool allowed = true, denied = false, offline = false, unseen = true;
  String? used = '8000000000000000000', limit = '10000000000000000000';
  bool denyOverview = false;
  bool maintenance = false;
  Completer<void>? holdBackup, backupStarted;

  P22StagingClient client() => P22StagingClient(
    db: f.db, owner: () => account, epoch: () => epoch,
    clock: () => now, googleCredential: () async => 'fixture-identity',
    request: (_, uri, _, _) async {
      final action = uri.path.split('/').last;
      DiaryResponse response(Map<String, dynamic> value) =>
          DiaryResponse(200, jsonEncode(value));
      if (offline) throw TimeoutException('offline');
      if (denied) return const DiaryResponse(403, '{"error":"ADMIN_SCOPE_DENIED"}');
      if (action == 'google') {
        return response({'token': 'fixture-session',
          'expiresAt': now.millisecondsSinceEpoch + 240000});
      }
      if (action == 'overview') {
        overviewCalls++;
        if (maintenance) {
          return DiaryResponse(503, jsonEncode({
          'error':'P22_MAINTENANCE','mode':'MAINTENANCE','updateId':'test-update',
          'startedAt':now.toUtc().toIso8601String(),
          'plannedEndAt':now.add(const Duration(minutes:1)).toUtc().toIso8601String(),
            'retryAfterSeconds':60,
          }));
        }
        if (denyOverview) return const DiaryResponse(403, '{"error":"ADMIN_SCOPE_DENIED"}');
        return response({'source': 'authoritative-sql', 'observedAt': now.toIso8601String(),
          'accounts': 2, 'blockedInstallations': 4, 'pendingProjectionEvents': 9,
          'catalogRevision': 12, 'driveQuota': used == null ? null : {
            'source': 'google-drive', 'observedAt': now.toIso8601String(),
            'usedBytes': used, 'limitBytes': limit,
          }});
      }
      if (action == 'list') {
        backupCalls++;
        final result = response({
          'items': [], 'lastRecovery': {'status': 'PASS'}, 'recoveryAlert': unseen,
          'unseenRecoveryIds': [if (unseen) 'event-1'],
          'unacknowledgedRecovery': [if (unseen) {
            'eventId': 'event-1', 'status': 'PASS', 'at': now.millisecondsSinceEpoch,
          }],
        });
        backupStarted?.complete();
        await holdBackup?.future;
        return result;
      }
      throw StateError('Unexpected endpoint');
    },
  );

  P22AdminSignals signals() => P22AdminSignals(client(),
    allowed: () => allowed, clock: () => now);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('planned status persists offline; expiry is not reopening; successful overview clears', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = SignalFixture(f)..maintenance = true;
    final first = fixture.signals();
    await first.refresh(force:true);
    expect(first.maintenance?.updateId,'test-update');
    expect(first.overviewFresh,isFalse);
    expect(first.sectionState('server'),'unknown');
    expect(fixture.backupCalls,0);
    first.dispose();
    fixture.now = fixture.now.add(const Duration(minutes:2));
    final second = fixture.signals();
    addTearDown(second.dispose);
    await second.restoreCached();
    expect(second.maintenance?.updateId,'test-update');
    expect(second.maintenanceOverdue,isTrue);
    expect(second.sectionState('server'),'problem');
    fixture.maintenance = false;
    await second.refresh(force:true);
    expect(second.maintenance,isNull);
    expect(second.overviewFresh,isTrue);
  });

  test('P22 shared refresh is single flight, exact 80% alert and no fabricated metrics', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = SignalFixture(f);
    final signals = fixture.signals();
    addTearDown(signals.dispose);
    await Future.wait([signals.refresh(), signals.refresh(), signals.refresh()]);
    expect(fixture.overviewCalls, 1);
    expect(fixture.backupCalls, 1);
    expect(signals.driveProblem, isTrue);
    expect(signals.backupProblem, isTrue);
    expect(signals.metric('server', 'drive'), startsWith('80%'));
    expect(signals.metric('users', 'iamErrors'), isNull);
    expect(signals.metric('operations', 'queued'), isNull);
    expect(ManagementSignal.fromOverview(null, fixture.now,
      p22Problem: signals.hasProblem), ManagementSignal.problem);
    await signals.overviewForDetails();
    await signals.backupForDetails();
    fixture.now = fixture.now.add(const Duration(minutes: 59));
    await signals.refresh();
    expect(fixture.overviewCalls, 1);
    expect(fixture.backupCalls, 1);
    fixture.now = fixture.now.add(const Duration(minutes: 1));
    fixture.used = null;
    fixture.unseen = false;
    await signals.refresh();
    expect(fixture.overviewCalls, 2);
    expect(fixture.backupCalls, 2);
    expect(signals.driveProblem, isTrue);
    expect(signals.backupProblem, isFalse);
    expect(signals.metric('server', 'drive'), startsWith('Устарело'));
    fixture.used = '7999999999999999999';
    await signals.refresh(force: true);
    expect(signals.driveProblem, isFalse);
    expect(signals.hasProblem, isFalse);
  });

  test('stale red survives restart and network failure, but never crosses identity', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = SignalFixture(f);
    final first = fixture.signals();
    await first.refresh();
    first.dispose();
    fixture.now = fixture.now.add(const Duration(hours: 2));
    fixture.offline = true;
    final second = fixture.signals();
    addTearDown(second.dispose);
    await second.refresh();
    expect(second.hasProblem, isTrue);
    expect(second.metric('server', 'drive'), startsWith('Устарело'));
    fixture.account = 'owner-B';
    fixture.epoch++;
    second.updateIdentity();
    expect(second.hasProblem, isFalse);
    await second.refresh();
    expect(second.metric('server', 'drive'), isNull);
    fixture.account = 'owner-A';
    fixture.epoch++;
    await second.refresh();
    expect(second.hasProblem, isTrue);
    fixture.offline = false;
    fixture.denied = true;
    await second.refresh(force: true);
    expect(second.hasProblem, isFalse);
    expect(second.metric('server', 'drive'), isNull);
  });

  test('explicit admin denial stops secondary reads until manual verified refresh', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = SignalFixture(f);
    final signals = fixture.signals();
    addTearDown(signals.dispose);
    await signals.refresh();
    expect(signals.hasProblem, isTrue);
    fixture.denyOverview = true;
    final calls = fixture.backupCalls;
    await signals.refresh(force: true);
    expect(fixture.backupCalls, calls);
    expect(signals.hasProblem, isFalse);
    expect(signals.metric('server', 'drive'), isNull);
    await signals.refresh();
    await expectLater(signals.backupForDetails(), throwsA(anything));
    expect(fixture.backupCalls, calls);
    fixture.denyOverview = false;
    await signals.refresh(force: true);
    expect(fixture.backupCalls, calls + 1);
    expect(signals.hasProblem, isTrue);
  });

  test('concurrent backup details coalesce and late read cannot overwrite newer command readback', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = SignalFixture(f);
    final signals = fixture.signals();
    addTearDown(signals.dispose);
    await signals.refresh();
    fixture.holdBackup = Completer<void>();
    fixture.backupStarted = Completer<void>();
    final first = signals.backupForDetails(force: true);
    await fixture.backupStarted!.future;
    final second = signals.backupForDetails(force: true);
    final calls = fixture.backupCalls;
    final latest = (items: <P22BackupRecord>[], recoveryAlert: false,
      lastRecovery: 'PASS', unacknowledged: <P22RecoveryEvent>[],
      policy: null as Map<String, int>?);
    await signals.observeBackup(latest);
    fixture.holdBackup!.complete();
    final results = await Future.wait([first, second]);
    expect(fixture.backupCalls, calls);
    expect(results.every((value) => !value.recoveryAlert), isTrue);
    expect(signals.backupProblem, isFalse);
  });

}
