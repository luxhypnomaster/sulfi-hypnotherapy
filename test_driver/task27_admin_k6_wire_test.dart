import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/data/alchemist_diary_repository.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_diary_api.dart';
import 'package:sulfi_hypnotherapy/services/diary_controller.dart';
import 'package:sulfi_hypnotherapy/services/diary_media_store.dart';
import 'package:sulfi_hypnotherapy/services/metadata_gateway.dart';
import 'package:sulfi_hypnotherapy/services/session_controller.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/p22_admin_commands.dart';
import 'package:sulfi_hypnotherapy/services/p22_client_events.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/playback22_evidence.dart';

import 'package:sulfi_hypnotherapy/services/p22_admin_overview.dart'
    show decodeP22AdminMetric, decodeP22AdminOverview;
import 'package:sulfi_hypnotherapy/services/p22_admin_signals.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/ui/p22_admin_details.dart';

import '../test/support/task15_fixture.dart';
import '../test/support/task21_server.dart' show endpoint21;

const prefix = '/_staging/admin/';
const overviewPath = '${prefix}overview-v1';

class _Local extends HttpOverrides {}

class _Wire {
  _Wire(this.child, this.output, this.drain, this.initial)
    : now = DateTime.fromMillisecondsSinceEpoch(
        initial['now'] as int,
        isUtc: true,
      );
  final Process child;
  final StreamIterator<String> output;
  final Future<void> drain;
  final Map initial;
  final http = _Local().createHttpClient(null)..findProxy = (_) => 'DIRECT';
  final calls = <({String path, String body})>[];
  String account = 'fixture-admin-a';
  int epoch = 0;
  DateTime now;
  String? lostPath;
  Completer<void>? held, release;

