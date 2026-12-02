/// View-model slots for the approved ADM layout (29.11 + 01.12.2026).
/// These are UI semantics, NOT a new server wire contract. The legacy adapter
/// below exposes only measurements with matching meaning; Codex must bind the
/// remaining slots to the reviewed P22 aggregate contract.
typedef AdminSlot22 = ({String id, String label});

const admin22Sections = [
  ('publications', 'Публикации и витрина'),
  ('catalog', 'Каталог и материалы'),
  ('statistics', 'Статистика и оценки'),
  ('operations', 'Операции и диагностика'),
  ('server', 'Состояние сервера и лимиты'),
  ('users', 'Пользователи и доступ'),
  ('backups', 'Резервные копии'),
];

const Map<String, List<AdminSlot22>> adminSlots22 = {
  'publications': [
    (id: 'activePublications', label: 'Активные'),
    (id: 'scheduledPublications', label: 'Запланированные'),
    (id: 'drafts', label: 'Черновики'),
    (id: 'publicationErrors', label: 'Ошибки публикаций'),
    (id: 'showcaseErrors', label: 'Ошибки карусели'),
  ],
  'catalog': [
    (id: 'programs', label: 'Программы'),
    (id: 'drafts', label: 'Черновики'),
    (id: 'catalogErrors', label: 'Ошибки каталога'),
    (id: 'lastIntegrityCheck', label: 'Проверка целостности'),
  ],
  'statistics': [
    (id: 'confirmedProgramInstalls', label: 'Установки программ'),
    (id: 'receivedRatings', label: 'Полученные оценки'),
    (id: 'unseenContactTransitions', label: 'Новые переходы к записи'),
  ],
  'operations': [
    (id: 'queued', label: 'Серверная очередь'),
    (id: 'running', label: 'Выполняются'),
    (id: 'activeIncidents', label: 'Активные инциденты'),
  ],
  'server': [
    (id: 'apiAvailability', label: 'API'),
    (id: 'databaseAvailability', label: 'БД'),
    (id: 'storageAvailability', label: 'Storage'),
    (id: 'costs', label: 'Расходы'),
    (id: 'kv', label: 'KV'),
    (id: 'drive', label: 'Google Drive'),
    (id: 'resourceLimits', label: 'Ресурсные лимиты'),
  ],
  'users': [
    (id: 'registeredAccounts', label: 'Аккаунты'),
    (id: 'newAccounts48h', label: 'Новые за 48 ч'),
    (id: 'vip', label: 'VIP'),
    (id: 'vipNew', label: 'Новые VIP'),
    (id: 'iamErrors', label: 'Ошибки идентификации и прав'),
  ],
  'backups': [
    (id: 'lastBackup', label: 'Последняя копия'),
    (id: 'integrity', label: 'Целостность'),
    (id: 'lastRestoreTest', label: 'Последний тест восстановления'),
    (id: 'lastRealRecovery', label: 'Последнее аварийное восстановление'),
  ],
};

Map? adminSection22(Map? overview, String id) {
  final sections = overview?['sections'];
  if (sections is! List) return null;
  final matches = sections.where((v) => v is Map && v['id'] == id);
  return matches.length == 1 ? matches.single as Map : null;
}

bool adminOverviewFresh22(Map? overview, DateTime now) {
  final raw = overview?['updatedAt'];
  final at = raw is String ? DateTime.tryParse(raw) : null;
  return at != null &&
      !at.isAfter(now) &&
      now.difference(at) < const Duration(hours: 1);
}

/// Only the legacy QUEUED/WAITING count has the approved operational meaning.
/// In particular: published is NOT distinct programs, feedback rows are NOT
/// ratings, identities are NOT canonical accounts, restore receipts are NOT
/// independently verified recovery. Do not populate those slots by guesswork.
Map? adminSlotMetric22(String sectionId, String slotId, Map? section) {
  final metrics = section?['metrics'];
  if (metrics is! Map) return null;
  if (sectionId == 'operations' && slotId == 'queued') {
    final raw = metrics['queued'];
    if (raw is Map &&
        raw['state'] == 'verified' &&
        raw['value'] is int &&
        raw['value'] >= 0) {
      return raw;
    }
  }
  return null;
}

