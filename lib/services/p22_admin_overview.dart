import '../models/admin22_presentation.dart';

typedef P22ApprovedOverview22 = ({
  DateTime observedAt,
  AdminObservationMap22 observations,
});

const _scope = 'client:public';
const _sql = 'authoritative-sql';
const _ledger = 'verified-backup-ledger';
const _drive = 'google-drive-about';
final _label = RegExp(r'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$');

Never _invalid() => throw const FormatException('P22_ADMIN_V1_SCHEMA');

bool _exact(Map raw, Set<String> keys) =>
    raw.length == keys.length && raw.keys.every(keys.contains);

DateTime _stamp(Object? value, DateTime now) {
  final at = value is String && value.length <= 32
      ? DateTime.tryParse(value)
      : null;
  if (at == null ||
      !at.isUtc ||
      at.millisecondsSinceEpoch <= 0 ||
      at.isAfter(now.add(const Duration(minutes: 1)))) {
    _invalid();
  }
  return at;
}

bool _count(Object? value) => value is int && value >= 0 && value <= 2147483647;
bool _validLabel(Object? value) => value is String && _label.hasMatch(value);

String _period(Object? raw, DateTime at) {
  if (raw is! Map) {
    _invalid();
  }
  switch (raw['kind']) {
    case 'current':
      if (_exact(raw, {'kind'})) return 'Текущее';
    case 'since':
      if (_exact(raw, {'kind', 'from'})) {
        final from = _stamp(raw['from'], at);
        if (!from.isAfter(at)) return 'С ${from.toLocal()}';
      }
    case 'rolling':
      if (_exact(raw, {'kind', 'hours'}) &&
          const {24, 48, 168}.contains(raw['hours'])) {
        return 'Последние ${raw['hours']} ч';
      }
  }
  _invalid();
}

AdminObservation22 decodeP22AdminMetric(
  String section,
  String slot,
  Object? raw,
  DateTime now, {
  required DateTime sampledAt,
}) {
  if (raw is! Map) {
    _invalid();
  }
  const required = {
    'state',
    'quality',
    'value',
    'source',
    'scope',
    'coverage',
    'period',
    'observedAt',
  };
  const optional = {'reasonCode', 'resolvedWithinCoverage'};
  if (!required.every(raw.containsKey) ||
      raw.keys.any(
        (key) => !required.contains(key) && !optional.contains(key),
      ) ||
      raw['scope'] != _scope ||
      !_validLabel(raw['coverage']) ||
      (raw.containsKey('reasonCode') && !_validLabel(raw['reasonCode'])) ||
      (raw.containsKey('resolvedWithinCoverage') &&
          raw['resolvedWithinCoverage'] != true)) {
    _invalid();
  }

  final at = _stamp(raw['observedAt'], now);
  if (at.isAfter(sampledAt.add(const Duration(minutes: 1)))) {
    _invalid();
  }
  final state = raw['state'], source = raw['source'], quality = raw['quality'];
  final reason = raw['reasonCode'] as String?;
  final coverage = raw['coverage'] as String;
  final period = _period(raw['period'], at);
  final resolved = raw['resolvedWithinCoverage'] == true;
  Object? value = raw['value'];
  String? unit;

  if (state == 'unavailable') {
    if (value != null ||
        quality != 'unavailable' ||
        source != 'unavailable' ||
        reason == null ||
        (resolved &&
            (reason != 'INCIDENT_COVERAGE_PARTIAL' ||
                !AdminObservation22.alertSlots.contains(slot) ||
                coverage == 'p22'))) {
      _invalid();
    }
  } else {
    final expected = section == 'backups'
        ? _ledger
        : slot == 'drive'
        ? _drive
        : _sql;
    if (quality != 'verified' ||
        source != expected ||
        resolved ||
        (state != 'verified' && state != 'problem')) {
      _invalid();
    }
    var problem = false;
    if (AdminObservation22.countSlots.contains(slot)) {
      if (!_count(value)) {
        _invalid();
      }
      problem =
          AdminObservation22.alertSlots.contains(slot) && (value as int) > 0;
    } else if (slot == 'drive') {
      if (value is! Map ||
          !_exact(value, {'usedBytes', 'limitBytes'}) ||
          value['usedBytes'] is! String ||
          AdminObservation22.amount(value['usedBytes']) == null ||
          (value['limitBytes'] != null &&
              (value['limitBytes'] is! String ||
                  AdminObservation22.amount(value['limitBytes']) == null)) ||
          coverage != 'provider-account-quota') {
        _invalid();
      }
      final used = AdminObservation22.amount(value['usedBytes'])!;
      final limit = AdminObservation22.amount(value['limitBytes']);
      problem =
          limit != null &&
          limit > BigInt.zero &&
          used * BigInt.from(100) >= limit * BigInt.from(80);
      unit = 'байт';
      value = {
        'used': used.toString(),
        'limit': limit != null && limit > BigInt.zero ? limit.toString() : null,
      };
    } else if (section == 'backups') {
      if (value is! Map ||
          !validBackup22(slot, value, sampledAt) ||
          coverage != 'p22-private-backup' ||
          (value['at'] != null && value['at'] != at.millisecondsSinceEpoch)) {
        _invalid();
      }
      problem = value['status'] == 'FAIL' || value['unseen'] == true;
    } else if (slot == 'lastIntegrityCheck') {
      _stamp(value, now);
    } else if (const {
      'apiAvailability',
      'databaseAvailability',
      'storageAvailability',
    }.contains(slot)) {
      if (value != 'AVAILABLE') {
        _invalid();
      }
      value = 'Доступно';
    } else {
      _invalid(); // no additional provider observations in this contract
    }
    if (problem != (state == 'problem')) {
      _invalid();
    }
  }
  final result = AdminObservation22(
    state: state == 'unavailable' ? 'unknown' : state as String,
    value: value,
    source: source as String,
    scope: _scope,
    observedAt: at,
    sampledAt: section == 'backups' && value != null ? sampledAt : null,
    period: period,
    unit: unit,
    reason: reason,
    coverage: coverage,
    quality: quality as String,
    resolvedWithinCoverage: resolved,
  );
  if (!result.validFor(section, slot, now)) {
    _invalid();
  }
  return result;
}

