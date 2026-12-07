import 'dart:async';
import 'dart:convert';

import 'package:sqflite/sqflite.dart';
import 'package:flutter/foundation.dart' show ChangeNotifier;

import '../models/content_revision.dart';
import '../models/ratings22.dart' show ProgramOverallRatingV2;
import '../models/session_plan.dart' show newId;
import 'alchemist_errors.dart';

const p22RatingDimensions = ['immersion', 'comfort', 'result', 'overall'];
bool _id(Object? v) => v is String && RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(v);
bool _sha(Object? v) => v is String && RegExp(r'^[a-f0-9]{64}$').hasMatch(v);
bool _time(Object? v) => v is int && v > 0 && v <= 9007199254740991;
bool _fields(Map v, Set<String> keys) => v.length == keys.length && keys.every(v.containsKey);
Map<String, dynamic> _map(Object? raw) {
  if (raw is! Map || raw.keys.any((k) => k is! String)) {
    throw const FormatException('P22_EVENT_INVALID');
  }
  return Map<String, dynamic>.from(raw);
}
Map<String, dynamic> _decode(Object? raw) => _map(jsonDecode(raw as String));

/// Binding of one local action. The generation fences asynchronous work;
/// durable storage is scoped by deployment and owner, not a transient token.
typedef P22EventBinding = ({String owner, int generation});
typedef P22EventRpc = Future<Map<String, dynamic>> Function(
  String path, Map<String, dynamic> body);
typedef P22EventWake = Future<void> Function(bool urgent);
typedef P22EventStage = Future<void> Function(DatabaseExecutor, P22EventBinding, P22ClientEvent);

class P22RatingPin {
  P22RatingPin(this.programId, Map<String, dynamic> pin)
    : pin = Map.unmodifiable(pin) {
    if (!_id(programId) || !_fields(pin, {'contentId', 'revisionId', 'sha256', 'closureHash'}) ||
        !_id(pin['contentId']) || !_sha(pin['revisionId']) ||
        !_sha(pin['sha256']) || !_sha(pin['closureHash'])) {
      throw const FormatException('P22_RATING_PIN');
    }
  }
  final String programId;
  final Map<String, dynamic> pin;
  Map<String, dynamic> get readBody => {
    'programId': programId, 'contentId': pin['contentId'], 'revisionId': pin['revisionId'],
  };
}

class P22RatingTarget {
  P22RatingTarget(Map raw) : _body = canonicalContent(raw) {
    if (!_fields(raw, {'programId', 'contentId', 'revisionId', 'ratingEpochId'}) ||
        !_id(raw['programId']) || !_id(raw['contentId']) ||
        !_sha(raw['revisionId']) || !_id(raw['ratingEpochId'])) {
      throw const FormatException('P22_RATING_TARGET');
    }
  }
  final String _body;
  Map<String, dynamic> toMap() => _decode(_body);
  String get programId => toMap()['programId'] as String;
  String get epoch => toMap()['ratingEpochId'] as String;
}

