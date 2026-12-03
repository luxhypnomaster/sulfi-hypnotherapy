import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/data/alchemist_diary_repository.dart';
import 'package:sulfi_hypnotherapy/models/audio_asset.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_diary_api.dart';
import 'package:sulfi_hypnotherapy/services/diary_api.dart';
import 'package:sulfi_hypnotherapy/services/diary_controller.dart';
import 'package:sulfi_hypnotherapy/services/diary_media_store.dart';
import 'package:sulfi_hypnotherapy/services/local_content_catalog.dart';
import 'package:sulfi_hypnotherapy/services/p22_capsule_meta.dart';
import 'package:sulfi_hypnotherapy/services/p22_staging_client.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';
import 'package:sulfi_hypnotherapy/services/p22_package_transfer.dart';
import 'package:sulfi_hypnotherapy/services/session_engine.dart';
import 'package:sulfi_hypnotherapy/services/session_controller.dart';

import '../test/support/task15_fixture.dart';
import '../test/support/session_transport_fake.dart';
import '../test/support/task21_server.dart' show endpoint21;

class _Loopback extends HttpOverrides {}

const _controlledRating = bool.fromEnvironment('SULFI_P22_CLIENT_EVENTS') &&
    bool.fromEnvironment('SULFI_P22_EVENT_POLICY_APPROVED') &&
    bool.fromEnvironment('SULFI_P22_CATALOG_READ');

class _Wire {
  _Wire(this.child, this.output, this.drain, this.port, this.now);
  final Process child;
  final StreamIterator<String> output;
  final Future<void> drain;
  final int port;
  int now;
  final http = _Loopback().createHttpClient(null)..findProxy = (_) => 'DIRECT';
  String? lose;
  bool expireBeforeChunk = false, changeHeadBeforeChunk = false;
  Map<String, dynamic>? Function(Map<String, dynamic>)? alterDownloadPlan;

  static Future<_Wire> open({bool off = false}) async {
    final child = await Process.start(
      'node',
      ['server/alchemist/onreza26/test/fixtures/content_flutter_c6.mjs'],
      environment: {
        'P22_TEST_FLUTTER': 'loopback-only',
        'P22_TEST_V2_OFF': off ? '1' : '0',
        'P22_TEST_CLIENT_RATINGS': _controlledRating && !off ? '1' : '0',
      },
    );
    final output = StreamIterator(
      child.stdout.transform(utf8.decoder).transform(const LineSplitter()),
    );
    final drain = child.stderr.transform(utf8.decoder).forEach(stderr.write);
    await output.moveNext().timeout(const Duration(seconds: 25));
    final m = jsonDecode(output.current);
    return _Wire(child, output, drain, m['port'], m['now']);
  }

  DateTime clock() => DateTime.fromMillisecondsSinceEpoch(now, isUtc: true);
  Future<Map<String, dynamic>> status([String path = 'status']) async {
    final control = _Loopback().createHttpClient(null)
      ..findProxy = (_) => 'DIRECT';
    try {
      final request = await control.getUrl(
        Uri.http('127.0.0.1:$port', '/test-fixture/$path'),
      );
      request.persistentConnection = false;
      final response = await request.close();
      final value = p22Map(
        jsonDecode(await response.transform(utf8.decoder).join()),
      );
      now = value['now'] as int? ?? now;
      return value;
    } finally {
      control.close(force: true);
    }
  }

