import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:sqflite/sqflite.dart';

import '../models/session_plan.dart';
import '../models/ratings22.dart';
import '../services/course22_store.dart';
import '../services/course22_plan_store.dart';
import '../services/course22_queue_view.dart';
import '../data/content_revision_store.dart';
import '../models/content_revision.dart';
import '../services/local_content_catalog.dart';
import '../services/alchemist_errors.dart';
import '../services/session_controller.dart';
import '../services/session_engine.dart';
import '../services/session_transport.dart';
import '../services/session_audio_handler.dart';
import '../services/p22_capsule_meta.dart';
import '../services/p22_staging_client.dart';
import 'run_screen.dart';
import 'feedback22_screen.dart';
import 'program_rating_screen.dart';
import 'session_scope.dart';

class Course22Screen extends StatefulWidget {
  const Course22Screen({
    super.key,
    required this.controller,
    required this.contentId,
    this.personal = false,
    this.p22 = false,
    this.transportFactory,
  });
  final SessionController controller;
  final String contentId;
  final bool personal, p22;
  final SessionTransport Function()? transportFactory;
  @override
  State<Course22Screen> createState() => _Course22ScreenState();
}

class _Course22ScreenState extends State<Course22Screen> {
  SessionController get c => widget.controller;
  late final String? owner;
  late final int identityGeneration;
  Course22Store get store =>
      (widget.p22 && !widget.personal ? c.officialCompletionStore : null) ??
      Course22Store(
    c.capsules!.database,
    owner: () => c.transferOwner,
    epoch: () => c.diary?.api?.identityGeneration ?? 0,
    personal: widget.personal,
  );
  Map<String, dynamic>? course;
  String? pendingP22Revision;
  Map<String, Map<String, dynamic>> access = {}, ready = {};
  String? error;
  bool busy = false;
  bool _refreshPending = false;
  String? _queueFingerprint;
  String get accessKey =>
      'course22_access:${digest22([owner, widget.contentId])}';
  @override
  void initState() {
    super.initState();
    owner = c.transferOwner;
    identityGeneration = c.diary?.api?.identityGeneration ?? 0;
    c.addListener(accountChanged);
    if (!widget.personal) c.cloudQueue.addListener(changed);
    load();
  }

  @override
  void dispose() {
    if (!widget.personal) c.cloudQueue.removeListener(changed);
    c.removeListener(accountChanged);
    super.dispose();
  }

  Course22QueueView get queueView => Course22QueueView(
    programs: course?['definition']['programs'] as List? ?? const [],
    rows: c.cloudQueue.rows,
    owner: owner,
  );

  void changed() {
    if (!mounted || !sameAccount || widget.personal || course == null) return;
    final fingerprint = queueView.fingerprint;
    if (_queueFingerprint == fingerprint) return;
    _queueFingerprint = fingerprint;
    _refreshPending = true;
    if (!busy) unawaited(refreshFromQueue());
  }

  void finishBusy() {
    if (!mounted) return;
    setState(() => busy = false);
    if (_refreshPending && sameAccount && !widget.personal) {
      unawaited(refreshFromQueue());
    }
  }

  Future<void> refreshFromQueue() async {
    if (!mounted || busy || !sameAccount || !_refreshPending) return;
    _refreshPending = false;
    setState(() => busy = true);
    try {
      // Only local persisted data. No course RPC, queue scheduling or polling.
      await refreshOfficialReadiness();
    } catch (_) {
      if (mounted) {
        ready = {};
        error = 'Локальная готовность не подтверждена. Обновите курс.';
      }
    } finally {
      finishBusy();
    }
  }

  bool get sameAccount =>
      owner == c.transferOwner &&
      identityGeneration == (c.diary?.api?.identityGeneration ?? 0);

  void accountChanged() {
    if (mounted && !sameAccount) setState(() {});
  }

  void check() {
    if (!sameAccount) throw const FormatException('ACCOUNT_CHANGED');
  }