class P22ClientEvent {
  P22ClientEvent(this.kind, Map body) : _body = canonicalContent(body) {
    if (!_id(body['eventId'])) throw const FormatException('P22_EVENT_ID');
    switch (kind) {
      case 'rating':
        if (!_fields(body, {'eventId', 'target', 'completedAt', 'outcome', 'answers'}) ||
            !_time(body['completedAt']) || body['outcome'] != 'COMPLETED') {
          throw const FormatException('P22_RATING_EVENT');
        }
        P22RatingTarget(_map(body['target']));
        final answers = _map(body['answers']);
        if (!_fields(answers, p22RatingDimensions.toSet()) ||
            answers.values.every((v) => v == null) ||
            answers.values.any((v) => v != null && (v is! int || v < 1 || v > 5))) {
          throw const FormatException('P22_RATING_ANSWERS');
        }
      case 'completion':
        const contextKeys = {'courseId', 'courseRevisionId', 'stepId', 'programId',
          'programPin', 'runId', 'installReceiptId'};
        if (!_fields(body, {...contextKeys, 'eventId', 'contextDigest', 'completedAt', 'outcome'}) ||
            !_id(body['courseId']) || !_sha(body['courseRevisionId']) ||
            !_id(body['stepId']) || !_id(body['runId']) || !_time(body['completedAt']) ||
            body['outcome'] != 'COMPLETED' ||
            body['installReceiptId'] is! String ||
            !RegExp(r'^v2-install:[a-f0-9]{64}$').hasMatch(body['installReceiptId'] as String) ||
            !_id(body['programId']) ||
            contentDigest({for (final k in contextKeys) k: body[k]}) != body['contextDigest']) {
          throw const FormatException('P22_COMPLETION_EVENT');
        }
        P22RatingPin(body['programId'] as String, _map(body['programPin']));
      case 'contact':
        if (!_fields(body, {'eventId', 'kind', 'channel', 'occurredAt'}) ||
            !_time(body['occurredAt']) ||
            !(body['kind'] == 'OPENED' && body['channel'] == null ||
              body['kind'] == 'HANDOFF' && const ['telegram', 'email'].contains(body['channel']))) {
          throw const FormatException('P22_CONTACT_EVENT');
        }
      default:
        throw const FormatException('P22_EVENT_KIND');
    }
  }
  final String kind, _body;
  Map<String, dynamic> get body => _decode(_body);
  String get eventId => body['eventId'] as String;
  String get path => kind == 'rating' ? 'ratings/v1/ingest' : kind == 'completion' ? 'completion/v1/ingest' : 'contact/v1/ingest';
  bool get urgent => kind == 'contact' && body['kind'] == 'HANDOFF';
  String get fingerprint => contentDigest([kind, body]);
  Map<String, dynamic> toMap() => {'kind': kind, 'body': body};
  factory P22ClientEvent.fromMap(Map raw) => P22ClientEvent(
    raw['kind'] as String, _map(raw['body']));

  static P22ClientEvent rating({required String eventId, required P22RatingTarget target,
    required DateTime completedAt, required Map<String, int?> answers}) =>
    P22ClientEvent('rating', {
      'eventId': eventId, 'target': target.toMap(),
      'completedAt': completedAt.millisecondsSinceEpoch, 'outcome': 'COMPLETED',
      'answers': {for (final k in p22RatingDimensions) k: answers[k]},
    });

  static P22ClientEvent contact({required String eventId, required DateTime at, String? channel}) =>
    P22ClientEvent('contact', {
      'eventId': eventId, 'kind': channel == null ? 'OPENED' : 'HANDOFF',
      'channel': channel, 'occurredAt': at.millisecondsSinceEpoch,
    });

  void verifyReceipt(Map receipt) {
    final key = receipt['receiptId'];
    if (!_fields(receipt, {'source', 'receiptId', 'eventId', 'receivedAt'}) ||
        receipt['source'] != 'authoritative-sql' ||
        receipt['eventId'] != eventId || !_time(receipt['receivedAt']) ||
        key is! String || !key.startsWith('$kind:') || !_sha(key.substring(kind.length + 1))) {
      throw const FormatException('P22_EVENT_RECEIPT');
    }
  }
}

/// One local durable intent journal, NOT another network worker. The existing
/// queue invokes deliver() and owns retry/backoff, leases and scheduling.
/// Neither constructor nor pending() sends data. Capture and delivery are
/// separately policy-gated; both are off until supplied by the central adapter.
class P22ClientEvents {
  P22ClientEvents(this.db, {
    required this.deployment, required this.owner, required this.generation,
    required this.canCapture, required this.canDeliver,
    this.wake, this.stageDispatch, DateTime Function()? clock,
  }) : clock = clock ?? DateTime.now {
    if (deployment.trim().isEmpty) throw const FormatException('P22_EVENT_DEPLOYMENT');
  }
  final Database db;
  final String deployment;
  final String? Function() owner;
  final int Function() generation;
  final bool Function() canCapture, canDeliver;
  final P22EventWake? wake;
  final P22EventStage? stageDispatch;
  final DateTime Function() clock;

  P22EventBinding? binding() {
    final account = owner();
    return account == null || account.isEmpty || account == 'public'
      ? null : (owner: account, generation: generation());
  }
  P22EventBinding? capture() => canCapture() ? binding() : null;
  bool current(P22EventBinding b) => binding() == b;
  void check(P22EventBinding b, {required bool delivery}) {
    if (!current(b) || !(delivery ? canDeliver() : canCapture())) {
      throw const FormatException('P22_EVENT_AUTHORITY_CHANGED');
    }
  }
  String namespace(String account) => contentDigest([deployment, 'client:public', account]);
  String _prefix(String account) => 'p22-event:${namespace(account)}:';
  String _key(String account, String eventId) => '${_prefix(account)}${contentDigest(eventId)}';
  String _pendingPrefix(String account) => 'p22-event-pending:${namespace(account)}:';
  String _pendingKey(String account, P22ClientEvent event) {
    final stamp = (event.body['occurredAt'] ?? event.body['completedAt']).toString().padLeft(16,'0');
    return '${_pendingPrefix(account)}${event.urgent ? 0 : 1}:$stamp:${contentDigest(event.eventId)}';
  }