  Future<DiaryResponse> request(
    String method,
    Uri uri,
    Map<String, String> headers,
    String? body,
  ) async {
    expect(uri.host, P22StagingClient.host);
    if (changeHeadBeforeChunk && uri.path.endsWith('/read-chunk')) {
      changeHeadBeforeChunk = false;
      await status('bump-head');
    } else if (expireBeforeChunk && uri.path.endsWith('/read-chunk')) {
      expireBeforeChunk = false;
      await status('expire');
    }
    final req = await http.openUrl(
      method,
      Uri.http('127.0.0.1:$port', uri.path),
    );
    req.persistentConnection = false;
    headers.forEach(req.headers.set);
    final encoded = utf8.encode(body ?? '');
    req.contentLength = encoded.length;
    req.add(encoded);
    final res = await req.close();
    final payload = await res.transform(utf8.decoder).join();
    if (res.statusCode != 200 && Platform.environment['C6_WIRE_TRACE'] == '1') {
      stdout.writeln('${uri.path} ${res.statusCode} $payload');
    }
    if (uri.path.endsWith(lose ?? '/never-lose') && res.statusCode == 200) {
      lose = null;
      throw const SocketException('controlled lost response');
    }
    if (uri.path.endsWith('/download-plan') &&
        res.statusCode == 200 &&
        alterDownloadPlan != null) {
      final replacement = alterDownloadPlan!(p22Map(jsonDecode(payload)));
      if (replacement != null) {
        return DiaryResponse(res.statusCode, jsonEncode(replacement));
      }
    }
    return DiaryResponse(res.statusCode, payload);
  }

  Future<void> close() async {
    http.close(force: true);
    await child.stdin.close();
    expect(
      await child.exitCode.timeout(
        const Duration(seconds: 10),
        onTimeout: () {
          child.kill(ProcessSignal.sigkill);
          return -1;
        },
      ),
      0,
    );
    await output.cancel();
    await drain;
  }
}

class _ObservedController extends SessionController {
  _ObservedController({
    required super.repository,
    required super.library,
    super.modules,
    super.capsules,
    super.diary,
    super.p22Request,
    super.p22Clock,
  });
  @override
  Future<void> sendCloudTask(
    String name,
    Map<String, dynamic> value,
    bool Function() stop,
    void Function(String) stage,
    void Function(int, int) progress,
  ) async {
    try {
      await super.sendCloudTask(name, value, stop, stage, progress);
    } catch (error, stack) {
      if (Platform.environment['C6_WIRE_TRACE'] == '1') {
        stdout.writeln(
          'queue ${value['download']?['title']}: $error\n${stack.toString().split('\n').take(5).join('\n')}',
        );
      }
      rethrow;
    }
  }
}

class _App {
  _App(this.fixture, this.wire);
  final Fixture15 fixture;
  final _Wire wire;
  late SessionController controller;
  late DiaryController diary;
  late AlchemistDiaryApi identity;
  static Future<_App> open(
    _Wire wire,
    String token, {
    bool client = false,
  }) async {
    final app = _App(await Fixture15.open(client: client), wire);
    await app.start(token);
    return app;
  }

  Future<void> start(String token) async {
    final f = fixture;
    identity = AlchemistDiaryApi(
      endpoint21,
      capsules: f.c.capsules!,
      media: DiaryMediaStore(
        Directory('${f.root.path}/diary'),
        pick: (_) async => null,
        probe: (_) async => null,
      ),
      connection: (_, _, _, body) async {
        final op = jsonDecode(body!)['operation'];
        final role = token == 'c6-master' ? 'MASTER' : 'CLIENT';
        return DiaryResponse(
          200,
          jsonEncode({
            'ok': true,
            'status': 200,
            'result': op == 'auth.whoami'
                ? {
                    'subject': token,
                    'role': role,
                    'expiresAt': wire.now ~/ 1000 + 3000,
                  }
                : {'entries': [], 'removedIds': [], 'revision': 'c6'},
          }),
        );
      },
      clock: wire.clock,
    );
    await identity.authenticateReader(token);
    f.c.policy.applyVerifiedServerRole(identity.verifiedRole);
    diary = DiaryController(
      AlchemistDiaryRepository(f.db, scope: () => identity.readerScope),
      api: identity,
      policy: f.c.policy,
    );
    controller = _ObservedController(
      repository: f.c.repository,
      library: f.c.library,
      modules: f.c.modules,
      capsules: f.c.capsules,
      diary: diary,
      p22Request: wire.request,
      p22Clock: wire.clock,
    );
    await controller.reload();
  }

