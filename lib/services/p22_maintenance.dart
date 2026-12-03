import 'dart:convert';

import 'alchemist_errors.dart';
import 'diary_api.dart';

/// The planned maintenance contract is separate from generic provider 503s.
class P22MaintenanceFailure extends AlchemistFailure {
  const P22MaintenanceFailure(this.retryAtMs)
    : super(
        'Технические работы. Данные сохранены; повтор после проверки.',
        503,
        'P22_MAINTENANCE',
        DiaryFailure.network,
        true,
      );

  final int retryAtMs;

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
    return P22MaintenanceFailure(nowMs + seconds * 1000);
  }
}
