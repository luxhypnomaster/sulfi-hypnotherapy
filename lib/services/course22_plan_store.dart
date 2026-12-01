import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';

/// Account-scoped ordered references. Removing a reference never deletes a
/// course, a program, its media, or a SessionRun. Queue execution is separate.
class Course22PlanStore {
  Course22PlanStore(this.db, {required this.owner});
  final Database db;
  final String? Function() owner;

  static String personalPrefix(String? account) =>
      'course22_personal_draft:${digest22(account)}:';

  String _key(String? account) => 'course22_plan:${digest22(account)}';

  void _check(String? account) {
    if (account != owner()) throw const FormatException('ACCOUNT_CHANGED');
  }

  Future<List<String>> _read(DatabaseExecutor source, String? account) async {
    final rows = await source.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_key(account)],
    );
    _check(account);
    if (rows.isEmpty) return [];
    final ids = List<String>.from(jsonDecode(rows.single['value'] as String));
    if (ids.toSet().length != ids.length || ids.any((id) => id.isEmpty)) {
      throw const FormatException('COURSE_PLAN_SCHEMA');
    }
    return ids;
  }

  Future<List<String>> load() => _read(db, owner());

  Future<void> _write(
    Transaction tx,
    String? account,
    List<String> ids,
  ) async {
    _check(account);
    await tx.insert('app_settings', {
      'name': _key(account),
      'value': jsonEncode(ids),
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    _check(account);
  }

  Future<void> addPersonal(String id) async {
    final account = owner();
    await db.transaction((tx) async {
      final ids = await _read(tx, account);
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: ['${personalPrefix(account)}$id'],
      );
      _check(account);
      if (rows.isEmpty) throw const FormatException('COURSE_NOT_FOUND');
      final draft = jsonDecode(rows.single['value'] as String);
      if (draft['contentId'] != id ||
          draft['origin'] != 'personal' ||
          draft['programRefs'] is! List ||
          (draft['programRefs'] as List).isEmpty) {
        throw const FormatException('COURSE_NOT_READY');
      }
      if (!ids.contains(id)) await _write(tx, account, [...ids, id]);
    });
  }

  Future<void> remove(String id) async {
    final account = owner();
    await db.transaction((tx) async {
      final ids = await _read(tx, account);
      if (ids.remove(id)) await _write(tx, account, ids);
    });
  }

  /// Accept only a permutation of the exact previously displayed plan.
  /// Concurrent additions or removals cannot be lost by a stale drag.
  Future<void> reorder(List<String> previous, List<String> next) async {
    final account = owner();
    await db.transaction((tx) async {
      final current = await _read(tx, account);
      if (digest22(current) != digest22(previous) ||
          next.length != current.length ||
          next.toSet().length != current.length ||
          !next.toSet().containsAll(current)) {
        throw const FormatException('COURSE_PLAN_CONFLICT');
      }
      await _write(tx, account, next);
    });
  }
}