  Future<void> stop() async {
    await controller.flush();
    controller.dispose();
    diary.dispose();
  }

  Future<void> close() async {
    await stop();
    await fixture.close();
  }

  Future<Map<String, dynamic>> job(
    String name, {
    String expected = 'complete',
    int timeoutSeconds = 20,
  }) async {
    final queue = controller.cloudQueue;
    final deadline = Stopwatch()..start();
    while (deadline.elapsed < Duration(seconds: timeoutSeconds)) {
      await queue.refresh();
      final row = queue.rows.where((row) => row['_name'] == name).firstOrNull;
      final phase = row?['_work']?['phase'];
      if (const [
        'complete',
        'waiting_auth',
        'waiting_network',
        'waiting_permission',
        'failed',
        'retry_scheduled',
        'failed_permanent',
      ].contains(phase)) {
        expect(
          phase,
          expected,
          reason:
              '${row?['download']?['title']} ${row?['_work']?['code']} round=${row?['_work']?['p22V2']?['round']}',
        );
        return p22Map(row!['_work']);
      }
      await Future<void>.delayed(const Duration(milliseconds: 25));
    }
    throw StateError(
      'Queue never reached $expected: ${queue.rows.map((r) => [r['_name'], r['_work']?['phase'], r['_work']?['code']])}',
    );
  }

