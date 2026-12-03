import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import '../models/admin22_presentation.dart';
import 'alchemist_errors.dart';
import 'p22_admin_overview.dart';
import 'p22_staging_client.dart';
import 'p22_maintenance.dart';

export 'p22_admin_overview.dart' show P22ApprovedOverview22;

typedef P22ApprovedReader22 = Future<P22ApprovedOverview22> Function();

/// Local presentation cache of the existing P22 read APIs. No new RPC,
/// credentials, polling or synthetic measures. Never shared across accounts.
class P22AdminSignals extends ChangeNotifier {
  P22AdminSignals(this.client, {required this.allowed, DateTime Function()? clock,
    this.readApprovedOverview}) : clock = clock ?? DateTime.now;

  final P22StagingClient client;
  final bool Function() allowed;
  final DateTime Function() clock;
  final P22ApprovedReader22? readApprovedOverview;
  static const failedAttemptInterval = Duration(minutes: 5);
  Timer? _expiryTimer;
  Future<void>? _restorePending;
  (String?, int)? _binding;
  bool _closed = false, _restored = false;
  Map<String, dynamic> _values = {};
  Future<void>? _pending;
  Future<P22BackupOverview>? _backupPending;
  int _authorityFence = 0, _backupFence = 0;
  int _observationsVersion = 0;
  final _detailVersions = <String,int>{};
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
    _restorePending = null;
    _expiryTimer?.cancel();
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
    _detailVersions.clear();
    _changed();
    return true;
  }

  bool get driveProblem => available && _binding == _current && !_authorityDenied &&
      (_values['driveProblem'] == true || observation('server', 'drive')?.problem('drive') == true);
  bool get backupProblem => available && _binding == _current && !_authorityDenied &&
      (_values['recoveryAlert'] == true || _values['backupFailure'] == true || _approvedProblem('backups'));
  P22MaintenanceFailure? get maintenance => available && _binding == _current && !_authorityDenied
      ? P22MaintenanceFailure.fromCache(_values['maintenance']) : null;
  bool get maintenanceOverdue {
    final end = maintenance?.plannedEndAt;
    return end != null && !clock().isBefore(end);
  }
  bool get hasProblem => available && _binding == _current &&
      (driveProblem || backupProblem || maintenanceOverdue || admin22Sections.any((v) => _approvedProblem(v.$1)));

  DateTime? get lastSuccessfulOverviewAt => available && _binding == _current
      ? _date(_values['overviewSuccessAt']) : null;
  DateTime? get lastAttemptAt => available && _binding == _current
      ? _date(_values['overviewAttemptAt']) : null;
  bool get overviewFresh => maintenance == null && _fresh(lastSuccessfulOverviewAt);
  bool get overviewLoading => available && _pending != null;
  bool get v1DetailsAvailable => available && !_authorityDenied && _binding == _current &&
      readApprovedOverview != null && _values['overviewMode'] == 'v1';
  bool get legacyDetailsAvailable => readApprovedOverview == null || _values['overviewMode'] == 'legacy';
  bool get accessDenied => available && _binding == _current && _authorityDenied;
  String get overviewLabel {
    if (!available || _authorityDenied) return 'Нет подтверждённого доступа к сводке';
    final success = lastSuccessfulOverviewAt, attempt = lastAttemptAt;
    return [if (success == null) 'Сводка ещё не получена' else
      '${overviewFresh ? 'Обновлено' : 'Устарело'}: ${success.toLocal()}',
      if (attempt != null) 'Попытка: ${attempt.toLocal()}',
      if (maintenance != null) 'Последний ответ: технические работы',
      if (overviewLoading) 'Обновление…',
      if (_values['overviewFailed'] == true) 'Последний опрос не подтверждён',
    ].join(' · ');
  }

  // Local timer changes presentation only. It never makes a network request.
  void _scheduleExpiry() {
    _expiryTimer?.cancel();
    final now = clock();
    final deadlines = <DateTime>[
      if (maintenance?.plannedEndAt case final end?) end,
      if (maintenance case final status?) DateTime.fromMillisecondsSinceEpoch(status.retryAtMs),
      if (lastSuccessfulOverviewAt case final at?) at.add(const Duration(hours: 1)),
      for (final section in admin22Sections)
        for (final slot in adminSlots22[section.$1]!)
          if (observation(section.$1, slot.id) case final value?)
            value.freshnessAt.add(slot.id == 'costs' ? const Duration(hours: 24) : const Duration(hours: 1)),
      if (_date(_values['backupAt']) case final at?) at.add(const Duration(hours: 1)),
      if (_values['drive'] case final Map quota)
        if (_date(quota['at']) case final at?) at.add(const Duration(hours: 1)),
    ].where((at) => at.isAfter(now)).toList()..sort();
    if (deadlines.isEmpty) return;
    _expiryTimer = Timer(deadlines.first.difference(now), () {
      if (_closed) return;
      _changed();
      _scheduleExpiry();
    });
  }

  AdminObservation22? observation(String section, String slot) {
    if (!available || _authorityDenied || _binding != _current) return null;
    final sections = _values['approved'];
    final group = sections is Map ? sections[section] : null;
    final raw = group is Map ? group[slot] : null;
    final value = AdminObservation22.fromCache(raw, section, slot, clock());
    if (_values['overviewMode'] == 'legacy' && section != 'backups' &&
        value?.problem(slot) != true) {
      return null;
    }
    return value;
  }
  bool _uncertain(String section, String slot) {
    final sections = _values['approved'];
    final group = sections is Map ? sections[section] : null;
    final raw = group is Map ? group[slot] : null;
    return raw is Map && (raw['uncertain'] == true ||
        _values['overviewMode'] == 'legacy' && section != 'backups');
  }
  bool _approvedProblem(String section) => (adminSlots22[section] ?? const <AdminSlot22>[])
      .any((v) => observation(section, v.id)?.problem(v.id) == true);

  void _mergeApproved(AdminObservationMap22 incoming, {bool details = false, Set<String> skip = const {}}) {
    final oldGroups = _values['approved'];
    final next = oldGroups is Map ? Map<String,dynamic>.from(oldGroups) : <String,dynamic>{};
    for (final section in admin22Sections) {
      final id = section.$1;
      if (skip.contains(id) || details && !incoming.containsKey(id)) continue;
      final previous = next[id];
      final group = details && previous is Map ? Map<String,dynamic>.from(previous) : <String,dynamic>{};
      for (final slot in adminSlots22[id]!) {
        if (details && !(incoming[id]?.containsKey(slot.id) ?? false)) continue;
        final old = observation(id, slot.id), value = incoming[id]?[slot.id];
        final accepted = value != null && value.validFor(id, slot.id, clock()) &&
            (old == null || !value.freshnessAt.isBefore(old.freshnessAt));
        final scopedClear = accepted && old != null && value.resolvedWithinCoverage &&
            value.scope == old.scope && value.coverage == old.coverage;
        final decisive = accepted && (value.state == 'verified' || value.state == 'problem') &&
            (!AdminObservation22.alertSlots.contains(slot.id) || old?.coverage == null ||
              value.coverage == old?.coverage || value.problem(slot.id)) &&
            (!AdminObservation22.quotaSlots.contains(slot.id) ||
              value.problem(slot.id) || value.resourceColor(slot.id) == 'healthy' &&
                value.reason != 'DRIVE_QUOTA_UNAVAILABLE');
        if (accepted && (old == null || decisive || scopedClear || !old.problem(slot.id))) {
          group[slot.id] = value.toCache();
        } else if (old != null) {
          group[slot.id] = {...old.toCache(), 'uncertain': true};
        }
      }
      next[id] = group;
    }
    _values['approved'] = next;
  }

  Future<T> withV1Details<T>(Future<T> Function() read) async {
    final identity = _current;
    await restoreCached();
    final fence = _authorityFence;
    if (!_active(identity)) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    if (!v1DetailsAvailable) throw AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
    try {
      final result = await read();
      if (!_active(identity) || fence != _authorityFence || !v1DetailsAvailable) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      return result;
    } catch (error) {
      if (fence == _authorityFence) await _denied(identity, error);
      rethrow;
    }
  }

  Future<void> observeV1Details(AdminObservationMap22 values) async {
    final identity = _current;
    if (!v1DetailsAvailable) return;
    for (final id in values.keys) { _detailVersions[id] = ++_observationsVersion; }
    _mergeApproved(values, details: true);
    _scheduleExpiry();
    _changed();
    await _save(identity);
  }

  String? metricProvenance(String section, String slot) {
    final approved = observation(section, slot);
    if (approved != null) return approved.provenance();
    if (metric(section, slot) == null) return null;
    if (section == 'server' && slot == 'drive') {
      final raw = _values['drive'];
      return 'Google Drive · квота аккаунта · ${raw is Map ? raw['at'] ?? 'давность неизвестна' : 'давность неизвестна'}';
    }
    if (section == 'backups') return 'P22 · независимый журнал копий · ${_values['backupAt'] ?? 'давность неизвестна'}';
    return null;
  }
  String? metricColor(String section, String slot) {
    final value = observation(section, slot);
    if (value != null) {
      if (value.problem(slot)) return value.resourceColor(slot) ?? 'problem';
      if (_uncertain(section, slot) || !value.complete(slot, clock())) return 'unknown';
      return value.resourceColor(slot);
    }
    if (section == 'server' && slot == 'drive' && available && _binding == _current) {
      final raw = _values['drive'];
      if (raw is Map) {
        final used = BigInt.tryParse('${raw['used']}'), limit = BigInt.tryParse('${raw['limit']}');
        if (used != null && limit != null && limit > BigInt.zero) {
          if (used * BigInt.from(100) >= limit * BigInt.from(95)) return 'problem';
          if (used * BigInt.from(100) >= limit * BigInt.from(80)) return 'warning';
          return _fresh(_date(raw['at'])) ? 'healthy' : 'unknown';
        }
      }
    }
    return null;
  }

  String sectionState(String id) {
    if (!available || _binding != _current || _authorityDenied) return 'unknown';
    if (sectionProblem(id)) return 'problem';
    if (!overviewFresh) return 'unknown';
    final slots = adminSlots22[id] ?? const <AdminSlot22>[];
    // These error-based sections have an explicitly approved decisive count.
    final decisive = switch (id) {
      'publications' => const ['publicationErrors', 'showcaseErrors'],
      'catalog' => const ['catalogErrors'],
      'operations' => const ['activeIncidents'],
      'users' => const ['iamErrors'],
      _ => slots.where((v) => v.id != 'vip' && v.id != 'vipNew').map((v) => v.id).toList(),
    };
    return decisive.isNotEmpty && decisive.every((slot) => !_uncertain(id, slot) &&
      observation(id, slot)?.complete(slot, clock()) == true) ? 'healthy' : 'unknown';
  }

  String? metric(String section, String slot) {
    if (!available || _binding != _current || _authorityDenied) return null;
    final approved = observation(section, slot);
    if (approved != null) {
      if ((slot == 'vip' || slot == 'vipNew') && approved.value == null) return 'Не подключено';
      return approved.display(slot, clock(), uncertain: _uncertain(section, slot));
    }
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
        'integrity' => _values['lastIntegrity'],
        'lastRestoreTest' => _values['lastRestoreTest'],
        'lastRealRecovery' => _values['lastRecovery'],
        _ => null,
      };
      if (value is String) return '$prefix$value';
    }
    return null;
  }

  bool sectionProblem(String id) =>
      (id == 'server' && (driveProblem || maintenanceOverdue)) || (id == 'backups' && backupProblem) ||
      _approvedProblem(id);

  /// The startup and identity-change hook must call this method, not refresh.
  /// It is safe offline and reads only the existing account-scoped SQLite row.
  Future<void> restoreCached() async {
    updateIdentity();
    final identity = _current;
    if (_active(identity)) await _restore(identity);
  }

  Future<void> _restore((String?, int) identity) {
    if (_restored) return Future.value();
    final prior = _restorePending;
    if (prior != null) return prior;
    final task = _loadCache(identity);
    _restorePending = task;
    return task.whenComplete(() {
      if (identical(_restorePending, task)) _restorePending = null;
    });
  }

  Future<void> _loadCache((String?, int) identity) async {
    final fence = _authorityFence;
    final rows = await client.db.query('app_settings',
      where: 'name=?', whereArgs: [_key(identity)]);
    if (!_active(identity) || fence != _authorityFence) return;
    if (rows.isNotEmpty) {
      try {
        final raw = jsonDecode(rows.single['value'] as String);
        if (raw is Map<String, dynamic>) {
          _values = raw;
          _authorityDenied = raw['authorityDenied'] == true;
          if (_authorityDenied) {
            _values = {'authorityDenied': true};
          } else if (readApprovedOverview == null && raw['overviewMode'] == 'v1') {
            _values = {
              'overviewMode': 'legacy',
              if (raw.containsKey('approved')) 'approved': raw['approved'],
            };
          }
        }
      } catch (_) {
        // Corrupt local observations never become verified metrics.
      }
    }
    _restored = true;
    _scheduleExpiry();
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
    _values = {'authorityDenied': true};
    _expiryTimer?.cancel();
    _overview = null;
    _backups = null;
    _overviewAt = null;
    _backupsAt = null;
    _changed();
    await _save(identity);
    return true;
  }

  Future<void> _observeOverview(P22AdminOverview? value, P22ApprovedOverview22? approved,
      (String?, int) identity, int version, int backupFence) async {
    if (!_active(identity)) return;
    _overview = value;
    _overviewAt = clock();
    _values['overviewSuccessAt'] = clock().toIso8601String();
    _values['overviewMode'] = approved == null ? 'legacy' : 'v1';
    _values.remove('overviewFailed');
    _values.remove('maintenance');
    _values.remove('authorityDenied');
    if (approved != null) {
      _mergeApproved(approved.observations, skip: {
        for (final entry in _detailVersions.entries) if (entry.value > version) entry.key,
        if (backupFence != _backupFence) 'backups',
      });
      _values.remove('driveProblem');
      _values.remove('drive');
      _values.remove('recoveryAlert');
      _values.remove('backupFailure');
    }
    final quota = value?.driveQuota;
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
    _scheduleExpiry();
    _changed();
    await _save(identity);
  }

  Future<void> observeBackup(P22BackupOverview value, {AdminObservationMap22? observations}) async {
    updateIdentity();
    final identity = _current;
    if (!_active(identity) || _authorityDenied) return;
    final fence = ++_backupFence, authority = _authorityFence;
    await _restore(identity);
    if (!_active(identity) || fence != _backupFence || authority != _authorityFence) return;
    await _storeBackup(value, identity, observations);
  }

  Future<void> _storeBackup(P22BackupOverview value, (String?, int) identity,
      AdminObservationMap22? observations) async {
    if (!_active(identity) || _authorityDenied) return;
    _backups = value;
    _backupsAt = clock();
    if (observations != null) {
      _mergeApproved(observations, details: true);
      _values.remove('recoveryAlert');
      _values.remove('backupFailure');
      _scheduleExpiry();
      _changed();
      await _save(identity);
      return;
    }
    _values['backupAt'] = clock().toIso8601String();
    _values['recoveryAlert'] = value.recoveryAlert;
    _values['lastRecovery'] = switch (value.lastRecovery) {
      'PASS' => 'Подтверждено оператором',
      'FAIL' => 'Ошибка',
      'NOT_PERFORMED' => 'Не выполнялось',
      _ => null,
    };
    final records = [...value.items]..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final latest = records.isEmpty ? null : records.first;
    _values['lastBackup'] = latest?.createdAt.toLocal().toString();
    String? result(String? status) => switch (status) {
      'PASS' => 'Подтверждено', 'FAIL' => 'Ошибка', 'RUNNING' => 'Проверяется', _ => null,
    };
    // Integrity is about the displayed latest archive. The existing DTO lacks
    // check timestamps; never use archive creation as a restore-test timestamp.
    _values['lastIntegrity'] = latest == null ? null : result(latest.integrity);
    _values['lastRestoreTest'] = latest == null || latest.restore == null ? null :
      '${result(latest.restore)} · последняя копия; время теста неизвестно';
    if (latest?.integrity == 'FAIL' || latest?.restore == 'FAIL') {
      _values['backupFailure'] = true;
    } else if (latest?.integrity == 'PASS' && latest?.restore == 'PASS') {
      _values['backupFailure'] = false;
    }
    final unseen = [...value.unacknowledged]..sort((a, b) => b.at.compareTo(a.at));
    if (unseen.isNotEmpty && unseen.first.status == value.lastRecovery) {
      // This is explicitly the most recent *unseen* event, not an assertion
      // that the list is the complete recovery history.
      _values['lastRecovery'] = '${_values['lastRecovery'] ?? 'Неизвестно'} · непросмотренное: ${unseen.first.at.toLocal()}';
    }
    _scheduleExpiry();
    _changed();
    await _save(identity);
  }

  /// Entry-only logical refresh; force is reserved for an explicit user action.
  Future<void> enterManagement() => refresh();

  Future<void> refresh({bool force = false}) {
    updateIdentity();
    if (!available) return Future.value();
    final prior = _pending;
    if (prior != null) return prior;
    final identity = _current;
    final task = _refresh(identity, force: force);
    _pending = task;
    return task.whenComplete(() {
      if (identical(_pending, task)) {
        _pending = null;
        _changed();
      }
    });
  }

  Future<void> _refresh((String?, int) identity, {required bool force}) async {
    await _restore(identity);
    if (!_active(identity) || (_authorityDenied && !force)) return;
    if (!force && overviewFresh) return;
    final lastAttempt = lastAttemptAt;
    if (!force && lastAttempt != null && !lastAttempt.isAfter(clock()) &&
        clock().difference(lastAttempt) < failedAttemptInterval) {
      return;
    }
    final authority = _authorityFence;
    final version = _observationsVersion, backupFence = _backupFence;
    _values['overviewAttemptAt'] = clock().toIso8601String();
    _values['overviewFailed'] = true;
    await _save(identity); // durable before dispatch, including restart after failure
    if (!_active(identity) || authority != _authorityFence) return;
    _changed();
    var legacy = false;
    try {
      final reader = readApprovedOverview;
      P22ApprovedOverview22? read;
      if (reader != null) {
        try { read = await reader(); }
        on AlchemistFailure catch (failure) {
          if (failure.status != 404 || failure.code != 'NOT_FOUND') rethrow;
        }
      }
      if (!_active(identity) || authority != _authorityFence) return;
      legacy = read == null;
      final overview = legacy ? await client.adminOverview() : null;
      if (!_active(identity) || authority != _authorityFence) return;
      _authorityDenied = false;
      await _observeOverview(overview, read, identity, version, backupFence);
    } catch (error) {
      if (await _denied(identity, error)) return;
      if (_active(identity) && authority == _authorityFence && error is P22MaintenanceFailure) {
        _values['maintenance'] = error.toCache();
        _scheduleExpiry();
        _changed();
        await _save(identity);
      }
      return; // failure is not a reason to wake a second protected endpoint
    }
    if (!_active(identity) || _authorityDenied) return;
    // The future unified response includes its backup indicators. The present
    // legacy P22 overview needs one separate list call on this logical refresh.
    if (legacy && (force || !_fresh(_backupsAt ?? _date(_values['backupAt'])))) {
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
    await restoreCached();
    if (!_active(identity) || _authorityDenied) return null;
    if (_fresh(_overviewAt)) return _overview;
    // A persisted summary can be displayed without waking the server.
    return null;
  }

  Future<P22BackupOverview> backupForDetails({bool force = false}) async {
    updateIdentity();
    final identity = _current;
    if (!_active(identity)) throw AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
    await _restore(identity);
    final inFlight = _pending;
    if (inFlight != null) await inFlight;
    if (!_active(identity)) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    if (_authorityDenied) {
      throw AlchemistFailure.server(403, 'ADMIN_SCOPE_DENIED');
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
      final readback = await client.backupReadback();
      final latest = readback.overview;
      if (!_active(identity) || authority != _authorityFence || _authorityDenied) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      if (fence != _backupFence) {
        final current = _backups;
        if (current != null) return current;
        throw const FormatException('P22_ADMIN_STALE_READBACK');
      }
      await _storeBackup(latest, identity, readback.observations);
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
    _expiryTimer?.cancel();
    super.dispose();
  }
}