  /// Call within the same transaction that writes a NEW assessment. Existing
  /// localOnly/awaitingContract assessments are deliberately not scanned.
  Future<void> stage(DatabaseExecutor tx, P22EventBinding b, P22ClientEvent event,
      {String? assessmentKey}) async {
    check(b, delivery: false);
    if ((event.kind == 'rating') != (assessmentKey != null) ||
        assessmentKey != null && !assessmentKey.startsWith('feedback22:')) {
      throw const FormatException('P22_EVENT_LOCAL_LINK');
    }
    final key = _key(b.owner, event.eventId);
    final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
    if (rows.isNotEmpty) {
      final old = _decode(rows.single['value']);
      if (old['ownerBinding'] != b.owner ||
          old['fingerprint'] != event.fingerprint ||
          old['assessmentKey'] != assessmentKey) {
        throw const FormatException('P22_EVENT_CONFLICT');
      }
    } else {
      await tx.insert('app_settings', {
        'name': key, 'value': jsonEncode({
          'ownerBinding': b.owner, 'namespace': namespace(b.owner),
          'event': event.toMap(), 'fingerprint': event.fingerprint,
          'assessmentKey': assessmentKey, 'state': 'pending',
        }),
      });
      await tx.insert('app_settings', {
        'name':_pendingKey(b.owner,event), 'value':event.eventId,
      });
      await stageDispatch?.call(tx, b, event);
    }
    check(b, delivery: false);
  }

  /// Wake callback schedules the existing worker; a failed wake never undoes
  /// a committed local record. Recovery enumerates pending intents on resume.
  Future<void> signal(P22EventBinding b, {required bool urgent}) async {
    if (!current(b) || !canDeliver()) return;
    try {
      await wake?.call(urgent);
    } catch (_) {
      // The durable intent remains pending.
    }
  }

  Future<void> recordContact(P22EventBinding? b, {String? channel}) async {
    if (b == null || !current(b) || !canCapture()) return;
    final event = P22ClientEvent.contact(eventId: newId(), at: clock(), channel: channel);
    await db.transaction((tx) => stage(tx, b, event));
    unawaited(signal(b, urgent: event.urgent));
  }

  Future<List<P22ClientEvent>> pending(P22EventBinding b, {int limit = 50}) async {
    check(b, delivery: true);
    if (limit < 1 || limit > 100) throw const FormatException('P22_EVENT_LIMIT');
    // A small transactional index avoids assuming JSON1 on older Android
    // SQLite builds. Confirmed rows do not consume pending-page capacity.
    final values = await db.transaction((tx) async {
      final index = await tx.query('app_settings', where:'name LIKE ?',
        whereArgs:['${_pendingPrefix(b.owner)}%'],orderBy:'name',limit:limit);
      final result = <P22ClientEvent>[];
      for (final entry in index) {
        final id = entry['value'];
        if (!_id(id)) throw const FormatException('P22_EVENT_INDEX');
        final rows = await tx.query('app_settings',where:'name=?',whereArgs:[_key(b.owner,id as String)]);
        if (rows.length != 1) throw const FormatException('P22_EVENT_INDEX');
        final row = _decode(rows.single['value']);
        final event = _event(rows.single['value'],b);
        if (row['state'] != 'pending' || event.eventId != id ||
            entry['name'] != _pendingKey(b.owner,event)) {
          throw const FormatException('P22_EVENT_INDEX');
        }
        result.add(event);
      }
      check(b,delivery:true);
      return result;
    });
    check(b,delivery:true);
    return values;
  }

  P22ClientEvent _event(Object? raw, P22EventBinding b) {
    final row = _decode(raw);
    final event = P22ClientEvent.fromMap(_map(row['event']));
    if (row['ownerBinding'] != b.owner || row['namespace'] != namespace(b.owner) ||
        row['fingerprint'] != event.fingerprint) {
      throw const FormatException('P22_EVENT_JOURNAL');
    }
    return event;
  }

