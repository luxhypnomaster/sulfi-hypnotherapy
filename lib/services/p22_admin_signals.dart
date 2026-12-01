import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'p22_staging_client.dart';

/// Local presentation cache of the existing P22 read APIs. No new RPC,
/// credentials, polling or synthetic measures. Never shared across accounts.
class P22AdminSignals extends ChangeNotifier {
  P22AdminSignals(this.client, {required this.allowed, DateTime Function()? clock})
      : clock = clock ?? DateTime.now;

  final P22StagingClient client;
  final bool Function() allowed;
  final DateTime Function() clock;
  (String?, int)? _binding;
  bool _closed = false, _restored = false;
  Map<String, dynamic> _values = {};
  Future<void>? _pending;
  Future<P22BackupOverview>? _backupPending;
  int _authorityFence = 0, _backupFence = 0;
  bool _authorityDenied = false;
  P22AdminOverview? _overview;
  P22BackupOverview? _backups;
  DateTime? _overviewAt, _backupsAt;

  (String?, int) get _current => (client.owner(), client.epoch());
  bool get available => !_closed && allowed() &&
      client.owner() != null && client.owner() != 'public';
  bool _active((String?, int) identity) =>
      available && identity == _current && identity == _binding;
  String _key((String?, int) identity) =>
      'p22-admin-signal:${contentDigest([P22StagingClient.host, identity.$1])}';
  bool _fresh(DateTime? at) {
    final now = clock();
    return at != null && !at.isAfter(now) &&
        now.difference(at) < const Duration(hours: 1);
  }
  DateTime? _date(Object? value) =>
      value is String ? DateTime.tryParse(value) : null;
  void _changed() {
    if (!_closed) notifyListeners();
  }

  /// A changed identity invalidates memory synchronously. An old async response
  /// cannot publish data into the new account even after A -> B -> A.
  bool updateIdentity() {
    if (_binding == _current && available) return false;
    if (_binding == null && !available) return false;
    _binding = available ? _current : null;
    _restored = false;
    _values = {};
    _pending = null;
    _backupPending = null;
    _authorityFence++;
    _backupFence++;
    _authorityDenied = false;
    _overview = null;
    _backups = null;
    _overviewAt = null;
    _backupsAt = null;
    _changed();
    return true;
  }

  bool get driveProblem => available && _binding == _current &&
      _values['driveProblem'] == true;
  bool get backupProblem => available && _binding == _current &&
      _values['recoveryAlert'] == true;
  bool get hasProblem => driveProblem || backupProblem;

  String? metric(String section, String slot) {
    if (!available || _binding != _current) return null;
    if (section == 'server' && slot == 'drive') {
      final quota = _values['drive'];
      if (quota is! Map) return null;
      final used = BigInt.tryParse('${quota['used']}');
      final limit = BigInt.tryParse('${quota['limit']}');
      if (used == null || used < BigInt.zero) return null;
      final prefix = _fresh(_date(quota['at'])) ? '' : 'Устарело · ';
      if (limit == null || limit <= BigInt.zero) {
        return '$prefix' 'занято $used байт, лимит неизвестен';
      }
      return '$prefix${(used * BigInt.from(100)) ~/ limit}% · $used / $limit байт';
    }
    if (section == 'backups') {
      final prefix = _fresh(_date(_values['backupAt'])) ? '' : 'Устарело · ';
      final value = switch (slot) {
        'lastBackup' => _values['lastBackup'],
        'lastRealRecovery' => _values['lastRecovery'],
        _ => null,
      };
      if (value is String) return '$prefix$value';
    }
    return null;
  }

  bool sectionProblem(String id) =>
      (id == 'server' && driveProblem) || (id == 'backups' && backupProblem);

  Future<void> _restore((String?, int) identity) async {
    if (_restored) return;
    final rows = await client.db.query('app_settings',
      where: 'name=?', whereArgs: [_key(identity)]);
    if (!_active(identity)) return;
    if (rows.isNotEmpty) {
      try {
        final raw = jsonDecode(rows.single['value'] as String);
        if (raw is Map<String, dynamic>) _values = raw;
      } catch (_) {
        // Corrupt local observations never become verified metrics.
      }
    }
    _restored = true;
    _changed();
  }

  Future<void> _save((String?, int) identity) async {
    if (!_active(identity)) return;
    final value = jsonEncode(_values);
    await client.db.transaction((tx) async {
      if (!_active(identity)) return;
      await tx.insert('app_settings', {'name': _key(identity), 'value': value},
        conflictAlgorithm: ConflictAlgorithm.replace);
    });
  }

  Future<bool> _denied((String?, int) identity, Object error) async {
    if (!_active(identity)) return false;
    final failure = AlchemistFailure.from(error);
    if (failure.status != 401 && failure.status != 403) return false;
    _authorityFence++;
    _backupFence++;
    _authorityDenied = true;
    _backupPending = null;
    _values = {};
    _overview = null;
    _backups = null;
    _overviewAt = null;
    _backupsAt = null;
    _changed();
    await _save(identity);
    return true;
  }