  static Future<_Wire> open() async {
    final child = await Process.start(
      'node',
      ['server/alchemist/onreza26/test/fixtures/admin_flutter_k6.mjs'],
      environment: {'P22_TEST_FLUTTER': 'loopback-only'},
    );
    final output = StreamIterator(
      child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final drain = child.stderr.transform(utf8.decoder).forEach(stderr.write);
    try {
      if (!await output.moveNext().timeout(const Duration(seconds: 30))) {
        throw StateError('K6 fixture did not start');
      }
      return _Wire(child, output, drain, jsonDecode(output.current) as Map);
    } catch (_) {
      child.kill();
      await output.cancel();
      await drain;
      rethrow;
    }
  }

  Future<DiaryResponse> send(
    String path,
    Map<String, String> headers,
    String body,
  ) async {
    final req = await http.postUrl(
      Uri.http('127.0.0.1:${initial['port']}', path),
    );
    req.persistentConnection = false;
    req.followRedirects = false;
    headers.forEach(req.headers.set);
    final bytes = utf8.encode(body);
    req.contentLength = bytes.length;
    req.add(bytes);
    final response = await req.close();
    return DiaryResponse(
      response.statusCode,
      await response.transform(utf8.decoder).join(),
    );
  }

  Future<DiaryResponse> request(
    String method,
    Uri uri,
    Map<String, String> headers,
    String? body,
  ) async {
    expect(uri.host, P22StagingClient.host);
    expect(method, 'POST');
    expect(headers['Authorization'], startsWith('Bearer '));
    calls.add((path: uri.path, body: body!));
    final result = await send(uri.path, headers, body);
    if (uri.path == overviewPath && held != null) {
      final granted = release!;
      held!.complete();
      held = null;
      await granted.future;
    }
    if (result.status == 200 && uri.path == lostPath) {
      lostPath = null;
      throw const SocketException('controlled lost response after SQL');
    }
    return result;
  }

  Future<Map> control(String path) async {
    final response = await send('/fixture/$path', {}, '');
    expect(response.status, 200, reason: response.body);
    final data = jsonDecode(response.body) as Map;
    now = DateTime.fromMillisecondsSinceEpoch(data['now'] as int, isUtc: true);
    return data;
  }

  int count(String path) => calls.where((c) => c.path == '$prefix$path').length;
  void identity(String id) {
    account = id;
    epoch++;
  }

  P22StagingClient client(Fixture15 f) => P22StagingClient(
    db: f.db,
    owner: () => account,
    epoch: () => epoch,
    googleCredential: () async => account,
    request: request,
    clock: () => now,
  );

  P22AdminSignals signals(P22StagingClient client, {bool off = false}) =>
      P22AdminSignals(
        client,
        allowed: () => true,
        clock: () => now,
        readApprovedOverview: off ? null : client.adminOverviewV1,
      );

  Future<void> close() async {
    http.close(force: true);
    await child.stdin.close();
    try {
      expect(await child.exitCode.timeout(const Duration(seconds: 10)), 0);
    } finally {
      child.kill();
      await output.cancel();
      await drain;
    }
  }
}

class _LegacyProject implements MetadataRpc {
  _LegacyProject(this.owner);
  final String? Function() owner;
  final calls = <String>[];
  @override
  Future<Map<String, dynamic>> call(
    String operation,
    Map<String, dynamic> body,
  ) async {
    calls.add(operation);
    return switch (operation) {
      'project.capabilities' => {
        'contract': 'alchemic.project22/1',
        'schemaVersion': 22,
        'canonical': 'sorted-json-milli-v1',
        'nonce': body['nonce'],
        'principalBinding': owner(),
        'scope': body['scope'],
        'admin': true,
        'expiresAt': DateTime.now()
            .add(const Duration(minutes: 10))
            .millisecondsSinceEpoch,
      },
      'ratings.head' => {'head': null},
      _ => throw StateError('Unexpected legacy operation: $operation'),
    };
  }
}

void main() {
  test('C8 factory identity accepts execution-only pauses and excludes changed composition', () {
    const track = SessionStep(
      id: 'first',
      kind: StepKind.audio,
      title: 'Factory',
      audioAssetId: 'audio-a',
      durationMs: 1000,
    );
    const silence = SessionStep(
      id: 'quiet',
      kind: StepKind.silence,
      title: 'Pause',
      durationMs: 2000,
    );
    final factory = SessionPlan(steps: [track]);
    expect(
      matchesFactoryRatingPlan22(
        SessionPlan(steps: [silence, track.copyWith(delayBeforeSeconds: 5)]),
        factory,
      ),
      isTrue,
    );
    expect(
      matchesFactoryRatingPlan22(
        SessionPlan(steps: [track.copyWith(audioAssetId: 'different')]),
        factory,
      ),
      isFalse,
    );
    expect(
      matchesFactoryRatingPlan22(
        SessionPlan(steps: [track.copyWith(durationMs: 500)]),
        factory,
      ),
      isFalse,
    );
    expect(
      matchesFactoryRatingPlan22(SessionPlan(steps: [silence]), factory),
      isFalse,
    );
  });

  test(
    'C8 real CLIENT dispatch recovers a lost wake and replays one SQL CONTACT receipt',
    () async {
      final wire = await _Wire.open();
      addTearDown(wire.close);
      wire.identity('fixture-client');
      final f = await Fixture15.open(client: true);
      addTearDown(f.close);
      Future<(SessionController, DiaryController)> loadClient() async {
        final identity = AlchemistDiaryApi(
          endpoint21,
          capsules: f.c.capsules!,
          media: DiaryMediaStore(
            Directory('${f.root.path}/diary'),
            pick: (_) async => null,
            probe: (_) async => null,
          ),
          connection: (_, _, _, _) async => DiaryResponse(
            200,
            jsonEncode({
              'ok': true,
              'status': 200,
              'result': {
                'subject': wire.account,
                'role': 'CLIENT',
                'expiresAt': wire.now.millisecondsSinceEpoch ~/ 1000 + 3000,
              },
            }),
          ),
          clock: () => wire.now,
        );
        await identity.authenticateReader(wire.account);
        f.c.policy.applyVerifiedServerRole(identity.verifiedRole);
        final diary = DiaryController(
          AlchemistDiaryRepository(f.db, scope: () => identity.readerScope),
          api: identity,
          policy: f.c.policy,
        );
        final controller = SessionController(
          repository: f.c.repository,
          library: f.c.library,
          modules: f.c.modules,
          capsules: f.c.capsules,
          diary: diary,
          p22Request: wire.request,
          p22Clock: () => wire.now,
        );
        return (controller, diary);
      }

      final (first, oldDiary) = await loadClient();
      final pending = first.p22ClientEvents!;
      final b = pending.capture()!;
      final event = P22ClientEvent.contact(
        eventId: 'c8-contact',
        at: wire.now,
        channel: 'telegram',
      );
      await f.db.transaction((tx) => pending.stage(tx, b, event));
      expect(wire.calls, isEmpty);
      first.dispose();
      oldDiary.dispose();

      final (app, diary) = await loadClient();
      addTearDown(() {
        app.dispose();
        diary.dispose();
      });
      final events = app.p22ClientEvents!;
      expect(
        (await events.pending(events.binding()!)).single.eventId,
        event.eventId,
      );
      wire.lostPath = '/_staging/contact/v1/ingest';
      await app.recoverP22ClientEvents();
      final queue = app.cloudQueue;
      Future<Map<String, dynamic>> phase(String target) async {
        final until = Stopwatch()..start();
        while (until.elapsed < const Duration(seconds: 12)) {
          await queue.refresh();
          final row = queue.rows
              .where((v) => v['download']?['eventId'] == event.eventId)
              .singleOrNull;
          if (row?['_work']?['phase'] == target) return row!;
          await Future<void>.delayed(const Duration(milliseconds: 25));
        }
        fail('Expected $target for the durable CLIENT event');
      }

      final waiting = await phase('waiting_network');
      expect((await wire.control('status'))['contactEvents'], 1);
      expect(
        (await events.pending(events.binding()!)).single.fingerprint,
        event.fingerprint,
      );
      await queue.enqueue(waiting['_name'] as String);
      final done = await phase('complete');
      expect(done['_work']['stage'], 'p22_event_confirmed');
      final posts = wire.calls
          .where((v) => v.path == '/_staging/contact/v1/ingest')
          .toList();
      expect(posts, hasLength(2));
      expect(posts.first.body, posts.last.body);
      expect((jsonDecode(posts.first.body) as Map).keys.toSet(), {
        'eventId',
        'kind',
        'channel',
        'occurredAt',
      });
      expect((await wire.control('status'))['contactEvents'], 1);
      expect(await events.pending(events.binding()!), isEmpty);
    },
    skip:
        !const bool.fromEnvironment('SULFI_P22_CLIENT_EVENTS') ||
        !const bool.fromEnvironment('SULFI_P22_EVENT_POLICY_APPROVED'),
  );

  test('K6 strict SQL envelope rejects duplicate sections, malformed quality and bogus partial clears', () {
    final json = File(
      'server/alchemist/onreza26/test/fixtures/admin-overview-v1.json',
    ).readAsStringSync();
    Map<String, dynamic> read() => jsonDecode(json) as Map<String, dynamic>;
    final now = DateTime.parse(read()['observedAt'] as String);
    expect(decodeP22AdminOverview(read(), now).observations.length, 7);
    final duplicate = read();
    duplicate['sections'][0] = duplicate['sections'][1];
    final quality = read();
    quality['sections'][4]['metrics']['apiAvailability']['quality'] =
        'unavailable';
    final fake = read();
    fake['sections'][4]['metrics']['drive']['resolvedWithinCoverage'] = true;
    final wrongSource = read();
    wrongSource['sections'][5]['metrics']['registeredAccounts']['source'] =
        'legacy';
    for (final body in [duplicate, quality, fake, wrongSource]) {
      expect(() => decodeP22AdminOverview(body, now), throwsFormatException);
    }
  });

  test('K6 app startup and the legacy capability queue do not request an ADM overview', () async {
    final wire = await _Wire.open();
    addTearDown(wire.close);
    final f = await Fixture15.open();
    addTearDown(f.close);
    final identity = AlchemistDiaryApi(
      endpoint21,
      capsules: f.c.capsules!,
      media: DiaryMediaStore(
        Directory('${f.root.path}/diary'),
        pick: (_) async => null,
        probe: (_) async => null,
      ),
      connection: (_, _, _, body) async => DiaryResponse(
        200,
        jsonEncode({
          'ok': true,
          'status': 200,
          'result': {
            'subject': wire.account,
            'role': 'MASTER',
            'expiresAt': wire.now.millisecondsSinceEpoch ~/ 1000 + 3000,
          },
        }),
      ),
      clock: () => wire.now,
    );
    await identity.authenticateReader(wire.account);
    f.c.policy.applyVerifiedServerRole(identity.verifiedRole);
    final diary = DiaryController(
      AlchemistDiaryRepository(f.db, scope: () => identity.readerScope),
      api: identity,
      policy: f.c.policy,
    );
    late final SessionController app;
    final legacy = _LegacyProject(() => app.transferOwner);
    app = SessionController(
      repository: f.c.repository,
      library: f.c.library,
      modules: f.c.modules,
      capsules: f.c.capsules,
      diary: diary,
      project22Rpc: legacy,
      project22Enabled: true,
      p22Request: wire.request,
      p22Clock: () => wire.now,
    );
    addTearDown(() async {
      await app.flush();
      app.dispose();
      diary.dispose();
    });
    await app.initialize();
    // Wait for the normal startup queue to exercise the negotiated extension.
    for (var i = 0; i < 80 && !legacy.calls.contains('ratings.head'); i++) {
      await Future<void>.delayed(const Duration(milliseconds: 25));
    }
    expect(legacy.calls, containsAll(['project.capabilities', 'ratings.head']));
    expect(legacy.calls, isNot(contains('project.overview')));
    expect(wire.calls, isEmpty);
    await app.p22AdminSignals!.enterManagement();
    expect(wire.count('overview-v1'), 1);
    expect(wire.count('overview'), 0);
    expect(wire.count('backup/list'), 0);
    expect(app.p22AdminSignals!.v1DetailsAvailable, isTrue);
  }, skip: !P22StagingClient.adminEnabled || !P22StagingClient.adminV1Enabled);

  test('K6 authorized summary, exact scopes, durable timing, denial and explicit OFF', () async {
    final wire = await _Wire.open();
    addTearDown(wire.close);
    final f = await Fixture15.open();
    addTearDown(f.close);
    final client = wire.client(f);
    var signals = wire.signals(client);
    addTearDown(() => signals.dispose());
    await signals.restoreCached();
    expect(wire.calls, isEmpty);
    await Future.wait([signals.enterManagement(), signals.enterManagement()]);
    expect(wire.count('overview-v1'), 1);
    expect(wire.count('overview'), 0);
    expect(wire.count('backup/list'), 0);
    expect((await wire.control('status'))['providerCalls'], 0);
    expect(signals.observation('catalog', 'programs')?.value, 2);
    expect(signals.observation('catalog', 'drafts')?.value, isNull);
    expect(signals.observation('users', 'vip')?.value, isNull);
    expect(
      signals
          .observation('backups', 'lastBackup')
          ?.fresh('lastBackup', wire.now),
      isTrue,
    );
    expect(
      signals
          .observation('backups', 'lastBackup')
          ?.observedAt
          .isBefore(wire.now.subtract(const Duration(hours: 1))),
      isTrue,
    );
    expect(
      (signals.observation('backups', 'integrity')?.value
          as Map)['lastPass']['at'],
      wire.initial['lastPass'],
    );
    expect(
      (signals.observation('backups', 'integrity')?.value as Map)['at'],
      wire.initial['failed'],
    );
    expect(
      signals
          .observation('backups', 'lastRestoreTest')
          ?.observedAt
          .millisecondsSinceEpoch,
      wire.initial['restoreAt'],
    );

    await wire.control('time/3540');
    await signals.enterManagement();
    expect(wire.count('overview-v1'), 1);
    await wire.control('time/60');
    await wire.control('mode/fail');
    await signals.enterManagement();
    expect(wire.count('overview-v1'), 2);
    signals.dispose();
    signals = wire.signals(wire.client(f));
    await signals.restoreCached();
    await wire.control('time/299');
    await signals.enterManagement();
    expect(wire.count('overview-v1'), 2);
    expect(signals.sectionProblem('backups'), isTrue);
    await wire.control('time/1');
    await wire.control('mode/malformed');
    await signals.enterManagement();
    expect(wire.count('overview-v1'), 3);
    await wire.control('mode/wrong404');
    await signals.refresh(force: true);
    expect(wire.count('overview'), 0);

    await wire.control('mode/online');
    wire.held = Completer<void>();
    final waiting = wire.held!.future;
    wire.release = Completer<void>();
    final inFlight = signals.refresh(force: true);
    await waiting;
    wire.identity('fixture-admin-b');
    await signals.restoreCached();
    expect(signals.observation('catalog', 'programs'), isNull);
    wire.identity('fixture-admin-a');
    await signals.restoreCached();
    expect(signals.observation('catalog', 'programs')?.value, 2);
    wire.release!.complete();
    await inFlight;
    expect(
      signals.lastSuccessfulOverviewAt,
      DateTime.fromMillisecondsSinceEpoch(
        wire.initial['now'] as int,
        isUtc: true,
      ),
    );

    wire.identity('fixture-client');
    await signals.refresh(force: true);
    expect(signals.accessDenied, isTrue);
    expect(signals.observation('catalog', 'programs'), isNull);
    expect(wire.count('overview'), 0);
    wire.identity('fixture-admin-a');
    await wire.control('mode/off');
    await signals.refresh(force: true);
    expect(wire.count('overview'), 1);
    expect(wire.count('backup/list'), 1);
    expect(signals.legacyDetailsAvailable, isTrue);
    final explicitOff = wire.signals(wire.client(f), off: true);
    addTearDown(explicitOff.dispose);
    final previous = wire.count('overview-v1');
    await explicitOff.refresh(force: true);
    expect(wire.count('overview-v1'), previous);
    expect(wire.count('overview'), 2);
  });

  test('K6 resource and backup isolation, SQL receipts and scoped clear after restart', () async {
    final wire = await _Wire.open();
    addTearDown(wire.close);
    final f = await Fixture15.open();
    addTearDown(f.close);
    var client = wire.client(f);
    final signals = wire.signals(client);
    addTearDown(signals.dispose);
    await signals.enterManagement();
    for (final (percent, color) in [
      (79, 'healthy'),
      (80, 'warning'),
      (95, 'problem'),
    ]) {
      await wire.control('quota/$percent');
      final read = await signals.withV1Details(client.refreshAdminDrive);
      expect(read.refreshed, isTrue);
      await signals.observeV1Details({
        'server': {'drive': read.observation},
      });
      expect(signals.metricColor('server', 'drive'), color);
      expect(signals.sectionProblem('server'), percent >= 80);
      await wire.control('time/61');
    }
    await wire.control('quota/fail');
    final failed = await signals.withV1Details(client.refreshAdminDrive);
    expect(failed.refreshed, isFalse);
    await signals.observeV1Details({
      'server': {'drive': failed.observation},
    });
    expect(signals.metricColor('server', 'drive'), 'problem');
    expect(
      signals.observation('server', 'drive')?.reason,
      'DRIVE_QUOTA_UNAVAILABLE',
    );
    expect(wire.count('overview-v1'), 1);
    expect((await wire.control('status'))['providerCalls'], 4);

    final first = await signals.backupForDetails(force: true);
    expect(first.unacknowledged.single.id, wire.initial['recoveryFirst']);
    await wire.control('add-recovery');
    await client.acknowledgeRecovery(first.unacknowledged.single.id);
    final second = await signals.backupForDetails(force: true);
    expect(second.unacknowledged.single.id, wire.initial['recoveryNew']);
    await client.acknowledgeRecovery(second.unacknowledged.single.id);
    expect(
      (await signals.backupForDetails(force: true)).unacknowledged,
      isEmpty,
    );
    expect(
      signals
          .observation('backups', 'lastRealRecovery')
          ?.problem('lastRealRecovery'),
      isFalse,
    );
    expect(
      signals.observation('backups', 'integrity')?.problem('integrity'),
      isTrue,
    );

    final catalog = await client.adminDetail(P22AdminDetail.catalog, {});
    expect(catalog['published']['programs'], 2);
    final snapshot = catalog['head']['snapshotId'];
    P22AdminIntent intent(P22AdminCommand command, String id) => P22AdminIntent(
      command,
      {'requestId': id, 'expectedSnapshotId': snapshot},
    );
    await wire.control('corrupt');
    final check = intent(P22AdminCommand.integrity, 'check-broken-k6');
    wire.lostPath = '${prefix}catalog-integrity';
    await expectLater(
      client.runAdminCommand(check),
      throwsA(isA<SocketException>()),
    );
    client = wire.client(f);
    final pending = await client.pendingAdminCommand();
    expect(pending?.encode(), check.encode());
    final receipt = await client.runAdminCommand(pending!);
    expect(receipt['status'], 'FAIL');
    expect((await wire.control('status'))['integrityReceipts'], 1);
    expect(
      wire.calls
          .where((c) => c.path == '${prefix}catalog-integrity')
          .map((c) => c.body)
          .toSet(),
      {jsonEncode(check.body)},
    );
    await signals.refresh(force: true);
    expect(signals.sectionProblem('catalog'), isTrue);
    final diagnostics = await client.adminDetail(P22AdminDetail.diagnostics, {
      'limit': 5,
    });
    expect(diagnostics['userDataIncluded'], isFalse);
    final row = (diagnostics['incidents'] as List).single as Map;
    await client.runAdminCommand(
      P22AdminIntent(P22AdminCommand.incidentAck, {
        'requestId': 'seen-k6',
        'incidentId': row['incidentId'],
        'observedAt': row['observedAt'],
      }),
    );
    expect(
      (await client.adminDetail(P22AdminDetail.diagnostics, {
        'limit': 5,
      }))['incidents'].single['seen'],
      isTrue,
    );
    await signals.refresh(force: true);
    expect(signals.sectionProblem('catalog'), isTrue);
    await wire.control('repair');
    final rebuilt = await client.runAdminCommand(
      intent(P22AdminCommand.rebuild, 'rebuild-k6'),
    );
    expect(rebuilt['status'], 'SQL_FALLBACK_VERIFIED');
    expect(rebuilt['storageBytesVerified'], isFalse);
    expect(rebuilt['projectionQueued'], isTrue);
    final readback = await client.adminDetail(P22AdminDetail.catalog, {});
    await signals.observeV1Details({
      'catalog': {
        'catalogErrors': decodeP22AdminMetric(
          'catalog',
          'catalogErrors',
          readback['catalogErrors'],
          wire.now,
          sampledAt: DateTime.parse(readback['observedAt'] as String),
        ),
      },
    });
    expect(signals.sectionProblem('catalog'), isFalse);
    expect(signals.observation('catalog', 'catalogErrors')?.state, 'unknown');
    expect(signals.observation('catalog', 'catalogErrors')?.value, isNull);
    expect(signals.sectionProblem('backups'), isTrue);

    final iam = await client.adminDetail(P22AdminDetail.iam, {});
    expect(iam['registeredAccounts'], 1);
    final lookup = await client.adminDetail(P22AdminDetail.lookup, {
      'by': 'verifiedEmail',
      'value': 'fixture-admin-a@sample.invalid',
    });
    expect(lookup['account']['role'], 'OWNER');
    expect(lookup.toString(), isNot(contains('@sample.invalid')));
    await expectLater(
      client.adminDetail(P22AdminDetail.ratings, {
        'programId': 'program-one',
        'ratingEpochId': 'unknown',
      }),
      throwsA(
        isA<AlchemistFailure>().having(
          (v) => v.code,
          'code',
          'RATING_NOT_AVAILABLE',
        ),
      ),
    );
  });

  testWidgets(
    'K6 statistics renders a SQL handoff and ACKs exactly the tapped row',
    (tester) async {
      late _Wire wire;
      late Fixture15 f;
      late P22AdminSignals signals;
      late Future<void> Function(String) handoff;
      await tester.runAsync(() async {
        wire = await _Wire.open();
        f = await Fixture15.open();
        signals = wire.signals(wire.client(f));
        await signals.enterManagement();
        handoff = (String event) async {
          final response = await wire.send(
            '/_staging/session/google',
            {'Authorization': 'Bearer fixture-client'},
            jsonEncode({
              'installationId': 'fixture-client-k6',
              'requestId': 'login-$event',
            }),
          );
          expect(response.status, 200, reason: response.body);
          final token = (jsonDecode(response.body) as Map)['token'];
          final sent = await wire.send(
            '/_staging/contact/v1/ingest',
            {'Authorization': 'Bearer $token'},
            jsonEncode({
              'eventId': event,
              'kind': 'HANDOFF',
              'channel': 'telegram',
              'occurredAt': wire.now.millisecondsSinceEpoch,
            }),
          );
          expect(sent.status, 200, reason: sent.body);
        };

        addTearDown(() async {
          await f.close();
          await wire.close();
        });
        await handoff('first');
      });
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: P22AdminDetails(
                signals: signals,
                detail: P22AdminDetail.statistics,
              ),
            ),
          ),
        ),
      );
      Future<void> shown(Finder finder) async {
        for (var i = 0; i < 80 && finder.evaluate().isEmpty; i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 25)),
          );
          await tester.pump();
        }
        expect(finder, findsOneWidget);
      }

      final mark = find.text('Просмотрено');
      await shown(mark);
      await tester.runAsync(() => handoff('arrived-after-view'));
      await tester.ensureVisible(mark);
      await tester.tap(mark);
      await shown(find.text('Просмотр выбранного перехода подтверждён.'));
      await shown(mark); // The newly arrived row was neither in the original view nor acknowledged.
      for (
        var i = 0;
        i < 80 && find.byType(LinearProgressIndicator).evaluate().isNotEmpty;
        i++
      ) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 25)),
        );
        await tester.pump();
      }
      expect(find.byType(LinearProgressIndicator), findsNothing);
      await tester.runAsync(() async {
        expect((await wire.control('status'))['contactAcks'], 1);
        expect(
          signals.observation('statistics', 'unseenContactTransitions')?.value,
          1,
        );
        expect(wire.count('overview-v1'), 1);
        expect(wire.count('statistics'), 2);
        expect(wire.count('contact-list'), 2);
        final body = jsonDecode(
          wire.calls.singleWhere((c) => c.path == '${prefix}contact-ack').body,
        ) as Map;
        expect((body['eventKeys'] as List).length, 1);
        expect(body['view']['keys'], body['eventKeys']);
      });
      await tester.pumpWidget(const SizedBox.shrink());
      signals.dispose();
    },
  );
}