  Future<({P22ClientEvent event, String? rejected})> byId(P22EventBinding b, String eventId) async {
    check(b, delivery: true);
    if (!_id(eventId)) throw const FormatException('P22_EVENT_ID');
    final rows = await db.query('app_settings', where: 'name=?', whereArgs: [_key(b.owner,eventId)]);
    check(b, delivery: true);
    if (rows.length != 1) throw const FormatException('P22_EVENT_NOT_PENDING');
    final row = _decode(rows.single['value']);
    final event = _event(rows.single['value'], b);
    final code = row['state'] == 'rejected' ? row['rejectionCode'] : null;
    if (event.eventId != eventId || (row['state'] == 'rejected' &&
        (code is! String || !RegExp(r'^[A-Z][A-Z0-9_]{2,70}$').hasMatch(code)))) {
      throw const FormatException('P22_EVENT_JOURNAL');
    }
    return (event:event, rejected:code as String?);
  }

  /// A definitive refusal preserves the original event, local rating and code.
  Future<void> refuse(P22EventBinding b, P22ClientEvent event, String code) async {
    if (!RegExp(r'^[A-Z][A-Z0-9_]{2,70}$').hasMatch(code)) {
      throw const FormatException('P22_EVENT_REJECTION');
    }
    await db.transaction((tx) async {
      check(b, delivery: true);
      final key = _key(b.owner, event.eventId);
      final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
      if (rows.length != 1 || _event(rows.single['value'], b).fingerprint != event.fingerprint) {
        throw const FormatException('P22_EVENT_JOURNAL');
      }
      final row = _decode(rows.single['value']);
      if (row['state'] != 'pending') return;
      final link = row['assessmentKey'];
      if (link is String) {
        final records = await tx.query('app_settings', where: 'name=?', whereArgs: [link]);
        if (records.length != 1) throw const FormatException('P22_EVENT_LOCAL_LINK');
        final record = _decode(records.single['value']);
        final assessment = _map(record['programAssessment']);
        if (record['ownerBinding'] != b.owner || assessment['eventId'] != event.eventId ||
            assessment['state'] != 'pending' ||
            contentDigest(assessment['answers']) != contentDigest(event.body['answers']) ||
            contentDigest(assessment['target']) != contentDigest(event.body['target'])) {
          throw const FormatException('P22_EVENT_LOCAL_LINK');
        }
        record['programAssessment'] = {...assessment, 'state': 'rejected', 'rejectionCode': code};
        await tx.update('app_settings', {'value': jsonEncode(record)}, where: 'name=?', whereArgs: [link]);
      }
      await tx.update('app_settings', {'value': jsonEncode({...row, 'state':'rejected', 'rejectionCode':code})},
        where: 'name=?', whereArgs: [key]);
      await tx.delete('app_settings', where: 'name=?', whereArgs: [_pendingKey(b.owner, event)]);
      check(b, delivery: true);
    });
  }

