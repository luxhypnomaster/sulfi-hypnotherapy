import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import 'support/task15_fixture.dart';

void main() {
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
}
