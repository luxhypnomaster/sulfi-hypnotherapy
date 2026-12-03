import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_work_queue.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/foreground_transfer_retry.dart';
import 'package:sulfi_hypnotherapy/services/p22_maintenance.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';

import 'support/task15_fixture.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('only explicit planned 503; bounded delay; generic failures unchanged', () {
    P22MaintenanceFailure? parse(int status, String body,
        [Map<String, String> headers = const {}]) =>
        P22MaintenanceFailure.fromResponse(
          DiaryResponse(status, body, headers: headers), 1000,
        );
    expect(parse(503, '<html>Unavailable</html>'), isNull);
    expect(parse(503, '{"error":"P22_UNAVAILABLE"}'), isNull);
    expect(parse(401, '{"error":"P22_MAINTENANCE"}'), isNull);
    expect(parse(503, '{"error":"P22_MAINTENANCE"}')!.retryAtMs, 301000);
    expect(parse(503, '{"error":"P22_MAINTENANCE","retryAfterSeconds":900}',
        {'retry-after':'60'})!.retryAtMs, 901000);
    expect(parse(503, '{"error":"P22_MAINTENANCE","retryAfterSeconds":1}',
        {'retry-after':'120'})!.retryAtMs, 121000);
    expect(parse(503, '{"error":"P22_MAINTENANCE","retryAfterSeconds":100000}',
        {'retry-after':'-1'})!.retryAtMs, 301000);
  });

  test('cooldown survives fresh client; never starts auth before due; owner isolation', () async {
    final fixture = await Fixture15.open();
    addTearDown(fixture.close);
    var now = DateTime.utc(2026, 12, 3);
    var owner = 'first', epoch = 0, requests = 0, credentials = 0;
    var closed = true;
    P22StagingClient client() => P22StagingClient(
      db: fixture.db,
      owner: () => owner, epoch: () => epoch, clock: () => now,
      googleCredential: () async { credentials++; return 'identity'; },
      request: (_, uri, _, _) async {
        requests++;
        if (closed) {
          return const DiaryResponse(503,
            '{"error":"P22_MAINTENANCE","mode":"DRAINING","retryAfterSeconds":60}');
        }
        if (uri.path.endsWith('/session/google')) {
          return DiaryResponse(200, jsonEncode({
            'token':'test-token', 'expiresAt':now.millisecondsSinceEpoch+240000,
          }));
        }
        return const DiaryResponse(200,'{"source":"authoritative-sql","head":{}}');
      },
    );
    final first = client();
    await expectLater(first.head(P22StagingClient.scope),
        throwsA(isA<P22MaintenanceFailure>()));
    expect(requests, 1);
    expect(credentials, 1);
    final fresh = client();
    await expectLater(fresh.head(P22StagingClient.scope),
        throwsA(isA<P22MaintenanceFailure>()));
    expect(requests, 1);
    expect(credentials, 1);
    owner = 'second'; epoch++; closed = false;
    await fresh.head(P22StagingClient.scope);
    expect(requests, 3);
    owner = 'first'; epoch++;
    await expectLater(fresh.head(P22StagingClient.scope),
        throwsA(isA<P22MaintenanceFailure>()));
    expect(requests, 3);
    now = now.add(const Duration(seconds: 61));
    await fresh.head(P22StagingClient.scope);
    expect(requests, 5);
  });

  test('planned failures never exhaust native retry budget; manual retry honors due', () async {
    final fixture = await Fixture15.open();
    addTearDown(fixture.close);
    const name = 'alchemist_download:maintenance-test';
    final row = <String,dynamic>{
      'ownerBinding':'owner',
      'download':{'kind':'p22Package','command':{'direction':'download'}},
      'pending':{'requestId':'original-request'},
    };
    row['_work'] = {
      ...initialQueuedWork(row, 'owner'),
      'executor':'android18','autoResume':true,'jobRetries':5,
      'bytes':262144,
    };
    await fixture.db.insert('app_settings', {'name':name,'value':jsonEncode(row)});
    for (var i=0;i<7;i++) {
      final worker = AlchemistWorkQueue(
        db:fixture.db, owner:()=> 'owner', worker:true,
        send:(_,_,_,_,_) async => throw P22MaintenanceFailure(
          DateTime.now().millisecondsSinceEpoch+300000,
        ),
      );
      try {
        await worker.recoverNativeIntents();
        await worker.runPending();
        await worker.refresh();
        final saved = worker.rows.single;
        final work = saved['_work'] as Map;
        expect(work['phase'],'retry_scheduled');
        expect(work['code'],'P22_MAINTENANCE');
        expect(work['jobRetries'],5);
        expect(work['bytes'],262144);
        expect(work['taskId'],row['_work']['taskId']);
        expect(saved['pending']['requestId'],'original-request');
        final retry = await worker.enqueue(name);
        expect(retry.reason,'P22_MAINTENANCE');
        expect(foregroundTransferRetryDelay(worker.rows,
          nowMs:DateTime.now().millisecondsSinceEpoch,
          remaining:const Duration(minutes:10)),isNull);
        // Controlled clock advancement of the persisted due (not an app action).
        final raw = Map<String,dynamic>.from(saved)..remove('_name');
        (raw['_work'] as Map)['retryAtMs'] = 0;
        await fixture.db.update('app_settings', {'value':jsonEncode(raw)},
          where:'name=?',whereArgs:[name]);
      } finally {
        worker.dispose();
      }
    }
  });
}
