import 'dart:convert';

import 'alchemist_errors.dart';
import 'diary_api.dart';

/// The planned maintenance contract is separate from generic provider 503s.
class P22MaintenanceFailure extends AlchemistFailure {
  const P22MaintenanceFailure(this.retryAtMs, {this.observedAtMs,
    this.mode, this.updateId, this.startedAt, this.plannedEndAt})
    : super(
        'Технические работы. Данные сохранены; повтор после проверки.',
        503,
        'P22_MAINTENANCE',
        DiaryFailure.network,
        true,
      );

  final int retryAtMs;
  final int? observedAtMs;
  final String? mode, updateId;
  final DateTime? startedAt, plannedEndAt;

  Map<String, dynamic> toCache() => {
    'retryAtMs': retryAtMs,
    if (observedAtMs != null) 'observedAtMs': observedAtMs,
    if (mode != null) 'mode': mode,
    if (updateId != null) 'updateId': updateId,
    if (startedAt != null) 'startedAt': startedAt!.toIso8601String(),
    if (plannedEndAt != null) 'plannedEndAt': plannedEndAt!.toIso8601String(),
  };

  static DateTime? _utc(Object? value) {
    if (value is! String || !RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$').hasMatch(value)) return null;
    final parsed = DateTime.tryParse(value);
    if (parsed == null || !parsed.isUtc) return null;
    final canonical = value.length == 20 ? value.replaceFirst('Z', '.000Z') : value;
    return parsed.toIso8601String() == canonical ? parsed : null;
  }

  static P22MaintenanceFailure? fromCache(Object? value) {
    if (value is String) {
      try { value = jsonDecode(value); } catch (_) { return null; }
    }
    if (value is int && value > 0 && value <= 8640000000000000) return P22MaintenanceFailure(value);
    if (value is! Map || value['retryAtMs'] is! int) return null;
    final due = value['retryAtMs'] as int;
    if (due <= 0 || due > 8640000000000000) return null;
    final observed = value['observedAtMs'];
    final observedAt = observed is int && observed > 0 && observed <= due && due - observed <= 900000 ? observed : null;
    final mode = value['mode'];
    final id = value['updateId'];
    final start = _utc(value['startedAt']), end = _utc(value['plannedEndAt']);
    return P22MaintenanceFailure(due,
      observedAtMs: observedAt,
      mode: const ['DRAINING', 'MAINTENANCE'].contains(mode) ? mode as String : null,
      updateId: id is String && RegExp(r'^[A-Za-z0-9_-]{1,64}$').hasMatch(id) ? id : null,
      startedAt: start, plannedEndAt: start != null && end != null && !end.isAfter(start) ? null : end,
    );
  }

  static P22MaintenanceFailure? fromResponse(
    DiaryResponse response,
    int nowMs,
  ) {
    if (response.status != 503) return null;
    Object? raw;
    try {
      raw = jsonDecode(response.body);
    } catch (_) {
      return null;
    }
    if (raw is! Map || raw['error'] != 'P22_MAINTENANCE') return null;
    int? valid(Object? v) => v is int && v >= 60 && v <= 900 ? v : null;
    final body = valid(raw['retryAfterSeconds']);
    final header = valid(int.tryParse(response.headers['retry-after'] ?? ''));
    // Never shorten a valid hint; reject unbounded/malformed input.
    final seconds = body == null
        ? header ?? 300
        : header == null || body >= header
        ? body
        : header;
    return fromCache({
      ...raw,
      'retryAtMs': nowMs + seconds * 1000,
      'observedAtMs': nowMs,
    });
  }
}
