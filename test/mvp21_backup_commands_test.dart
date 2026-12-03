import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_backup_commands.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/admin22_screen.dart';

import 'support/task15_fixture.dart';

final backupId = 'backup-${'a' * 64}';
final manifestHash = 'b' * 64;
const policy = {
  'regular': 7, 'verified': 3, 'monthly': 6,
  'minimumPercent': 10, 'windowHours': 24, 'criticalIntervalMs': 900000,
};

class BackupFixture {
  BackupFixture(this.f);
  final Fixture15 f;
  final now = DateTime.utc(2026, 12, 1);
  String account = 'admin-A';
  int generation = 1;
  bool allowed = true, lostReply = false, corrupt = false, switchAccount = false;
  bool pinned = false, exists = false, restored = false;
  Map<String, int> currentPolicy = Map.of(policy);
  final calls = <Map<String, dynamic>>[];
  final receipts = <String, Map<String, dynamic>>{};
  int creations = 0;

  P22StagingClient client() => P22StagingClient(
    db: f.db, owner: () => account, epoch: () => generation,
    clock: () => now, googleCredential: () async => 'fixture-identity',
    request: (_, uri, _, body) async {
      final action = uri.path.split('/').last;
      final request = jsonDecode(body!) as Map<String, dynamic>;
      DiaryResponse response(Map<String, dynamic> value) =>
          DiaryResponse(200, jsonEncode(value));
      if (action == 'google') {
        return response({'token': 'fixture-session', 'expiresAt':
          now.millisecondsSinceEpoch + 240000});
      }
      if (!allowed) return const DiaryResponse(403, '{"error":"BACKUP_DENIED"}');
      if (action == 'list') {
        return response({
          'items': [if (exists) {
            'backupId': corrupt ? 'wrong-id' : backupId,
            'createdAt': now.millisecondsSinceEpoch,
            'manifestHash': manifestHash, 'bytes': 4096,
            'pinned': pinned, 'integrity': {'status': 'PASS'},
            if (restored) 'restore': {'status': 'PASS'},
          }],
          'lastRecovery': {'status': 'NOT_PERFORMED'},
          'recoveryAlert': false, 'unseenRecoveryIds': [],
          'unacknowledgedRecovery': [], 'policy': currentPolicy,
        });
      }
      calls.add({'action': action, ...request});
      final id = request['requestId'] as String;
      final result = receipts.putIfAbsent(id, () {
        switch (action) {
          case 'create':
            creations++;
            exists = true;
            return {'status': 'PASS', 'backupId': backupId,
              'manifestHash': manifestHash, 'bytes': 4096};
          case 'pin':
            pinned = request['pinned'] as bool;
            return {'status': 'PASS', 'pinned': pinned};
          case 'settings':
            currentPolicy = Map<String, int>.from(request['policy']);
            return {'status': 'PASS', 'policy': currentPolicy};
          case 'verify':
            return {'status': 'PASS', 'backupId': backupId,
              'manifestHash': manifestHash, 'stage': 'verify'};
          case 'restore-test':
            restored = true;
            return {'status': 'PASS', 'backupId': backupId,
              'manifestHash': manifestHash, 'stage': 'restore-test',
              'restore': {'status': 'PASS', 'databaseVerified': true,
                'activePrivileges': 0, 'activeSessions': 0,
                'unblockedInstallations': 0, 'mediaVerified': 1,
                'target': 'isolated-postgres'}};
          case 'maintenance':
            return {'status': 'SKIPPED', 'code': 'BACKUP_MAINTENANCE_BUDGET'};
          case 'retention-plan':
            return {'status': 'PLAN_ONLY', 'protected': [backupId],
              'candidates': [], 'deleteAllowed': false};
          default:
            throw StateError('Unexpected endpoint');
        }
      });
      if (switchAccount) {
        account = 'admin-B';
        generation++;
      }
      if (lostReply) {
        lostReply = false;
        throw TimeoutException('lost reply');
      }
      return response(result);
    },
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('backup intent survives loss of reply and process recreation; new ID blocked', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BackupFixture(f)..lostReply = true;
    final client = fixture.client();
    final intent = P22BackupIntent(action: P22BackupAction.create, requestId: 'original');
    await expectLater(client.runBackupCommand(intent), throwsA(isA<TimeoutException>()));
    expect(fixture.creations, 1);
    final restarted = fixture.client();
    final saved = (await restarted.pendingBackupCommand())!;
    expect(saved.encode(), intent.encode());
    await expectLater(restarted.runBackupCommand(P22BackupIntent(
      action: P22BackupAction.create, requestId: 'different',
    )), throwsFormatException);
    final done = await restarted.runBackupCommand(saved);
    expect(done.matchesReadback, isTrue);
    expect(done.overview.items.single.backupId, backupId);
    expect(fixture.creations, 1);
    expect(fixture.calls.length, 2);
    expect(fixture.calls.first, fixture.calls.last);
    expect(await restarted.pendingBackupCommand(), isNull);
  });

