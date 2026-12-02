import 'dart:convert';

import '../models/content_revision.dart';

enum P22AdminCommand {
  integrity('catalog-integrity'),
  rebuild('catalog-rebuild'),
  incidentAck('incident-ack'),
  contactAck('contact-ack');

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

class P22AdminIntent {
  P22AdminIntent(this.command, Map<String, dynamic> body)
    : _encoded = canonicalContent({'command': command.path, 'body': body}) {
    if (!p22AdminId(body['requestId']) ||
        !_valid(command, body) ||
        utf8.encode(jsonEncode(body)).length > 8192) {
      throw const FormatException('P22_ADMIN_COMMAND');
    }
  }

  final P22AdminCommand command;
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
    final intent = P22AdminIntent(command, raw['body'] as Map<String, dynamic>);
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
  };

  void verifyReceipt(Map receipt, DateTime now) {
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
