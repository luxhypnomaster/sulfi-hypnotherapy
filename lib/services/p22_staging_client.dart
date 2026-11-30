import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import '../models/session_plan.dart' show newId;
import 'alchemist_errors.dart';
import 'alchemist_http.dart';
import 'catalog_snapshot_sync.dart';
import 'diary_api.dart';

typedef P22AdminOverview = ({
  DateTime observedAt,
  int accounts,
  int blockedInstallations,
  int pendingProjectionEvents,
  int? catalogRevision,
});

enum P22TransferAction {
  admit('admit'),
  cancel('cancel'),
  openUpload('open-upload'),
  uploadOffset('upload-offset'),
  uploadChunk('upload-chunk'),
  commitUpload('commit-upload'),
  readChunk('read-chunk'),
  finishDownload('finish-download'),
  finishPackage('finish-package');

  const P22TransferAction(this.path);
  final String path;
}

/// P22 staging control plane. Device Google ID tokens are exchanged once per
/// session and never persisted. Drive OAuth credentials are server-only.
class P22StagingClient implements CatalogSnapshotTransport {
  P22StagingClient({
    required this.db,
    required this.owner,
    required this.epoch,
    required this.googleCredential,
    DiaryRequest? request,
    this.requireNetworkLease,
    DateTime Function()? clock,
  }) : _request = request ?? const AlchemistHttp().request,
       _clock = clock ?? DateTime.now;

  static const enabled = bool.fromEnvironment('SULFI_P22_CATALOG_READ');
  static const adminEnabled = bool.fromEnvironment('SULFI_P22_ADMIN_READ');
  static const transferEnabled = bool.fromEnvironment(
    'SULFI_P22_PACKAGE_MEDIA',
  );
  static const scope = 'client:public';
  static const host = 'protocol22-staging-protokol22.onreza.app';
  final Database db;
  final String? Function() owner;
  final int Function() epoch;
  final Future<String?> Function() googleCredential;
  final DiaryRequest _request;
  final Future<void> Function()? requireNetworkLease;
  final DateTime Function() _clock;
  (String, int)? _binding;
  ({String token, int expires})? _session;
  Future<({String token, int expires})>? _pending;

  void _check((String, int) binding) {
    if ((owner(), epoch()) != binding) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
  }

  Future<Map<String, dynamic>> _post(
    String route,
    Map<String, dynamic> parameters,
    String bearer,
  ) async {
    await requireNetworkLease?.call();
    final response = await _request(
      'POST',
      Uri.https(host, '/_staging/$route'),
      {'Authorization': 'Bearer $bearer', 'Content-Type': 'application/json'},
      jsonEncode(parameters),
    ).timeout(const Duration(seconds: 20));
    await requireNetworkLease?.call();
    if (response.status != 200) {
      var code = 'P22_UNAVAILABLE';
      try {
        final value = jsonDecode(response.body)['error'];
        if (value is String && RegExp(r'^[A-Z][A-Z_]{2,70}$').hasMatch(value)) {
          code = value;
        }
      } catch (_) {
        // HTML or provider details never become app diagnostics.
      }
      throw AlchemistFailure.server(response.status, code);
    }
    final body = jsonDecode(response.body);
    if (body is! Map<String, dynamic>) {
      throw const FormatException('P22_RESPONSE');
    }
    return body;
  }