  /// Only the central worker calls this with its current authorized RPC and
  /// interruption/lease check. Lost replies leave the exact body pending.
  Future<Map<String, dynamic>> deliver(P22EventBinding b, P22ClientEvent event,
      P22EventRpc rpc, {required bool Function() interrupted}) async {
    void guard() {
      check(b, delivery: true);
      if (interrupted()) throw const FormatException('P22_EVENT_INTERRUPTED');
    }
    guard();
    final key = _key(b.owner, event.eventId);
    final rows = await db.query('app_settings', where: 'name=?', whereArgs: [key]);
    guard();
    if (rows.length != 1 || _event(rows.single['value'], b).fingerprint != event.fingerprint) {
      throw const FormatException('P22_EVENT_NOT_PENDING');
    }
    final saved = _decode(rows.single['value']);
    if (saved['state'] == 'confirmed') {
      final receipt = _map(saved['receipt']);
      event.verifyReceipt(receipt);
      return receipt;
    }
    if (saved['state'] != 'pending') throw const FormatException('P22_EVENT_NOT_PENDING');
    final receipt = await rpc(event.path, event.body);
    guard();
    event.verifyReceipt(receipt);
    await db.transaction((tx) async {
      guard();
      final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
      if (rows.length != 1 || _event(rows.single['value'], b).fingerprint != event.fingerprint) {
        throw const FormatException('P22_EVENT_JOURNAL');
      }
      final row = _decode(rows.single['value']);
      if (row['state'] == 'confirmed') {
        if (contentDigest(row['receipt']) != contentDigest(receipt)) {
          throw const FormatException('P22_EVENT_RECEIPT_CONFLICT');
        }
        return;
      }
      if (row['state'] != 'pending') throw const FormatException('P22_EVENT_NOT_PENDING');
      final link = row['assessmentKey'];
      if (link is String) {
        final records = await tx.query('app_settings', where: 'name=?', whereArgs: [link]);
        if (records.length != 1) throw const FormatException('P22_EVENT_LOCAL_LINK');
        final record = _decode(records.single['value']);
        final assessment = _map(record['programAssessment']);
        if (record['ownerBinding'] != b.owner || assessment['eventId'] != event.eventId ||
            assessment['state'] != 'pending' ||
            contentDigest(assessment['answers']) != contentDigest(event.body['answers']) ||
            contentDigest(assessment['target']) != contentDigest(event.body['target'])) {
          throw const FormatException('P22_EVENT_LOCAL_LINK');
        }
        assessment['state'] = 'confirmed';
        assessment['receipt'] = receipt;
        record['programAssessment'] = assessment;
        await tx.update('app_settings', {'value': jsonEncode(record)},
          where: 'name=?', whereArgs: [link]);
      }
      await tx.update('app_settings', {'value': jsonEncode({
        ...row, 'state': 'confirmed', 'receipt': receipt,
      })}, where: 'name=?', whereArgs: [key]);
      await tx.delete('app_settings',where:'name=?',whereArgs:[_pendingKey(b.owner,event)]);
      guard();
    });
    guard();
    return receipt;
  }
}

/// C7 public aggregate is independent of the media/catalog revision.
class P22RatingOverlay {
  P22RatingOverlay(P22RatingPin pin, Map envelope, {
    int schemaVersion = 1, String? expectedEpoch,
  }) : _encoded = canonicalContent(envelope) {
    final r = _map(envelope['rating']);
    if (!_fields(envelope, {'source','rating','ratingHash'}) ||
        envelope['source'] != 'authoritative-sql' ||
        !_sha(envelope['ratingHash']) ||
        expectedEpoch != null && r['ratingEpochId'] != expectedEpoch) {
      throw const FormatException('P22_RATING_OVERLAY');
    }
    if (schemaVersion == 2) {
      // The selected epoch comes from the authenticated current-pin response,
      // or from the exact stored pointer on a cache read. No inferred epoch.
      if (!_id(r['ratingEpochId']) || r['detailState'] != 'SUPPRESSED') {
        throw const FormatException('P22_RATING_OVERLAY');
      }
      ProgramOverallRatingV2.verify(r, envelope['ratingHash'] as String,
        expectedProgramId: pin.programId,
        expectedEpoch: expectedEpoch ?? r['ratingEpochId'] as String);
      return;
    }
    if (schemaVersion != 1) throw const FormatException('P22_RATING_VERSION');
    final state = r['state'];
    final visible = state == 'VISIBLE';
    final fields = {'schemaVersion','scope','programId','ratingEpochId','ratingRevision','state',
      if (visible) ...{'count','scoreSum'}};
    if (!_fields(envelope, {'source','rating','ratingHash'}) ||
        envelope['source'] != 'authoritative-sql' ||
        envelope['ratingHash'] != contentDigest(r) || !_fields(r, fields) ||
        r['schemaVersion'] != 1 || r['scope'] != 'client:public' ||
        r['programId'] != pin.programId || !_id(r['ratingEpochId']) ||
        r['ratingRevision'] is! int || r['ratingRevision'] < 1 ||
        !const ['NO_RATINGS','INSUFFICIENT','VISIBLE'].contains(state) ||
        visible && (r['count'] is! int || r['count'] < 5 ||
          r['scoreSum'] is! int || r['scoreSum'] < r['count'] ||
          r['scoreSum'] > 5 * r['count'])) {
      throw const FormatException('P22_RATING_OVERLAY');
    }
  }
  final String _encoded;
  Map<String, dynamic> get envelope => _decode(_encoded);
  Map<String, dynamic> get rating => _map(envelope['rating']);
  String get epoch => rating['ratingEpochId'] as String;
  int get revision => rating['ratingRevision'] as int;
  String get hash => envelope['ratingHash'] as String;
  int get schemaVersion => rating['schemaVersion'] as int;
  String get label {
    final r = rating;
    if (schemaVersion == 2) {
      return ProgramOverallRatingV2.verify(r, hash,
        expectedProgramId: r['programId'] as String,
        expectedEpoch: epoch).label;
    }
    return switch (r['state']) {
      'NO_RATINGS' => 'Нет оценок',
      'INSUFFICIENT' => 'Недостаточно оценок',
      _ => '${(r['scoreSum'] / r['count']).toStringAsFixed(1).replaceAll('.', ',')} · N=${r['count']}',
    };
  }
}

