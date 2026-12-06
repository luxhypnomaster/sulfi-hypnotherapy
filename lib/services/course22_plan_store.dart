import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';
import 'catalog_snapshot_sync.dart';

/// A plan reference only. Neither kind implies an installed/ready course.
class PlanEntry {
  const PlanEntry({required this.kind, required this.courseId});
  final String kind, courseId;

  Map<String, String> toMap() => {'kind': kind, 'courseId': courseId};

  factory PlanEntry.fromMap(Object? value) {
    if (value is! Map ||
        value.length != 2 ||
        !value.containsKey('kind') ||
        !value.containsKey('courseId') ||
        !const ['personal', 'official'].contains(value['kind']) ||
        value['courseId'] is! String ||
        (value['courseId'] as String).isEmpty) {
      throw const FormatException('COURSE_PLAN_SCHEMA');
    }
    return PlanEntry(
        kind: value['kind'] as String, courseId: value['courseId'] as String);
  }
}

/// Account-scoped ordered references. Removing a reference never deletes a
/// course, a program, its media, or a SessionRun. Queue execution is separate.
/// The old personal-only key and List<String> API remain downgrade-compatible.
/// Official insertion and ready/start authority are intentionally not exposed
/// until the separate C-A server admission gates are cleared.
class Course22PlanStore {
  Course22PlanStore(this.db, {required this.owner, this.epoch});
  final Database db;
  final String? Function() owner;
  final int Function()? epoch;
  int get generation => epoch?.call() ?? 0;

  static String personalPrefix(String? account) =>
      'course22_personal_draft:${digest22(account)}:';

  String _key(String? account) => 'course22_plan:${digest22(account)}';
  String _keyV2(String? account) => 'course22_plan_v2:${digest22(account)}';

  void _check(String? account, int captured) {
    if (account != owner() || captured != generation) {
      throw const FormatException('ACCOUNT_CHANGED');
    }
  }

