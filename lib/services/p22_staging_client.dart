import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import '../models/admin22_presentation.dart';
import '../models/session_plan.dart' show newId;
import 'alchemist_errors.dart';
import 'alchemist_http.dart';
import 'catalog_snapshot_sync.dart';
import 'p22_backup_commands.dart';
import 'p22_admin_overview.dart';
import 'p22_admin_commands.dart';
import 'p22_catalog_metadata.dart';
import 'p22_metadata_journal.dart';
import 'p22_maintenance.dart';
import 'p22_r1_wire.dart';
import 'gas7_passive_client.dart';
import 'diary_api.dart';

typedef P22MetadataCatalog = ({Map<String, dynamic> head, List<Map<String, dynamic>> items});
typedef P22MetadataCompletion = ({P22MetadataCatalog catalog, bool matchesReadback});

typedef P22AdminOverview = ({
  DateTime observedAt,
  int accounts,
  int blockedInstallations,
  int pendingProjectionEvents,
  int? catalogRevision,
  P22DriveQuota? driveQuota,
});

typedef P22DriveQuota = ({
  DateTime observedAt,
  BigInt usedBytes,
  BigInt? limitBytes,
});

typedef P22BackupRecord = ({
  String backupId,
  String manifestHash,
  int bytes,
  DateTime createdAt,
  bool pinned,
  String? integrity,
  String? restore,
});

typedef P22RecoveryEvent = ({String id, DateTime at, String status});

typedef P22BackupOverview = ({
  List<P22BackupRecord> items,
  bool recoveryAlert,
  String lastRecovery,
  List<P22RecoveryEvent> unacknowledged,
  Map<String, int>? policy,
});

typedef P22BackupReadback = ({P22BackupOverview overview, AdminObservationMap22? observations});
typedef P22BackupCompletion = ({P22BackupReceipt receipt, P22BackupOverview overview,
  AdminObservationMap22? observations, bool matchesReadback});

enum P22AdminDetail {
  catalog('catalog-detail'), statistics('statistics'), diagnostics('diagnostics'),
  iam('iam-detail'), lookup('iam-lookup'), contact('contact-list'), ratings('ratings-detail');

  const P22AdminDetail(this.path);
  final String path;
}