bool adminKnownProblem22(Map? section) {
  if (section?['state'] == 'problem') return true;
  final metrics = section?['metrics'];
  return metrics is Map &&
      metrics.values.any((m) => m is Map && m['state'] == 'problem');
}

/// Missing approved measurements prevent a green section. Known legacy
/// problems still remain red even if the cached observation is stale.
String adminApprovedState22(String id, Map? section, {required bool stale}) =>
    adminObservationState22(
      id,
      {for (final slot in adminSlots22[id] ?? const <AdminSlot22>[])
        slot.id: ?adminSlotMetric22(id, slot.id, section)},
      stale: stale,
      knownProblem: adminKnownProblem22(section),
    );

/// The argument is the local presentation model, never a raw RPC response.
/// Only an integration adapter may supply verified observations for new slots.
String adminObservationState22(
  String id,
  Map<String, Map> observations, {
  required bool stale,
  bool knownProblem = false,
}) {
  if (knownProblem || observations.values.any((m) => m['state'] == 'problem')) {
    return 'problem';
  }
  const alertSlots = {
    'publicationErrors', 'showcaseErrors', 'catalogErrors',
    'unseenContactTransitions', 'activeIncidents', 'iamErrors',
  };
  for (final entry in observations.entries) {
    final m = entry.value;
    if (m['state'] != 'verified') continue;
    final value = m['value'];
    if (alertSlots.contains(entry.key) && value is num && value > 0) {
      return 'problem';
    }
    if (id == 'server' && value is Map &&
        value['used'] is num && value['limit'] is num &&
        adminResourceAlert22(value['used'] as num, value['limit'] as num)) {
      return 'problem';
    }
  }
  final slots = adminSlots22[id] ?? const <AdminSlot22>[];
  if (stale || slots.isEmpty ||
      slots.where((s) => s.id != 'vip' && s.id != 'vipNew').any((s) =>
        observations[s.id]?['state'] != 'verified' ||
        observations[s.id]?['value'] == null,
      )) {
    return 'unknown';
  }
  return 'healthy';
}

/// Shared quota presentation rule, ready for the verified provider adapter.
/// No denominator is assumed, including KV. Distinct from section severity.
String adminResourceColor22(num? used, num? limit) {
  if (used == null || limit == null || !used.isFinite || !limit.isFinite ||
      used < 0 || limit <= 0) {
    return 'unknown';
  }
  final fraction = used / limit;
  if (fraction >= .95) return 'problem';
  if (fraction >= .8) return 'warning';
  return 'healthy';
}

bool adminResourceAlert22(num? used, num? limit) {
  final state = adminResourceColor22(used, limit);
  return state == 'problem' || state == 'warning';
}


/// Local, validated presentation observation, not an RPC or SQL schema.
/// The central authorized adapter is responsible for matching each slot's
/// approved meaning and coverage before constructing an observation.
class AdminObservation22 {
  AdminObservation22({
    required this.state,
    required this.value,
    required this.source,
    required this.scope,
    required this.observedAt,
    this.period,
    this.unit,
    this.reason,
    this.coverage,
    this.quality,
    this.sampledAt,
    this.resolvedWithinCoverage = false,
  });

  final String state, source, scope;
  final Object? value;
  final DateTime observedAt;
  final DateTime? sampledAt;
  final String? period, unit, reason, coverage, quality;
  final bool resolvedWithinCoverage;

  DateTime get freshnessAt => sampledAt ?? observedAt;
  bool get partial => reason == 'CATALOG_PROGRAMS_PARTIAL';

  static const countSlots = {
    'activePublications', 'scheduledPublications', 'drafts', 'publicationErrors',
    'showcaseErrors', 'programs', 'catalogErrors', 'confirmedProgramInstalls',
    'receivedRatings', 'unseenContactTransitions', 'queued', 'running',
    'activeIncidents', 'registeredAccounts', 'newAccounts48h', 'vip', 'vipNew',
    'iamErrors',
  };
  static const alertSlots = {
    'publicationErrors', 'showcaseErrors', 'catalogErrors',
    'unseenContactTransitions', 'activeIncidents', 'iamErrors',
  };
  static const quotaSlots = {'kv', 'drive', 'resourceLimits', 'costs'};
  static const backupSlots = {'lastBackup', 'integrity', 'lastRestoreTest', 'lastRealRecovery'};