  /// Personal courses do not grant rights to protected catalog material.
  /// Until the P22 installed-entitlement gate is integrated, only verified
  /// local personal programs and their local dependencies may run here.
  Future<bool> localReady(SessionTemplate t, Map ref) async {
    if (t.origin != 'personal' ||
        t.parentRevision != null ||
        c.policy.isCatalogOriginal('template', t.id) ||
        ref['revisionId'] != 'local:${t.version}' ||
        ref['sha256'] != digest22(t.plan.toMap()) ||
        t.plan.steps.isEmpty) {
      return false;
    }
    for (final phase in t.plan.phases ?? []) {
      for (final child in phase.children) {
        final id = child.definitionId;
        if (id == null) continue;
        final module = c.modules.source(
          id,
          child.definitionVersion ?? 0,
          revision: child.sourceRevision,
        );
        if (module == null ||
            module.origin != 'personal' ||
            module.parentRevision != null ||
            c.policy.isCatalogOriginal('module', id)) {
          return false;
        }
      }
    }
    for (final step in t.plan.steps) {
      if (step.kind == StepKind.voiceRecording) return false;
      if (step.kind != StepKind.audio) continue;
      final asset = c.asset(step.audioAssetId);
      if (asset == null ||
          !asset.isPersonal ||
          c.policy.isCatalogOriginal('track', asset.id)) {
        return false;
      }
      final file = c.library.fileFor(asset);
      if (!await file.exists()) return false;
      if (asset.contentHash != null &&
          (await sha256.bind(file.openRead()).first).toString() !=
              asset.contentHash) {
        return false;
      }
      check();
    }
    check();
    return true;
  }

  Future<void> loadPersonal() async {
    await c.reload();
    check();
    await c.policy.reloadCatalogOrigins();
    check();
    await store.syncPersonalDraft(widget.contentId, c.templates, c.runs);
    check();
    course = await store.load(widget.contentId);
    check();
    ready = {};
    access = {};
    for (final raw in course?['definition']['programs'] as List? ?? []) {
      final ref = raw as Map;
      final id = ref['contentId'] as String;
      final t = c.templates.where((t) => t.id == id).firstOrNull;
      final available = t != null && await localReady(t, ref);
      check();
      ready[id] = {
        'entitled': available,
        'verified': available,
        'revisionId': ref['revisionId'],
        'downloading': false,
      };
      access[id] = {'title': t?.name ?? id};
    }
    error = null;
  }

  Future<void> load() async {
    setState(() => busy = true);
    try {
      check();
      if (widget.personal) {
        await loadPersonal();
        return;
      }
      course = await store.load(widget.contentId);
      try {
        if (widget.p22) {
          final api = c.p22CoursesV2;
          if (api == null) throw const FormatException('V2_CAPABILITY_REQUIRED');
          final remote = await api.load(widget.contentId);
          check();
          try {
            await store.installDefinition(remote.definition, allowCompletedAppend:true);
          } on FormatException catch (failure) {
            if (failure.message != 'COURSE_REVISION_REQUIRES_NEW_RUN') rethrow;
            pendingP22Revision = remote.definition['revisionId'] as String;
            await loadCachedAccess();
            await refreshOfficialReadiness();
            if (mounted) setState(() => error = 'Доступна новая редакция. Текущий курс и история сохранены.');
            return;
          }
          pendingP22Revision = null;
          access = remote.access;
        } else {
          final remote = await c.project22!.call('project.course', {'contentId':widget.contentId});
          check();
          await store.installDefinition(Map<String,dynamic>.from(remote['definition']), allowCompletedAppend:true);
          access = {for (final p in remote['programs']) p['contentId']:Map<String,dynamic>.from(p)};
        }
        await c.capsules!.database.insert('app_settings', {
          'name': accessKey,
          'value': jsonEncode(access),
        }, conflictAlgorithm: ConflictAlgorithm.replace);
        course = await store.load(widget.contentId);
        error = null;
      } on AlchemistFailure catch (failure) {
        check();
        if (failure.status == 410 || (widget.p22 && failure.code == 'COURSE_NOT_AVAILABLE') ||
            (failure.status == 403 &&
                const {
                  'COURSE_NOT_AVAILABLE',
                  'SESSION_REVOKED',
                  'V2_PLAN_REVOKED',
                  'ENTITLEMENT_REVOKED',
                  'CONTENT_WITHDRAWN',
                  'INSTALLATION_BLOCKED',
                }.contains(failure.code))) {
          // Durable current denial outranks previous offline entitlements.
          access = {};
          await c.capsules!.database.insert('app_settings', {
            'name': accessKey,
            'value': jsonEncode({'denied': true}),
          }, conflictAlgorithm: ConflictAlgorithm.replace);
          error = 'Сервер отозвал доступ к курсу. Локальные файлы сохранены.';
        } else {
          await loadCachedAccess();
        }
      } catch (_) {
        check();
        await loadCachedAccess();
      }
      await refreshOfficialReadiness();
    } catch (failure) {
      course = null;
      ready = {};
      error = failure is FormatException &&
              failure.message == 'COURSE_COMPLETED_PREFIX_CHANGED'
          ? 'Изменён уже пройденный состав. Восстановите порядок завершённых программ; история сохранена.'
          : 'Готовность курса не подтверждена. Исходные программы и история сохранены.';
    } finally {
      finishBusy();
    }
  }

