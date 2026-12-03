import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';

/// Account-scoped ordered references. Removing a reference never deletes a
/// course, a program, its media, or a SessionRun. Queue execution is separate.
class Course22PlanStore {
  Course22PlanStore(this.db, {required this.owner, this.epoch});
  final Database db;
  final String? Function() owner;
  final int Function()? epoch;
  int get generation => epoch?.call() ?? 0;

  static String personalPrefix(String? account) =>
      'course22_personal_draft:${digest22(account)}:';

  String _key(String? account) => 'course22_plan:${digest22(account)}';

  void _check(String? account, int captured) {
    if (account != owner() || captured != generation) throw const FormatException('ACCOUNT_CHANGED');
  }

  Future<List<String>> _read(DatabaseExecutor source, String? account, int captured) async {
    final rows = await source.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_key(account)],
    );
    _check(account, captured);
    if (rows.isEmpty) return [];
    final ids = List<String>.from(jsonDecode(rows.single['value'] as String));
    if (ids.toSet().length != ids.length || ids.any((id) => id.isEmpty)) {
      throw const FormatException('COURSE_PLAN_SCHEMA');
    }
    return ids;
  }

  Future<List<String>> load() => _read(db, owner(), generation);

  Future<void> _write(
    Transaction tx,
    String? account,
    int captured,
    List<String> ids,
  ) async {
    _check(account, captured);
    await tx.insert('app_settings', {
      'name': _key(account),
      'value': jsonEncode(ids),
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    _check(account, captured);
  }

  Future<void> addPersonal(String id) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final ids = await _read(tx, account, captured);
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: ['${personalPrefix(account)}$id'],
      );
      _check(account, captured);
      if (rows.isEmpty) throw const FormatException('COURSE_NOT_FOUND');
      final draft = jsonDecode(rows.single['value'] as String);
      if (draft['contentId'] != id ||
          draft['origin'] != 'personal' ||
          draft['programRefs'] is! List ||
          (draft['programRefs'] as List).isEmpty) {
        throw const FormatException('COURSE_NOT_READY');
      }
      if (!ids.contains(id)) await _write(tx, account, captured, [...ids, id]);
    });
  }

  Future<void> remove(String id) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final ids = await _read(tx, account, captured);
      if (ids.remove(id)) await _write(tx, account, captured, ids);
    });
  }

  /// Accept only a permutation of the exact previously displayed plan.
  /// Concurrent additions or removals cannot be lost by a stale drag.
  Future<void> reorder(List<String> previous, List<String> next) async {
    final account = owner(), captured = generation;
    await db.transaction((tx) async {
      final current = await _read(tx, account, captured);
      if (digest22(current) != digest22(previous) ||
          next.length != current.length ||
          next.toSet().length != current.length ||
          !next.toSet().containsAll(current)) {
        throw const FormatException('COURSE_PLAN_CONFLICT');
      }
      await _write(tx, account, captured, next);
    });
  }
}