  static BigInt? amount(Object? raw) {
    if (raw is int && raw >= 0) return BigInt.from(raw);
    if (raw is String && RegExp(r'^(0|[1-9][0-9]{0,39})$').hasMatch(raw)) {
      return BigInt.tryParse(raw);
    }
    return null;
  }

  bool validFor(String section, String slot, DateTime now) {
    if (!(adminSlots22[section]?.any((v) => v.id == slot) ?? false) ||
        !const {'verified', 'unknown', 'estimated', 'problem'}.contains(state) ||
        source.trim().isEmpty || source.length > 120 ||
        scope.trim().isEmpty || scope.length > 160 ||
        observedAt.isAfter(now.add(const Duration(minutes: 1))) ||
        freshnessAt.isAfter(now.add(const Duration(minutes: 1))) ||
        (resolvedWithinCoverage && (coverage == null || value != null || state != 'unknown'))) {
      return false;
    }
    if (value == null) return state != 'verified';
    if (countSlots.contains(slot)) return value is int && (value as int) >= 0;
    if (quotaSlots.contains(slot)) {
      final raw = value;
      if (raw is! Map || amount(raw['used']) == null || unit == null ||
          unit!.trim().isEmpty || !raw.containsKey('limit')) {
        return false;
      }
      final limit = amount(raw['limit']);
      return raw['limit'] == null || (limit != null && limit > BigInt.zero);
    }
    if (backupSlots.contains(slot) && value is Map) {
      return validBackup22(slot, value as Map, freshnessAt);
    }
    return value is String && (value as String).trim().isNotEmpty &&
        (value as String).length <= 320;
  }

  bool fresh(String slot, DateTime now) {
    final window = slot == 'costs' ? const Duration(hours: 24) : const Duration(hours: 1);
    return !freshnessAt.isAfter(now) && now.difference(freshnessAt) < window;
  }

  String? resourceColor(String slot) {
    final raw = value;
    if (!quotaSlots.contains(slot) ||
        (state != 'verified' && state != 'problem') || raw is! Map) { return null; }
    final used = amount(raw['used']), limit = amount(raw['limit']);
    if (used == null || limit == null || limit <= BigInt.zero) return 'unknown';
    if (used * BigInt.from(100) >= limit * BigInt.from(95)) return 'problem';
    if (used * BigInt.from(100) >= limit * BigInt.from(80)) return 'warning';
    return 'healthy';
  }

  bool problem(String slot) => state == 'problem' ||
      (state == 'verified' && alertSlots.contains(slot) &&
          value is int && (value as int) > 0) ||
      const {'warning', 'problem'}.contains(resourceColor(slot));

  bool complete(String slot, DateTime now) =>
      state == 'verified' && value != null && !partial && fresh(slot, now) &&
      (!quotaSlots.contains(slot) || resourceColor(slot) != 'unknown' && reason != 'DRIVE_QUOTA_UNAVAILABLE');

  String display(String slot, DateTime now, {bool uncertain = false}) {
    final raw = value;
    String label;
    if (raw is Map && quotaSlots.contains(slot)) {
      final used = amount(raw['used']), limit = amount(raw['limit']);
      label = limit == null || limit <= BigInt.zero
          ? '$used ${unit ?? ''} · лимит неизвестен'
          : '${used! * BigInt.from(100) ~/ limit}% · $used / $limit ${unit ?? ''}';
    } else if (raw is Map && backupSlots.contains(slot)) {
      String shownDate(int time) => DateTime.fromMillisecondsSinceEpoch(time, isUtc: true).toLocal().toString();
      final status = switch (raw['status']) {
        'VERIFIED_COPY' => 'Подтверждена',
        'PASS' => 'Подтверждено',
        'FAIL' => 'Ошибка',
        'RUNNING' => 'Проверяется',
        'NOT_PERFORMED' => 'Не выполнялось',
        _ => 'Нет подтверждения',
      };
      final previous = raw['lastPass'];
      label = [status, if (raw['at'] case final int time) shownDate(time),
        if (previous is Map && raw['status'] != 'PASS')
          'Последний PASS ${shownDate(previous['at'] as int)}',
        if (raw['unseen'] == true) 'Есть непросмотренное событие',
      ].join(' · ');
    } else {
      label = raw?.toString() ?? 'Нет данных';
    }
    final prefix = uncertain || !fresh(slot, now) || reason == 'DRIVE_QUOTA_UNAVAILABLE' && raw != null ? 'Устарело · ' :
        state == 'estimated' ? 'Оценка · ' :
        state == 'unknown' && raw != null ? 'Не подтверждено · ' : '';
    return '$prefix$label${partial ? ' · неполный охват' : ''}';
  }

