import 'dart:async';
import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/session_plan.dart';
import '../models/ratings22.dart';
import 'alchemist_work_queue.dart';
import 'project22_runtime.dart';
import 'playback22_evidence.dart';
import 'p22_client_events.dart';

/// Personal feedback lives on device. No notes/voice/text/contact goes into the
/// wire envelope. Consent is a separate action, never session completion.
class Feedback22Store {
  Feedback22Store(this.db, {required this.owner, this.runtime, this.queue, this.epoch, this.clientEvents});
  final P22ClientEvents? clientEvents;
  final Database db;
  final String? Function() owner;
  final int Function()? epoch;
  int get generation => epoch?.call() ?? 0;
  bool get hasNetworkIdentity => owner() != null && owner() != 'public';
  bool matches(String? a, int captured) => a == owner() && captured == generation;
  void check(String? a, int captured) {
    if (!matches(a, captured)) throw const FormatException('ACCOUNT_CHANGED');
  }
  final Project22Runtime? runtime;
  final AlchemistWorkQueue? queue;
  String _key(String runId, String? a) =>
      'feedback22:${digest22([a ?? 'local', runId])}';
  Future<Map<String, dynamic>?> load(String runId) async {
    final a = owner(), captured = generation,
        rows = await db.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [_key(runId, a)],
        );
    if (!matches(a, captured) || rows.isEmpty) return null;
    return Map<String, dynamic>.from(
      jsonDecode(rows.single['value'] as String),
    );
  }

  Future<void> save(
    SessionRun run,
    int rating, {
    Map<String, dynamic>? exactTarget,
    String? recordKey,
    Map<String, dynamic>? execution,
    List<Map<String, dynamic>> occurrences = const [],
    List<Map<String, dynamic>> componentRatings = const [],
  }) async {
    if (rating < 1 || rating > 5) {
      throw const FormatException('Оценка от 1 до 5');
    }
    final key = recordKey ?? run.id;
    final a = owner(), captured = generation;
    final old = await load(key);
    check(a, captured);
    final evidence = await playbackFeedback22(db, run, owner: a);
    check(a, captured);
    exactTarget ??= evidence?['target'];
    if (occurrences.isEmpty && evidence != null) {
      occurrences = List<Map<String, dynamic>>.from(evidence['occurrences']);
    }
    final target =
        exactTarget ??
        old?['feedback']?['target'] ??
        {
          'type': 'PROGRAM',
          'contentId':
              run.snapshot.baseTemplateId ??
              'local-${digest22(run.snapshot.plan.toMap())}',
          'revisionId':
              run.snapshot.baseFingerprint ??
              digest22(run.snapshot.plan.toMap()),
          'ratingEpochId': 'local-unresolved',
        };
    final feedback = {
      'schemaVersion': 1,
      'feedbackId': old?['feedback']?['feedbackId'] ?? newId(),
      'sequence': (old?['serverSequence'] as int? ?? 0) + 1,
      'target': target,
      'rating': rating,
      'execution':
          execution ??
          {
            'executionId': run.id,
            'manifestHash': digest22(run.snapshot.plan.toMap()),
            'partialExecution': run.status != RunStatus.completed,
          },
      'occurrences': occurrences,
      'componentRatings': componentRatings,
      'consent': {'schemaVersion': 1, 'share': false},
      'sourceApp': 'CLIENT',
    };
    await db.transaction((tx) async {
      check(a, captured);
      await tx.insert('app_settings', {
        'name': _key(key, a),
        'value': jsonEncode({
          ...?old,
          'ownerBinding': a,
          'runId': run.id,
          'feedback': feedback,
          'shareReady':
              a != null && a != 'public' &&
              target['ratingEpochId'] != 'local-unresolved' &&
              (exactTarget != null || old?['shareReady'] == true),
          'localOnly': true,
          'dirty': true,
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check(a, captured);
    });
  }

  /// Task27 §9: four independent, optional ratings for a completed program.
  /// Preserve local assessments. Only newly eligible C7 events with a frozen
  /// exact source enter the durable delivery journal, never the old single-rating RPC.
  static const programDimensions = ['immersion', 'comfort', 'result', 'overall'];

  Future<Map<String, dynamic>?> loadProgramAssessment(String runId) async {
    final row = await load(runId);
    final raw = row?['programAssessment'];
    return raw is Map ? Map<String, dynamic>.from(raw) : null;
  }

  Future<void> saveProgramAssessment(
    SessionRun run, Map<String, int?> answers,
  ) async {
    if (run.status != RunStatus.completed ||
        answers.keys.any((k) => !programDimensions.contains(k)) ||
        answers.values.any((v) => v != null && (v < 1 || v > 5))) {
      throw const FormatException('PROGRAM_ASSESSMENT_INVALID');
    }
    final values = <String, int?>{
      for (final k in programDimensions) k: answers[k],
    };
    if (values.values.every((v) => v == null)) return;
    final a = owner(), captured = generation;
    final evidence = await playbackFeedback22(db, run, owner: a);
    check(a, captured);
    final events = clientEvents;
    final binding = events?.capture();
    final root = evidence?['target'];
    final target = root is Map && root['type'] == 'PROGRAM' &&
        root['contentId'] == run.snapshot.baseTemplateId &&
        root['contentId'] is String && root['revisionId'] is String &&
        root['ratingEpochId'] is String &&
        root['ratingEpochId'] != 'local-unresolved'
        ? <String, dynamic>{
            for (final k in ['type', 'contentId', 'revisionId', 'ratingEpochId'])
              k: root[k],
          }
        : null;
    var staged = false;
    await db.transaction((tx) async {
      check(a, captured);
      final durableRows = await tx.query('session_runs',
          where: 'id=?', whereArgs: [run.id]);
      check(a, captured);
      if (durableRows.length != 1 || durableRows.single['status'] != 'completed') {
        throw const FormatException('PROGRAM_NOT_COMPLETED');
      }
      final durable = SessionRun.fromMap(Map<String, dynamic>.from(
          jsonDecode(durableRows.single['payload'] as String)));
      if (durable.status != RunStatus.completed ||
          durable.snapshot.baseTemplateId != run.snapshot.baseTemplateId ||
          digest22(durable.snapshot.plan.toMap()) != digest22(run.snapshot.plan.toMap())) {
        throw const FormatException('PROGRAM_EXECUTION_CHANGED');
      }
      final key = _key(run.id, a);
      final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
      check(a, captured);
      final old = rows.isEmpty ? <String, dynamic>{}
          : Map<String, dynamic>.from(jsonDecode(rows.single['value'] as String));
      final previous = old['programAssessment'];
      if (previous != null) {
        if (digest22(previous['answers']) != digest22(values)) {
          throw const FormatException('ASSESSMENT_ALREADY_SAVED');
        }
        return;
      }
      final eventId = newId();
      P22RatingTarget? frozen;
      if (events != null && binding != null && binding.owner == a &&
          binding.generation == captured && durable.endedAt != null &&
          durable.endedAt!.isAfter(durable.startedAt) && !durable.endEstimated) {
        frozen = await loadFrozenP22Rating22(tx, events, binding, durable);
        if (frozen != null) {
          final event = P22ClientEvent.rating(eventId:eventId,target:frozen,
            completedAt:durable.endedAt!,answers:values);
          await events.stage(tx,binding,event,assessmentKey:key);
          staged = true;
        }
      }
      await tx.insert('app_settings', {
        'name': key,
        'value': jsonEncode({
          ...old,
          'ownerBinding': a,
          'runId': run.id,
          'programAssessment': {
            'eventId': eventId,
            'runId': run.id,
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'target': frozen?.toMap() ?? target,
            'answers': values,
            'manifestHash': digest22(run.snapshot.plan.toMap()),
            'state': staged ? 'pending' : a != null && a != 'public' && target != null
                ? 'awaitingContract' : 'localOnly',
          },
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check(a, captured);
    });
    if (staged && events != null && binding != null) {
      unawaited(events.signal(binding,urgent:false));
    }
  }

  Future<String> consent(String runId, bool share) async {
    final a = owner(), captured = generation;
    final old = await load(runId);
    check(a, captured);
    if (old == null ||
        a == null || a == 'public' ||
        runtime == null ||
        queue == null ||
        old['shareReady'] != true) {
      throw const FormatException('Нет подтверждённой редакции и подключения');
    }
    final sequence = (old['serverSequence'] as int? ?? 0) + 1;
    final feedback = Map<String, dynamic>.from(old['feedback']);
    feedback['sequence'] = sequence;
    feedback['consent'] = {'schemaVersion': 1, 'share': share};
    final requestId = 'feedback22-${feedback['feedbackId']}-$sequence',
        name = 'alchemist_download:$a:$requestId';
    final payload = {'requestId': requestId, 'feedback': feedback};
    check(a, captured);
    await queue!.enqueueDownload(name, {
      'kind': 'feedback22',
      'scope': runtime!.scope,
      'payload': payload,
      'runId': runId,
    });
    check(a, captured);
    return name;
  }

  Future<void> execute(Map<String, dynamic> row, bool Function() stop) async {
    final a = owner(), captured = generation;
    if (a == null || a == 'public' || row['ownerBinding'] != a || stop()) {
      throw const FormatException('ACCOUNT_CHANGED');
    }
    final d = row['download'],
        payload = Map<String, dynamic>.from(d['payload']);
    final result = await runtime!.call('feedback.ingest', payload);
    if (result['feedbackId'] != payload['feedback']['feedbackId'] ||
        result['sequence'] != payload['feedback']['sequence'] ||
        result['accepted'] != true ||
        result['shared'] != payload['feedback']['consent']['share']) {
      throw const FormatException('FEEDBACK_RECEIPT_INVALID');
    }
    await db.transaction((tx) async {
      if (!matches(a, captured) || stop()) {
        throw const FormatException('ACCOUNT_CHANGED');
      }
      final key = _key(d['runId'], a);
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      check(a, captured);
      if (rows.isEmpty) return;
      final v = Map<String, dynamic>.from(
        jsonDecode(rows.single['value'] as String),
      );
      if ((v['serverSequence'] as int? ?? 0) > result['sequence']) return;
      final local = Map<String, dynamic>.from(v['feedback']);
      final sent = Map<String, dynamic>.from(payload['feedback']);
      local.remove('sequence');
      local.remove('consent');
      sent.remove('sequence');
      sent.remove('consent');
      final dirty = digest22(local) != digest22(sent);
      await tx.insert('app_settings', {
        'name': key,
        'value': jsonEncode({
          ...v,
          'serverSequence': result['sequence'],
          'receipt': result,
          'localOnly': !result['shared'],
          'dirty': dirty,
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check(a, captured);
    });
  }
}
