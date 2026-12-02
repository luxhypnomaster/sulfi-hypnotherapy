import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/session_plan.dart';
import '../models/session_timeline.dart';
import '../models/ratings22.dart';
import '../models/content_revision.dart';
import 'p22_client_events.dart';
import 'p22_v2_transfer.dart';

/// Device playback intervals, never attention/efficacy. A seek discontinuity is
/// not listening. Gaps/unknown samples are retained conservatively.
class Playback22Evidence {
  final ranges = <String, List<List<int>>>{};
  String? _id;
  int? _position, _wall;
  void discontinuity() {
    _id = null;
    _position = null;
    _wall = null;
  }

  void sample(
    String id,
    int position,
    int wall, {
    required bool playing,
    required int durationMs,
  }) {
    if (!playing || position < 0 || durationMs <= 0) {
      discontinuity();
      return;
    }
    if (_id == id && _position != null && _wall != null) {
      final delta = position - _position!, elapsed = wall - _wall!;
      //50ms is sampling jitter tolerance, not a rating/exposure weight.
      if (delta > 0 &&
          elapsed > 0 &&
          elapsed <= 5000 &&
          delta <= elapsed + 50) {
        final start = _position!.clamp(0, durationMs),
            end = position.clamp(0, durationMs);
        if (end > start) {
          final list = ranges.putIfAbsent(id, () => []);
          list.add([start, end]);
          list.sort((a, b) => a[0].compareTo(b[0]));
          final merged = <List<int>>[];
          for (final r in list) {
            if (merged.isNotEmpty && r[0] <= merged.last[1]) {
              if (r[1] > merged.last[1]) merged.last[1] = r[1];
            } else {
              merged.add(List.of(r));
            }
          }
          ranges[id] = merged;
        }
      }
    }
    _id = id;
    _position = position;
    _wall = wall;
  }

  int played(String id) =>
      ranges[id]?.fold<int>(0, (n, r) => n + r[1] - r[0]) ?? 0;
  Map<String, dynamic> snapshot(SessionRun run) => {
    'schemaVersion': 1,
    'runId': run.id,
    'manifestHash': digest22(run.snapshot.plan.toMap()),
    'intervals': ranges,
  };
}

Future<void> savePlayback22(
  Database db,
  SessionRun run,
  Playback22Evidence evidence,
) => db
    .insert('app_settings', {
      'name': 'playback22:${run.id}',
      'value': jsonEncode(evidence.snapshot(run)),
    }, conflictAlgorithm: ConflictAlgorithm.replace)
    .then((_) {});

/// This registry is frozen from already verified local catalog metadata at run
/// start. No network or identity picker and no guess about a missing epoch.
Future<void> freezeSources22(
  Database db,
  SessionRun run,
  List<Map<String, dynamic>> catalogItems, {
  required String owner,
  required String expectedRevision,
}) async {
  final refs = <String, Map<String, dynamic>>{};
  for (final r in catalogItems) {
    if (r['ratingEpochId'] is! String) continue;
    refs[r['contentId']] = {
      'type': r['type'] == 'template'
          ? 'PROGRAM'
          : r['type'].toString().toUpperCase(),
      'contentId': r['contentId'],
      'revisionId': r['revisionId'],
      'ratingEpochId': r['ratingEpochId'],
    };
  }
  final root = refs[run.snapshot.baseTemplateId];
  if (root == null ||
      root['revisionId'] != expectedRevision ||
      run.snapshot.baseFingerprint != run.snapshot.plan.fingerprint) {
    return;
  }
  await db.insert('app_settings', {
    'name': 'feedback22_sources:${run.id}',
    'value': jsonEncode({
      'ownerBinding': owner,
      'manifestHash': digest22(run.snapshot.plan.toMap()),
      'root': root,
      'refs': refs,
    }),
  }, conflictAlgorithm: ConflictAlgorithm.replace);
}