  String provenance() => [
    source, scope, ?coverage, ?quality, ?period,
    observedAt.toLocal().toString(),
    if (sampledAt case final sample?) 'Сверено ${sample.toLocal()}',
    ?reason,
  ].join(' · ');

  Map<String, dynamic> toCache() => {
    'state': state, 'value': value, 'source': source, 'scope': scope,
    'observedAt': observedAt.toUtc().toIso8601String(),
    'period': period, 'unit': unit, 'reason': reason,
    'coverage': coverage, 'quality': quality, 'sampledAt': sampledAt?.toUtc().toIso8601String(),
    'resolvedWithinCoverage': resolvedWithinCoverage,
  };

  static AdminObservation22? fromCache(Object? raw, String section, String slot, DateTime now) {
    if (raw is! Map || raw['state'] is! String || raw['source'] is! String ||
        raw['scope'] is! String || raw['observedAt'] is! String ||
        ['period', 'unit', 'reason', 'coverage', 'quality', 'sampledAt']
            .any((k) => raw[k] != null && raw[k] is! String) ||
        (raw['resolvedWithinCoverage'] != null && raw['resolvedWithinCoverage'] is! bool)) {
      return null;
    }
    final at = DateTime.tryParse(raw['observedAt'] as String);
    if (at == null) return null;
    final sample = raw['sampledAt'] as String?;
    final sampledAt = sample == null ? null : DateTime.tryParse(sample);
    if (sample != null && sampledAt == null) return null;
    final result = AdminObservation22(state: raw['state'] as String,
      value: raw['value'], source: raw['source'] as String, scope: raw['scope'] as String,
      observedAt: at, period: raw['period'] as String?, unit: raw['unit'] as String?,
      reason: raw['reason'] as String?, coverage: raw['coverage'] as String?,
      quality: raw['quality'] as String?, sampledAt: sampledAt,
      resolvedWithinCoverage: raw['resolvedWithinCoverage'] == true);
    return result.validFor(section, slot, now) ? result : null;
  }
}

bool validBackup22(String slot, Map raw, DateTime sampledAt) {
  final id = RegExp(r'^backup-[a-f0-9]{64}$');
  bool time(Object? at) => at is int && at > 0 &&
      at <= sampledAt.add(const Duration(minutes: 1)).millisecondsSinceEpoch;
  bool identified(Map value) => value['backupId'] is String &&
      id.hasMatch(value['backupId'] as String) && time(value['at']);
  final status = raw['status'];
  if (slot == 'lastBackup') {
    return raw.length == 3 && status == 'VERIFIED_COPY' && identified(raw);
  }
  if (slot == 'lastRealRecovery') {
    return raw['unseen'] is bool && (status == 'NOT_PERFORMED'
        ? raw.length == 3 && raw['unseen'] == false && raw.containsKey('at') && raw['at'] == null
        : raw.length == 4 && const {'PASS', 'FAIL', 'UNKNOWN'}.contains(status) && identified(raw));
  }
  final previous = raw['lastPass'];
  return raw.keys.every(const {'backupId', 'status', 'at', 'lastPass'}.contains) &&
      const {'PASS', 'FAIL', 'RUNNING'}.contains(status) && identified(raw) &&
      (previous == null || previous is Map && previous.length == 2 && identified(previous) &&
          (previous['at'] as int) <= (raw['at'] as int));
}

typedef AdminObservationMap22 = Map<String, Map<String, AdminObservation22>>;
