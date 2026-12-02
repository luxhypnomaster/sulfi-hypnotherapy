import 'dart:convert';

import '../models/content_revision.dart';

enum P22AdminCommand {
  integrity('catalog-integrity'),
  rebuild('catalog-rebuild'),
  incidentAck('incident-ack'),
  contactAck('contact-ack'),
  iamRole('iam-role');

  const P22AdminCommand(this.path);
  final String path;
}

final _id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
final _sha = RegExp(r'^[a-f0-9]{64}$');
bool p22AdminId(Object? value) => value is String && _id.hasMatch(value);
bool p22AdminHash(Object? value) => value is String && _sha.hasMatch(value);
bool _millis(Object? value) => value is int && value > 0;
bool _keys(Map value, Set<String> keys) =>
    value.length == keys.length && value.keys.every(keys.contains);

/// Verified canonical principal from current SQL lookup. It is not a local
/// mode, Google email, installation ID or a grant supplied by the UI.
class P22IamAccount {
  const P22IamAccount._(this.accountId,this.role,this.roleVersion,this.lead);
  factory P22IamAccount(Map raw) {
    final id = raw['accountId'], role = raw['role'], version = raw['roleVersion'],
        lead = raw['canManageSubordinateRoles'];
    if (!_keys(raw, {'accountId','role','roleVersion','canManageSubordinateRoles'}) ||
        !p22AdminId(id) ||
        !const ['OWNER','ADMIN','EDITOR','CLIENT'].contains(role) ||
        version is! int || version < 1 || version > 9007199254740991 ||
        lead is! bool || lead && role != 'ADMIN') {
      throw const FormatException('P22_IAM_ACCOUNT');
    }
    return P22IamAccount._(id as String,role as String,version,lead);
  }
  final String accountId, role;
  final int roleVersion;
  final bool lead;
  static const assignable = ['CLIENT', 'EDITOR', 'ADMIN'];

  Map<String, dynamic> toMap() => {
    'accountId':accountId, 'role':role, 'roleVersion':roleVersion,
    'canManageSubordinateRoles':lead,
  };
  bool get canManage => role == 'OWNER' || role == 'ADMIN' && lead;
  bool canEdit(P22IamAccount target) =>
      canManage && accountId != target.accountId && target.role != 'OWNER' &&
      (role == 'OWNER' || !target.lead);

  P22AdminIntent change(P22IamAccount target, String nextRole, bool nextLead,
      String requestId) {
    if (!canEdit(target) || !assignable.contains(nextRole) ||
        nextLead && (role != 'OWNER' || nextRole != 'ADMIN') ||
        target.role == nextRole && target.lead == nextLead) {
      throw const FormatException('P22_IAM_CHANGE_DENIED');
    }
    return P22AdminIntent(P22AdminCommand.iamRole, {
      'requestId':requestId,'accountId':target.accountId,
      'expectedRoleVersion':target.roleVersion,'role':nextRole,
      'canManageSubordinateRoles':nextLead,
    },actorAccountId:accountId);
  }
}

class P22AdminIntent {
  P22AdminIntent(this.command, Map<String, dynamic> body, {this.actorAccountId})
    : _encoded = canonicalContent({'command': command.path, 'body': body,
        if (actorAccountId != null) 'actorAccountId':actorAccountId}) {
    if ((command == P22AdminCommand.iamRole
          ? !p22AdminId(actorAccountId) || actorAccountId == body['accountId']
          : actorAccountId != null) ||
        !p22AdminId(body['requestId']) ||
        !_valid(command, body) ||
        utf8.encode(jsonEncode(body)).length > 8192) {
      throw const FormatException('P22_ADMIN_COMMAND');
    }
  }

  final P22AdminCommand command;
  final String? actorAccountId;
  final String _encoded;
  String encode() => _encoded;
  Map<String, dynamic> get body =>
      (jsonDecode(_encoded) as Map<String, dynamic>)['body']
          as Map<String, dynamic>;

  static P22AdminIntent decode(String encoded) {
    final raw = jsonDecode(encoded);
    if (raw is! Map || raw['body'] is! Map<String, dynamic>) {
      throw const FormatException('P22_ADMIN_COMMAND');
    }
    final command = P22AdminCommand.values.firstWhere(
      (c) => c.path == raw['command'],
      orElse: () => throw const FormatException('P22_ADMIN_COMMAND'),
    );
    final actor = raw['actorAccountId'];
    if (actor != null && actor is! String) {
      throw const FormatException('P22_ADMIN_COMMAND');
    }
    final intent = P22AdminIntent(command, raw['body'] as Map<String, dynamic>, actorAccountId:actor as String?);
    if (intent.encode() != encoded) {
      throw const FormatException('P22_ADMIN_COMMAND');
    }
    return intent;
  }

  static bool _valid(P22AdminCommand command, Map body) => switch (command) {
    P22AdminCommand.integrity || P22AdminCommand.rebuild =>
      _keys(body, {'requestId', 'expectedSnapshotId'}) &&
          body['expectedSnapshotId'] is String &&
          RegExp(r'^sha256-[a-f0-9]{64}$')
              .hasMatch(body['expectedSnapshotId'] as String),
    P22AdminCommand.incidentAck =>
      _keys(body, {'requestId', 'incidentId', 'observedAt'}) &&
          p22AdminId(body['incidentId']) &&
          _millis(body['observedAt']),
    P22AdminCommand.contactAck =>
      _keys(body, {'requestId', 'eventKeys', 'view'}) &&
          _validView(body['view'], body['eventKeys']),
    P22AdminCommand.iamRole =>
      _keys(body, {'requestId','accountId','expectedRoleVersion','role','canManageSubordinateRoles'}) &&
      p22AdminId(body['accountId']) && body['expectedRoleVersion'] is int &&
      body['expectedRoleVersion'] >= 1 && body['expectedRoleVersion'] <= 9007199254740991 &&
      P22IamAccount.assignable.contains(body['role']) && body['canManageSubordinateRoles'] is bool &&
      (body['canManageSubordinateRoles'] == false || body['role'] == 'ADMIN'),
  };