  test('exact ID, policy and verified readback for all non-destructive commands', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BackupFixture(f)..exists = true;
    final client = fixture.client();
    for (final action in [
      P22BackupAction.verify, P22BackupAction.restoreTest, P22BackupAction.pin,
      P22BackupAction.settings, P22BackupAction.maintenance, P22BackupAction.retentionPlan,
    ]) {
      final done = await client.runBackupCommand(P22BackupIntent(
        action: action, requestId: 'action-${action.path}',
        backupId: action == P22BackupAction.settings ? null : backupId,
        pinned: action == P22BackupAction.pin ? true : null,
        policy: action == P22BackupAction.settings ? {...policy, 'regular': 8} : null,
      ));
      expect(done.matchesReadback, isTrue);
      expect(done.receipt.status, switch (action) {
        P22BackupAction.maintenance => 'SKIPPED',
        P22BackupAction.retentionPlan => 'PLAN_ONLY',
        _ => 'PASS',
      });
      expect(await client.pendingBackupCommand(), isNull);
    }
    expect(fixture.restored, isTrue);
    expect(fixture.pinned, isTrue);
    expect(fixture.currentPolicy['regular'], 8);
    expect(fixture.calls.where((v) => v['action'] == 'restore-test').single['backupId'], backupId);
  });

  test('denial or identity switch never resolves another account intent', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BackupFixture(f)..allowed = false;
    final client = fixture.client();
    final intent = P22BackupIntent(action: P22BackupAction.create, requestId: 'first');
    await expectLater(client.runBackupCommand(intent), throwsA(isA<AlchemistFailure>()));
    expect(fixture.calls, isEmpty);
    expect((await client.pendingBackupCommand())!.encode(), intent.encode());
    fixture.allowed = true;
    fixture.switchAccount = true;
    await expectLater(client.runBackupCommand(intent), throwsA(isA<AlchemistFailure>()));
    expect(await client.pendingBackupCommand(), isNull);
    fixture.switchAccount = false;
    fixture.account = 'admin-A';
    fixture.generation++;
    expect((await client.pendingBackupCommand())!.encode(), intent.encode());
    expect((await client.runBackupCommand(intent)).matchesReadback, isTrue);
  });

  test('invalid list ID, false restore receipt and destructive plan fail closed', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final fixture = BackupFixture(f)..exists = true..corrupt = true;
    await expectLater(fixture.client().backupOverview(), throwsFormatException);
    final restore = P22BackupIntent(action: P22BackupAction.restoreTest,
      requestId: 'r', backupId: backupId);
    expect(() => parseP22BackupReceipt(restore, {'status': 'PASS',
      'backupId': backupId, 'stage': 'restore-test', 'manifestHash': manifestHash,
      'restore': {'status': 'PASS'}}), throwsFormatException);
    final plan = P22BackupIntent(action: P22BackupAction.retentionPlan,
      requestId: 'p', backupId: backupId);
    expect(() => parseP22BackupReceipt(plan, {'status': 'PLAN_ONLY',
      'protected': [backupId], 'candidates': [], 'deleteAllowed': true}),
      throwsFormatException);
    expect(parseP22BackupReceipt(plan, {'status': 'BLOCKED',
      'code': 'BACKUP_RETENTION_GUARD'}).status, 'BLOCKED');
  });

  testWidgets('MASTER backup create requires explicit confirmation and reads receipt', (t) async {
    final f = (await t.runAsync(Fixture15.open))!;
    try {
      final fixture = BackupFixture(f);
      final client = fixture.client();
      await t.runAsync(() async {
        await t.pumpWidget(MaterialApp(home: Scaffold(
          body: P22BackupReadPanel(client: client))));
        await Future<void>.delayed(const Duration(milliseconds: 200));
      });
      await t.pumpAndSettle();
      final create = find.widgetWithText(OutlinedButton, 'Создать резервную копию');
      expect(create, findsOneWidget);
      await t.runAsync(() async { await t.tap(create); });
      await t.pumpAndSettle();
      expect(fixture.calls, isEmpty);
      await t.tap(find.text('Отмена'));
      await t.pumpAndSettle();
      expect(fixture.calls, isEmpty);
      await t.runAsync(() async { await t.tap(create); });
      await t.pumpAndSettle();
      await t.runAsync(() async {
        await t.tap(find.text('Подтвердить'));
        await Future<void>.delayed(const Duration(milliseconds: 300));
      });
      await t.pumpAndSettle(const Duration(milliseconds: 100), EnginePhase.sendSemanticsUpdate, const Duration(seconds: 10));
      expect(fixture.creations, 1);
      expect(find.text('Операция подтверждена сервером и повторным чтением.'), findsOneWidget);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
}
