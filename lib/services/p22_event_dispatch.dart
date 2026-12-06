import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'alchemist_work_queue.dart';
import 'diary_api.dart';
import 'p22_client_events.dart';

/// The journal holds the event. The existing queue holds only its dispatch ID.
class P22EventDispatch {
  P22EventDispatch(this.events, this.rpc, {required this.android});
  final P22ClientEvents events;
  final P22EventRpc rpc;
  final bool android;
  static const kind = 'p22ClientEvent';

  String task(P22EventBinding binding, String eventId) =>
      'alchemist_download:p22event-${events.namespace(binding.owner)}-${contentDigest(eventId)}';

  Future<void> stage(
    DatabaseExecutor tx,
    P22EventBinding binding,
    P22ClientEvent event,
  ) async {
    final row = <String, dynamic>{
      'ownerBinding': binding.owner,
      'download': {
        'kind': kind,
        'eventId': event.eventId,
        'namespace': events.namespace(binding.owner),
        'urgent': event.urgent,
        'title': event.kind == 'rating'
            ? 'Оценка программы'
            : event.kind == 'completion' ? 'Завершение программы' : 'Обращение к мастеру',
      },
    };
    row['_work'] = {
      ...initialQueuedWork(row, binding.owner),
      if (android) ...{
        'executor': 'android18',
        'autoResume': true,
        'direction': 'upload',
      },
    };
    await tx.insert('app_settings', {
      'name': task(binding, event.eventId),
      'value': jsonEncode(row),
    }, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  void checkAvailable() {
    if (events.binding() == null) {
      throw AlchemistFailure.server(401, 'WAITING_AUTH');
    }
    if (!events.canDeliver()) {
      throw AlchemistFailure.server(403, 'P22_EVENT_POLICY_REQUIRED');
    }
  }

  static AlchemistFailure _rejection(String code) => AlchemistFailure(
    'Сервер отклонил событие. Локальная запись сохранена ($code).',
    422,
    'P22_EVENT_REJECTED',
    DiaryFailure.blocked,
  );

  Future<void> execute(
    String name,
    Map row,
    bool Function() interrupted,
  ) async {
    checkAvailable();
    final binding = events.binding()!;
    final pointer = row['download'];
    final id = pointer is Map ? pointer['eventId'] : null;
    if (id is! String ||
        row['ownerBinding'] != binding.owner ||
        pointer['namespace'] != events.namespace(binding.owner) ||
        task(binding, id) != name) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
    final entry = await events.byId(binding, id);
    if (interrupted() || !events.current(binding)) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
    if (entry.rejected case final code?) throw _rejection(code);
    try {
      await events.deliver(binding, entry.event, rpc, interrupted: interrupted);
    } on AlchemistFailure catch (failure) {
      const definitive = {
        'CONTACT_EVENT_INVALID',
        'CONTACT_EVENT_TIME',
        'CLIENT_EVENT_DENIED',
        'RATING_EVENT_INVALID',
        'RATING_EVENT_TIME',
        'RATING_NOT_INDEPENDENT',
        'RATING_INSTALL_EVIDENCE_REQUIRED',
        'IDEMPOTENCY_CONFLICT',
        'COMPLETION_RECEIPT_CONFLICT',
        'COMPLETION_ORIGIN_REVOKED',
      };
      if (!interrupted() && definitive.contains(failure.code)) {
        await events.refuse(binding, entry.event, failure.code);
        throw _rejection(failure.code);
      }
      rethrow;
    }
  }
}