  static bool _validView(Object? view, Object? keys) {
    return view is Map &&
        _keys(view, {'keys', 'expiresAt', 'tag'}) &&
        _millis(view['expiresAt']) &&
        p22AdminHash(view['tag']) &&
        view['keys'] is List &&
        (view['keys'] as List).length <= 30 &&
        (view['keys'] as List).every(p22AdminHash) &&
        keys is List &&
        keys.isNotEmpty &&
        keys.length <= 30 &&
        keys.toSet().length == keys.length &&
        keys.every(
          (key) => p22AdminHash(key) && (view['keys'] as List).contains(key),
        );
  }

  bool provenNoncommit(int status, String code) => switch (command) {
    P22AdminCommand.integrity || P22AdminCommand.rebuild =>
      (status == 409 && code == 'HEAD_CHANGED') ||
          (status == 422 && code == 'CATALOG_INTEGRITY_LIMIT'),
    P22AdminCommand.incidentAck =>
      status == 409 && code == 'INCIDENT_OBSERVATION_CHANGED',
    P22AdminCommand.contactAck =>
      status == 409 && code == 'CONTACT_VIEW_EXPIRED',
    // A prior commit with this requestId would have replayed before the CAS.
    // A denial/transport failure cannot prove a previously lost reply did not commit.
    P22AdminCommand.iamRole => status == 409 && code == 'IAM_ROLE_VERSION_CHANGED',
  };

  void verifyReceipt(Map receipt, DateTime now, {String? actorAccountId}) {
    final input = body, id = receipt['receiptId'];
    bool stamp(Object? value) =>
        value is int &&
        value > 0 &&
        value <= now.add(const Duration(minutes: 1)).millisecondsSinceEpoch;
    final valid = switch (command) {
      P22AdminCommand.integrity ||
      P22AdminCommand.rebuild => _validCatalogReceipt(receipt, input, now),
      P22AdminCommand.incidentAck =>
        receipt['incidentId'] == input['incidentId'] &&
            stamp(receipt['acknowledgedAt']),
      P22AdminCommand.contactAck =>
        receipt['eventKeys'] is List &&
            canonicalContent(receipt['eventKeys']) ==
                canonicalContent(input['eventKeys']) &&
            stamp(receipt['acknowledgedAt']),
      P22AdminCommand.iamRole => _validIamReceipt(receipt,input,now,actorAccountId),
    };
    if (receipt['source'] != 'authoritative-sql' ||
        receipt['requestId'] != input['requestId'] ||
        id is! String ||
        !id.startsWith('${command.path}:') ||
        !p22AdminHash(id.substring(command.path.length + 1)) ||
        !valid) {
      throw const FormatException('P22_ADMIN_RECEIPT');
    }
  }

  bool _validIamReceipt(Map receipt, Map input, DateTime now, String? actorAccountId) {
    if (!_keys(receipt, {'source','receiptId','requestId','changed','previous',
          'account','actorAccountId','observedAt'}) ||
        !p22AdminId(actorAccountId) || actorAccountId != this.actorAccountId ||
        receipt['actorAccountId'] != actorAccountId ||
        receipt['actorAccountId'] == input['accountId'] ||
        receipt['changed'] is! bool || receipt['previous'] is! Map ||
        receipt['account'] is! Map) {
      return false;
    }
    final before = P22IamAccount(receipt['previous'] as Map);
    final after = P22IamAccount(receipt['account'] as Map);
    final at = receipt['observedAt'] is String
        ? DateTime.tryParse(receipt['observedAt'] as String) : null;
    final changed = before.role != after.role || before.lead != after.lead;
    return at != null && at.isUtc && at.millisecondsSinceEpoch > 0 &&
        !at.isAfter(now.add(const Duration(minutes:1))) &&
        before.accountId == input['accountId'] && after.accountId == before.accountId &&
        before.role != 'OWNER' && before.roleVersion == input['expectedRoleVersion'] &&
        after.role == input['role'] && after.lead == input['canManageSubordinateRoles'] &&
        receipt['changed'] == changed &&
        after.roleVersion == before.roleVersion + (changed ? 1 : 0);
  }

  bool _validCatalogReceipt(Map receipt, Map input, DateTime now) {
    final checked = receipt['checkedAt'];
    final at = checked is String ? DateTime.tryParse(checked) : null;
    if (at == null ||
        !at.isUtc ||
        at.isAfter(now.add(const Duration(minutes: 1))) ||
        receipt['snapshotId'] != input['expectedSnapshotId']) {
      return false;
    }
    final status = receipt['status'];
    if (status == 'FAIL') {
      return p22AdminId(receipt['code']) && p22AdminId(receipt['incidentId']);
    }
    final queued =
        command == P22AdminCommand.rebuild && status == 'SQL_FALLBACK_VERIFIED';
    return (queued ||
            status == 'PARTIAL' ||
            command == P22AdminCommand.integrity && status == 'PASS') &&
        receipt['projectionQueued'] == queued &&
        receipt['storageBytesVerified'] == false;
  }
}