  Future<void> refreshOfficialReadiness() async {
    check();
    final view = queueView;
    _queueFingerprint = view.fingerprint;
    await c.reload();
    check();
    final next = <String, Map<String, dynamic>>{};
    final database = c.capsules!.database;
    for (final raw in course?['definition']['programs'] as List? ?? []) {
      final ref = raw as Map;
      final id = ref['contentId'] as String;
      final revision = ref['revisionId'] as String;
      final card = access[id]?['card'];
      var verified = false;
      if (widget.p22 && access[id]?['entitled'] == true && c.p22V2 != null) {
        try {
          final item = p22Map(access[id]?['v2Course']);
          final root = RevisionKey.fromMap(p22Map(access[id]?['v2Root']));
          verified = root.revision == revision && root.content.id == id &&
            await c.p22V2!.installed(p22Map(item['pin']),root,course:item);
        } catch (_) {
          // Corrupt local proof or missing media never makes this step ready.
        }
      }
      if (access[id]?['entitled'] == true &&
          card is Map &&
          card['logicalContentId'] == id &&
          card['immutableRevisionId'] == revision &&
          card['catalogItemId'] is String) {
        final receipts = await database.query(
          'app_settings',
          where: 'name=?',
          whereArgs: ['alchemist_installed:${card['catalogItemId']}'],
        );
        check();
        if (receipts.isNotEmpty) {
          try {
            final receipt = jsonDecode(receipts.single['value'] as String);
            if (receipt['catalogItemId'] == card['catalogItemId'] &&
                receipt['logicalContentId'] == id &&
                receipt['immutableRevisionId'] == revision) {
              final root = await ContentRevisionStore(database).get(
                RevisionKey(ContentKey(ContentType.template, id), revision, revision),
              );
              if (root != null) {
                verified = await LocalCatalogSource.installedRevision(c.capsules!, root);
              }
            }
          } catch (_) {
            // A missing, conflicting or damaged receipt/file never grants ready.
          }
        }
      }
      check();
      next[id] = {
        'entitled': access[id]?['entitled'] == true,
        'verified': verified,
        'revisionId': revision,
        'downloading': view.downloading.contains(id),
      };
    }
    check();
    ready = next;
    // Do not lose an installation event received while reading files.
    if (queueView.fingerprint != view.fingerprint) {
      _refreshPending = true;
    }
  }

  Future<void> addOfficialPlanEntry() async {
    check();
    final api=c.p22CoursesV2;
    final account=c.transferOwner;
    if(api==null||account==null||account=='public')throw const FormatException('COURSE_OFFICIAL_CONTEXT_REQUIRED');
    final captured=api.files.client.epoch();
    final projection=await api.projection();
    check();
    final plan=Course22PlanStore(c.capsules!.database,owner:()=>c.transferOwner,
      epoch:api.files.client.epoch);
    await plan.addOfficial(widget.contentId,projection,expectedOwner:account,expectedEpoch:captured);
    check();
  }

