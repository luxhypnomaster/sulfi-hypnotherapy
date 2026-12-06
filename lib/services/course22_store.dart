import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';
import '../models/content_revision.dart';
import '../data/content_revision_store.dart';
import '../models/session_plan.dart';
import 'course22_plan_store.dart';
import 'p22_client_events.dart';
import 'p22_v2_transfer.dart';
import 'p22_capsule_meta.dart';
import 'catalog_snapshot_sync.dart';

enum Rubedo22 { gray, red, fuchsia, green }

/// Course is ordered references, not copies of templates/media. All installation
/// is delegated to the existing selective importer/queue by caller.
class Course22Store {
  Course22Store(this.db, {required this.owner, this.personal = false, this.epoch,
    this.completionEvents, this.completionRpc});
  final Database db;
  final String? Function() owner;
  final bool personal;
  final int Function()? epoch;
  final P22ClientEvents? completionEvents;
  final P22EventRpc? completionRpc;
  int get generation => epoch?.call() ?? 0;
  String _key(String id, String? account) =>
      '${personal ? 'course22_personal_run' : 'course22'}:${digest22([account, id])}';
  Future<Map<String, dynamic>?> load(String id) async {
    final a = owner(), captured = generation,
        r = await db.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [_key(id, a)],
        );
    if ((a != owner() || captured != generation) || r.isEmpty) return null;
    return Map<String, dynamic>.from(jsonDecode(r.single['value'] as String));
  }

  Future<OfficialCourseProgress> readOfficialProgress(Map<String,dynamic> entry) async {
    final a=owner(),captured=generation,rpc=completionRpc;
    if(personal||a==null||a=='public'||rpc==null||!p22Id(entry['contentId'])||
        !p22Sha(entry['revisionId']))throw const FormatException('COMPLETION_READ_HOLD');
    final raw=await rpc('completion/v1/read',{
      'scope':'client:public','courseId':entry['contentId'],'courseRevisionId':entry['revisionId']});
    if(a!=owner()||captured!=generation)throw const FormatException('ACCOUNT_CHANGED');
    return OfficialCourseProgress(raw,entry);
  }

  String _historyKey(String id, String? account, String revision) =>
      '${personal ? 'course22_personal_history' : 'course22_history'}:${digest22([account, id, revision])}';

  /// Read a previous course revision without changing the current cursor.
  Future<Map<String, dynamic>?> loadArchivedRevision(
    String id,
    String revision,
  ) async {
    final a = owner(), captured = generation;
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_historyKey(id, a, revision)],
    );
    if ((a != owner() || captured != generation) || rows.isEmpty) return null;
    return Map<String, dynamic>.from(jsonDecode(rows.single['value'] as String));
  }

  /// allowCompletedAppend is reserved for a verified current server definition.
  /// Only an unchanged, fully completed prefix may be carried forward here;
  /// reordered or replaced occurrences require explicit revision reconciliation.
  Future<void> installDefinition(
    Map<String, dynamic> definition, {
    bool allowCompletedAppend = false,
    bool replaceCurrent = false,
  }) async {
    if (personal) throw const FormatException('PERSONAL_COURSE_SOURCE');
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
    final a = owner(), captured = generation;
    final key = _key(definition['contentId'], a);
    final hash = digest22(definition);
    await db.transaction((tx) async {
      if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
      final existing = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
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
        final append = allowCompletedAppend && old['cursor'] == oldRefs.length &&
            refs.length > oldRefs.length &&
            digest22(refs.take(oldRefs.length).toList()) == digest22(oldRefs);
        if (!append && !replaceCurrent) {
          throw const FormatException('COURSE_REVISION_REQUIRES_NEW_RUN');
        }
        if (replaceCurrent) {
          final active = await tx.query('session_runs', columns:['id'],
              where:"status IN ('running','paused','exitingEarly')", limit:1);
          if (active.isNotEmpty) throw const FormatException('COURSE_EXECUTION_ACTIVE');
        }

        // A known historical revision must never become current again, even
        // if its identifier is reused with a different payload.
        final historical = await tx.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [_historyKey(definition['contentId'], a, newRevision)],
        );
        if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
        if (historical.isNotEmpty) {
          throw const FormatException('IMMUTABLE_COURSE_CONFLICT');
        }

        // Preserve the exact completed revision and all execution bindings.
        // Archive and activation share one transaction: no partial upgrade.
        await tx.insert('app_settings', {
          'name': _historyKey(definition['contentId'], a, oldRevision),
          'value': jsonEncode(old),
        });
        if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
        await tx.insert('app_settings', {
          'name': key,
          'value': jsonEncode({
            if (append && !replaceCurrent) ...old else ...{'cursor':0,'completed':<String>[]},
            'definition': definition,
            'hash': hash,
          }),
        }, conflictAlgorithm: ConflictAlgorithm.replace);
        if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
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
      if (a != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
    });
  }

  /// Resolve an authored local course from its existing account-scoped draft.
  /// Only the uncompleted suffix may change; archived executions stay exact.
  Future<void> syncPersonalDraft(
    String id,
    List<SessionTemplate> templates,
    List<SessionRun> history,
  ) async {
    if (!personal) throw const FormatException('PERSONAL_COURSE_SOURCE');
    final a = owner(), captured = generation;
    void check() {
      if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
    }
    final previous = await load(id);
    check();
    // Recover a natural completion saved before the course screen could
    // update its cursor (e.g. process death). Interrupted runs never advance.
    if (previous != null) {
      final bindings = (previous['bindings'] as Map?) ?? {};
      final completed = (previous['completed'] as List).toSet();
      final pending = history.where(
        (r) => bindings.containsKey(r.id) && !completed.contains(r.id),
      ).toList()..sort((x, y) => x.displayNumber.compareTo(y.displayNumber));
      for (final r in pending) {
        check();
        if (r.active) throw const FormatException('COURSE_EXECUTION_ACTIVE');
        if (r.status == RunStatus.completed) {
          await complete(id, r.snapshot.baseTemplateId!, r);
          check();
        }
      }
    }
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: ['${Course22PlanStore.personalPrefix(a)}$id'],
      );
      check();
      if (rows.isEmpty) throw const FormatException('COURSE_NOT_FOUND');
      final draft = jsonDecode(rows.single['value'] as String) as Map;
      final raw = draft['programRefs'];
      if (draft['contentId'] != id ||
          draft['origin'] != 'personal' ||
          raw is! List ||
          raw.isEmpty ||
          raw.length > 200 ||
          raw.any((r) =>
              r is! Map ||
              r['contentId'] is! String ||
              r['revisionId'] is! String ||
              r['sha256'] is! String)) {
        throw const FormatException('COURSE_SCHEMA');
      }
      final ids = raw.map((r) => r['contentId'] as String).toList();
      if (ids.toSet().length != ids.length) {
        throw const FormatException('COURSE_SCHEMA');
      }
      final saved = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [_key(id, a)],
      );
      check();
      final old = saved.isEmpty
          ? null
          : Map<String, dynamic>.from(jsonDecode(saved.single['value'] as String));
      final oldRefs = old?['definition']?['programs'] as List? ?? [];
      final cursor = old?['cursor'] as int? ?? 0;
      if (cursor > ids.length ||
          digest22(ids.take(cursor).toList()) !=
              digest22(oldRefs.take(cursor).map((r) => r['contentId']).toList())) {
        throw const FormatException('COURSE_COMPLETED_PREFIX_CHANGED');
      }
      final refs = <Map<String, dynamic>>[];
      for (var i = 0; i < ids.length; i++) {
        if (i < cursor) {
          refs.add(Map<String, dynamic>.from(oldRefs[i]));
          continue;
        }
        final t = templates.where((t) => t.id == ids[i]).firstOrNull;
        refs.add(t == null
            ? Map<String, dynamic>.from(raw[i])
            : {
                'contentId': t.id,
                'revisionId': 'local:${t.version}',
                'sha256': digest22(t.plan.toMap()),
              });
      }
      final body = <String, dynamic>{
        'contentId': id,
        'origin': 'personal',
        'title': draft['title'],
        'description': draft['description'],
        // Cover is presentation metadata of the current personal draft, not
        // a frozen execution dependency. Do not accumulate historical images.
        for (final field in ['annotation', 'categories', 'lifeSpheres', 'goals', 'questions', 'tags'])
          if (draft.containsKey(field)) field: draft[field],
        'programs': refs,
      };
      final oldDefinition = old == null
          ? null
          : Map<String, dynamic>.from(old['definition'] as Map);
      if (oldDefinition != null) {
        final oldRevision = oldDefinition.remove('revisionId') as String;
        if (digest22(oldDefinition) == digest22(body)) return;
        await tx.insert('app_settings', {
          'name': _historyKey(id, a, oldRevision),
          'value': jsonEncode(old),
        });
        check();
      }
      final definition = {...body, 'revisionId': newId()};
      await tx.insert('app_settings', {
        'name': _key(id, a),
        'value': jsonEncode({
          ...?old,
          'definition': definition,
          'hash': digest22(definition),
          'cursor': cursor,
          'completed': old?['completed'] ?? <String>[],
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check();
    });
  }

  Future<void> markDeleted(String programId) async {
    final a = owner(), captured = generation;
    await db.transaction((tx) async {
      if (a != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
      await tx.insert('app_settings', {
        'name': 'official22_deleted:${digest22([a, programId])}',
        'value': jsonEncode({'programId': programId, 'deleted': true}),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      if (a != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
    });
  }

  Future<bool> mayAutoInstall(
    String programId, {
    required bool userCreated,
  }) async {
    if (userCreated) return false;
    final a = owner(), captured = generation;
    final rows = await db.query('app_settings', where: 'name=?',
      whereArgs: ['official22_deleted:${digest22([a, programId])}']);
    return a == owner() && captured == generation && rows.isEmpty;
  }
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
  String _completionPendingPrefix(String account) =>
      'course22-completion-binding:'+digest22([P22V2Transfer.completionDeployment,account])+':';

  // Shared staging, independent of the current cursor. Only frozen admitted
  // bindings and durable natural runs are considered, not installation alone.
  Future<P22EventBinding?> _stageCompletion(DatabaseExecutor tx,
      Map<String,dynamic> origin,SessionRun presented,String? a,int captured) async {
    final events = completionEvents;
    final b = events?.capture();
    if (personal || a == null || events == null || b == null ||
        b.owner != a || b.generation != captured || a != owner() ||
        captured != generation || origin['ownerBinding'] != a ||
        origin['generation'] != captured) return null;
    final stored = await tx.query('session_runs',where:'id=?',whereArgs:[presented.id]);
    if (stored.length != 1 || stored.single['status'] != 'completed') return null;
    final durable = SessionRun.fromMap(Map<String,dynamic>.from(
      jsonDecode(stored.single['payload'] as String)));
    if (!matchesDurableNaturalCompletion22(durable,presented) || durable.endEstimated ||
        durable.endedAt == null || durable.endedAt!.isBefore(durable.startedAt) ||
        durable.endedAt!.millisecondsSinceEpoch < (origin['admittedAt'] as int)) return null;
    final context = Map<String,dynamic>.from(origin['context'] as Map);
    if (context['runId'] != durable.id ||
        completionContextDigest22(context) != origin['contextDigest'] ||
        origin['planDigest'] != digest22(durable.snapshot.plan.toMap()) ||
        origin['startedAt'] != durable.startedAt.toUtc().toIso8601String() ||
        origin['originRef'] is! String ||
        !RegExp(r'^completion-origin:[a-f0-9]{64}$').hasMatch(origin['originRef'] as String)) {
      throw const FormatException('COMPLETION_CONTEXT_INVALID');
    }
    final event = P22ClientEvent('completion',{
      ...context,'contextDigest':origin['contextDigest'],
      'eventId':'completion-'+digest22([a,durable.id]),
      'completedAt':durable.endedAt!.millisecondsSinceEpoch,'outcome':'COMPLETED',
    });
    await events.stage(tx,b,event);
    await tx.delete('app_settings',where:'name=?',
      whereArgs:[_completionPendingPrefix(a)+durable.id]);
    events.check(b,delivery:false);
    return b;
  }

  // Bounded exact join on admitted bindings. No scan/promotion of arbitrary
  // historical SessionRuns, no cursor advancement, no new network worker.
  Future<void> recoverAdmittedCompletions() async {
    final events = completionEvents, a = owner(), captured = generation;
    final b = events?.capture();
    if (personal || a == null || events == null || b == null ||
        b.owner != a || b.generation != captured) return;
    final prefix = _completionPendingPrefix(a);
    await db.transaction((tx) async {
      final rows = await tx.rawQuery(
        "SELECT a.name,a.value,r.payload AS runPayload FROM app_settings a "
        "JOIN session_runs r ON a.name=(? || r.id) WHERE r.status='completed' "
        "ORDER BY a.name LIMIT 128",[prefix]);
      for (final row in rows) {
        events.check(b,delivery:false);
        final origin = Map<String,dynamic>.from(jsonDecode(row['value'] as String));
        if (origin['ownerBinding'] != a || origin['generation'] != captured) continue;
        final run = SessionRun.fromMap(Map<String,dynamic>.from(
          jsonDecode(row['runPayload'] as String)));
        if (row['name'] != prefix+run.id) throw const FormatException('COMPLETION_CONTEXT_INVALID');
        await _stageCompletion(tx,origin,run,a,captured);
      }
      events.check(b,delivery:false);
    });
  }

  Future<void> complete(String id, String programId, SessionRun run) async {
    if (run.status != RunStatus.completed) return;
    final a = owner(), captured = generation;
    P22EventBinding? staged;
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [_key(id, a)],
      );
      if (rows.isEmpty || (a != owner() || captured != generation)) {
        throw const FormatException('COURSE_SCOPE');
      }
      if (personal) {
        final stored = await tx.query(
          'session_runs',
          where: 'id=?',
          whereArgs: [run.id],
        );
        if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
        if (stored.isEmpty || stored.single['status'] != 'completed') return;
        final durable = SessionRun.fromMap(
          Map<String, dynamic>.from(jsonDecode(stored.single['payload'] as String)),
        );
        if (!matchesDurableNaturalCompletion22(durable, run)) return;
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
          binding['manifestHash'] != digest22(run.snapshot.plan.toMap()) ||
          (personal &&
              (binding['courseRevision'] != c['definition']['revisionId'] ||
                  binding['cursor'] != cursor ||
                  refs[cursor]['revisionId'] !=
                      'local:${run.snapshot.baseTemplateVersion}'))) {
        throw const FormatException('COURSE_CURSOR_CONFLICT');
      }
      final origin = binding['completionOrigin'];
      if (!personal && origin != null) {
        staged = await _stageCompletion(tx, Map<String,dynamic>.from(origin as Map),run,a,captured);
        if (staged == null) return;
      }
      c['cursor'] = cursor + 1;
      c['completed'] = [...c['completed'], run.id];
      if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
      await tx.insert('app_settings', {
        'name': _key(id, a),
        'value': jsonEncode(c),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      if (a != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
    });
    final eventBinding = staged;
    if (eventBinding != null) await completionEvents!.signal(eventBinding, urgent: false);
  }

  Future<void> bindExecution(
    String id,
    String programId,
    SessionRun run, {
    Map<String,dynamic>? completionContext,
    String? baseSnapshotId,
    bool completionHold = false,
  }) async {
    final a = owner(), captured = generation;
    Map<String,dynamic>? completionOrigin;
    if (completionHold && (personal || completionContext != null || baseSnapshotId != null)) {
      throw const FormatException('COMPLETION_CONTEXT_INVALID');
    }
    if (completionContext != null || baseSnapshotId != null) {
      final context = completionContext == null ? null : Map<String,dynamic>.from(
        jsonDecode(jsonEncode(completionContext)) as Map);
      final events = completionEvents;
      final rpc = completionRpc;
      final eventBinding = events?.capture();
      if (personal || a == null || a == 'public' || context == null || events == null ||
          rpc == null || eventBinding == null || eventBinding.owner != a ||
          eventBinding.generation != captured || baseSnapshotId == null ||
          !RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(baseSnapshotId) ||
          context['courseId'] != id || context['runId'] != run.id ||
          context['programPin'] is! Map ||
          context['programId'] != programId ||
          run.status != RunStatus.running || run.completedStepIds.isNotEmpty ||
          run.skippedStepIds.isNotEmpty) {
        throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
      }
      final hash = completionContextDigest22(context);
      // Exact locally installed official evidence. The server independently
      // verifies the installation receipt and its historical provenance.
      final step = {'courseId':id, 'courseRevisionId':context['courseRevisionId'],
        'stepId':context['stepId'], 'pin':context['programPin']};
      final evidence = await P22V2Transfer.readCourseEvidence(db,a,step);
      final receipt = evidence?['receipt'];
      if (evidence == null || evidence['baseSnapshotId'] != baseSnapshotId ||
          digest22(evidence['pin']) != digest22(context['programPin']) ||
          receipt is! Map || receipt['status'] != 'INSTALLED' ||
          receipt['receiptId'] != context['installReceiptId']) {
        throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
      }
      final root = RevisionKey.fromMap(Map<String,dynamic>.from(evidence['root'] as Map));
      if (root.content.type != ContentType.template || root.content.id != programId ||
          root.revision != (context['programPin'] as Map)['revisionId'] || root.digest != root.revision) {
        throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
      }
      final revision = await ContentRevisionStore(db).get(root);
      if (revision == null) throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
      final template = SessionTemplate.fromMap(revision.payload);
      if (template.id != run.snapshot.baseTemplateId ||
          template.version != run.snapshot.baseTemplateVersion ||
          digest22(template.plan.toMap()) != digest22(run.snapshot.plan.toMap())) {
        throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
      }
      events.check(eventBinding, delivery:false);
      final admitted = await rpc('completion/v1/admit', {
        'scope':'client:public', 'baseSnapshotId':baseSnapshotId,
        ...context, 'contextDigest':hash,
      });
      events.check(eventBinding, delivery:false);
      const fields = {'source','originRef','runId','contextDigest','admittedAt','status'};
      if (admitted.length != fields.length || !fields.every(admitted.containsKey) ||
          admitted['source'] != 'authoritative-sql' || admitted['status'] != 'ADMITTED' ||
          admitted['runId'] != run.id || admitted['contextDigest'] != hash ||
          admitted['originRef'] is! String ||
          !RegExp(r'^completion-origin:[a-f0-9]{64}$').hasMatch(admitted['originRef'] as String) ||
          admitted['admittedAt'] is! int || (admitted['admittedAt'] as int) <= 0) {
        throw const FormatException('COMPLETION_ADMISSION_INVALID');
      }
      completionOrigin = {
        'ownerBinding':a,'generation':captured,'context':context,'contextDigest':hash,
        'baseSnapshotId':baseSnapshotId,'originRef':admitted['originRef'],'admittedAt':admitted['admittedAt'],
        'planDigest':digest22(run.snapshot.plan.toMap()),'startedAt':run.startedAt.toUtc().toIso8601String(),
      };
    }
    await db.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [_key(id, a)],
      );
      if (rows.isEmpty || (a != owner() || captured != generation)) {
        throw const FormatException('COURSE_SCOPE');
      }
      final c = Map<String, dynamic>.from(
            jsonDecode(rows.single['value'] as String),
          ),
          refs = c['definition']['programs'] as List;
      final cursor = c['cursor'] as int;
      if (cursor >= refs.length ||
          refs[cursor]['contentId'] != programId ||
          run.snapshot.baseTemplateId != programId ||
          (personal &&
              refs[cursor]['revisionId'] !=
                  'local:${run.snapshot.baseTemplateVersion}')) {
        throw const FormatException('COURSE_CURSOR_CONFLICT');
      }
      if (completionOrigin != null) {
        final exactContext = completionOrigin['context'] as Map;
        final pin = exactContext['programPin'] as Map;
        if (exactContext['courseRevisionId'] != c['definition']['revisionId'] ||
            exactContext['programId'] != refs[cursor]['contentId'] ||
            pin['revisionId'] != refs[cursor]['revisionId'] ||
            pin['sha256'] != refs[cursor]['sha256'] ||
            completionOrigin['planDigest'] != digest22(run.snapshot.plan.toMap()) ||
            completionOrigin['generation'] != generation) {
          throw const FormatException('COMPLETION_CONTEXT_INVALID');
        }
      }
      final binding = {
        'programRevision': refs[cursor]['revisionId'],
        'manifestHash': digest22(run.snapshot.plan.toMap()),
        if (completionOrigin != null) 'completionOrigin': completionOrigin,
        if (completionHold) 'completionState': 'HOLD',
        if (personal) ...{
          'courseRevision': c['definition']['revisionId'],
          'cursor': cursor,
        },
      };
      if ((c['bindings'] as Map?)?[run.id] != null &&
          digest22(c['bindings'][run.id]) != digest22(binding)) {
        throw const FormatException('EXECUTION_BINDING_IMMUTABLE');
      }
      c['bindings'] = {...?c['bindings'], run.id: binding};
      if (completionOrigin != null) {
        if (a == null) throw const FormatException('ACCOUNT_CHANGED');
        final name = _completionPendingPrefix(a)+run.id;
        final old = await tx.query('app_settings',where:'name=?',whereArgs:[name]);
        if (old.isNotEmpty && digest22(jsonDecode(old.single['value'] as String)) != digest22(completionOrigin)) {
          throw const FormatException('EXECUTION_BINDING_IMMUTABLE');
        }
        if (old.isEmpty) await tx.insert('app_settings',{
          'name':name,'value':jsonEncode(completionOrigin),
        });
      }
      if ((a != owner() || captured != generation)) throw const FormatException('ACCOUNT_CHANGED');
      await tx.insert('app_settings', {
        'name': _key(id, a),
        'value': jsonEncode(c),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      if (a != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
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

/// C-A A2: local run evidence only. A durable completed run is not an
/// accepted server completion fact or proof of historical entitlement.
bool matchesDurableNaturalCompletion22(SessionRun durable, SessionRun presented) =>
    durable.id == presented.id &&
    durable.startedAt.isAtSameMomentAs(presented.startedAt) &&
    durable.status == RunStatus.completed &&
    presented.status == RunStatus.completed &&
    durable.skippedStepIds.isEmpty &&
    durable.snapshot.plan.steps.every(
      (step) => durable.completedStepIds.contains(step.id),
    ) &&
    durable.snapshot.baseTemplateId == presented.snapshot.baseTemplateId &&
    durable.snapshot.baseTemplateVersion == presented.snapshot.baseTemplateVersion &&
    digest22(durable.snapshot.plan.toMap()) ==
        digest22(presented.snapshot.plan.toMap());

/// Hash only the exact proposed completion context. This deliberately does
/// not construct an event, stage a queue row, send data, or grant access.
/// An actual admitted originating operation/proof is still required by P22/IAM.
String completionContextDigest22(Map<String, dynamic> context) {
  const keys = [
    'courseId', 'courseRevisionId', 'stepId', 'programId', 'programPin',
    'runId', 'installReceiptId',
  ];
  final id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
  final hash = RegExp(r'^[a-f0-9]{64}$');
  bool matches(Object? v, RegExp p) => v is String && p.hasMatch(v);
  if (context.length != keys.length || !keys.every(context.containsKey)) {
    throw const FormatException('COMPLETION_CONTEXT_INVALID');
  }
  for (final k in ['courseId', 'stepId', 'programId', 'runId']) {
    if (!matches(context[k], id)) {
      throw const FormatException('COMPLETION_CONTEXT_INVALID');
    }
  }
  final pin = context['programPin'];
  const pinKeys = ['contentId', 'revisionId', 'sha256', 'closureHash'];
  if (!matches(context['courseRevisionId'], hash) ||
      pin is! Map ||
      pin.length != pinKeys.length ||
      !pinKeys.every(pin.containsKey) ||
      !matches(pin['contentId'], id) ||
      !matches(pin['revisionId'], hash) ||
      !matches(pin['sha256'], hash) ||
      !matches(pin['closureHash'], hash) ||
      !matches(context['installReceiptId'], RegExp(r'^v2-install:[a-f0-9]{64}$'))) {
    throw const FormatException('COMPLETION_CONTEXT_INVALID');
  }
  return digest22(context);
}

/// Read-only accepted server facts. Never merge these into the local cursor.
class OfficialCourseProgress {
  OfficialCourseProgress(Map raw,Map entry) {
    final course=p22Map(entry['course']),steps=p22List(course['programs']).map(p22Map).toList();
    final ids=steps.map((s)=>s['programId']).toList(),stepIds=steps.map((s)=>s['stepId']).toList();
    const fields={'source','schemaVersion','courseId','courseRevisionId','completedProgramIds',
      'completedCount','totalCount','firstUncompletedStepId','state'};
    final completed=raw['completedProgramIds'];
    if(raw.length!=fields.length||!fields.every(raw.containsKey)||raw['source']!='authoritative-sql'||
        raw['schemaVersion']!=1||course['schemaVersion']!=2||raw['courseId']!=entry['contentId']||
        raw['courseRevisionId']!=entry['revisionId']||ids.isEmpty||ids.length>200||
        ids.any((i)=>!p22Id(i))||stepIds.any((i)=>!p22Id(i))||
        raw['totalCount']!=ids.length||completed is! List||
        completed.toSet().length!=completed.length||!completed.every(ids.contains)||
        raw['completedCount']!=completed.length||!const ['CURRENT','HOLD'].contains(raw['state'])){
      throw const FormatException('COMPLETION_READ_INVALID');
    }
    final first=ids.indexWhere((id)=>!completed.contains(id));
    final prefix=first<0?ids.length:first;
    if(raw['state']=='CURRENT'&&(ids.toSet().length!=ids.length||stepIds.toSet().length!=ids.length||
        !p22Equal(completed,ids.take(prefix).toList())||
        raw['firstUncompletedStepId']!=(first<0?null:stepIds[first]))||
        raw['state']=='HOLD'&&raw['firstUncompletedStepId']!=null){
      throw const FormatException('COMPLETION_PREFIX_INVALID');
    }
    state=raw['state'] as String;
    completedCount=completed.length;totalCount=ids.length;
    firstUncompletedStepId=raw['firstUncompletedStepId'] as String?;
  }
  late final String state;
  late final int completedCount,totalCount;
  late final String? firstUncompletedStepId;
}

/// A selected exact context, not admission. No local cursor or child receipt
/// can construct an authorized next step.
class OfficialPreparedContext {
  OfficialPreparedContext(Map<String,dynamic> raw):_body=p22Map(jsonDecode(jsonEncode(raw))) {
    const keys={'courseId','courseRevisionId','stepId','programId','programPin',
      'baseSnapshotId','projectionId','installReceiptId'};
    final pin=_body['programPin'];
    if(_body.length!=keys.length||!keys.every(_body.containsKey)||
      !['courseId','stepId','programId'].every((k)=>p22Id(_body[k]))||
      !p22Sha(_body['courseRevisionId'])||pin is! Map||pin.length!=4||
      !p22Id(pin['contentId'])||!['revisionId','sha256','closureHash'].every((k)=>p22Sha(pin[k]))||
      !['baseSnapshotId','projectionId'].every((k)=>_body[k] is String&&
        RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(_body[k]))||
      _body['installReceiptId'] is! String||
      !RegExp(r'^v2-install:[a-f0-9]{64}$').hasMatch(_body['installReceiptId'])){
      throw const FormatException('OFFICIAL_PREPARED_CONTEXT_INVALID');
    }
  }
  final Map<String,dynamic> _body;
  Map<String,dynamic> get body=>p22Map(jsonDecode(jsonEncode(_body)));
  void verify(VerifiedCatalogProjection projection,OfficialCourseProgress progress,Map evidence){
    final b=_body;
    final entry=(projection.baseSnapshot['items'] as List).where((i)=>i['contentId']==b['courseId']).single;
    final step=(entry['course']['programs'] as List).where((s)=>s['stepId']==b['stepId']).single;
    if(entry['revisionId']!=b['courseRevisionId']||step['programId']!=b['programId']||
      !p22Equal(step['pin'],b['programPin'])||projection.head['snapshotId']!=b['projectionId']||
      projection.baseHead['snapshotId']!=b['baseSnapshotId']||
      progress.state!='CURRENT'||progress.firstUncompletedStepId!=b['stepId']||
      evidence['baseSnapshotId']!=b['baseSnapshotId']||
      !p22Equal(evidence['pin'],b['programPin'])||evidence['receipt']?['status']!='INSTALLED'||
      evidence['receipt']?['receiptId']!=b['installReceiptId']){
      throw const FormatException('OFFICIAL_PREPARED_CONTEXT_CHANGED');
    }
  }
  Map<String,dynamic> completionContext(String runId)=>{
    for(final k in ['courseId','courseRevisionId','stepId','programId','programPin','installReceiptId']) k:body[k],
    'runId':runId,
  };
}

enum OfficialReadiness { notInstalled, partial, waitAuth, waitSync, blocked, ready }

/// Until a qualified common prefix/use port exists there is deliberately
/// no producer of READY in this new official path.
OfficialReadiness unqualifiedOfficialReadiness({
  required bool authenticated,required bool pending,
  required bool fullInstall,required bool partialInstall,
}) {
  if(!authenticated)return OfficialReadiness.waitAuth;
  if(pending)return OfficialReadiness.waitSync;
  if(!fullInstall)return partialInstall?OfficialReadiness.partial:OfficialReadiness.notInstalled;
  return OfficialReadiness.blocked;
}