  Future<Map<String, dynamic>> publication(SessionTemplate template) async {
    final catalog = controller.catalog;
    final root = (await LocalCatalogSource.currentIndex(controller.capsules!))
        .singleWhere((r) => r.key.content.id == template.id);
    final draft = await catalog.prepare(root);
    draft['card']['visibility'] = 'public';
    return (await catalog.prepareP22V2Publication(draft))!;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const enabled =
      P22StagingClient.filesV2Enabled && P22StagingClient.transferEnabled;
  test('C6 MASTER and CLIENT queue through HTTP SQL Drive with exact releases, resume, loss and original MP3/M4A', () async {
    final wire = await _Wire.open();
    addTearDown(wire.close);
    final master = await _App.open(wire, 'c6-master');
    addTearDown(master.close);
    final client = await _App.open(wire, 'c6-client', client: true);
    addTearDown(client.close);
    expect(await master.controller.p22V2!.client.contentCapabilities(), {
      p22FilesCapability,
      p22CoursesCapability,
    });
    final media = <String, List<int>>{};
    for (final (id, name) in [
      ('A', 'shared.mp3'),
      ('B', 'other.mp3'),
      ('M', 'recording.m4a'),
    ]) {
      final data = await File(
        'server/alchemist/onreza26/test/fixtures/capsule-c5/$name',
      ).readAsBytes();
      media[id] = data;
      await File('${master.controller.library.directory.path}/$name')
          .writeAsBytes(data);
      await master.controller.library.repository.save(
        AudioAsset(
          id: id,
          title: name,
          filePath: name,
          durationMs: 600,
          format: name.split('.').last,
          createdAt: DateTime.utc(2026),
          category: AudioCategory.induction,
          fileSizeBytes: data.length,
          contentHash: sha256.convert(data).toString(),
        ),
      );
    }
    await master.controller.reload();
    Future<SessionTemplate> template(String title, List<String> clips) =>
        master.controller.saveAsTemplate(
          title,
          '',
          plan: SessionPlan(
            steps: [
              for (final id in clips)
                SessionStep(
                  id: 'step-$id',
                  kind: StepKind.audio,
                  title: id,
                  audioAssetId: id,
                  durationMs: 600,
                ),
            ],
          ),
        );
    final x = await template('X', ['A']),
        y = await template('Y', ['A', 'B']),
        m = await template('Recorder', ['M']);
    final ix = await master.publication(x),
        iy = await master.publication(y),
        im = await master.publication(m);
    expect(ix['meta']['manifest']['records']['session_runs'], isEmpty);
    expect(ix['meta']['manifest']['records']['diary_author'], isEmpty);
    expect(
      (await master.job(
        await master.controller.queueP22V2(ix),
      ))['receipt']['status'],
      'PUBLISHED',
    );
    wire.lose = '/content/v2/publish';
    final nameY = await master.controller.queueP22V2(iy);
    final interrupted = await master.job(nameY, expected: 'waiting_network');
    final pending = interrupted['p22V2']['pending'];
    await master.stop();
    await master.start('c6-master');
    await master.controller.cloudQueue.enqueue(nameY);
    final recovered = await master.job(nameY);
    expect(recovered['receipt']['operationId'], pending['operationId']);
    final head = p22Map(recovered['receipt']['head']);
    final courseIntent = {
      'requestId': 'c6-course',
      'courseId': 'test-course',
      'expectedCatalogRevision': head['catalogRevision'],
      'expectedCourseRevisionId': null,
      'definition': {
        'title': 'C6 X/Y',
        'annotation': '',
        'description': '',
        'programs': [
          {'stepId': 'x', 'programId': x.id, 'pin': ix['pin']},
          {'stepId': 'y', 'programId': y.id, 'pin': iy['pin']},
        ],
      },
    };
    expect(
      (await master.job(
        await master.controller.queueP22CoursePublication(
          courseIntent,
          'C6 X/Y',
        ),
      ))['receipt']['courseId'],
      'test-course',
    );
    final course = await client.controller.p22CoursesV2!.load('test-course');
    expect((course.definition['programs'] as List).map((p) => p['contentId']), [
      x.id,
      y.id,
    ]);
    Map<String, dynamic> install(String id) => {
      'direction': 'download',
      'title': id,
      'pin': course.access[id]!['v2Course']['pin'],
      'course': course.access[id]!['v2Course'],
    };
    final early = await client.job(
      await client.controller.queueP22V2(install(y.id)),
      expected: 'failed',
    );
    expect(early['code'], 'COURSE_PREVIOUS_INSTALL_REQUIRED');
    wire.lose = '/content/v2/install';
    final xJob = await client.controller.queueP22V2(install(x.id));
    final interruptedX = await client.job(xJob, expected: 'waiting_network');
    expect(
      interruptedX['p22V2']['pending']['localCommit']['atomicCommit'],
      isTrue,
    );
    await client.stop();
    await client.start('c6-client');
    await client.controller.cloudQueue.enqueue(xJob);
    final resumedX = await client.job(xJob);
    expect(resumedX['receipt']['status'], 'INSTALLED');
    expect(
      resumedX['receipt']['operationId'],
      interruptedX['p22V2']['pending']['operationId'],
    );
    await client.controller.cloudQueue.enqueue(
      (client.controller.cloudQueue.rows
          .where((r) => r['download']?['title'] == y.id)
          .single)['_name'],
    );
    final installed = await client.job(
      client.controller.cloudQueue.rows
          .where((r) => r['download']?['title'] == y.id)
          .single['_name'],
    );
    expect(installed['receipt']['status'], 'INSTALLED');
    var counters = await wire.status();
    final hashA = sha256.convert(media['A']!).toString(),
        hashB = sha256.convert(media['B']!).toString();
    List hashes(String operation) =>
        (counters['drive'][operation] as List).map((r) => r['hash']).toList();
    expect(hashes('writes'), [hashA, hashB]);
    expect(hashes('reads'), [hashA, hashB]);
    expect(counters['calls']['/_staging/transfer/admit'], isNull);
    final rootY = RevisionKey.fromMap(p22Map(course.access[y.id]!['v2Root']));
    expect(
      await client.controller.p22V2!.installed(
        p22Map(iy['pin']),
        rootY,
        course: p22Map(course.access[y.id]!['v2Course']),
      ),
      isTrue,
    );
    final reuse = await client.job(
      await client.controller.queueP22V2(install(y.id)),
    );
    expect(reuse['receipt']['transferReceiptId'], isNull);
    final a = (await client.controller.library.repository.list()).singleWhere(
      (x) => x.id == 'A',
    );
    await client.controller.library.fileFor(a).delete();
    expect(
      await client.controller.p22V2!.installed(p22Map(iy['pin']), rootY),
      isFalse,
    );
    expect(
      (await client.job(
        await client.controller.queueP22V2(install(y.id)),
      ))['receipt']['status'],
      'INSTALLED',
    );
    counters = await wire.status();
    expect(hashes('reads'), [hashA, hashB, hashA]);
    expect(
      await client.controller.library
          .fileFor(
            (await client.controller.library.repository.list()).singleWhere(
              (x) => x.id == 'A',
            ),
          )
          .readAsBytes(),
      media['A'],
    );
    final receiptM = await master.job(await master.controller.queueP22V2(im));
    expect(receiptM['receipt']['status'], 'PUBLISHED');
    final installM = {
      'direction': 'download',
      'title': 'Recorder',
      'pin': im['pin'],
    };
    wire.alterDownloadPlan = (plan) {
      plan['meta']['closureHash'] = 'f' * 64;
      return plan;
    };
    final invalid = await client.job(
      await client.controller.queueP22V2(installM),
      expected: 'failed',
    );
    expect(invalid['receipt'], isNull);
    wire.alterDownloadPlan = null;
    final mJob = client.controller.cloudQueue.rows
        .where((r) => r['download']?['title'] == 'Recorder')
        .single['_name'];
    // The rejected server response stays in this job. Use an explicit new request after cancellation.
    await client.controller.cloudQueue.pause(mJob, cancel: true);
    wire.expireBeforeChunk = true;
    wire.changeHeadBeforeChunk = true;
    final installedM = await client.job(
      await client.controller.queueP22V2(installM),
    );
    expect(installedM['receipt']['status'], 'INSTALLED');
    expect(installedM['p22V2']['round'], 2);
    expect((await wire.status())['expiredReadStatus'], 401);
    final mFile = (await client.controller.library.repository.list())
        .singleWhere((x) => x.id == 'M');
    expect(mFile.format, 'm4a');
    expect(
      await client.controller.library.fileFor(mFile).readAsBytes(),
      media['M'],
    );
    expect((await wire.status())['drive']['writes'].last['mime'], 'audio/mp4');
    await client.controller.reload();
    final yOffline = client.controller.templates.singleWhere(
      (t) => t.id == y.id,
    );
    await client.controller.loadTemplate(yOffline);
    if (_controlledRating) {
      final app = client.controller;
      final snap = app.p22Catalog!;
      final owner = app.transferOwner!;
      await snap.execute({
        'ownerBinding': owner,
        'download': {'scope': P22StagingClient.scope},
      }, () => false);
      final view = (await snap.lastGood(P22StagingClient.scope))!;
      final item = (view['snapshot']['items'] as List).singleWhere(
        (v) => v['contentId'] == iy['pin']['contentId'],
      ) as Map;
      final pin = app.ratingPinForCatalog(item)!;
      expect(
        (await app.readP22CatalogProgramRating(pin))?.rating['state'],
        'NO_RATINGS',
      );
      final player = TestTransport();
      var time = 0;
      final ratingEngine = SessionEngine(
        controller: app,
        transport: player,
        nowMs: () => time,
      );
      try {
        await ratingEngine.start();
        // Advance the actual SessionEngine through every naturally completed step.
        for (var i = 0; i < 10 && ratingEngine.active; i++) {
          time += ratingEngine.phaseDurationMs ?? 0;
          player.completed = true;
          ratingEngine.tick();
          await ratingEngine.flush();
        }
        final completed = (await app.repository.history()).first;
        expect(completed.status, RunStatus.completed);
        final feedback = app.feedback22!;
        await feedback.saveProgramAssessment(completed, {'overall': 5});
        final mark = Stopwatch()..start();
        Map<String, dynamic>? result;
        while (mark.elapsed < const Duration(seconds: 10)) {
          result = await feedback.loadProgramAssessment(completed.id);
          if (result?['state'] == 'confirmed') break;
          await Future<void>.delayed(const Duration(milliseconds: 25));
        }
        expect(result?['state'], 'confirmed', reason: jsonEncode(result));
        expect(result?['target']['programId'], y.id);
        expect(result?['target']['contentId'], iy['pin']['contentId']);
        expect(result?['receipt']['receiptId'], startsWith('rating:'));
        final overlay = await app.readP22CatalogProgramRating(pin);
        expect(overlay?.rating['state'], 'INSUFFICIENT');
        expect(overlay?.rating.containsKey('count'), isFalse);
      } finally {
        await ratingEngine.close();
      }
    }
    final audio = TestTransport();
    var playerClock = 0;
    final engine = SessionEngine(
      controller: client.controller,
      transport: audio,
      nowMs: () => playerClock,
    );
    final requestsBefore = p22Map((await wire.status())['calls']);
    late final SessionRun frozen;
    try {
      await engine.start();
      playerClock += engine.phaseDurationMs ?? 0;
      engine.tick();
      await engine.flush();
      expect(audio.loaded, isNotEmpty);
      expect(audio.plays, 1);
      await engine.interrupt();
      frozen = (await client.controller.repository.history()).first;
      expect(frozen.snapshot.plan.steps.map((e) => e.audioAssetId), ['A', 'B']);
    } finally {
      await engine.close();
    }
    expect((await wire.status())['calls'], requestsBefore);

    final priorCourse = Course22Store(
      client.fixture.db,
      owner: () => client.controller.transferOwner,
    );
    await priorCourse.installDefinition(course.definition);
    final y2 = SessionTemplate.fromMap({
      ...y.toMap(),
      'version': 2,
      'name': 'Y 2',
      'description': 'Уточнение редакции',
    });
    await master.controller.repository.saveTemplate(y2);
    await master.controller.reload();
    final iy2 = await master.publication(y2);
    expect(iy2['pin']['contentId'], isNot(iy['pin']['contentId']));
    final y2Job = await master.job(await master.controller.queueP22V2(iy2));
    expect(y2Job['receipt']['transferReceiptId'], isNull);
    final newer = {
      ...courseIntent,
      'requestId': 'c6-course-r2',
      'expectedCatalogRevision': y2Job['receipt']['head']['catalogRevision'],
      'expectedCourseRevisionId': course.definition['revisionId'],
      'definition': {
        ...p22Map(courseIntent['definition']),
        'programs': [
          {'stepId': 'x', 'programId': x.id, 'pin': ix['pin']},
          {'stepId': 'y', 'programId': y.id, 'pin': iy2['pin']},
        ],
      },
    };
    await master.job(
      await master.controller.queueP22CoursePublication(
        newer,
        'C6 X/Y revised',
      ),
    );
    final newCourse = await client.controller.p22CoursesV2!.load('test-course');
    await expectLater(
      priorCourse.installDefinition(newCourse.definition),
      throwsFormatException,
    );
    await priorCourse.installDefinition(
      newCourse.definition,
      replaceCurrent: true,
    );
    expect(
      (await priorCourse.loadArchivedRevision(
        'test-course',
        course.definition['revisionId'],
      ))?['definition'],
      course.definition,
    );
    for (final (id, pin) in [(x.id, ix['pin']), (y.id, iy2['pin'])]) {
      final job = await client.job(
        await client.controller.queueP22V2({
          'direction': 'download',
          'title': id,
          'pin': pin,
          'course': newCourse.access[id]!['v2Course'],
        }),
      );
      expect(job['receipt']['transferReceiptId'], isNull);
    }
    expect(
      await client.controller.p22V2!.installed(p22Map(iy['pin']), rootY),
      isTrue,
    );
    await client.controller.reload();
    expect(
      client.controller.templates.where((t) => t.id == y.id).single.version,
      2,
    );
    expect(
      (await client.controller.repository.history()).first.toMap(),
      frozen.toMap(),
    );
    await client.stop();
    await client.start('c6-other');
    expect(
      await client.controller.p22V2!.installed(p22Map(iy['pin']), rootY),
      isFalse,
    );
    await client.stop();
    await client.start('c6-client');
    expect(
      await client.controller.p22V2!.installed(p22Map(iy['pin']), rootY),
      isTrue,
    );
    await client.controller.p22V2!.client.contentCapabilities();
    expect((await wire.status('revoke-client'))['revoked'], isTrue);
    final denied = await client.job(
      await client.controller.queueP22V2(installM),
      expected: 'waiting_permission',
    );
    expect(denied['code'], 'SESSION_REVOKED');
  }, skip: !enabled);

  test('C6 existing ZIP publication waits beyond the ordinary RPC timeout for durable proof', () async {
    final wire = await _Wire.open();
    addTearDown(wire.close);
    final master = await _App.open(wire, 'c6-master');
    addTearDown(master.close);
    final template = await master.controller.saveAsTemplate(
      'ZIP C6',
      '',
      plan: SessionPlan(
        steps: [
          SessionStep(
            id: 'p',
            title: 'Пауза',
            kind: StepKind.silence,
            durationMs: 600,
          ),
        ],
      ),
    );
    final root = (await LocalCatalogSource.currentIndex(
      master.controller.capsules!,
    )).singleWhere((r) => r.key.content.id == template.id);
    final draft = await master.controller.catalog.prepare(root);
    draft['card']['visibility'] = 'public';
    final legacy = await master.controller.catalog.prepareP22Publication(draft);
    await wire.status('slow-archive');
    final started = Stopwatch()..start();
    wire.lose = '/capsules/v2/run';
    final task = await master.controller.queueP22Package(
      P22PackageTransfer.capsuleUpload(legacy.item),
      title: 'ZIP C6',
      localFiles: {legacy.item['sha256']: legacy.path},
      publishCapsule: legacy.item,
    );
    await master.job(task, expected: 'waiting_network', timeoutSeconds: 40);
    await master.stop();
    await master.start('c6-master');
    await master.controller.cloudQueue.enqueue(task);
    final result = await master.job(task);
    expect(result['p22PublishedHead']['catalogRevision'], 1);
    expect(started.elapsed.inSeconds, greaterThanOrEqualTo(21));
    final counters = await wire.status();
    expect(counters['drive']['archiveReads'], 1);
    expect(counters['calls']['/_staging/capsules/v2/run'], 1);
  }, skip: !enabled, timeout: const Timeout(Duration(seconds: 90)));

  test('C6 HTTP 404 keeps the existing publication path available', () async {
    final wire = await _Wire.open(off: true);
    addTearDown(wire.close);
    final master = await _App.open(wire, 'c6-master');
    addTearDown(master.close);
    expect(
      await master.controller.p22V2!.client.contentCapabilities(),
      isEmpty,
    );
    final program = await master.controller.saveAsTemplate(
      'V1 OFF',
      '',
      plan: SessionPlan(
        steps: const [
          SessionStep(
            id: 'p',
            title: 'Пауза',
            kind: StepKind.silence,
            durationMs: 600,
          ),
        ],
      ),
    );
    final catalog = master.controller.catalog;
    final root = (await LocalCatalogSource.currentIndex(
      master.controller.capsules!,
    )).singleWhere((r) => r.key.content.id == program.id);
    final draft = await catalog.prepare(root);
    draft['card']['visibility'] = 'public';
    expect(await catalog.prepareP22V2Publication(draft), isNull);
    final legacy = await catalog.prepareP22Publication(draft);
    final task = await master.controller.queueP22Package(
      P22PackageTransfer.capsuleUpload(legacy.item),
      title: 'V1 OFF',
      localFiles: {legacy.item['sha256']: legacy.path},
      publishCapsule: legacy.item,
    );
    expect((await master.job(task))['p22PublishedHead']['catalogRevision'], 1);
    final calls = p22Map((await wire.status())['calls']);
    expect(calls['/_staging/content/v2/upload-plan'], isNull);
    expect(calls['/_staging/capsules/v2/run'], isNull);
  }, skip: !enabled);
}
