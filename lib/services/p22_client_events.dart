import 'dart:async';
import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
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
  String get path => kind == 'rating' ? 'ratings/v1/ingest' : 'contact/v1/ingest';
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
  P22RatingOverlay(P22RatingPin pin, Map envelope) : _encoded = canonicalContent(envelope) {
    final r = _map(envelope['rating']);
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
  String get label => switch (rating['state']) {
    'NO_RATINGS' => 'Нет оценок',
    'INSUFFICIENT' => 'Недостаточно оценок',
    _ => '${(rating['scoreSum'] / rating['count']).toStringAsFixed(1).replaceAll('.', ',')} · N=${rating['count']}',
  };
}

/// Store an exact pin-to-epoch pointer and a separate per-program/epoch
/// high-water. A durable per-pin ticket fences late responses across instances
/// and invalidation. Authority and current pin must be supplied by C8.
class P22RatingCache {
  P22RatingCache(this.events, {required this.canRead, required this.rpc});
  final P22ClientEvents events;
  final bool Function(P22RatingPin) canRead;
  final P22EventRpc rpc;

  String _key(P22EventBinding b, P22RatingPin pin) =>
    'p22-rating-pin:${events.namespace(b.owner)}:${contentDigest([pin.programId,pin.pin])}';
  String _epochKey(P22EventBinding b, P22RatingPin pin, String epoch) =>
    'p22-rating-epoch:${events.namespace(b.owner)}:${contentDigest([pin.programId,epoch])}';
  bool _active(P22EventBinding b, P22RatingPin pin) => events.current(b) && canRead(pin);
  void _guard(P22EventBinding b, P22RatingPin pin) {
    if (!_active(b, pin)) throw const FormatException('P22_RATING_AUTHORITY_CHANGED');
  }
  Future<Map<String, dynamic>> _read(DatabaseExecutor db, String key) async {
    final rows = await db.query('app_settings', where:'name=?', whereArgs:[key]);
    return rows.isEmpty ? {} : _decode(rows.single['value']);
  }
  Future<void> _write(DatabaseExecutor db, String key, Map value) async {
    await db.insert('app_settings', {'name':key,'value':jsonEncode(value)},
      conflictAlgorithm:ConflictAlgorithm.replace);
  }

  Future<P22RatingOverlay?> cached(P22EventBinding b, P22RatingPin pin) async {
    if (!_active(b, pin)) return null;
    final value = await events.db.transaction((tx) async {
      final pointer = await _read(tx, _key(b,pin));
      final epoch = pointer['epoch'];
      if (pointer['denied'] == true || !_id(epoch)) return null;
      final data = await _read(tx,_epochKey(b,pin,epoch as String));
      if (data['envelope'] == null) return null;
      return P22RatingOverlay(pin,_map(data['envelope']));
    });
    return _active(b,pin) ? value : null;
  }

  Future<void> invalidate(P22EventBinding b, P22RatingPin pin) async {
    if (!events.current(b)) return;
    await events.db.transaction((tx) async {
      if (!events.current(b)) return;
      final key = _key(b,pin), old = await _read(tx,key);
      await _write(tx,key,{...old,'ticket':newId(),'denied':true});
      if (!events.current(b)) throw const FormatException('P22_RATING_AUTHORITY_CHANGED');
    });
  }

  Future<P22RatingOverlay?> refresh(P22EventBinding b, P22RatingPin pin) async {
    _guard(b,pin);
    final key = _key(b,pin), ticket = newId();
    await events.db.transaction((tx) async {
      _guard(b,pin);
      final old = await _read(tx,key);
      await _write(tx,key,{...old,'ticket':ticket});
      _guard(b,pin);
    });
    Map<String,dynamic> response;
    try {
      response = await rpc('ratings/v1/read',pin.readBody);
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
    _guard(b,pin);
    final value = P22RatingOverlay(pin,response);
    await events.db.transaction((tx) async {
      _guard(b,pin);
      final pointer = await _read(tx,key);
      if (pointer['ticket'] != ticket) return;
      final ekey = _epochKey(b,pin,value.epoch);
      final old = await _read(tx,ekey);
      final previous = old['envelope'] == null ? null : P22RatingOverlay(pin,_map(old['envelope']));
      if (previous != null && value.revision == previous.revision && value.hash != previous.hash) {
        throw const FormatException('P22_RATING_REVISION_CONFLICT');
      }
      if (previous != null && value.revision < previous.revision ||
          pointer['revision'] is int && value.revision < pointer['revision'] ||
          pointer['revision'] == value.revision && pointer['epoch'] != null && pointer['epoch'] != value.epoch) {
        throw const FormatException('P22_RATING_ROLLBACK');
      }
      await _write(tx,ekey,{'envelope':value.envelope});
      await _write(tx,key,{'ticket':ticket,'epoch':value.epoch,'revision':value.revision,'denied':false});
      _guard(b,pin);
    });
    return cached(b,pin);
  }
}