  Future<void> loadCachedAccess() async {
    final rows = await c.capsules!.database.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [accessKey],
    );
    check();
    final cached = rows.isEmpty
        ? <String, dynamic>{}
        : Map<String, dynamic>.from(jsonDecode(rows.single['value'] as String));
    access = cached['denied'] == true
        ? {}
        : cached.map((k, v) => MapEntry(k, Map<String, dynamic>.from(v)));
    error = cached['denied'] == true
        ? 'Доступ к курсу отозван. Локальные файлы сохранены.'
        : 'Сервер не обновлён; показана сохранённая копия.';
  }

  Future<void> download() async {
    if (course == null) return;
    setState(() => busy = true);
    try {
      check();
      for (final ref in (course!['definition']['programs'] as List).skip(
        course!['cursor'] as int,
      )) {
        final id = ref['contentId'] as String;
        if (ready[id]?['verified'] == true) continue;
        if (access[id]?['entitled'] != true ||
            !await store.mayAutoInstall(id, userCreated: false)) {
          break;
        }
        if (widget.p22) {
          final item = p22Map(access[id]?['v2Course']);
          check();
          await c.queueP22V2({'direction':'download','pin':p22Map(item['pin']),
            'course':item,'title':access[id]?['title'] ?? id});
          break;
        }
        final card = access[id]?['card'];
        if (card == null) break;
        check();
        await c.installInBackground(Map<String, dynamic>.from(card));
        break;
      }
      await refreshOfficialReadiness();
    } catch (_) {
      if (mounted) {
        setState(() => error = 'Установка не подтверждена. Очередь сохранена.');
      }
    } finally {
      finishBusy();
    }
  }

  Future<void> acceptP22Revision() async {
    final revision = pendingP22Revision;
    if (revision == null || busy || !sameAccount) return;
    final accepted = await showDialog<bool>(context:context,builder:(dialog)=>AlertDialog(
      title:const Text('Начать новую редакцию курса?'),
      content:const Text('Прогресс новой редакции начнётся с первого шага. Прежняя редакция и история сессий сохранятся.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(dialog,false),child:const Text('Отмена')),
        FilledButton(onPressed:()=>Navigator.pop(dialog,true),child:const Text('Перейти'))],
    ));
    if (accepted != true || !mounted || !sameAccount || busy) return;
    setState(() => busy = true);
    try {
      final remote = await c.p22CoursesV2!.load(widget.contentId);
      check();
      if (remote.definition['revisionId'] != revision) throw const FormatException('V2_COURSE_CHANGED');
      await store.installDefinition(remote.definition, replaceCurrent:true);
      check();
      await c.capsules!.database.insert('app_settings',{'name':accessKey,'value':jsonEncode(remote.access)},
        conflictAlgorithm:ConflictAlgorithm.replace);
      check();
      pendingP22Revision = null;
      course = await store.load(widget.contentId);
      access = remote.access;
      error = null;
      await refreshOfficialReadiness();
    } catch (_) {
      if (mounted) setState(() => error = 'Переход не подтверждён. Завершите активную сессию и обновите курс.');
    } finally { finishBusy(); }
  }

  Future<SessionTemplate?> exactV2Template(Map ref) async {
    final accessEntry = access[ref['contentId']];
    if (accessEntry == null) return null;
    final root = RevisionKey.fromMap(p22Map(accessEntry['v2Root']));
    if (root.content.type != ContentType.template || root.content.id != ref['contentId'] ||
        root.revision != ref['revisionId']) {
      return null;
    }
    final revision = await ContentRevisionStore(c.capsules!.database).get(root);
    return revision == null ? null : SessionTemplate.fromMap(revision.payload);
  }

  Future<void> start() async {
    if (busy || course == null || !sameAccount) return;
    if (sessionAudioHandler?.engine?.active == true) {
      setState(() => error = 'Сначала завершите активную сессию.');
      return;
    }
    final ref = store.current(course!, ready);
    if (ref == null) return;
    final t = widget.p22 ? await exactV2Template(ref)
        : c.templates.where((t) => t.id == ref['contentId']).firstOrNull;
    if (!mounted || !sameAccount || t == null) return;
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Начать «${t.name}»?'),
        content: const Text(
          'Программа будет загружена в текущую конфигурацию. Состав начатой сессии фиксируется.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Начать'),
          ),
        ],
      ),
    );
    if (yes != true || !mounted || busy) return;
    setState(() => busy = true);
    SessionEngine? engine;
    try {
      check();
      if (widget.personal) {
        // Re-read after the confirmation dialog, never launch a stale choice.
        await loadPersonal();
        final current = course == null ? null : store.current(course!, ready);
        if (current == null ||
            digest22(current) != digest22(ref) ||
            c.runs.any((r) => r.active)) {
          throw const FormatException('COURSE_READY_CHANGED');
        }
      }
      if (!widget.personal) {
        await loadCachedAccess();
        await refreshOfficialReadiness();
        final current = course == null ? null : store.current(course!, ready);
        if (current == null || digest22(current) != digest22(ref)) {
          throw const FormatException('COURSE_READY_CHANGED');
        }
      }
      if (!mounted) return;
      await (SessionScope.maybeOf(context)?.player ?? c.preview)?.stop();
      final selected = widget.p22 ? await exactV2Template(ref)
          : c.templates.where((v) => v.id == t.id).firstOrNull;
      if (selected == null ||
          (widget.personal && !await localReady(selected, ref))) {
        throw const FormatException('COURSE_READY_CHANGED');
      }
      check();
      await c.loadTemplate(selected);
      check();
      Future<void> bind(SessionRun run) async {
        check();
        final completion = widget.p22 && !widget.personal ? c.officialCompletionStore : null;
        if (completion == null) {
          await store.bindExecution(widget.contentId,ref['contentId'],run);
        } else {
          final id = ref['contentId'] as String;
          final item = p22Map(access[id]?['v2Course']);
          final root = RevisionKey.fromMap(p22Map(access[id]?['v2Root']));
          if (item['courseId'] != widget.contentId ||
              item['courseRevisionId'] != course?['definition']['revisionId'] ||
              root.content.id != id || root.revision != ref['revisionId'] ||
              p22Map(item['pin'])['sha256'] != ref['sha256']) {
            throw const FormatException('COMPLETION_CONTEXT_INVALID');
          }
          final evidence = await c.p22V2!.completionEvidence(item,root);
          check();
          if (evidence == null) {
            await completion.bindExecution(widget.contentId,id,run,completionHold:true);
          } else {
            final context = <String,dynamic>{
              'courseId':widget.contentId,'courseRevisionId':item['courseRevisionId'],
              'stepId':item['stepId'],'programId':id,'programPin':item['pin'],
              'runId':run.id,'installReceiptId':evidence['receipt']['receiptId'],
            };
            try {
              await completion.bindExecution(widget.contentId,id,run,
                completionContext:context,baseSnapshotId:evidence['baseSnapshotId'] as String);
            } on AlchemistFailure catch (failure) {
              check();
              if (failure.status != 0 || !failure.retryable) rethrow;
              // Offline/lost reply is not origin proof; no retrospective admission.
              await completion.bindExecution(widget.contentId,id,run,completionHold:true);
            }
          }
        }
        check();
      }
      final handler = sessionAudioHandler;
      if (handler != null) {
        engine = await handler.startSession(beforePlayback: bind);
      } else {
        engine = SessionEngine(
          controller: c,
          transport: widget.transportFactory?.call() ?? JustAudioSessionTransport(),
        );
        await engine.start(beforePlayback: bind);
      }
      if (!mounted) return;
      await Navigator.push<String>(
        context,
        MaterialPageRoute(builder: (_) => RunScreen(engine: engine!)),
      );
      check();
      await engine.flush();
      check();
      final run = engine.run;
      if (run != null) {
        await store.complete(widget.contentId, ref['contentId'], run);
        if (mounted && sameAccount &&
            c.policy.clientEdition &&
            run.status == RunStatus.completed &&
            c.feedback22 != null) {
          await Navigator.push<void>(
            context,
            MaterialPageRoute(
              builder: (_) => ProgramRatingScreen(store: c.feedback22!, run: run),
            ),
          );
        }
      }
      await load();
    } catch (_) {
      if (mounted) {
        setState(
          () => error = 'Переход не подтверждён. Курсор не пропускает следующую программу.',
        );
      }
    } finally {
      if (engine != null && sessionAudioHandler?.engine != engine) {
        await engine.close();
      }
      finishBusy();
    }
  }

  Future<void> review() async {
    check();
    if (course == null || c.feedback22 == null) return;
    final definition = course!['definition'],
        bindings = Map<String, dynamic>.from(course!['bindings'] ?? {}),
        runs = c.runs.where((r) => bindings.containsKey(r.id)).toList();
    if (runs.isEmpty) {
      setState(() => error = 'Отзыв доступен после начала программы курса.');
      return;
    }
    final occurrences = <Map<String, dynamic>>[];
    for (final ref in definition['programs']) {
      final epoch = access[ref['contentId']]?['ratingEpochId'];
      if (epoch is! String) continue;
      for (final run in runs.where(
        (r) => r.snapshot.baseTemplateId == ref['contentId'],
      )) {
        final rows = await c.capsules!.database.query(
          'app_settings',
          where: 'name=?',
          whereArgs: ['playback22:${run.id}'],
        );
        final data = rows.isEmpty
                ? null
                : jsonDecode(rows.single['value'] as String),
            valid = data?['manifestHash'] == bindings[run.id]['manifestHash'];
        final duration = run.snapshot.plan.steps
            .where((s) => s.kind == StepKind.audio)
            .fold<int>(0, (a, s) => a + (s.durationMs ?? 0));
        final intervals = valid
            ? data['intervals'] as Map
            : <String, dynamic>{};
        final played = intervals.values.fold<int>(
          0,
          (n, ranges) =>
              n +
              (ranges as List).fold<int>(
                0,
                (a, r) => a + (r[1] as int) - (r[0] as int),
              ),
        );
        occurrences.add({
          'occurrenceId': run.id,
          'target': {
            'type': 'PROGRAM',
            'contentId': ref['contentId'],
            'revisionId': bindings[run.id]['programRevision'],
            'ratingEpochId': epoch,
          },
          'status': !valid
              ? 'UNKNOWN'
              : played == 0
              ? 'NOT_EXPOSED'
              : played == duration && duration > 0
              ? 'COMPLETED'
              : 'PARTIAL',
          'playedMs': played,
          'durationMs': duration,
        });
      }
    }
    check();
    if (!mounted) return;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => Feedback22Screen(
          store: c.feedback22!,
          run: runs.first,
          recordKey:
              'course:${definition['contentId']}:${definition['revisionId']}',
          title: definition['title'],
          exactTarget: {
            'type': 'COURSE',
            'contentId': definition['contentId'],
            'revisionId': definition['revisionId'],
            'ratingEpochId': definition['ratingEpochId'] ?? 'local-unresolved',
          },
          execution: {
            'executionId':
                'course-${digest22([definition, runs.map((r) => r.id).toList()])}',
            'manifestHash': digest22({
              'course': definition,
              'executions': runs
                  .map((r) => {'id': r.id, 'manifest': r.snapshot.plan.toMap()})
                  .toList(),
            }),
            'partialExecution':
                store.state(course!, ready) != Rubedo22.green ||
                occurrences.any((o) => o['status'] != 'COMPLETED'),
          },
          occurrences: occurrences,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!sameAccount) {
      return const Scaffold(body: Center(child: Text('Аккаунт изменён')));
    }
    final state = course == null ? Rubedo22.gray : store.state(course!, ready),
        color = switch (state) {
          Rubedo22.gray => Colors.grey,
          Rubedo22.red => const Color(0xffff2868),
          Rubedo22.fuchsia => const Color(0xffff00aa),
          Rubedo22.green => Colors.greenAccent,
        };
    return Scaffold(
      appBar: AppBar(
        title: Text(course?['definition']?['title'] ?? 'Курс'),
        actions: [
          IconButton(
            tooltip: 'Обновить готовность',
            onPressed: busy ? null : load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (error != null) Text(error!),
          if (pendingP22Revision != null)
            OutlinedButton(onPressed:busy ? null : acceptP22Revision, child:const Text('Перейти на новую редакцию')),

          if (course != null)
            Text('${course!['cursor']} из ${(course!['definition']['programs'] as List).length} завершено'),
          if (widget.personal && state == Rubedo22.gray)
            const Text('Проверьте локальные программы и файлы. Официальные материалы требуют отдельной проверки доступа.'),
          Text(switch (state) {
            Rubedo22.gray => 'Следующая программа не готова',
            Rubedo22.red => 'Следующая программа передаётся или проверяется',
            Rubedo22.fuchsia => 'Следующая программа готова',
            Rubedo22.green => 'Курс завершён',
          }, style: TextStyle(color: color)),
          for (final ref in course?['definition']?['programs'] as List? ?? [])
            ListTile(
              title: Text(
                access[ref['contentId']]?['title'] ??
                    access[ref['contentId']]?['card']?['card']?['title'] ??
                    ref['contentId'],
              ),
              subtitle: Text(
                'Редакция ${ref['revisionId']} · ${ready[ref['contentId']]?['verified'] == true ? 'файлы проверены' : 'не готово'}',
              ),
            ),
          FilledButton(
            onPressed: busy || state != Rubedo22.fuchsia ? null : start,
            child: const Text('Начать программу'),
          ),
          if (!widget.personal) ...[
            if(widget.p22&&P22StagingClient.projectionEffectsEnabled)
              OutlinedButton(onPressed:busy?null:addOfficialPlanEntry,
                child:const Text('Добавить в мой план')),
            OutlinedButton(
              onPressed: busy || course == null ? null : download,
              child: const Text('Установить следующую программу'),
            ),
            TextButton(
              onPressed: busy || course == null ? null : review,
              child: const Text('Оценить курс — необязательно'),
            ),
          ],
        ],
      ),
    );
  }
}