  Future<void> _observeOverview(P22AdminOverview value, (String?, int) identity) async {
    if (!_active(identity)) return;
    _overview = value;
    _overviewAt = value.observedAt;
    final quota = value.driveQuota;
    if (quota != null) {
      final limit = quota.limitBytes;
      _values['drive'] = {'used': quota.usedBytes.toString(),
        'limit': limit?.toString(), 'at': quota.observedAt.toIso8601String()};
      if (limit != null && limit > BigInt.zero) {
        _values['driveProblem'] =
            quota.usedBytes * BigInt.from(100) >= limit * BigInt.from(80);
      }
    } else {
      // The latest unknown response does not resolve a verified quota alert.
      final previous = _values['drive'];
      if (previous is Map) previous['at'] = null;
    }
    _changed();
    await _save(identity);
  }

  Future<void> observeBackup(P22BackupOverview value) async {
    updateIdentity();
    final identity = _current;
    if (!_active(identity) || _authorityDenied) return;
    final fence = ++_backupFence, authority = _authorityFence;
    await _restore(identity);
    if (!_active(identity) || fence != _backupFence || authority != _authorityFence) return;
    await _storeBackup(value, identity);
  }

  Future<void> _storeBackup(P22BackupOverview value, (String?, int) identity) async {
    if (!_active(identity) || _authorityDenied) return;
    _backups = value;
    _backupsAt = clock();
    _values['backupAt'] = clock().toIso8601String();
    _values['recoveryAlert'] = value.recoveryAlert;
    _values['lastRecovery'] = switch (value.lastRecovery) {
      'PASS' => 'Подтверждено оператором',
      'FAIL' => 'Ошибка',
      'NOT_PERFORMED' => 'Не выполнялось',
      _ => null,
    };
    final dates = value.items.map((v) => v.createdAt).toList()..sort();
    _values['lastBackup'] = dates.isEmpty ? null : dates.last.toLocal().toString();
    _changed();
    await _save(identity);
  }

  Future<void> refresh({bool force = false}) {
    updateIdentity();
    if (!available) return Future.value();
    final prior = _pending;
    if (prior != null) return prior;
    final identity = _current;
    final task = _refresh(identity, force: force);
    _pending = task;
    return task.whenComplete(() {
      if (identical(_pending, task)) _pending = null;
    });
  }

  Future<void> _refresh((String?, int) identity, {required bool force}) async {
    await _restore(identity);
    if (!_active(identity) || (_authorityDenied && !force)) return;
    if (force || !_fresh(_overviewAt ?? _date(_values['drive'] is Map ? _values['drive']['at'] : null))) {
      final authority = _authorityFence;
      try {
        final overview = await client.adminOverview();
        if (!_active(identity) || authority != _authorityFence) return;
        _authorityDenied = false;
        await _observeOverview(overview, identity);
      } catch (error) {
        if (await _denied(identity, error)) return;
      }
    }
    if (!_active(identity) || _authorityDenied) return;
    if (force || !_fresh(_backupsAt ?? _date(_values['backupAt']))) {
      try {
        await _readBackups(identity);
      } catch (_) {
        // Preserve the last verified observation on transport failure.
      }
    }
  }

  Future<P22AdminOverview?> overviewForDetails() async {
    updateIdentity();
    if (!available) return null;
    final identity = _current;
    await refresh();
    if (!_active(identity)) return null;
    if (_fresh(_overviewAt)) return _overview;
    // A persisted summary can be displayed without waking the server.
    return null;
  }

  Future<P22BackupOverview> backupForDetails({bool force = false}) async {
    updateIdentity();
    final identity = _current;
    if (!_active(identity)) throw AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
    final inFlight = _pending;
    if (inFlight != null) await inFlight;
    if (!_active(identity)) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    if (_authorityDenied) {
      if (force) await refresh(force: true);
      if (!_active(identity) || _authorityDenied) {
        throw AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
      }
      if (_backups != null && _fresh(_backupsAt)) return _backups!;
    }
    if (!force && _backups != null && _fresh(_backupsAt)) return _backups!;
    return _readBackups(identity);
  }

  Future<P22BackupOverview> _readBackups((String?, int) identity) {
    final prior = _backupPending;
    if (prior != null) return prior;
    final fence = ++_backupFence, authority = _authorityFence;
    final task = _fetchBackups(identity, fence, authority);
    _backupPending = task;
    return task.whenComplete(() {
      if (identical(_backupPending, task)) _backupPending = null;
    });
  }

  Future<P22BackupOverview> _fetchBackups((String?, int) identity, int fence, int authority) async {
    try {
      final latest = await client.backupOverview();
      if (!_active(identity) || authority != _authorityFence || _authorityDenied) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      if (fence != _backupFence) {
        final current = _backups;
        if (current != null) return current;
        throw const FormatException('P22_ADMIN_STALE_READBACK');
      }
      await _storeBackup(latest, identity);
      return latest;
    } catch (error) {
      if (authority == _authorityFence && fence == _backupFence) {
        await _denied(identity, error);
      }
      rethrow;
    }
  }

  @override
  void dispose() {
    _closed = true;
    super.dispose();
  }
}