enum P22TransferAction {
  admit('admit'),
  cancel('cancel'),
  status('status'),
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

enum P22ContentAction {
  uploadPlan('upload-plan'), downloadPlan('download-plan'), courseAdmit('course-admit'),
  childAdmit('child-admit'), cascadePreview('cascade-preview'),
  prepare('prepare'), publish('publish'), install('install');
  const P22ContentAction(this.path);
  final String path;
}

enum P22ProofAction { submit, status, run }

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
    this.r1Credentials,
    this.gas7Roles,
    DateTime Function()? clock,
  }) : _request = request ?? _sendHttp,
       _clock = clock ?? DateTime.now;

  // Disabled until the actual native coordinator and joint package are admitted.
  static const r1Enabled = bool.fromEnvironment('SULFI_P22_IAM_R1');
  static const _edition = String.fromEnvironment('SULFI_EDITION');
  static String get _r1Product => switch (_edition) {
    'master' => 'MASTER', 'client' => 'CLIENT',
    _ => throw const FormatException('IAM_R1_PRODUCT_REQUIRED'),
  };
  final P22R1Credentials? r1Credentials;
  final Gas7PassiveClient? Function()? gas7Roles;
  static const gas7AuthorityEnabled = bool.fromEnvironment('SULFI_GAS7_R1');
  Gas7PassiveClient _roleClient(){
    if(!gas7AuthorityEnabled)throw AlchemistFailure.server(403,'GAS7_DISABLED');
    final gas=gas7Roles?.call();
    if(gas==null||!gas.allowed())throw AlchemistFailure.server(503,'GAS7_ROLE_BINDING_REQUIRED');
    return gas;
  }

  // B4 source-only: joint runtime/authority admission remains separate.
  static const projectionEffectsEnabled = false;
  void requireProjectionEffects() {
    if (!projectionEffectsEnabled || !r1Enabled) {
      throw AlchemistFailure.server(409,'V2_PROJECTION_EFFECT_HOLD');
    }
  }

  Future<Map<String,dynamic>> headV2(String requestedScope) async {
    requireProjectionEffects();
    _requireScope(requestedScope);
    final raw=await _authorized('catalog/sql-head',{'scope':scope,'acceptSchemaVersion':2});
    final head=raw['head'];
    if(raw['source']!='authoritative-sql'||head is! Map<String,dynamic>||
        head['schemaVersion']!=2||head['scope']!=scope) {
      throw const FormatException('V2_PROJECTION_HEAD');
    }
    return head;
  }

  Future<Map<String,dynamic>> snapshotV2(String requestedScope,String projectionId) async {
    requireProjectionEffects();
    _requireScope(requestedScope);
    if(!RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(projectionId)){
      throw const FormatException('V2_PROJECTION_ID');
    }
    final raw=await _authorized('catalog/snapshot',{
      'scope':scope,'snapshotId':projectionId,'acceptSchemaVersion':2});
    final snapshot=raw['snapshot'];
    if(raw['source']!='authoritative-sql'||snapshot is! Map<String,dynamic>||
        snapshot['schemaVersion']!=2||snapshot['scope']!=scope) {
      throw const FormatException('V2_PROJECTION_SNAPSHOT');
    }
    return snapshot;
  }

  static const filesV2Enabled = bool.fromEnvironment('SULFI_P22_FILES_V2');
  static const enabled = bool.fromEnvironment('SULFI_P22_CATALOG_READ');
  static const adminEnabled = bool.fromEnvironment('SULFI_P22_ADMIN_READ');
  static const adminV1Enabled = bool.fromEnvironment('SULFI_P22_ADMIN_V1');
  static const iamWritesEnabled = bool.fromEnvironment('SULFI_P22_ADMIN_IAM_WRITES') &&
      (!r1Enabled || gas7AuthorityEnabled) &&
      String.fromEnvironment('SULFI_EDITION') != 'client';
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
  ({String token, int expires, String? uid, String? iid})? _session;
  Future<({String token, int expires, String? uid, String? iid})>? _pending;

  void _check((String, int) binding) {
    if ((owner(), epoch()) != binding) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
  }

  String _maintenanceKey(String account) =>
      'p22-maintenance:${contentDigest([host, account])}';

  // Shared by foreground and background clients through the existing SQLite
  // app_settings store. This is a retry hint, never a permission or a lease.
  Future<void> checkMaintenance() async {
    final account = owner();
    if (account == null || account == 'public') return;
    final binding = (account, epoch());
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_maintenanceKey(account)],
    );
    _check(binding);
    final hint = P22MaintenanceFailure.fromCache(rows.firstOrNull?['value']);
    final now = _clock().millisecondsSinceEpoch;
    // Ignore malformed/implausible hints after a wall-clock change.
    if (hint != null && hint.retryAtMs > now && hint.retryAtMs <= now + 900000) {
      throw hint;
    }
  }

  Future<void> _rememberMaintenance(
    (String, int) binding,
    P22MaintenanceFailure failure,
  ) async {
    _check(binding);
    await db.transaction((tx) async {
      _check(binding);
      final key = _maintenanceKey(binding.$1);
      final rows = await tx.query(
        'app_settings', where: 'name=?', whereArgs: [key],
      );
      final old = P22MaintenanceFailure.fromCache(rows.firstOrNull?['value']);
      final now = _clock().millisecondsSinceEpoch;
      final hint = old != null && old.retryAtMs > failure.retryAtMs &&
              old.retryAtMs <= now + 900000 && old.updateId == failure.updateId
          ? old
          : failure;
      _check(binding);
      await tx.insert('app_settings', {
        'name': key, 'value': jsonEncode(hint.toCache()),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      _check(binding);
    });
  }

  static Future<DiaryResponse> _sendHttp(String method, Uri uri,
      Map<String,String> headers, String? body) {
    final isPlan = const ['upload-plan','download-plan','course-admit']
        .any((action) => uri.path == '/_staging/content/v2/$action' ||
            uri.path == '/_iam/r1/p22/content/v2/$action');
    return const AlchemistHttp(responseTimeout:Duration(seconds:135)).request(
      method,uri,headers,body, maxBytes:isPlan ? 4 * 1024 * 1024 : 2 * 1024 * 1024,
    );
  }

  static Duration _timeout(String route) => route == '/_iam/r1/p22/admin/release-prepare' ||
      route == 'capsules/v2/run' ||
      route == '/_iam/r1/p22/capsules/v2/run'
      ? const Duration(seconds: 135)
      : const Duration(seconds: 30);

  Future<Map<String, dynamic>> _post(
    String route,
    Map<String, dynamic> parameters,
    String bearer,
  ) async {
    final account = owner();
    if (account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    final binding = (account, epoch());
    await checkMaintenance();
    await requireNetworkLease?.call();
    _check(binding);
    if (r1Enabled) {
      await r1Credentials!.assertCurrent(owner: binding.$1,epoch: binding.$2,product: _r1Product,token: bearer);
      _check(binding);
    }
    final response = await _request(
      'POST',
      Uri.https(host, route.startsWith('/') ? route : '/_staging/$route'),
      {'Authorization': 'Bearer $bearer', 'Content-Type': 'application/json'},
      jsonEncode(parameters),
    ).timeout(_timeout(route));
    await requireNetworkLease?.call();
    _check(binding);
    if (r1Enabled) {
      await r1Credentials!.assertCurrent(owner: binding.$1,epoch: binding.$2,product: _r1Product,token: bearer);
      _check(binding);
    }
    final maintenance = P22MaintenanceFailure.fromResponse(
      response, _clock().millisecondsSinceEpoch,
    );
    if (maintenance != null) {
      await _rememberMaintenance(binding, maintenance);
      _check(binding);
      throw maintenance;
    }
    if (response.status != 200) {
      var code = 'P22_UNAVAILABLE';
      try {
        final value = jsonDecode(response.body)['error'];
        if (value is String && RegExp(r'^[A-Z][A-Z0-9_]{2,70}$').hasMatch(value)) {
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

  Future<({String token, int expires, String? uid, String? iid})> _restore((String, int) binding, {required int minValidityMs}) async {
    if (r1Enabled) {
      final credentials = r1Credentials;
      if (credentials == null) {
        throw AlchemistFailure.server(503, 'IAM_R1_NATIVE_NOT_READY');
      }
      _check(binding);
      final result = await credentials.restore(owner: binding.$1,
          epoch: binding.$2, product: _r1Product, minValidityMs: minValidityMs);
      _check(binding);
      final now = _clock().millisecondsSinceEpoch;
      if (!p22AdminId(result.uid) || !p22AdminId(result.installationId) ||
          result.product != _r1Product ||
          !RegExp(r'^[A-Za-z0-9_.-]{1,4096}$').hasMatch(result.token) ||
          result.expiresAt <= now + minValidityMs ||
          result.expiresAt > now + 301000) {
        throw const FormatException('IAM_R1_SESSION');
      }
      return (token: result.token, expires: result.expiresAt,
          uid: result.uid, iid: result.installationId);
    }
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
    final Map<String, dynamic> body;
    try {
      body = await _post('session/google', {
        'installationId': installationId,
        'requestId': newId(),
      }, google);
    } on AlchemistFailure catch (e) {
      final code = RegExp(r'^[A-Z0-9_]{1,80}$').hasMatch(e.code)
          ? e.code : 'AUTH_RESPONSE_INVALID';
      throw AlchemistFailure(
        'P22 session/google: ${e.message} (код: $code)',
        e.status, code, e.kind, e.retryable,
      );
    }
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
    final uid = body['uid'];
    if (uid != null && !p22AdminId(uid)) {
      throw const FormatException('P22_SESSION');
    }
    return (token: token, expires: expires, uid: uid as String?, iid: null);
  }

  Future<Map<String, dynamic>> _authorized(
    String route,
    Map<String, dynamic> parameters, {
    bool retry401 = true,
    String? requiredUid,
    String? transferDirection,
  }) async {
    final account = owner();
    if (account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    final binding = (account, epoch());
    await checkMaintenance();
    _check(binding);
    if (_binding != binding) {
      _binding = binding;
      _session = null;
      _pending = null;
    }
    // Freeze the exact R1 request before asynchronous authorization.
    final request = r1Enabled
        ? Map<String, dynamic>.from(jsonDecode(jsonEncode(parameters)) as Map)
        : parameters;
    final wire = r1Enabled ? P22R1Wire.resolve(route, request,
        transferDirection: transferDirection) : null;
    final minValidityMs = const {'capsules/v2/run','admin/release-prepare','admin/staff-admit'}.contains(route) ? 140000 : 5000;
    var current = _session;
    if (current == null ||
        current.expires <= _clock().millisecondsSinceEpoch +
            minValidityMs) {
      final attempt = _pending ??= _restore(binding, minValidityMs: minValidityMs);
      try {
        current = await attempt;
        _check(binding);
        _session = current;
      } finally {
        if (identical(_pending, attempt)) _pending = null;
      }
    }
    if (requiredUid != null && current.uid != requiredUid) {
      throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
    }
    try {
      var payload = request;
      if (wire != null && wire.action != null) {
        final uid = current.uid, iid = current.iid;
        if (uid == null || iid == null || _r1Product != 'MASTER') {
          throw AlchemistFailure.server(403, 'IAM_STEP_UP_REQUIRED');
        }
        final challenge = await _post(wire.stepUpPath!, wire.stepUpBody!, current.token);
        _check(binding);
        if (challenge['uid'] != uid || challenge['iid'] != iid ||
            challenge['actionHash'] != contentDigest(wire.action)) {
          throw const FormatException('IAM_R1_CHALLENGE_MISMATCH');
        }
        final proof = await r1Credentials!.prove(owner: binding.$1,
            epoch: binding.$2, product: _r1Product, challenge: challenge,
            action: wire.action!);
        _check(binding);
        payload = wire.wrap(request, challenge, proof, uid: uid, iid: iid);
      }
      final response = await _post(wire?.path ?? route, payload, current.token);
      _check(binding);
      return wire != null && route == 'admin/iam-lookup'
          ? P22R1Wire.projectLookup(response, request) : response;
    } on AlchemistFailure catch (failure) {
      _check(binding);
      // A scope/content denial is not an expired credential.
      final accessRejected = failure.status == 401 ||
          (failure.status == 403 && failure.code == 'SESSION_REVOKED');
      if (accessRejected) {
        if (identical(_session, current)) _session = null;
        if (r1Enabled && _binding == binding) {
          try {
            await r1Credentials!.discardAccess(owner:binding.$1,epoch:binding.$2,
                product:_r1Product,token:current.token);
          } catch (_) {
            // Preserve the original denial; no legacy or automatic re-enrollment.
          }
        }
        _check(binding);
        // Retry only exact side-effect-free catalog reads in R1. Never
        // replay a mutation, transfer admission or consumed step-up.
        final r1Read = r1Enabled && const {
          'catalog/sql-head', 'catalog/snapshot'
        }.contains(route);
        if (retry401 && failure.status == 401 &&
            failure.code == 'AUTH_REQUIRED' && (!r1Enabled || r1Read)) {
          return _authorized(route, request, retry401: false,
              requiredUid: requiredUid ?? current.uid,
              transferDirection: transferDirection);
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

  Future<Map<String, dynamic>> finishPackage(
    Map<String, dynamic> parameters, String direction,
  ) => r1Enabled
      ? _authorized('transfer/finish-package', parameters, transferDirection: direction)
      : transfer(P22TransferAction.finishPackage, parameters);

  Future<Map<String, dynamic>> publishCommitted(
    Map<String, dynamic> snapshot, {
    required String requestId,
    required int expectedRevision,
  }) => _authorized('catalog/publish-committed', {
    'snapshot': snapshot,
    'requestId': requestId,
    'expectedRevision': expectedRevision,
  });


  Future<Map<String, dynamic>> metadataBatchPreviewRaw(Map<String, dynamic> body) {
    if(body['schemaVersion']==2){
      requireProjectionEffects();
      if(_r1Product!='MASTER')throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    }
    return _authorized('catalog/metadata-batch-preview',body);
  }

  Future<Map<String, dynamic>> metadataBatchApplyRaw(Map<String, dynamic> body) {
    if(body['schemaVersion']==2){
      requireProjectionEffects();
      if(_r1Product!='MASTER')throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    }
    return _authorized('catalog/metadata-batch-apply',body);
  }

  Future<Set<String>> contentCapabilities() async {
    try {
      final result = await _authorized('content/v2/capabilities', {'scope': scope});
      final flags = result['capabilities'];
      if (flags is! List || flags.any((value) => value is! String)) {
        throw const FormatException('V2_CAPABILITIES');
      }
      return flags.cast<String>().toSet();
    } on AlchemistFailure catch (failure) {
      if (failure.status == 404 && failure.code == 'NOT_FOUND') return {};
      rethrow;
    }
  }

  Future<Map<String, dynamic>> contentV2(P22ContentAction action, Map<String, dynamic> body) {
    if(action==P22ContentAction.cascadePreview || body['schemaVersion']==2){
      requireProjectionEffects();
      if(_r1Product!='MASTER')throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    }
    final child = action==P22ContentAction.childAdmit ||
        action==P22ContentAction.install && body['localCommit'] is Map &&
          (body['localCommit'] as Map).containsKey('parentPin');
    if(child && (!r1Enabled || _r1Product!='CLIENT')) {
      throw AlchemistFailure.server(409,'V2_CHILD_EFFECT_HOLD');
    }
    return _authorized('content/v2/${action.path}', {...body,'scope':scope});
  }

  Future<Map<String, dynamic>> capsuleProof(P22ProofAction action, Map<String, dynamic> body) =>
      _authorized('capsules/v2/${action.name}', body);

  Future<Map<String, dynamic>> courseV2Get(String courseId) =>
      _authorized('course/get', {'scope': scope, 'courseId': courseId});

  Future<Map<String, dynamic>> courseV2Publish(Map<String, dynamic> body) =>
      _authorized('course/publish-v2', {...body, 'scope': scope});

  // Author-initiated read of the current immutable public snapshot. The
  // same verifier is used by the existing queue; no shadow catalog is stored.
  Future<P22MetadataCatalog> metadataCatalog() async {
    final binding = _backupBinding();
    final h = await head(scope);
    _check(binding);
    final raw = await snapshot(scope, h['snapshotId'] as String);
    _check(binding);
    CatalogSnapshotSync.verify(h, raw, scope);
    if (h['catalogRevision'] is! int || (h['catalogRevision'] as int) < 1) {
      throw const FormatException('P22_METADATA_HEAD');
    }
    return (head: h, items: List<Map<String, dynamic>>.from(raw['items'] as List));
  }

  Future<String> metadataPreview(P22MetadataEdit edit) async {
    final binding = _backupBinding();
    if (await _metadataJournal(binding).read(P22MetadataCommand.batch) != null) {
      throw const FormatException('P22_METADATA_PENDING');
    }
    _check(binding);
    final result = await _authorized('catalog/metadata-preview', edit.body);
    return edit.validatePreview(result);
  }

  bool _metadataBusy = false;
  P22MetadataJournal _metadataJournal((String, int) binding) =>
      P22MetadataJournal(db, host, binding.$1, () => _check(binding));

  Future<P22MetadataIntent?> pendingMetadataEdit() async {
    final saved = await _metadataJournal(_backupBinding()).read(P22MetadataCommand.single);
    return saved == null ? null : P22MetadataIntent.decode(saved);
  }

  Future<P22MetadataCompletion> applyMetadataEdit(P22MetadataIntent intent) async {
    if (_metadataBusy) throw const FormatException('P22_METADATA_BUSY');
    final binding = _backupBinding();
    final journal = _metadataJournal(binding), encoded = intent.encode();
    _metadataBusy = true;
    try {
      await journal.reserve(P22MetadataCommand.single, encoded);
      _check(binding);
      final Map<String, dynamic> raw;
      try {
        raw = await _authorized('catalog/metadata-apply', intent.body);
      } on AlchemistFailure catch (failure) {
        // The server checks its durable receipt before CAS/preview validation.
        // Only these explicit non-commit outcomes permit a new preview/ID.
        if (failure.status == 409 && const {
          'REVISION_CONFLICT', 'CATALOG_REVISION_NOT_CURRENT',
          'METADATA_REVISION_CONFLICT', 'METADATA_PREVIEW_CHANGED',
        }.contains(failure.code)) {
          await journal.remove(P22MetadataCommand.single, encoded);
        }
        rethrow;
      }
      _check(binding);
      final committed = intent.validateReceipt(raw);
      final current = await metadataCatalog();
      _check(binding);
      final at = current.head['catalogRevision'] as int;
      final committedAt = committed['catalogRevision'] as int;
      if (at < committedAt || (at == committedAt &&
          current.head['snapshotHash'] != committed['snapshotHash'])) {
        throw const FormatException('P22_METADATA_READBACK');
      }
      final matches = current.items.any(intent.matchesItem);
      if (at == committedAt && !matches) {
        throw const FormatException('P22_METADATA_READBACK');
      }
      await journal.remove(P22MetadataCommand.single, encoded);
      return (catalog: current, matchesReadback: matches);
    } finally {
      _metadataBusy = false;
    }
  }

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
      driveQuota: _driveQuota(result['driveQuota']),
      catalogRevision: result['catalogRevision'] == null
          ? null
          : counter('catalogRevision'),
    );
  }

  Future<Map<String, dynamic>> clientEventRpc(String route, Map<String, dynamic> body) {
    if (!const {'contact/v1/ingest', 'ratings/v1/ingest', 'ratings/v1/read',
        'completion/v1/admit', 'completion/v1/ingest', 'completion/v1/read'}.contains(route)) {
      throw const FormatException('P22_EVENT_ROUTE');
    }
    if (route.startsWith('completion/') && !r1Enabled) {
      throw const FormatException('P22_COMPLETION_R1_REQUIRED');
    }
    return _authorized(route, body);
  }

  Future<P22ApprovedOverview22> adminOverviewV1() async =>
      decodeP22AdminOverview(await _authorized('admin/overview-v1', {}), _clock());

  Future<Map<String, dynamic>> adminDetail(P22AdminDetail detail, Map<String, dynamic> body) async {
    final roleBinding=r1Enabled&&gas7AuthorityEnabled&&iamWritesEnabled&&detail==P22AdminDetail.lookup?_backupBinding():null;
    final result = await _authorized('admin/${detail.path}', body);
    if(roleBinding!=null)_check(roleBinding);
    if (result['source'] != 'authoritative-sql') {
      throw const FormatException('P22_ADMIN_V1_DETAIL');
    }
    // Keep SQL installation diagnostics, but never present its role projection
    // as current authority in the R1 role editor.
    if(roleBinding!=null&&result['account'] is Map){
      final local=P22IamAccount(result['account'] as Map);
      final binding=roleBinding,gas=_roleClient();
      final current=await _readGas7Role(gas,binding,local.accountId);
      _check(binding);
      return {...result,'source':'gas7-authority','installationSource':'authoritative-sql',
        'account':current['account'],'authorityHead':current['head'],'staffLinks':current['staffLinks']};
    }
    return result;
  }

  Future<({bool refreshed, AdminObservation22 observation})> refreshAdminDrive() async {
    final result = await _authorized('admin/resources-refresh', {});
    if (result['source'] != 'authoritative-sql' ||
        !const {'OBSERVED', 'UNAVAILABLE'}.contains(result['refresh'])) {
      throw const FormatException('P22_ADMIN_V1_RESOURCE');
    }
    final now = _clock();
    return (refreshed: result['refresh'] == 'OBSERVED', observation:
      decodeP22AdminMetric('server', 'drive', result['drive'], now, sampledAt: now));
  }

  /// Current self-lookup through the same authenticated SQL path. Do not
  /// infer lead status from the app edition or a locally selected role.
  Future<P22IamAccount> iamActor() async {
    if (!iamWritesEnabled && !(r1Enabled && !gas7AuthorityEnabled)) {
      throw AlchemistFailure.server(403,'IAM_ROLE_DENIED');
    }
    final binding = _backupBinding();
    if(r1Enabled&&gas7AuthorityEnabled){
      final current=await _readGas7Role(_roleClient(),binding,null);
      return P22IamAccount(current['actor'] as Map);
    }
    // A detail read has already established the session when opening IAM.
    // After expiry or identity change, establish the same authorized session.
    if (_binding != binding || _session == null ||
        _session!.expires <= _clock().millisecondsSinceEpoch + 5000) {
      await adminDetail(P22AdminDetail.iam, {});
    }
    _check(binding);
    final uid = _session?.uid;
    if (uid == null) {
      throw const FormatException('P22_IAM_ACTOR');
    }
    final response = await _authorized('admin/iam-lookup', {
      'by':'accountId','value':uid,
    },requiredUid:uid);
    _check(binding);
    if (_session?.uid != uid || response['source'] != 'authoritative-sql' || response['account'] is! Map) {
      throw const FormatException('P22_IAM_ACTOR');
    }
    final account = P22IamAccount(response['account'] as Map);
    if (account.accountId != uid ||
        !const ['OWNER','ADMIN'].contains(account.role)) {
      throw const FormatException('P22_IAM_ACTOR');
    }
    return account;
  }

  // Current GAS7 role/head readback is independently action-bound; the
  // transport validates account epoch. No legacy fallback on R1.
  Future<Map<String,dynamic>> _readGas7Role(Gas7PassiveClient gas,(String,int) binding,String? uid) async {
    _check(binding);
    final r=await gas.readAuthorityRole(uid);
    _check(binding);
    final a=P22IamAccount(r['actor'] as Map),t=P22IamAccount(r['account'] as Map),h=r['head'];
    if(r['targetRef']!=gas.targetRef||!const ['OWNER','ADMIN'].contains(a.role)||
      t.accountId!=(uid??a.accountId)||h is! Map||h.length!=4||
      h['sequence'] is! int||h['sequence']<1||!p22AdminHash(h['digest'])||
      !p22AdminHash(h['previous'])||!p22AdminId(h['operationId']))throw const FormatException('GAS7_ROLE_READBACK');
    return r;
  }

  Future<Map<String,dynamic>> confirmStaff(P22IamAccount selected,String iid,String trust,String requestId) async {
    if(!r1Enabled||!gas7AuthorityEnabled||!iamWritesEnabled||_r1Product!='MASTER'||!p22AdminId(iid)||!p22AdminId(requestId))throw const FormatException('STAFF_ACTION');
    final binding=_backupBinding(),gas=_roleClient();
    final current=await _readGas7Role(gas,binding,selected.accountId);
    final actor=P22IamAccount(current['actor'] as Map),target=P22IamAccount(current['account'] as Map);
    final links=current['staffLinks'],head=current['head'] as Map;
    if(!actor.canEdit(target)||!const ['ADMIN','EDITOR'].contains(target.role)||
      target.role!=selected.role||target.roleVersion!=selected.roleVersion||links is! List||
      !links.any((x)=>x is Map&&x['iid']==iid&&x['status']=='ACTIVE'&&x['admissionScope']=='BASE'&&x['blocked']==false&&x['trustRevision']==trust))
      throw const FormatException('STAFF_SELECTION_CHANGED');
    final receipt=await gas.admitStaff(uid:target.accountId,iid:iid,requestId:requestId,
      expectedDigest:head['digest'] as String,expectedRoleVersion:target.roleVersion,expectedTrustRevision:trust,
      deliver:(q)=>_authorized('admin/staff-admit',q,retry401:false,requiredUid:actor.accountId));
    _check(binding);
    final after=await _readGas7Role(gas,binding,target.accountId),next=after['staffLinks'];
    if(next is! List||!next.any((x)=>x is Map&&x['iid']==iid&&x['admissionScope']=='STAFF'&&x['status']=='ACTIVE'&&x['blocked']==false&&x['trustRevision']!=trust))
      throw const FormatException('STAFF_READBACK');
    return receipt;
  }

  bool _adminCommandBusy = false;
  String _adminPendingKey((String, int) binding) =>
      'p22-admin-v1-command:${contentDigest([host, binding.$1])}';

  Future<P22AdminIntent?> pendingAdminCommand() async {
    final binding = _backupBinding();
    final rows = await db.query('app_settings', where: 'name=?',
        whereArgs: [_adminPendingKey(binding)]);
    _check(binding);
    return rows.isEmpty ? null : P22AdminIntent.decode(rows.single['value'] as String);
  }

  Future<Map<String, dynamic>> runAdminCommand(P22AdminIntent intent) async {
    if (_adminCommandBusy) throw const FormatException('P22_ADMIN_BUSY');
    final binding = _backupBinding(), encoded = intent.encode();
    if (intent.command == P22AdminCommand.iamRole && !iamWritesEnabled) {
      throw AlchemistFailure.server(403,'IAM_ROLE_DENIED');
    }
    final key = _adminPendingKey(binding);
    Future<void> clear() => db.transaction((tx) async {
      _check(binding);
      await tx.delete('app_settings', where: 'name=? AND value=?', whereArgs: [key, encoded]);
      _check(binding);
    });
    _adminCommandBusy = true;
    try {
      if(r1Enabled&&gas7AuthorityEnabled&&intent.command==P22AdminCommand.iamRole){
        return await _runGas7Role(intent,binding,key);
      }
      if (intent.command == P22AdminCommand.iamRole) {
        final actor = await iamActor();
        _check(binding);
        if (actor.accountId != intent.actorAccountId || !actor.canManage ||
            intent.body['canManageSubordinateRoles'] == true && actor.role != 'OWNER') {
          throw AlchemistFailure.server(403,'IAM_ROLE_DENIED');
        }
      }
      await db.transaction((tx) async {
        _check(binding);
        final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
        if (rows.isEmpty) {
          await tx.insert('app_settings', {'name':key, 'value':encoded});
        } else if (rows.single['value'] != encoded) {
          throw const FormatException('P22_ADMIN_PENDING');
        }
        _check(binding);
      });
      _check(binding);
      final Map<String, dynamic> receipt;
      try {
        receipt = await _authorized('admin/${intent.command.path}', intent.body, requiredUid:intent.actorAccountId);
      } on AlchemistFailure catch (failure) {
        if (intent.provenNoncommit(failure.status, failure.code)) await clear();
        rethrow;
      }
      _check(binding);
      intent.verifyReceipt(receipt, _clock(), actorAccountId: _session?.uid);
      await clear();
      _check(binding);
      return receipt;
    } finally {
      _adminCommandBusy = false;
    }
  }

  /// Existing admin journal, plus the exact authority predecessor and the
  /// original GAS7 commit receipt if received. An unresolved intent is
  /// readback-only, including after process restart or account return.
  Future<Map<String,dynamic>> _runGas7Role(P22AdminIntent intent,(String,int) binding,String key) async{
    final gas=_roleClient(),encoded=intent.encode(),q=intent.body,pinKey='$key:gas7';
    final uid=q['accountId'] as String,requestId=q['requestId'] as String;
    void check(){_check(binding);if(!gas.allowed())throw const FormatException('ACCOUNT_CHANGED');}
    Future<String?> read(DatabaseExecutor tx,String name) async{
      final rows=await tx.query('app_settings',columns:['value'],where:'name=?',whereArgs:[name]);
      return rows.isEmpty?null:rows.single['value'] as String;
    }
    final saved=await db.transaction((tx) async{
      check();final old=await read(tx,key),pin=await read(tx,pinKey);check();
      if(old!=null&&old!=encoded||old==null&&pin!=null||old!=null&&pin==null)
        throw const FormatException('GAS7_ROLE_PENDING_LEGACY_OR_CONFLICT');
      return pin;
    });
    late Map<String,dynamic> pin;
    bool desired(P22IamAccount a)=>a.accountId==uid&&a.roleVersion==q['expectedRoleVersion']+1&&
      a.role==q['role']&&a.lead==q['canManageSubordinateRoles'];
    void validateReceipt(Map r){
      final before=P22IamAccount(r['previous'] as Map),after=P22IamAccount(r['account'] as Map);
      if(r.length!=8||r['requestId']!=requestId||r['operationId']!=requestId||r['changed']!=true||
        r['sequence']!=pin['sequence']+1||!p22AdminHash(r['digest'])||
        r['securityRevision'] is! String||!RegExp(r'^[1-9][0-9]{0,18}$').hasMatch(r['securityRevision'] as String)||
        before.accountId!=uid||before.role=='OWNER'||before.roleVersion!=q['expectedRoleVersion']||
        canonicalContent(before.toMap())!=canonicalContent(pin['before'])||
        !desired(after))throw const FormatException('GAS7_ROLE_RECEIPT');
    }
    if(saved==null){
      final current=await _readGas7Role(gas,binding,uid),h=current['head'] as Map;
      final actor=P22IamAccount(current['actor'] as Map),target=P22IamAccount(current['account'] as Map);
      if(actor.accountId!=intent.actorAccountId||!actor.canEdit(target)||
        target.roleVersion!=q['expectedRoleVersion']||
        target.role==q['role']&&target.lead==q['canManageSubordinateRoles']||
        q['canManageSubordinateRoles']==true&&actor.role!='OWNER')
        throw AlchemistFailure.server(403,'IAM_ROLE_DENIED');
      pin={'intentDigest':contentDigest(jsonDecode(encoded)),'targetRef':gas.targetRef,
        'sequence':h['sequence'],'digest':h['digest'],'before':target.toMap(),'receipt':null};
      late Map<String,dynamic> r;
      var journaled=false;
      try{
        r=await gas.mutateAuthority(operation:'ROLE_SET',requestId:requestId,
          expectedDigest:pin['digest'] as String,request:q,beforeSend:() async{
          await db.transaction((tx) async{
            check();
            if(await read(tx,key)!=null||await read(tx,pinKey)!=null)throw const FormatException('P22_ADMIN_PENDING');
            await tx.insert('app_settings',{'name':key,'value':encoded});
            await tx.insert('app_settings',{'name':pinKey,'value':jsonEncode(pin)});
            check();
          });
          journaled=true;
        });
      } on AlchemistFailure catch(e){
        // Only the explicit pre-write CAS/active-claim rejection of this
        // first and only send proves noncommit. A timeout, 503 or later
        // status observation must never clear the unresolved record.
        if(journaled&&e.status==409&&const {'GAS7_STATE_CONFLICT','COMMON_EFFECT_BUSY'}.contains(e.code)){
          await db.transaction((tx) async{
            check();
            if(await read(tx,key)!=encoded||await read(tx,pinKey)!=jsonEncode(pin))
              throw const FormatException('P22_ADMIN_PENDING');
            await tx.delete('app_settings',where:'name=?',whereArgs:[key]);
            await tx.delete('app_settings',where:'name=?',whereArgs:[pinKey]);check();
          });
        }
        rethrow;
      }
      check();validateReceipt(r);
      // Persist actual receipt before the separate fresh proof/readback. Never
      // reconstruct an SQL receipt or lose the original GAS7 ACK on later read failure.
      pin={...pin,'receipt':r};
      await db.transaction((tx) async{
        check();if(await read(tx,key)!=encoded||await read(tx,pinKey)==null)throw const FormatException('P22_ADMIN_PENDING');
        await tx.update('app_settings',{'value':jsonEncode(pin)},where:'name=?',whereArgs:[pinKey]);check();
      });
    }else{
      pin=Map<String,dynamic>.from(jsonDecode(saved) as Map);
      if(pin['intentDigest']!=contentDigest(jsonDecode(encoded))||pin['targetRef']!=gas.targetRef||
        pin['sequence'] is! int||!p22AdminHash(pin['digest']))throw const FormatException('GAS7_ROLE_PENDING_CORRUPT');
      if(pin['receipt']!=null)validateReceipt(pin['receipt'] as Map);
      // No new mutate request on this path, even if the previous reply was lost.
    }
    final readback=await _readGas7Role(gas,binding,uid),h=readback['head'] as Map;
    final actor=P22IamAccount(readback['actor'] as Map),account=P22IamAccount(readback['account'] as Map);
    if(actor.accountId!=intent.actorAccountId)throw const FormatException('GAS7_ROLE_READBACK');
    final ack=pin['receipt'] as Map?;
    final exactHead=h['operationId']==requestId&&h['previous']==pin['digest']&&
      h['sequence']==pin['sequence']+1&&desired(account);
    if(ack==null?!exactHead:
      (h['sequence']<ack['sequence']||h['sequence']==ack['sequence']&&
        (!exactHead||h['digest']!=ack['digest'])||
       account.roleVersion<q['expectedRoleVersion']+1||
       account.roleVersion==q['expectedRoleVersion']+1&&!desired(account))){
      throw const FormatException('GAS7_ROLE_READBACK_UNKNOWN');
    }
    final result=<String,dynamic>{'source':'gas7-authority','requestId':requestId,
      'receipt':ack,'readback':readback,'account':account.toMap()};
    await db.transaction((tx) async{
      check();if(await read(tx,key)!=encoded||await read(tx,pinKey)==null)throw const FormatException('P22_ADMIN_PENDING');
      // Preserve actual latest verified operation evidence, separate from the
      // unresolved slot. No credential/PoP or user token stored here.
      await tx.insert('app_settings',{'name':'$pinKey:last','value':jsonEncode(result)},conflictAlgorithm:ConflictAlgorithm.replace);
      await tx.delete('app_settings',where:'name=?',whereArgs:[key]);
      await tx.delete('app_settings',where:'name=?',whereArgs:[pinKey]);check();
    });
    return result;
  }

  Future<Map<String,dynamic>> prepareReleaseArchive(String operationId,String commitSha) {
    if(!r1Enabled||!gas7AuthorityEnabled||_r1Product!='MASTER'||!const bool.fromEnvironment('SULFI_GAS7_RELEASE_UPDATE'))
      throw const FormatException('GAS7_RELEASE_PREPARATION_DISABLED');
    return _authorized('admin/release-prepare',{'operationId':operationId,'commitSha':commitSha},retry401:false);
  }

  Future<P22BackupOverview> backupOverview() async => (await backupReadback()).overview;

  Future<P22BackupReadback> backupReadback() async {
    final result = await _authorized('admin/backup/list', {});
    final items = result['items'];
    final recoveryAlert = result['recoveryAlert'];
    final recovery = result['lastRecovery'];
    final lastRecovery = recovery is Map ? recovery['status'] : null;
    if (items is! List ||
        recoveryAlert is! bool ||
        lastRecovery is! String ||
        !const {
          'PASS',
          'FAIL',
          'UNKNOWN',
          'NOT_PERFORMED',
        }.contains(lastRecovery)) {
      throw const FormatException('P22_BACKUP_OVERVIEW');
    }
    final unseen = result['unseenRecoveryIds'];
    final history = result['unacknowledgedRecovery'];
    if (unseen is! List ||
        history is! List ||
        unseen.any((id) => id is! String || !_recoveryId.hasMatch(id)) ||
        history.any(
          (event) => event is! Map || !unseen.contains(event['eventId']),
        ) ||
        (unseen.isNotEmpty != recoveryAlert) ||
        (unseen.isNotEmpty && history.isEmpty)) {
      throw const FormatException('P22_BACKUP_HISTORY');
    }
    final events = <P22RecoveryEvent>[
      for (final event in history) _recoveryEvent(event as Map),
    ];
    final records = [for (final item in items) _backupRecord(item)];
    if (records.map((r) => r.backupId).toSet().length != records.length) {
      throw const FormatException('P22_BACKUP_RECORD');
    }
    final overview = (
      items: records,
      recoveryAlert: recoveryAlert,
      lastRecovery: lastRecovery,
      unacknowledged: events.reversed.toList(),
      policy: result.containsKey('policy') ? parseP22BackupPolicy(result['policy']) : null,
    );
    final observations = result.containsKey('adminObservations')
        ? decodeP22BackupObservations(result['adminObservations'], _clock()) : null;
    final ledger = observations?['backups']?['lastRealRecovery']?.value;
    if (observations != null && ((ledger is Map &&
          (ledger['unseen'] != recoveryAlert || ledger['status'] != lastRecovery)) ||
        ledger == null && (recoveryAlert || lastRecovery != 'UNKNOWN'))) {
      throw const FormatException('P22_BACKUP_HISTORY');
    }
    return (overview: overview, observations: observations);
  }

  bool _backupCommandBusy = false;

  (String, int) _backupBinding() {
    final account = owner();
    if (account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    return (account, epoch());
  }

  String _backupPendingKey((String, int) binding) =>
      'p22-backup-command:${contentDigest([host, binding.$1])}';

  Future<P22BackupIntent?> pendingBackupCommand() async {
    final binding = _backupBinding();
    final rows = await db.query('app_settings',
      where: 'name=?', whereArgs: [_backupPendingKey(binding)]);
    _check(binding);
    return rows.isEmpty ? null :
        P22BackupIntent.decode(rows.single['value'] as String);
  }

  // This is a durable administrative intent, not another transport or job queue.
  // Never replace an unresolved command with a new request ID.
  Future<P22BackupCompletion> runBackupCommand(P22BackupIntent intent) async {
    if (_backupCommandBusy) throw const FormatException('P22_BACKUP_BUSY');
    final binding = _backupBinding();
    final key = _backupPendingKey(binding), encoded = intent.encode();
    _backupCommandBusy = true;
    try {
      await db.transaction((tx) async {
        _check(binding);
        final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
        if (rows.isEmpty) {
          await tx.insert('app_settings', {'name': key, 'value': encoded});
        } else if (rows.single['value'] != encoded) {
          throw const FormatException('P22_BACKUP_PENDING');
        }
        _check(binding);
      });
      _check(binding);
      final raw = await _authorized('admin/backup/${intent.action.path}', intent.body);
      _check(binding);
      final receipt = parseP22BackupReceipt(intent, raw);
      final readback = await backupReadback();
      final overview = readback.overview;
      _check(binding);
      final matches = _backupReadbackMatches(intent, receipt, overview);
      // A valid receipt plus an authoritative readback resolves the exact
      // request, even if a concurrent administrator changed the later state.
      await db.transaction((tx) async {
        _check(binding);
        final removed = await tx.delete('app_settings',
          where: 'name=? AND value=?', whereArgs: [key, encoded]);
        if (removed != 1) throw const FormatException('P22_BACKUP_PENDING');
        _check(binding);
      });
      _check(binding);
      return (receipt: receipt, overview: overview,
        observations: readback.observations, matchesReadback: matches);
    } finally {
      _backupCommandBusy = false;
    }
  }

  bool _backupReadbackMatches(P22BackupIntent intent, P22BackupReceipt receipt,
      P22BackupOverview overview) {
    if (receipt.status != 'PASS') return true;
    if (intent.action == P22BackupAction.settings) {
      return sameP22BackupPolicy(intent.policy, overview.policy);
    }
    final records = overview.items.where((v) => v.backupId == receipt.backupId);
    if (records.length != 1) return false;
    final record = records.single;
    if (receipt.manifestHash != null && record.manifestHash != receipt.manifestHash) return false;
    if (intent.action == P22BackupAction.pin) return record.pinned == intent.pinned;
    if (record.integrity != 'PASS') return false;
    return receipt.stage != 'restore-test' || record.restore == 'PASS';
  }

  static final _recoveryId = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$');

  P22RecoveryEvent _recoveryEvent(Map event) {
    final id = event['eventId'], at = event['at'], status = event['status'];
    if (id is! String ||
        !_recoveryId.hasMatch(id) ||
        at is! int ||
        at < 0 ||
        at > _clock().add(const Duration(minutes: 1)).millisecondsSinceEpoch ||
        !const {'PASS', 'FAIL', 'UNKNOWN'}.contains(status)) {
      throw const FormatException('P22_BACKUP_EVENT');
    }
    return (
      id: id,
      at: DateTime.fromMillisecondsSinceEpoch(at, isUtc: true),
      status: status,
    );
  }

  Future<void> acknowledgeRecovery(String eventId) async {
    if (!_recoveryId.hasMatch(eventId)) {
      throw const FormatException('P22_BACKUP_EVENT');
    }
    final result = await _authorized('admin/backup/ack', {
      'eventId': eventId,
      'requestId': 'recovery-ack-${contentDigest(eventId)}',
    });
    if (result['status'] != 'PASS' || result['eventId'] != eventId) {
      throw const FormatException('P22_BACKUP_ACK');
    }
  }

  P22BackupRecord _backupRecord(Object? value) {
    if (value is! Map ||
        !validP22BackupId(value['backupId']) ||
        value['manifestHash'] is! String ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(value['manifestHash']) ||
        value['bytes'] is! int ||
        value['bytes'] <= 0 ||
        value['createdAt'] is! int ||
        value['createdAt'] < 0 ||
        value['createdAt'] >
            _clock().add(const Duration(minutes: 1)).millisecondsSinceEpoch ||
        value['pinned'] is! bool) {
      throw const FormatException('P22_BACKUP_RECORD');
    }
    String? status(Object? raw) {
      if (raw == null) return null;
      final state = raw is Map ? raw['status'] : null;
      if (state is! String ||
          !const {'PASS', 'FAIL', 'RUNNING'}.contains(state)) {
        throw const FormatException('P22_BACKUP_STATUS');
      }
      return state;
    }

    return (
      backupId: value['backupId'],
      manifestHash: value['manifestHash'],
      bytes: value['bytes'],
      createdAt: DateTime.fromMillisecondsSinceEpoch(
        value['createdAt'],
        isUtc: true,
      ),
      pinned: value['pinned'],
      integrity: status(value['integrity']),
      restore: status(value['restore']),
    );
  }

  P22DriveQuota? _driveQuota(Object? raw) {
    if (raw is! Map || raw['source'] != 'google-drive') return null;
    final time = raw['observedAt'];
    final observed = time is String ? DateTime.tryParse(time) : null;
    final now = _clock().toUtc();
    if (observed == null ||
        !observed.isUtc ||
        observed.isAfter(now.add(const Duration(minutes: 1))) ||
        now.difference(observed) >= const Duration(hours: 1)) {
      return null;
    }
    BigInt? bytes(Object? value) =>
        value is String && RegExp(r'^(?:0|[1-9][0-9]{0,19})$').hasMatch(value)
        ? BigInt.parse(value)
        : null;
    final used = bytes(raw['usedBytes']), limit = bytes(raw['limitBytes']);
    if (used == null ||
        !raw.containsKey('limitBytes') ||
        (raw['limitBytes'] != null && limit == null)) {
      return null;
    }
    return (observedAt: observed, usedBytes: used, limitBytes: limit);
  }

  void _requireScope(String requestedScope) {
    if (requestedScope != scope) {
      throw AlchemistFailure.server(403, 'SCOPE_DENIED');
    }
  }
}