Future<Map<String, dynamic>?> playbackFeedback22(
  Database db,
  SessionRun run, {
  required String? owner,
}) async {
  final sources = await db.query(
    'app_settings',
    where: 'name=?',
    whereArgs: ['feedback22_sources:${run.id}'],
  );
  if (sources.isEmpty) return null;
  final src = Map<String, dynamic>.from(
    jsonDecode(sources.single['value'] as String),
  );
  if (src['ownerBinding'] != owner ||
      src['manifestHash'] != digest22(run.snapshot.plan.toMap())) {
    return null;
  }
  final rows = await db.query(
    'app_settings',
    where: 'name=?',
    whereArgs: ['playback22:${run.id}'],
  );
  final evidence = rows.isEmpty
      ? null
      : jsonDecode(rows.single['value'] as String);
  final valid = evidence?['manifestHash'] == src['manifestHash'];
  final occurrences = <Map<String, dynamic>>[];
  for (final entry in SessionTimeline(run.snapshot.plan).entries) {
    final ref = src['refs'][entry.step.audioAssetId];
    if (ref == null) continue;
    final duration = entry.step.durationMs ?? 0;
    final ranges = valid ? evidence['intervals'][entry.step.id] as List? : null;
    final played =
        ranges?.fold<int>(0, (sum, r) => sum + (r[1] as int) - (r[0] as int)) ??
        0;
    final status = !valid
        ? 'UNKNOWN'
        : played == 0
        ? 'NOT_EXPOSED'
        : played == duration && duration > 0
        ? 'COMPLETED'
        : 'PARTIAL';
    occurrences.add({
      'occurrenceId': entry.step.id,
      'target': ref,
      'status': status,
      'playedMs': played,
      'durationMs': duration,
    });
  }
  for (final phase in run.snapshot.plan.phases ?? []) {
    if (!phase.enabled) continue;
    for (final child in phase.children) {
      final ref = src['refs'][child.definitionId];
      if (!child.enabled ||
          child.modified ||
          ref == null ||
          ref['type'] != 'MODULE') {
        continue;
      }
      final audio = child.items
          .where((s) => s.enabled && s.kind == StepKind.audio)
          .toList();
      final duration = audio.fold<int>(0, (n, s) => n + (s.durationMs ?? 0));
      final played = audio.fold<int>(
        0,
        (n, s) =>
            n +
            (valid
                ? (evidence['intervals'][s.id] as List? ?? []).fold<int>(
                    0,
                    (sum, r) => sum + (r[1] as int) - (r[0] as int),
                  )
                : 0),
      );
      occurrences.add({
        'occurrenceId': 'module:${child.id}',
        'target': ref,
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
  return {'target': src['root'], 'occurrences': occurrences};
}


/// Compare the ordered executable steps and the exit path. Silence and the
/// pre-step pause are local execution controls, never a new published edition.
bool matchesFactoryRatingPlan22(SessionPlan executed, SessionPlan factory) {
  List<Object?> identity(SessionPlan plan) => [
    plan.exitStepId,
    for (final step in plan.steps)
      if (step.kind != StepKind.silence)
        [step.id, step.kind.name, step.audioAssetId, step.durationMs],
  ];
  return executed.steps.any((step) => step.kind == StepKind.audio) &&
      contentDigest(identity(executed)) == contentDigest(identity(factory));
}

String _p22FrozenKey(P22ClientEvents events, P22EventBinding b, SessionRun run) =>
    'p22-rating-run:${events.namespace(b.owner)}:${contentDigest(run.id)}';

/// Called at the start of the actual run, with the exact selected installed
/// pin. C8 must prove the selected run is the factory execution (including
/// approved execution-only pauses) rather than a personal fork. No HEAD
/// lookup or inferred epoch occurs at completion. Failure leaves local rating
/// available without a server target.
Future<bool> freezeP22Rating22(
  P22ClientEvents events, P22RatingCache ratings, P22EventBinding b,
  SessionRun run, P22RatingPin pin, {
  required bool Function(SessionRun, P22RatingPin) isVerifiedFactoryExecution,
}) async {
  if (!events.current(b) || !events.canCapture() ||
      run.status != RunStatus.running ||
      run.snapshot.baseTemplateId != pin.programId ||
      !isVerifiedFactoryExecution(run,pin)) {
    return false;
  }
  final overlay = await ratings.cached(b,pin);
  if (overlay == null || !events.current(b) || !events.canCapture()) return false;
  return events.db.transaction((tx) async {
    events.check(b,delivery:false);
    final installs = await tx.query('app_settings',where:'name=?',
      whereArgs:[P22V2Transfer.installedKey(b.owner,pin.pin)]);
    if (installs.length != 1) return false;
    final installed = jsonDecode(installs.single['value'] as String);
    final receipt = installed['receipt'];
    if (installed is! Map || contentDigest(installed['pin']) != contentDigest(pin.pin) ||
        installed['root']?['type'] != 'template' ||
        installed['root']?['logicalId'] != pin.programId ||
        receipt is! Map || receipt['source'] != 'authoritative-sql' ||
        receipt['status'] != 'INSTALLED' ||
        receipt['localEvidence'] != 'client-reported-atomic-commit' ||
        receipt['receiptId'] is! String ||
        !RegExp(r'^v2-install:[a-f0-9]{64}$').hasMatch(receipt['receiptId'] as String) ||
        contentDigest(receipt['pin']) != contentDigest(pin.pin)) {
      return false;
    }
    final key = _p22FrozenKey(events,b,run);
    final value = {
      'ownerBinding':b.owner,
      'runId':run.id,
      'startedAt':run.startedAt.millisecondsSinceEpoch,
      'manifestHash':digest22(run.snapshot.plan.toMap()),
      'target':P22RatingTarget({...pin.readBody,'ratingEpochId':overlay.epoch}).toMap(),
      'installReceiptId':receipt['receiptId'],
      'pin':pin.pin,
    };
    final old = await tx.query('app_settings',where:'name=?',whereArgs:[key]);
    if (old.isNotEmpty) {
      // A repeated start callback may not silently move this run to a
      // different slot or rating epoch.
      return contentDigest(jsonDecode(old.single['value'] as String)) == contentDigest(value);
    }
    await tx.insert('app_settings',{'name':key,'value':jsonEncode(value)});
    events.check(b,delivery:false);
    return true;
  });
}

Future<P22RatingTarget?> loadFrozenP22Rating22(
    DatabaseExecutor tx, P22ClientEvents events, P22EventBinding b, SessionRun run) async {
  events.check(b,delivery:false);
  final rows = await tx.query('app_settings',where:'name=?',whereArgs:[_p22FrozenKey(events,b,run)]);
  if (rows.isEmpty) return null;
  final value = jsonDecode(rows.single['value'] as String);
  if (value is! Map || value['ownerBinding'] != b.owner ||
      value['runId'] != run.id || value['startedAt'] != run.startedAt.millisecondsSinceEpoch ||
      value['manifestHash'] != digest22(run.snapshot.plan.toMap())) {
    return null;
  }
  final target = P22RatingTarget(Map<String,dynamic>.from(value['target'] as Map));
  if (target.programId != run.snapshot.baseTemplateId) return null;
  events.check(b,delivery:false);
  return target;
}