  Future<List<String>?> _legacy(
      DatabaseExecutor source, String? account, int captured) async {
    final rows = await source.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_key(account)],
    );
    _check(account, captured);
    if (rows.isEmpty) return null;
    final value = jsonDecode(rows.single['value'] as String);
    if (value is! List ||
        value.any((id) => id is! String || id.isEmpty) ||
        value.toSet().length != value.length) {
      throw const FormatException('COURSE_PLAN_SCHEMA');
    }
    return List<String>.from(value);
  }

  List<String> _personalIds(List<PlanEntry> entries) => [
    for (final entry in entries)
      if (entry.kind == 'personal') entry.courseId,
  ];

  List<PlanEntry> _decodeEntries(Object? value) {
    if (value is! List) throw const FormatException('COURSE_PLAN_SCHEMA');
    final entries = value.map(PlanEntry.fromMap).toList();
    final identities = <String>{};
    for (final entry in entries) {
      if (!identities.add(jsonEncode([entry.kind, entry.courseId]))) {
        throw const FormatException('COURSE_PLAN_SCHEMA');
      }
    }
    return entries;
  }

  Future<void> _verifyPersonal(
      DatabaseExecutor tx, String? account, int captured, String id) async {
    if (id.isEmpty) throw const FormatException('COURSE_PLAN_SCHEMA');
    final rows = await tx.query(
      'app_settings',
      where: 'name=?',
      whereArgs: ['${personalPrefix(account)}$id'],
    );
    _check(account, captured);
    if (rows.isEmpty) throw const FormatException('COURSE_NOT_FOUND');
    final draft = jsonDecode(rows.single['value'] as String);
    if (draft is! Map ||
        draft['contentId'] != id ||
        draft['origin'] != 'personal' ||
        draft['programRefs'] is! List ||
        (draft['programRefs'] as List).isEmpty) {
      throw const FormatException('COURSE_NOT_READY');
    }
  }

  Future<void> _writeBoth(
      Transaction tx, String? account, int captured, List<PlanEntry> entries) async {
    _check(account, captured);
    await tx.insert('app_settings', {
      'name': _keyV2(account),
      'value': jsonEncode(entries.map((entry) => entry.toMap()).toList()),
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    _check(account, captured);
    await tx.insert('app_settings', {
      'name': _key(account),
      'value': jsonEncode(_personalIds(entries)),
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    _check(account, captured);
  }

  Future<List<PlanEntry>> _readEntries(
      Transaction tx, String? account, int captured) async {
    final legacy = await _legacy(tx, account, captured);
    final rows = await tx.query('app_settings',
        where: 'name=?', whereArgs: [_keyV2(account)]);
    _check(account, captured);
    if (rows.isNotEmpty) {
      final entries = _decodeEntries(jsonDecode(rows.single['value'] as String));
      // A deleted/missing mirror cannot be distinguished from corruption.
      // If the old client changed the personal order while official entries
      // exist, relative placement is ambiguous. Keep both records unchanged.
      if (legacy == null) throw const FormatException('COURSE_PLAN_LEGACY_HOLD');
      if (digest22(_personalIds(entries)) == digest22(legacy)) return entries;
      if (entries.any((entry) => entry.kind == 'official')) {
        throw const FormatException('COURSE_PLAN_LEGACY_HOLD');
      }
      // An unambiguous old-client change to a personal-only plan can be
      // reconciled, but only from verified records under the same owner.
    }
    final personal = legacy ?? <String>[];
    for (final id in personal) {
      await _verifyPersonal(tx, account, captured, id);
    }
    final entries = [
      for (final id in personal) PlanEntry(kind: 'personal', courseId: id),
    ];
    await _writeBoth(tx, account, captured, entries);
    return entries;
  }

  Future<List<PlanEntry>> loadEntries() async {
    final account = owner(), captured = generation;
    return db.transaction((tx) async {
      final entries = await _readEntries(tx, account, captured);
      _check(account, captured);
      return List<PlanEntry>.unmodifiable(entries);
    });
  }

  /// Legacy callers continue receiving only personal IDs. An official
  /// reference never becomes a personal draft or a ready-to-play program.
  Future<List<String>> load() async => _personalIds(await loadEntries());

  /// Only a live, checked projection may supply an official reference.
  /// This operation stores a reference, never a readiness flag or receipt.
  Future<void> addOfficial(String id,VerifiedCatalogProjection projection,{
    required String expectedOwner,required int expectedEpoch,
  }) async {
    final account=owner(),captured=generation;
    if(account==null||account=='public'||account!=expectedOwner||captured!=expectedEpoch||
        !(projection.baseSnapshot['items'] as List).any((i)=>i['contentId']==id&&
          i['course']?['schemaVersion']==2)){
      throw const FormatException('COURSE_OFFICIAL_CONTEXT_REQUIRED');
    }
    await db.transaction((tx) async {
      final entries=await _readEntries(tx,account,captured);
      if(!entries.any((e)=>e.kind=='official'&&e.courseId==id)){
        await _writeBoth(tx,account,captured,[...entries,PlanEntry(kind:'official',courseId:id)]);
      }
      _check(account,captured);
    });
  }

  Future<void> removeEntry(PlanEntry entry) async {
    final wanted=PlanEntry.fromMap(entry.toMap()),account=owner(),captured=generation;
    await db.transaction((tx) async {
      final entries=await _readEntries(tx,account,captured);
      final next=entries.where((e)=>e.kind!=wanted.kind||e.courseId!=wanted.courseId).toList();
      if(next.length!=entries.length)await _writeBoth(tx,account,captured,next);
      _check(account,captured);
    });
  }

  Future<void> reorderEntries(List<PlanEntry> previous,List<PlanEntry> next) async {
    final account=owner(),captured=generation;
    final before=previous.map((e)=>e.toMap()).toList(),after=next.map((e)=>e.toMap()).toList();
    final wanted=_decodeEntries(after);
    await db.transaction((tx) async {
      final current=await _readEntries(tx,account,captured);
      final ids=current.map((e)=>jsonEncode(e.toMap())).toSet();
      if(digest22(current.map((e)=>e.toMap()).toList())!=digest22(before)||
          wanted.length!=current.length||!wanted.every((e)=>ids.contains(jsonEncode(e.toMap())))){
        throw const FormatException('COURSE_PLAN_CONFLICT');
      }
      await _writeBoth(tx,account,captured,wanted);
    });
  }

  Future<void> addPersonal(String id) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final entries = await _readEntries(tx, account, captured);
      await _verifyPersonal(tx, account, captured, id);
      if (!_personalIds(entries).contains(id)) {
        await _writeBoth(tx, account, captured, [
          ...entries,
          PlanEntry(kind: 'personal', courseId: id),
        ]);
      }
      _check(account, captured);
    });
  }

  Future<void> remove(String id) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final entries = await _readEntries(tx, account, captured);
      final next = entries.where((entry) =>
          entry.kind != 'personal' || entry.courseId != id).toList();
      if (next.length != entries.length) {
        await _writeBoth(tx, account, captured, next);
      }
      _check(account, captured);
    });
  }

  /// Accept only a permutation of the exact previously displayed personal
  /// plan. Official entries retain their slots and cannot be reordered or
  /// deleted through a stale personal-only screen.
  Future<void> reorder(List<String> previous, List<String> next) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final entries = await _readEntries(tx, account, captured);
      final current = _personalIds(entries);
      if (digest22(current) != digest22(previous) ||
          next.length != current.length ||
          next.toSet().length != current.length ||
          !next.toSet().containsAll(current)) {
        throw const FormatException('COURSE_PLAN_CONFLICT');
      }
      var index = 0;
      final updated = [
        for (final entry in entries)
          if (entry.kind == 'personal')
            PlanEntry(kind: 'personal', courseId: next[index++])
          else
            entry,
      ];
      await _writeBoth(tx, account, captured, updated);
    });
  }
}