/// One open exact catalog view. The HEAD callback is an authorized network
/// read; the local predicate can only restrict requests and disclosure.
/// No durable rating envelope can create a disclosure lease.
class P22RatingViewBinding extends ChangeNotifier {
  P22RatingViewBinding({
    required this.binding, required Map head,
    required Iterable<P22RatingPin> pins,
    required this.currentIdentity, required this.readCurrentHead,
    this.onClose,
  }) : scope = head['scope'] as String,
       snapshotId = head['snapshotId'] as String,
       snapshotHash = head['snapshotHash'] as String,
       _pins = Set<String>.unmodifiable(pins.map(_pinKey)) {
    if (scope != 'client:public' || head['schemaVersion'] != 1 ||
        !_sha(snapshotHash) || snapshotId != 'sha256-$snapshotHash') {
      throw const FormatException('P22_RATING_VIEW_HEAD');
    }
  }

  final P22EventBinding binding;
  final String scope, snapshotId, snapshotHash;
  final String viewTicket = newId();
  final bool Function() currentIdentity;
  final Future<bool> Function() readCurrentHead;
  final void Function()? onClose;
  final Set<String> _pins;
  final _tickets = <String, String>{};
  final _values = <String, P22RatingOverlay>{};
  bool _closed = false;

  static String _pinKey(P22RatingPin pin) =>
      contentDigest([pin.programId, pin.pin]);

  bool get isCurrent => !_closed && currentIdentity();
  bool allowsRequest(P22EventBinding b, P22RatingPin pin) =>
      isCurrent && binding == b && _pins.contains(_pinKey(pin));

  Future<bool> checkHead() async {
    if (!isCurrent) { close(); return false; }
    try {
      if (await readCurrentHead() && isCurrent) return true;
    } catch (_) {
      // Unavailable/denied HEAD is not authority.
    }
    close();
    return false;
  }

  void _begin(P22RatingPin pin, String ticket) {
    final k = _pinKey(pin);
    _tickets[k] = ticket;
    _values.remove(k);
    notifyListeners();
  }

  bool _matches(P22EventBinding b, P22RatingPin pin, String ticket) =>
      allowsRequest(b, pin) && _tickets[_pinKey(pin)] == ticket;

  void _clear(P22RatingPin pin, String ticket) {
    final k = _pinKey(pin);
    if (_tickets[k] != ticket) return;
    _tickets.remove(k);
    _values.remove(k);
    if (!_closed) notifyListeners();
  }

  void _accept(P22EventBinding b, P22RatingPin pin, String ticket,
      P22RatingOverlay value) {
    if (!_matches(b, pin, ticket) || value.schemaVersion != 2) {
      throw const FormatException('P22_RATING_VIEW_CHANGED');
    }
    _values[_pinKey(pin)] = value;
    notifyListeners();
  }

  /// Consult the live predicate at render time; never retain an old Future
  /// value as permission to disclose.
  String? labelFor(P22RatingPin? pin) {
    if (pin == null || !allowsRequest(binding, pin)) return null;
    return _values[_pinKey(pin)]?.label;
  }

  void close() {
    if (_closed) return;
    _closed = true;
    _tickets.clear();
    _values.clear();
    onClose?.call();
    notifyListeners();
  }
}

/// Store an exact pin-to-epoch pointer and a separate per-program/epoch
/// high-water. A durable per-pin ticket fences late responses across instances
/// and invalidation. Authority and current pin must be supplied by C8.
class P22RatingCache {
  P22RatingCache(this.events, {required this.canRead, required this.rpc,
    this.canReadV2});
  final P22ClientEvents events;
  final bool Function(P22RatingPin) canRead;
  // Must be bound by the caller to a currently authorized exact catalog pin
  // and current denial state. The old role-only UI callback is not sufficient.
  // Existing callers stay v1; no implicit downgrade or v2 UI activation.
  final bool Function(P22RatingPin)? canReadV2;
  final P22EventRpc rpc;
  final _freshViews = <String, ({P22RatingViewBinding view,
      P22RatingPin pin, String ticket})>{};