P22ApprovedOverview22 decodeP22AdminOverview(Map raw, DateTime now) {
  if (!_exact(raw, {
        'schemaVersion',
        'source',
        'scope',
        'observedAt',
        'updatedAt',
        'coverageSince',
        'catalogRevision',
        'pendingCatalogProjectionEvents',
        'sections',
      }) ||
      raw['schemaVersion'] != 1 ||
      raw['source'] != _sql ||
      raw['scope'] != _scope ||
      !_count(raw['pendingCatalogProjectionEvents']) ||
      !raw.containsKey('catalogRevision') ||
      (raw['catalogRevision'] != null &&
          (!_count(raw['catalogRevision']) || raw['catalogRevision'] == 0)) ||
      raw['sections'] is! List ||
      (raw['sections'] as List).length != admin22Sections.length) {
    _invalid();
  }
  final at = _stamp(raw['observedAt'], now);
  if (_stamp(raw['updatedAt'], now) != at ||
      _stamp(raw['coverageSince'], now).isAfter(at)) {
    _invalid();
  }
  final sections = <String, Map<String, AdminObservation22>>{};
  for (final section in raw['sections'] as List) {
    if (section is! Map ||
        !_exact(section, {'id', 'state', 'metrics'}) ||
        section['id'] is! String ||
        !const {'healthy', 'unknown', 'problem'}.contains(section['state']) ||
        section['metrics'] is! Map) {
      _invalid();
    }
    final id = section['id'] as String;
    final slots = adminSlots22[id], metrics = section['metrics'] as Map;
    if (slots == null ||
        sections.containsKey(id) ||
        !_exact(metrics, slots.map((slot) => slot.id).toSet())) {
      _invalid();
    }
    sections[id] = {
      for (final slot in slots)
        slot.id: decodeP22AdminMetric(
          id,
          slot.id,
          metrics[slot.id],
          now,
          sampledAt: at,
        ),
    };
    final values = sections[id]!.values;
    if ((section['state'] == 'problem') !=
            values.any((m) => m.state == 'problem') ||
        (section['state'] == 'healthy' &&
            values.any((m) => m.state != 'verified'))) {
      _invalid();
    }
  }
  return (observedAt: at, observations: sections);
}

AdminObservationMap22 decodeP22BackupObservations(Object? raw, DateTime now) {
  if (raw is! Map ||
      !_exact(raw, {'observedAt', 'metrics'}) ||
      raw['metrics'] is! Map) {
    _invalid();
  }
  final at = _stamp(raw['observedAt'], now);
  final metrics = raw['metrics'] as Map;
  if (!_exact(metrics, AdminObservation22.backupSlots)) {
    _invalid();
  }
  return {
    'backups': {
      for (final slot in AdminObservation22.backupSlots)
        slot: _backupMetric(slot, metrics[slot], at),
    },
  };
}

AdminObservation22 _backupMetric(
  String slot,
  Object? entry,
  DateTime sampledAt,
) {
  if (entry != null &&
      (entry is! Map || !validBackup22(slot, entry, sampledAt))) {
    _invalid();
  }
  final data = entry as Map?;
  final event = data?['at'] as int?;
  return AdminObservation22(
    state: data == null
        ? 'unknown'
        : data['status'] == 'FAIL' || data['unseen'] == true
        ? 'problem'
        : 'verified',
    value: data,
    source: data == null ? 'unavailable' : _ledger,
    scope: _scope,
    coverage: 'p22-private-backup',
    quality: data == null ? 'unavailable' : 'verified',
    observedAt: event == null
        ? sampledAt
        : DateTime.fromMillisecondsSinceEpoch(event, isUtc: true),
    sampledAt: sampledAt,
    reason: data == null ? 'BACKUP_OBSERVATION_UNAVAILABLE' : null,
  );
}