  Future<({String token, int expires})> _restore((String, int) binding) async {
    final google = await googleCredential();
    _check(binding);
    if (google == null || google.isEmpty) {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    final key = 'p22-installation:${contentDigest([host, binding.$1])}';
    final installationId = await db.transaction((tx) async {
      _check(binding);
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      if (rows.isNotEmpty) return rows.single['value'] as String;
      final id = newId();
      await tx.insert('app_settings', {'name': key, 'value': id});
      return id;
    });
    _check(binding);
    final body = await _post('session/google', {
      'installationId': installationId,
      'requestId': newId(),
    }, google);
    _check(binding);
    final token = body['token'], expires = body['expiresAt'];
    final now = _clock().millisecondsSinceEpoch;
    if (token is! String ||
        !RegExp(r'^[A-Za-z0-9_.-]{1,4096}$').hasMatch(token) ||
        expires is! int ||
        expires <= now ||
        expires > now + 301000) {
      throw const FormatException('P22_SESSION');
    }
    return (token: token, expires: expires);
  }

  Future<Map<String, dynamic>> _authorized(
    String route,
    Map<String, dynamic> parameters, {
    bool retry401 = true,
  }) async {
    final account = owner();
    if (account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    final binding = (account, epoch());
    if (_binding != binding) {
      _binding = binding;
      _session = null;
      _pending = null;
    }
    var current = _session;
    if (current == null ||
        current.expires <= _clock().millisecondsSinceEpoch + 5000) {
      final attempt = _pending ??= _restore(binding);
      try {
        current = await attempt;
        _check(binding);
        _session = current;
      } finally {
        if (identical(_pending, attempt)) _pending = null;
      }
    }
    try {
      final response = await _post(route, parameters, current.token);
      _check(binding);
      return response;
    } on AlchemistFailure catch (failure) {
      _check(binding);
      if (failure.status == 401 || failure.status == 403) {
        if (identical(_session, current)) _session = null;
        if (retry401 &&
            failure.status == 401 &&
            failure.code == 'AUTH_REQUIRED') {
          return _authorized(route, parameters, retry401: false);
        }
      }
      rethrow;
    }
  }

  @override
  Future<Map<String, dynamic>> head(String requestedScope) async {
    _requireScope(requestedScope);
    final result = await _authorized('catalog/sql-head', {'scope': scope});
    if (result['source'] != 'authoritative-sql' ||
        result['head'] is! Map<String, dynamic>) {
      throw const FormatException('P22_HEAD');
    }
    return result['head'];
  }

  @override
  Future<Map<String, dynamic>> snapshot(
    String requestedScope,
    String id,
  ) async {
    _requireScope(requestedScope);
    if (!RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(id)) {
      throw const FormatException('P22_SNAPSHOT');
    }
    final result = await _authorized('catalog/snapshot', {
      'scope': scope,
      'snapshotId': id,
    });
    if (result['snapshot'] is! Map<String, dynamic>) {
      throw const FormatException('P22_SNAPSHOT');
    }
    return result['snapshot'];
  }

  Future<Map<String, dynamic>> transfer(
    P22TransferAction action,
    Map<String, dynamic> parameters,
  ) => _authorized('transfer/${action.path}', parameters);

  Future<Map<String, dynamic>> publishCommitted(
    Map<String, dynamic> snapshot, {
    required String requestId,
    required int expectedRevision,
  }) => _authorized('catalog/publish-committed', {
    'snapshot': snapshot,
    'requestId': requestId,
    'expectedRevision': expectedRevision,
  });

  Future<P22AdminOverview> adminOverview() async {
    final result = await _authorized('admin/overview', {});
    int counter(String key) {
      final value = result[key];
      if (value is! int || value < 0) {
        throw const FormatException('P22_ADMIN_OVERVIEW');
      }
      return value;
    }

    final stamp = result['observedAt'];
    final observedAt = stamp is String ? DateTime.tryParse(stamp) : null;
    if (result['source'] != 'authoritative-sql' ||
        observedAt == null ||
        !observedAt.isUtc ||
        observedAt.isAfter(_clock().add(const Duration(minutes: 1))) ||
        !result.containsKey('catalogRevision')) {
      throw const FormatException('P22_ADMIN_OVERVIEW');
    }
    return (
      observedAt: observedAt,
      accounts: counter('accounts'),
      blockedInstallations: counter('blockedInstallations'),
      pendingProjectionEvents: counter('pendingProjectionEvents'),
      catalogRevision: result['catalogRevision'] == null
          ? null
          : counter('catalogRevision'),
    );
  }

  void _requireScope(String requestedScope) {
    if (requestedScope != scope) {
      throw AlchemistFailure.server(403, 'SCOPE_DENIED');
    }
  }
}
