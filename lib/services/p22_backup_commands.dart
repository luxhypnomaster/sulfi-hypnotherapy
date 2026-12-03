// Exact client-side projection of the existing P22 backup command contract.
import 'dart:convert';

enum P22BackupAction {
  create('create'),
  verify('verify'),
  restoreTest('restore-test'),
  pin('pin'),
  settings('settings'),
  maintenance('maintenance'),
  retentionPlan('retention-plan');

  const P22BackupAction(this.path);
  final String path;
}

final _backupIdPattern = RegExp(r'^backup-[a-f0-9]{64}$');
final _requestIdPattern = RegExp(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$');
bool validP22BackupId(Object? value) =>
    value is String && _backupIdPattern.hasMatch(value);

const p22BackupPolicyLimits = <String, int>{
  'regular': 120,
  'verified': 120,
  'monthly': 120,
  'minimumPercent': 100,
  'windowHours': 168,
  'criticalIntervalMs': 86400000,
};

Map<String, int> parseP22BackupPolicy(Object? raw) {
  if (raw is! Map || raw.length != p22BackupPolicyLimits.length) {
    throw const FormatException('P22_BACKUP_POLICY');
  }
  final result = <String, int>{};
  for (final entry in p22BackupPolicyLimits.entries) {
    final value = raw[entry.key];
    if (value is! int || value < 0 || value > entry.value) {
      throw const FormatException('P22_BACKUP_POLICY');
    }
    result[entry.key] = value;
  }
  return Map.unmodifiable(result);
}

class P22BackupIntent {
  P22BackupIntent({
    required this.action,
    required this.requestId,
    this.backupId,
    this.pinned,
    Map<String, int>? policy,
  }) : policy = policy == null ? null : parseP22BackupPolicy(policy) {
    final needsTarget = action != P22BackupAction.create &&
        action != P22BackupAction.settings;
    if (!_requestIdPattern.hasMatch(requestId) ||
        (needsTarget ? !validP22BackupId(backupId) : backupId != null) ||
        ((action == P22BackupAction.pin) != (pinned != null)) ||
        ((action == P22BackupAction.settings) != (policy != null))) {
      throw const FormatException('P22_BACKUP_INTENT');
    }
  }

  final P22BackupAction action;
  final String requestId;
  final String? backupId;
  final bool? pinned;
  final Map<String, int>? policy;

  Map<String, dynamic> get body => {
    'requestId': requestId,
    'backupId': ?backupId,
    'pinned': ?pinned,
    'policy': ?policy,
  };

  String encode() => jsonEncode({'action': action.path, 'body': body});

  factory P22BackupIntent.decode(String encoded) {
    final value = jsonDecode(encoded);
    if (value is! Map || value.length != 2 || value['body'] is! Map) {
      throw const FormatException('P22_BACKUP_INTENT');
    }
    final action = P22BackupAction.values.singleWhere(
      (a) => a.path == value['action'],
      orElse: () => throw const FormatException('P22_BACKUP_INTENT'),
    );
    final body = value['body'] as Map;
    final result = P22BackupIntent(
      action: action,
      requestId: body['requestId'] as String,
      backupId: body['backupId'] as String?,
      pinned: body['pinned'] as bool?,
      policy: body.containsKey('policy')
          ? parseP22BackupPolicy(body['policy']) : null,
    );
    if (result.body.length != body.length ||
        body.keys.any((key) => !result.body.containsKey(key))) {
      throw const FormatException('P22_BACKUP_INTENT');
    }
    return result;
  }
}

typedef P22BackupReceipt = ({
  String status,
  String? backupId,
  String? manifestHash,
  String? stage,
  int? candidates,
  int? protected,
});

bool sameP22BackupPolicy(Map<String, int>? a, Map<String, int>? b) =>
    a != null && b != null && a.length == b.length &&
    a.entries.every((e) => b[e.key] == e.value);

P22BackupReceipt parseP22BackupReceipt(
  P22BackupIntent intent,
  Map<String, dynamic> raw,
) {
  Never invalid() => throw const FormatException('P22_BACKUP_RECEIPT');
  final status = raw['status'];
  final action = intent.action;
  if (status is! String) invalid();
  String? id = intent.backupId, manifest, stage;
  int? candidates, protected;
  if (status == 'PASS') {
    switch (action) {
      case P22BackupAction.create:
        if (!validP22BackupId(raw['backupId'])) invalid();
        id = raw['backupId'] as String;
        if (raw['reused'] != true) {
          if (raw['bytes'] is! int || (raw['bytes'] as int) <= 0 ||
              raw['manifestHash'] is! String ||
              !RegExp(r'^[a-f0-9]{64}$').hasMatch(raw['manifestHash'] as String)) {
            invalid();
          }
          manifest = raw['manifestHash'] as String;
        }
      case P22BackupAction.pin:
        if (raw['pinned'] != intent.pinned) invalid();
      case P22BackupAction.settings:
        if (!sameP22BackupPolicy(intent.policy, parseP22BackupPolicy(raw['policy']))) invalid();
      case P22BackupAction.verify:
      case P22BackupAction.restoreTest:
      case P22BackupAction.maintenance:
        if (raw['backupId'] != id || raw['manifestHash'] is! String ||
            !RegExp(r'^[a-f0-9]{64}$').hasMatch(raw['manifestHash'] as String)) {
          invalid();
        }
        manifest = raw['manifestHash'] as String;
        final mode = raw['stage'];
        if (mode is! String ||
            (action == P22BackupAction.maintenance
              ? !const {'verify', 'restore-test'}.contains(mode)
              : mode != action.path)) {
          invalid();
        }
        stage = mode;
        if (stage == 'restore-test') {
          final proof = raw['restore'];
          if (proof is! Map || proof['status'] != 'PASS' ||
              proof['databaseVerified'] != true ||
              proof['activePrivileges'] != 0 ||
              proof['activeSessions'] != 0 ||
              proof['unblockedInstallations'] != 0 ||
              proof['mediaVerified'] is! int ||
              (proof['mediaVerified'] as int) < 0 ||
              proof['target'] != 'isolated-postgres') {
            invalid();
          }
        }
      case P22BackupAction.retentionPlan:
        invalid();
    }
  } else if (action == P22BackupAction.maintenance &&
      status == 'SKIPPED' && raw['code'] == 'BACKUP_MAINTENANCE_BUDGET') {
    // No operation claimed to have run.
  } else if (action == P22BackupAction.retentionPlan &&
      status == 'BLOCKED' && raw['code'] == 'BACKUP_RETENTION_GUARD') {
    // No plan accepted.
  } else if (action == P22BackupAction.retentionPlan && status == 'PLAN_ONLY') {
    final keep = raw['protected'], remove = raw['candidates'];
    if (keep is! List || remove is! List ||
        keep.any((v) => !validP22BackupId(v)) ||
        remove.any((v) => !validP22BackupId(v)) ||
        keep.toSet().length != keep.length ||
        remove.toSet().length != remove.length ||
        keep.toSet().intersection(remove.toSet()).isNotEmpty ||
        raw['deleteAllowed'] != false) {
      invalid();
    }
    candidates = remove.length;
    protected = keep.length;
  } else {
    invalid();
  }
  return (status: status, backupId: id, manifestHash: manifest,
    stage: stage, candidates: candidates, protected: protected);
}
