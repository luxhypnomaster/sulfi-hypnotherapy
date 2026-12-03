import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/p22_package_transfer.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/admin22_screen.dart';

import 'support/task15_fixture.dart';
import 'task27_p22_maintenance_test.dart' as maintenance;

void main() {
  maintenance.main();
  TestWidgetsFlutterBinding.ensureInitialized();
  test('27 P22 stages credential exchange by account and persists only installation ID', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final now = DateTime.utc(2026, 11, 30);
    var owner = 'owner-first', epoch = 0, grants = 0;
    final installations = <String>[];
    final client = P22StagingClient(
      db: f.db,
      owner: () => owner,
      epoch: () => epoch,
      clock: () => now,
      googleCredential: () async => 'sample-identity-token',
      request: (method, uri, headers, body) async {
        expect(method, 'POST');
        expect(uri.scheme, 'https');
        expect(uri.host, P22StagingClient.host);
        if (uri.path.endsWith('/session/google')) {
          expect(headers['Authorization'], 'Bearer sample-identity-token');
          final request = jsonDecode(body!);
          installations.add(request['installationId'] as String);
          grants++;
          return DiaryResponse(
            200,
            jsonEncode({
              'token': 'staged-token-$grants',
              'expiresAt': now.millisecondsSinceEpoch + 240000,
            }),
          );
        }
        expect(headers['Authorization'], 'Bearer staged-token-$grants');
        expect(jsonDecode(body!), {'scope': P22StagingClient.scope});
        return DiaryResponse(
          200,
          jsonEncode({
            'source': 'authoritative-sql',
            'head': {'catalogRevision': 1},
          }),
        );
      },
    );
    Future<void> read() async => expect(
      (await client.head(P22StagingClient.scope))['catalogRevision'],
      1,
    );
    await Future.wait([read(), read()]);
    expect(grants, 1);
    epoch++;
    await read();
    expect(installations[0], installations[1]);
    owner = 'owner-second';
    await read();
    expect(installations[2], isNot(installations[0]));
    final saved = jsonEncode(await f.db.query('app_settings'));
    expect(saved, isNot(contains('sample-identity-token')));
    expect(saved, isNot(contains('staged-token-')));
    await expectLater(
      client.head('private:other'),
      throwsA(isA<AlchemistFailure>()),
    );
    expect(grants, 3);
  });

  test(
    '27 account change during an exchange stops the old P22 request',
    () async {
      final f = await Fixture15.open();
      addTearDown(f.close);
      var epoch = 0, requests = 0;
      final credential = Completer<String>();
      final client = P22StagingClient(
        db: f.db,
        owner: () => 'same-account',
        epoch: () => epoch,
        googleCredential: () => credential.future,
        request: (_, _, _, _) async {
          requests++;
          return DiaryResponse(500, '{}');
        },
      );
      final denied = expectLater(
        client.head(P22StagingClient.scope),
        throwsA(
          isA<AlchemistFailure>().having(
            (e) => e.code,
            'code',
            'ACCOUNT_CHANGED',
          ),
        ),
      );
      epoch++;
      credential.complete('sample-identity');
      await denied;
      expect(requests, 0);
    },
  );

  test(
    '27 P22 restores one expired session, with no retry for revocation',
    () async {
      final f = await Fixture15.open();
      addTearDown(f.close);
      final now = DateTime.utc(2026, 11, 30);
      var exchanges = 0, reads = 0;
      var revoked = false;
      final client = P22StagingClient(
        db: f.db,
        owner: () => 'owner',
        epoch: () => 3,
        clock: () => now,
        googleCredential: () async => 'existing-google-token',
        request: (method, uri, headers, body) async {
          if (uri.path.endsWith('/session/google')) {
            exchanges++;
            return DiaryResponse(
              200,
              jsonEncode({
                'token': 'staged-$exchanges',
                'expiresAt': now.millisecondsSinceEpoch + 240000,
              }),
            );
          }
          reads++;
          if (revoked) {
            return const DiaryResponse(403, '{"error":"SESSION_REVOKED"}');
          }
          if (reads == 1) {
            return const DiaryResponse(401, '{"error":"AUTH_REQUIRED"}');
          }
          return const DiaryResponse(
            200,
            '{"source":"authoritative-sql","head":{}}',
          );
        },
      );
      await client.head(P22StagingClient.scope);
      expect(exchanges, 2);
      expect(reads, 2);
      revoked = true;
      await expectLater(
        client.head(P22StagingClient.scope),
        throwsA(
          isA<AlchemistFailure>().having(
            (e) => e.code,
            'code',
            'SESSION_REVOKED',
          ),
        ),
      );
      expect(exchanges, 2);
      expect(reads, 3);
    },
  );

  test(
    'P22 recovers a capsule publication after editorial metadata changes',
    () async {
      final f = await Fixture15.open();
      addTearDown(f.close);
      final now = DateTime.utc(2026, 11, 30);
      final original = <String, dynamic>{
        'contentId': 'example',
        'revisionId': 'original',
        'sha256': 'a' * 64,
        'byteLength': 3,
        'mime': 'application/zip',
        'title': 'Original',
        'dependencies': <Object>[],
        'capsuleRoots': <Object>[],
      };
      final command = P22PackageTransfer.capsuleUpload(original);
      final receipt = {
        'verified': true,
        'direction': 'upload',
        'operationId': command['operationId'],
        'manifestHash': command['manifestHash'],
      };
      final current = {
        ...original,
        'authorDisplayName': 'New public display name',
        'categoryIds': ['training'],
        'tags': ['sleep'],
        'language': 'en',
        'metadataRevisionId': 'b' * 64,
      };
      final snapshot = {
        'schemaVersion': 1,
        'scope': P22StagingClient.scope,
        'catalogRevision': 2,
        'items': [current],
      };
      final head = {
        'catalogRevision': 2,
        'snapshotId': 'sha256-${contentDigest(snapshot)}',
        'snapshotHash': contentDigest(snapshot),
      };
      final client = P22StagingClient(
        db: f.db,
        owner: () => 'existing-owner',
        epoch: () => 1,
        clock: () => now,
        googleCredential: () async => 'fixture-id',
        request: (_, uri, _, _) async {
          final response = switch (uri.path) {
            '/_staging/session/google' => {
              'token': 'fixture-session',
              'expiresAt': now.millisecondsSinceEpoch + 240000,
            },
            '/_staging/catalog/sql-head' => {
              'source': 'authoritative-sql',
              'head': head,
            },
            '/_staging/catalog/snapshot' => {'snapshot': snapshot},
            _ => throw StateError('Unexpected P22 request ${uri.path}'),
          };
          return DiaryResponse(200, jsonEncode(response));
        },
      );
      final package = P22PackageTransfer(client, f.c.capsules!);
      expect(
        await package.publishCapsule(
          original,
          receipt,
          interrupted: () => false,
        ),
        head,
      );
      final distinct = {...original, 'revisionId': 'different'};
      final distinctCommand = P22PackageTransfer.capsuleUpload(distinct);
      await expectLater(
        package.publishCapsule(distinct, {
          ...receipt,
          'operationId': distinctCommand['operationId'],
          'manifestHash': distinctCommand['manifestHash'],
        }, interrupted: () => false),
        throwsA(
          isA<AlchemistFailure>().having(
            (e) => e.code,
            'code',
            'P22_CAPSULE_ALREADY_PUBLISHED',
          ),
        ),
      );
    },
  );

  test('27 P22 admin summary accepts only authoritative counters and never retries role denial', () async {
    final f = await Fixture15.open();
    addTearDown(f.close);
    final now = DateTime.utc(2026, 11, 30, 11, 0);
    final overview = <String, Object?>{
      'source': 'authoritative-sql',
      'observedAt': now.toIso8601String(),
      'accounts': 2,
      'blockedInstallations': 1,
      'pendingProjectionEvents': 3,
      'catalogRevision': null,
    };
    var exchanges = 0, requests = 0;
    var denied = false;
    final client = P22StagingClient(
      db: f.db,
      owner: () => 'existing-owner',
      epoch: () => 1,
      clock: () => now,
      googleCredential: () async => 'fixture-id',
      request: (_, uri, headers, body) async {
        if (uri.path.endsWith('/session/google')) {
          exchanges++;
          return DiaryResponse(
            200,
            jsonEncode({
              'token': 'fixture-session',
              'expiresAt': now.millisecondsSinceEpoch + 240000,
            }),
          );
        }
        requests++;
        expect(uri.path, '/_staging/admin/overview');
        expect(headers['Authorization'], 'Bearer fixture-session');
        expect(jsonDecode(body!), isEmpty);
        return denied
            ? const DiaryResponse(403, '{"error":"ADMIN_SCOPE_DENIED"}')
            : DiaryResponse(200, jsonEncode(overview));
      },
    );
    final result = await client.adminOverview();
    expect(result.accounts, 2);
    expect(result.catalogRevision, isNull);
    expect(result.driveQuota, isNull);
    final drive = <String, Object?>{
      'source': 'google-drive',
      'usedBytes': '9007199254740993000',
      'limitBytes': null,
      'observedAt': now.toIso8601String(),
    };
    overview['driveQuota'] = drive;
    final quota = (await client.adminOverview()).driveQuota!;
    expect(quota.usedBytes, BigInt.parse('9007199254740993000'));
    expect(quota.limitBytes, isNull);
    drive['observedAt'] = now
        .subtract(const Duration(hours: 1))
        .toIso8601String();
    expect((await client.adminOverview()).driveQuota, isNull);

    overview['blockedInstallations'] = -1;
    await expectLater(client.adminOverview(), throwsFormatException);
    overview['blockedInstallations'] = 1;
    overview['source'] = 'provider-estimate';
    await expectLater(client.adminOverview(), throwsFormatException);
    denied = true;
    await expectLater(
      client.adminOverview(),
      throwsA(
        isA<AlchemistFailure>().having(
          (failure) => failure.code,
          'code',
          'ADMIN_SCOPE_DENIED',
        ),
      ),
    );
    expect(exchanges, 1);
    expect(requests, 6);
  });

  test(
    'P22 backup journal projects authorized status and takes no action',
    () async {
      final f = await Fixture15.open();
      addTearDown(f.close);
      final now = DateTime.utc(2026, 12, 1);
      var requests = 0, allow = true, acked = false;
      final ackRequests = <Map>[];
      final copy = {
        'backupId': 'backup-${'b' * 64}',
        'createdAt': now.millisecondsSinceEpoch,
        'manifestHash': 'c' * 64,
        'bytes': 4096,
        'pinned': true,
        'integrity': {'status': 'PASS'},
        'restore': {'status': 'FAIL'},
      };
      final client = P22StagingClient(
        db: f.db,
        owner: () => 'verified-admin',
        epoch: () => 1,
        clock: () => now,
        googleCredential: () async => 'fixture-identity',
        request: (_, uri, _, body) async {
          if (uri.path.endsWith('/session/google')) {
            return DiaryResponse(
              200,
              jsonEncode({
                'token': 'fixture-session',
                'expiresAt': now.millisecondsSinceEpoch + 240000,
              }),
            );
          }
          requests++;
          if (uri.path.endsWith('/admin/backup/ack')) {
            final request = jsonDecode(body!) as Map;
            expect(request['eventId'], 'event-1');
            ackRequests.add(request);
            acked = true;
            return const DiaryResponse(
              200,
              '{"status":"PASS","eventId":"event-1"}',
            );
          }
          expect(uri.path, '/_staging/admin/backup/list');
          expect(jsonDecode(body!), {});
          return allow
              ? DiaryResponse(
                  200,
                  jsonEncode({
                    'items': [copy],
                    'lastRecovery': {'status': 'PASS'},
                    'recoveryAlert': !acked,
                    'unseenRecoveryIds': [if (!acked) 'event-1'],
                    'unacknowledgedRecovery': [
                      if (!acked)
                        {
                          'eventId': 'event-1',
                          'at': now.millisecondsSinceEpoch,
                          'status': 'PASS',
                        },
                    ],
                  }),
                )
              : const DiaryResponse(403, '{"error":"BACKUP_DENIED"}');
        },
      );
      final data = await client.backupOverview();
      expect(data.recoveryAlert, isTrue);
      expect(data.items.single.restore, 'FAIL');
      expect(data.lastRecovery, 'PASS');
      expect(data.unacknowledged.single.id, 'event-1');
      expect(ackRequests, isEmpty);
      await client.acknowledgeRecovery(data.unacknowledged.single.id);
      await client.acknowledgeRecovery(data.unacknowledged.single.id);
      expect(ackRequests[0], ackRequests[1]);
      expect((await client.backupOverview()).recoveryAlert, isFalse);
      copy['bytes'] = 0;
      await expectLater(client.backupOverview(), throwsFormatException);
      allow = false;
      await expectLater(
        client.backupOverview(),
        throwsA(isA<AlchemistFailure>()),
      );
      expect(requests, 6);
    },
  );

  testWidgets(
    'P22 backup panel retains a recovery alert until exact acknowledgment',
    (t) async {
      final f = (await t.runAsync(Fixture15.open))!;
      try {
        final now = DateTime.utc(2026, 12, 1);
        var acked = false;
        final client = P22StagingClient(
          db: f.db,
          owner: () => 'verified-admin',
          epoch: () => 1,
          clock: () => now,
          googleCredential: () async => 'fixture-identity',
          request: (_, uri, _, body) async {
            if (uri.path.endsWith('/session/google')) {
              return DiaryResponse(
                200,
                jsonEncode({
                  'token': 'fixture-session',
                  'expiresAt': now.millisecondsSinceEpoch + 240000,
                }),
              );
            }
            if (uri.path.endsWith('/admin/backup/ack')) {
              expect(jsonDecode(body!)['eventId'], 'event-1');
              acked = true;
              return const DiaryResponse(
                200,
                '{"status":"PASS","eventId":"event-1"}',
              );
            }
            expect(uri.path, '/_staging/admin/backup/list');
            return DiaryResponse(
              200,
              jsonEncode({
                'items': [],
                'lastRecovery': {'status': 'PASS'},
                'recoveryAlert': !acked,
                'unseenRecoveryIds': [if (!acked) 'event-1'],
                'unacknowledgedRecovery': [
                  if (!acked)
                    {
                      'eventId': 'event-1',
                      'at': now.millisecondsSinceEpoch,
                      'status': 'PASS',
                    },
                ],
              }),
            );
          },
        );
        await t.runAsync(() async {
          await t.pumpWidget(
            MaterialApp(
              home: Scaffold(body: P22BackupReadPanel(client: client)),
            ),
          );
          await Future<void>.delayed(const Duration(milliseconds: 200));
        });
        await t.pumpAndSettle();
        final alert = find.text(
          'Есть непросмотренное аварийное восстановление',
        );
        expect(alert, findsOneWidget);
        expect(acked, isFalse);
        await t.runAsync(() async {
          await t.tap(find.text('Я ознакомился'));
          await Future<void>.delayed(const Duration(milliseconds: 300));
        });
        await t.pumpAndSettle(const Duration(milliseconds: 100), EnginePhase.sendSemanticsUpdate, const Duration(seconds: 10));
        expect(acked, isTrue);
        expect(alert, findsNothing);
        expect(find.text('Подтверждено оператором'), findsOneWidget);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(f.close);
      }
    },
  );

  test(
    'P22 package RPC requires a live worker network lease around every request',
    () async {
      final f = await Fixture15.open();
      addTearDown(f.close);
      var allowed = true, revokeDuringRequest = false, transfers = 0;
      final now = DateTime.utc(2026, 11, 30);
      final client = P22StagingClient(
        db: f.db,
        owner: () => 'fixture-owner',
        epoch: () => 1,
        clock: () => now,
        googleCredential: () async => 'fixture-identity',
        requireNetworkLease: () async {
          if (!allowed) {
            throw const AlchemistFailure(
              'Ожидает подключение',
              0,
              'WAITING_NETWORK',
              DiaryFailure.network,
              true,
            );
          }
        },
        request: (_, uri, _, _) async {
          if (uri.path.endsWith('/session/google')) {
            return DiaryResponse(
              200,
              jsonEncode({
                'token': 'fixture-session',
                'expiresAt': now.millisecondsSinceEpoch + 240000,
              }),
            );
          }
          transfers++;
          if (revokeDuringRequest) allowed = false;
          return const DiaryResponse(200, '{"verified":true}');
        },
      );
      final blocked = isA<AlchemistFailure>().having(
        (e) => e.code,
        'code',
        'WAITING_NETWORK',
      );
      Future<Map<String, dynamic>> transfer() =>
          client.transfer(P22TransferAction.finishPackage, const {});
      expect((await transfer())['verified'], isTrue);
      allowed = false;
      await expectLater(transfer(), throwsA(blocked));
      expect(transfers, 1);
      allowed = true;
      revokeDuringRequest = true;
      await expectLater(transfer(), throwsA(blocked));
      expect(transfers, 2);
    },
  );
}