  void _clearFresh(String key) {
    final lease = _freshViews.remove(key);
    if (lease != null) lease.view._clear(lease.pin, lease.ticket);
  }

  void releaseCurrentView(P22RatingViewBinding view) {
    _freshViews.removeWhere((_, lease) => identical(lease.view, view));
  }

  String _key(P22EventBinding b, P22RatingPin pin) =>
    'p22-rating-pin:${events.namespace(b.owner)}:${contentDigest([pin.programId,pin.pin])}';
  String _epochKey(P22EventBinding b, P22RatingPin pin, String epoch, int version) =>
    'p22-rating-epoch:${events.namespace(b.owner)}:${contentDigest([pin.programId,epoch])}'
    '${version == 2 ? ':v2' : ''}';
  void _version(int version) {
    if (version != 1 && version != 2) {
      throw const FormatException('P22_RATING_VERSION');
    }
  }
  bool _active(P22EventBinding b, P22RatingPin pin, int version) =>
    events.current(b) && canRead(pin) &&
    (version == 1 || canReadV2?.call(pin) == true);
  void _guard(P22EventBinding b, P22RatingPin pin, int version) {
    if (!_active(b, pin, version)) throw const FormatException('P22_RATING_AUTHORITY_CHANGED');
  }
  Future<Map<String, dynamic>> _read(DatabaseExecutor db, String key) async {
    final rows = await db.query('app_settings', where:'name=?', whereArgs:[key]);
    return rows.isEmpty ? {} : _decode(rows.single['value']);
  }
  Future<void> _write(DatabaseExecutor db, String key, Map value) async {
    await db.insert('app_settings', {'name':key,'value':jsonEncode(value)},
      conflictAlgorithm:ConflictAlgorithm.replace);
  }

  Future<P22RatingOverlay?> _epochValue(DatabaseExecutor tx,
      P22EventBinding b, P22RatingPin pin, String epoch, int version) async {
    final data = await _read(tx,_epochKey(b,pin,epoch,version));
    if (data['envelope'] == null) return null;
    return P22RatingOverlay(pin,_map(data['envelope']),
        schemaVersion:version, expectedEpoch:epoch);
  }

  Future<P22RatingOverlay?> cached(P22EventBinding b, P22RatingPin pin,
      {int schemaVersion = 1}) async {
    _version(schemaVersion);
    if (!_active(b, pin, schemaVersion)) return null;
    final value = await events.db.transaction((tx) async {
      final pointer = await _read(tx, _key(b,pin));
      final epoch = pointer['epoch'];
      if (pointer['denied'] == true || !_id(epoch)) return null;
      final selected = await _epochValue(tx,b,pin,epoch as String,schemaVersion);
      if (selected == null) return null;
      // The same exact pin shares a denial/ticket and revision fence across
      // both versions; the immutable envelopes/hashes are version-specific.
      final other = await _epochValue(tx,b,pin,epoch,schemaVersion == 1 ? 2 : 1);
      if (pointer['revision'] is int && selected.revision < pointer['revision'] ||
          other != null && selected.revision < other.revision) return null;
      return selected;
    });
    return _active(b,pin,schemaVersion) ? value : null;
  }

  Future<void> invalidate(P22EventBinding b, P22RatingPin pin) async {
    if (!events.current(b)) return;
    _clearFresh(_key(b,pin));
    await events.db.transaction((tx) async {
      if (!events.current(b)) return;
      final key = _key(b,pin), old = await _read(tx,key);
      await _write(tx,key,{...old,'ticket':newId(),'denied':true});
      if (!events.current(b)) throw const FormatException('P22_RATING_AUTHORITY_CHANGED');
    });
  }

  Future<P22RatingOverlay?> refresh(P22EventBinding b, P22RatingPin pin,
      {int schemaVersion = 1}) =>
      _refresh(b, pin, schemaVersion: schemaVersion);

