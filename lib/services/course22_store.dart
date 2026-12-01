import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';
import '../models/session_plan.dart';

enum Rubedo22 { gray, red, fuchsia, green }

/// Course is ordered references, not copies of templates/media. All installation
/// is delegated to the existing selective importer/queue by caller.
class Course22Store {
  Course22Store(this.db, {required this.owner});
  final Database db;
  final String? Function() owner;
  String _key(String id, String? account) =>
      'course22:${digest22([account, id])}';
  Future<Map<String, dynamic>?> load(String id) async {
    final a = owner(),
        r = await db.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [_key(id, a)],
        );
    if (a != owner() || r.isEmpty) return null;
    return Map<String, dynamic>.from(jsonDecode(r.single['value'] as String));
  }

  String _historyKey(String id, String? account, String revision) =>
      'course22_history:${digest22([account, id, revision])}';

  /// Read a previous course revision without changing the current cursor.
  Future<Map<String, dynamic>?> loadArchivedRevision(
    String id,
    String revision,
  ) async {
    final a = owner();
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_historyKey(id, a, revision)],
    );
    if (a != owner() || rows.isEmpty) return null;
    return Map<String, dynamic>.from(jsonDecode(rows.single['value'] as String));
  }

  /// allowCompletedAppend is reserved for a verified current server definition.
  /// Only an unchanged, fully completed prefix may be carried forward here;
  /// reordered or replaced occurrences require explicit revision reconciliation.
  Future<void> installDefinition(
    Map<String, dynamic> definition, {
    bool allowCompletedAppend = false,
  }) async {
    final refs = definition['programs'];
    if (definition['contentId'] is! String ||
        definition['revisionId'] is! String ||
        refs is! List ||
        refs.isEmpty ||
        refs.length > 200 ||
        refs.any(
          (r) =>
              r['contentId'] is! String ||
              r['revisionId'] is! String ||
              r['sha256'] is! String,
        )) {
      throw const FormatException('COURSE_SCHEMA');
    }
    final a = owner();
    final key = _key(definition['contentId'], a);
    final hash = digest22(definition);
    await db.transaction((tx) async {
      if (a != owner()) throw const FormatException('ACCOUNT_CHANGED');
      final existing = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      if (a != owner()) throw const FormatException('ACCOUNT_CHANGED');
      if (existing.isNotEmpty) {
        final old = Map<String, dynamic>.from(
          jsonDecode(existing.single['value'] as String),
        );
        final oldDefinition = old['definition'] as Map;
        final oldRevision = oldDefinition['revisionId'] as String;
        final newRevision = definition['revisionId'] as String;
        if (oldRevision == newRevision) {
          if (old['hash'] != hash) {
            throw const FormatException('IMMUTABLE_COURSE_CONFLICT');
          }
          return; // Idempotent fetch never rewrites progress or bindings.
        }

        final oldRefs = oldDefinition['programs'] as List;
        if (!allowCompletedAppend ||
            old['cursor'] != oldRefs.length ||
            refs.length <= oldRefs.length ||
            digest22(refs.take(oldRefs.length).toList()) != digest22(oldRefs)) {
          throw const FormatException('COURSE_REVISION_REQUIRES_NEW_RUN');
        }

        // A known historical revision must never become current again, even
        // if its identifier is reused with a different payload.
        final historical = await tx.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [_historyKey(definition['contentId'], a, newRevision)],
        );
        if (a != owner()) throw const FormatException('ACCOUNT_CHANGED');
        if (historical.isNotEmpty) {
          throw const FormatException('IMMUTABLE_COURSE_CONFLICT');
        }

        // Preserve the exact completed revision and all execution bindings.
        // Archive and activation share one transaction: no partial upgrade.
        await tx.insert('app_settings', {
          'name': _historyKey(definition['contentId'], a, oldRevision),
          'value': jsonEncode(old),
        });
        if (a != owner()) throw const FormatException('ACCOUNT_CHANGED');
        await tx.insert('app_settings', {
          'name': key,
          'value': jsonEncode({
            ...old,
            'definition': definition,
            'hash': hash,
          }),
        }, conflictAlgorithm: ConflictAlgorithm.replace);
        if (a != owner()) throw const FormatException('ACCOUNT_CHANGED');
        return;
      }
      await tx.insert('app_settings', {
        'name': key,
        'value': jsonEncode({
          'definition': definition,
          'hash': hash,
          'cursor': 0,
          'completed': <String>[],
        }),
      });
    });
  }

  Future<void> markDeleted(String programId) => db
      .insert('app_settings', {
        'name': 'official22_deleted:${digest22([owner(), programId])}',
        'value': jsonEncode({'programId': programId, 'deleted': true}),
      }, conflictAlgorithm: ConflictAlgorithm.replace)
      .then((_) {});
  Future<bool> mayAutoInstall(
    String programId, {
    required bool userCreated,
  }) async =>
      !userCreated &&
      (await db.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [
          'official22_deleted:${digest22([owner(), programId])}',
        ],
      )).isEmpty;
  Rubedo22 state(
    Map<String, dynamic> course,
    Map<String, Map<String, dynamic>> readiness,
  ) {
    final refs = course['definition']['programs'] as List,
        cursor = course['cursor'] as int;
    if (cursor >= refs.length) return Rubedo22.green;
    final r = readiness[refs[cursor]['contentId']];
    if (r?['entitled'] == true &&
        r?['verified'] == true &&
        r?['revisionId'] == refs[cursor]['revisionId']) {
      return Rubedo22.fuchsia;
    }
    return r?['downloading'] == true ? Rubedo22.red : Rubedo22.gray;
  }

  Map<String, dynamic>? current(
    Map<String, dynamic> course,
    Map<String, Map<String, dynamic>> readiness,
  ) => state(course, readiness) != Rubedo22.fuchsia
      ? null
      : Map<String, dynamic>.from(
          course['definition']['programs'][course['cursor']],
        );
  Future<void> complete(String id, String programId, SessionRun run) async {
    if (run.status != RunStatus.completed) return;
    final a = owner();
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [_key(id, a)],
      );
      if (rows.isEmpty || a != owner()) {
        throw const FormatException('COURSE_SCOPE');
      }
      final c = Map<String, dynamic>.from(
        jsonDecode(rows.single['value'] as String),
      );
      final refs = c['definition']['programs'] as List,
          cursor = c['cursor'] as int;
      if ((c['completed'] as List).contains(run.id)) return;
      final binding = (c['bindings'] as Map?)?[run.id];
      if (cursor >= refs.length ||
          refs[cursor]['contentId'] != programId ||
          run.snapshot.baseTemplateId != programId ||
          binding == null ||
          binding['programRevision'] != refs[cursor]['revisionId'] ||
          binding['manifestHash'] != digest22(run.snapshot.plan.toMap())) {
        throw const FormatException('COURSE_CURSOR_CONFLICT');
      }
      c['cursor'] = cursor + 1;
      c['completed'] = [...c['completed'], run.id];
      await tx.insert('app_settings', {
        'name': _key(id, a),
        'value': jsonEncode(c),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    });
  }

  Future<void> bindExecution(
    String id,
    String programId,
    SessionRun run,
  ) async {
    final a = owner();
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [_key(id, a)],
      );
      if (rows.isEmpty || a != owner()) {
        throw const FormatException('COURSE_SCOPE');
      }
      final c = Map<String, dynamic>.from(
            jsonDecode(rows.single['value'] as String),
          ),
          refs = c['definition']['programs'] as List;
      final cursor = c['cursor'] as int;
      if (cursor >= refs.length ||
          refs[cursor]['contentId'] != programId ||
          run.snapshot.baseTemplateId != programId) {
        throw const FormatException('COURSE_CURSOR_CONFLICT');
      }
      final binding = {
        'programRevision': refs[cursor]['revisionId'],
        'manifestHash': digest22(run.snapshot.plan.toMap()),
      };
      if ((c['bindings'] as Map?)?[run.id] != null &&
          digest22(c['bindings'][run.id]) != digest22(binding)) {
        throw const FormatException('EXECUTION_BINDING_IMMUTABLE');
      }
      c['bindings'] = {...?c['bindings'], run.id: binding};
      await tx.insert('app_settings', {
        'name': _key(id, a),
        'value': jsonEncode(c),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    });
  }

  /// Dry-run planning never mutates a personal fork or a frozen SessionRun.
  List<Map<String, dynamic>> officialUpdatePlan(
    List<Map<String, dynamic>> installed,
    List<Map<String, dynamic>> current,
  ) => [
    for (final local in installed)
      if (local['origin'] == 'official' && local['userCreated'] != true)
        for (final remote in current)
          if (local['contentId'] == remote['contentId'] &&
              local['revisionId'] != remote['revisionId'])
            {
              'contentId': local['contentId'],
              'from': local['revisionId'],
              'to': remote['revisionId'],
              'requiresVerifiedSelectiveInstall': true,
            },
  ];
}