  /// S1 only: a fresh authenticated response for this exact open view. The
  /// existing cache is retained as a version/revision fence, not authority.
  Future<P22RatingOverlay?> refreshForCurrentView(
      P22RatingViewBinding view, P22RatingPin pin) =>
      _refresh(view.binding, pin, schemaVersion: 2, view: view);

  Future<P22RatingOverlay?> _refresh(P22EventBinding b, P22RatingPin pin,
      {required int schemaVersion, P22RatingViewBinding? view}) async {
    _version(schemaVersion);
    if (view == null) {
      _guard(b,pin,schemaVersion);
    } else if (schemaVersion != 2 || !events.current(b) ||
        !canRead(pin) || !view.allowsRequest(b,pin)) {
      throw const FormatException('P22_RATING_VIEW_CHANGED');
    }
    final key = _key(b,pin), ticket = newId();
    _clearFresh(key);
    if (view != null) {
      _freshViews[key] = (view:view, pin:pin, ticket:ticket);
      view._begin(pin,ticket);
    }
    void guard() {
      if (view == null) {
        _guard(b,pin,schemaVersion);
      } else if (!events.current(b) || !canRead(pin) ||
          _freshViews[key]?.ticket != ticket ||
          _freshViews[key]?.view.viewTicket != view.viewTicket ||
          !view._matches(b,pin,ticket)) {
        throw const FormatException('P22_RATING_VIEW_CHANGED');
      }
    }
    var disclosed = false;
    try {
      if (view != null && !await view.checkHead()) return null;
      guard();
      await events.db.transaction((tx) async {
        guard();
        final old = await _read(tx,key);
        guard();
        await _write(tx,key,{...old,'ticket':ticket});
        guard();
      });
      guard();
      Map<String,dynamic> response;
      try {
        response = await rpc('ratings/v1/read',{
          ...pin.readBody, if (schemaVersion == 2) 'acceptSchemaVersion':2,
        });
      } on AlchemistFailure catch (failure) {
        if (const [401,403,404].contains(failure.status) && events.current(b)) {
          await events.db.transaction((tx) async {
            final old = await _read(tx,key);
            if (events.current(b) && old['ticket'] == ticket) {
              await _write(tx,key,{...old,'ticket':newId(),'denied':true});
            }
          });
        }
        rethrow;
      }
      guard();
      final value = P22RatingOverlay(pin,response,schemaVersion:schemaVersion);
      // The exact authenticated v2 response is the deny observation. The
      // second authorized HEAD must still be the selected immutable HEAD.
      if (view != null && !await view.checkHead()) return null;
      guard();
      var wrote = false;
      await events.db.transaction((tx) async {
        guard();
        final pointer = await _read(tx,key);
        if (pointer['ticket'] != ticket) return;
        final ekey = _epochKey(b,pin,value.epoch,schemaVersion);
        final previous = await _epochValue(tx,b,pin,value.epoch,schemaVersion);
        final other = await _epochValue(tx,b,pin,value.epoch,schemaVersion == 1 ? 2 : 1);
        // Never compare hashes from different projection versions.
        if (previous != null && value.revision == previous.revision && value.hash != previous.hash) {
          throw const FormatException('P22_RATING_REVISION_CONFLICT');
        }
        if (previous != null && value.revision < previous.revision ||
            other != null && value.revision < other.revision ||
            pointer['revision'] is int && value.revision < pointer['revision'] ||
            pointer['revision'] == value.revision && pointer['epoch'] != null && pointer['epoch'] != value.epoch) {
          throw const FormatException('P22_RATING_ROLLBACK');
        }
        guard();
        await _write(tx,ekey,{'envelope':value.envelope});
        await _write(tx,key,{'ticket':ticket,'epoch':value.epoch,'revision':value.revision,'denied':false});
        guard();
        wrote = true;
      });
      if (view == null) return cached(b,pin,schemaVersion:schemaVersion);
      if (!wrote) return null;
      // A newer refresh/deny can supersede the durable ticket while local I/O
      // is pending. Read back the fence, never the cached rating payload.
      final pointer = await _read(events.db,key);
      guard();
      if (pointer['ticket'] != ticket || pointer['denied'] != false ||
          pointer['epoch'] != value.epoch || pointer['revision'] != value.revision) {
        return null;
      }
      view._accept(b,pin,ticket,value);
      disclosed = true;
      return value;
    } finally {
      if (view != null && !disclosed && _freshViews[key]?.ticket == ticket) {
        _clearFresh(key);
      }
    }
  }
}
