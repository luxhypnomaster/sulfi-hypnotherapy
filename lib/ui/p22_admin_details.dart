import 'package:flutter/material.dart';

import '../models/session_plan.dart' show newId;

import '../models/admin22_presentation.dart';
import '../services/alchemist_errors.dart';
import '../services/p22_admin_commands.dart';
import '../services/p22_admin_overview.dart';
import '../services/p22_admin_signals.dart';
import '../services/p22_staging_client.dart';
import 'p22_iam_editor.dart';

/// Administrative details are explicit, bounded reads of the existing P22 RPCs.
class P22AdminDetails extends StatefulWidget {
  const P22AdminDetails({
    super.key,
    required this.signals,
    required this.detail,
    this.includeIncidents = true,
  });
  final P22AdminSignals signals;
  final P22AdminDetail detail;
  final bool includeIncidents;

  @override
  State<P22AdminDetails> createState() => _P22AdminDetailsState();
}

class _P22AdminDetailsState extends State<P22AdminDetails> {
  late final P22AdminSignals _signals = widget.signals;
  late final _identity = (_signals.client.owner(), _signals.client.epoch());
  final _query = TextEditingController();
  final _epoch = TextEditingController();
  Map<String, dynamic>? _data, _contact, _lookup, _rating;
  P22AdminIntent? _pending;
  P22IamAccount? _iamActor;
  String _lookupBy = 'accountId';
  String? _notice;
  bool _busy = false;

  bool get _active =>
      mounted &&
      _signals.v1DetailsAvailable &&
      _identity == (_signals.client.owner(), _signals.client.epoch());

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_active) _run(_read);
    });
  }

  @override
  void dispose() {
    _query.dispose();
    _epoch.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy || !_active) return;
    setState(() {
      _busy = true;
      _notice = null;
    });
    try {
      await _signals.withV1Details(action);
    } catch (error) {
      if (_active) {
        final code = AlchemistFailure.from(error).code;
        _notice ??= switch (code) {
          'CONTACT_VIEW_EXPIRED' =>
            'Просмотр истёк. Обновите список перед подтверждением.',
          'HEAD_CHANGED' => 'Редакция изменилась. Обновите данные каталога.',
          'IAM_ROLE_VERSION_CHANGED' => 'Полномочия изменились на сервере. Найдите аккаунт заново.',
          'IAM_EMAIL_LOOKUP_UNAVAILABLE' =>
            'Серверный поиск по подтверждённому email недоступен.',
          'RESOURCE_REFRESH_NOT_DUE' => 'Повторное измерение пока недоступно.',
          'RATING_NOT_AVAILABLE' => 'Оценок для этой редакции рейтинга нет.',
          _ => 'Сервер не подтвердил операцию.',
        };
        try {
          _pending = await _signals.client.pendingAdminCommand();
        } catch (_) {
          // A denied or changed session cannot recover this panel's journal.
        }
      }
    } finally {
      if (_active) setState(() => _busy = false);
    }
  }

  Future<void> _read() async {
    final detail = widget.detail;
    if (detail == P22AdminDetail.iam) {
      _iamActor = null;
    }
    final result = await _signals.client.adminDetail(detail, switch (detail) {
      P22AdminDetail.statistics => {'from': null, 'to': null},
      P22AdminDetail.diagnostics => {'limit': 30},
      _ => {},
    });
    if (!_active) return;
    if (detail == P22AdminDetail.catalog) {
      final at = _observedAt(result);
      final errors = decodeP22AdminMetric(
        'catalog',
        'catalogErrors',
        result['catalogErrors'],
        _signals.clock(),
        sampledAt: at,
      );
      await _signals.observeV1Details({
        'catalog': {'catalogErrors': errors},
      });
    }
    if (detail == P22AdminDetail.statistics) {
      await _applyStatistics(result);
      await _readContact(null);
    }
    if (!_active) return;
    _data = result;
    _pending = await _signals.client.pendingAdminCommand();
    if (detail == P22AdminDetail.iam) {
      _iamActor = null;
      if (P22StagingClient.iamWritesEnabled) {
        _iamActor = await _signals.client.iamActor();
      }
    }
  }

  DateTime _observedAt(Map result) {
    final at = result['observedAt'];
    final time = at is String ? DateTime.tryParse(at) : null;
    if (time == null ||
        !time.isUtc ||
        time.millisecondsSinceEpoch <= 0 ||
        time.isAfter(_signals.clock().add(const Duration(minutes: 1))) ||
        result['scope'] != 'client:public') {
      throw const FormatException('P22_ADMIN_DETAIL');
    }
    return time;
  }

  Future<void> _applyStatistics(Map result) async {
    final count = result['unseenContactTransitions'];
    final at = _observedAt(result);
    if (count is! int || count < 0 || count > 2147483647) {
      throw const FormatException('P22_ADMIN_STATISTICS');
    }
    await _signals.observeV1Details({
      'statistics': {
        'unseenContactTransitions': AdminObservation22(
          state: count > 0 ? 'problem' : 'verified',
          value: count,
          source: 'authoritative-sql',
          scope: 'client:public',
          coverage: 'per-admin-acknowledgment',
          quality: 'verified',
          observedAt: at,
          period: 'Текущее',
        ),
      },
    });
  }

  Future<void> _readContact(Object? cursor) async {
    final data = await _signals.client.adminDetail(P22AdminDetail.contact, {
      'limit': 20,
      'before': cursor,
    });
    if (!_active) return;
    final items = data['items'], view = data['view'];
    if (items is! List ||
        items.length > 20 ||
        items.any(
          (row) =>
              row is! Map ||
              !p22AdminHash(row['eventKey']) ||
              row['seen'] is! bool ||
              row['receivedAt'] is! int ||
              !const {'OPENED', 'HANDOFF'}.contains(row['kind']) ||
              (row['kind'] == 'HANDOFF' &&
                  !const {'email', 'telegram'}.contains(row['channel'])),
        )) {
      throw const FormatException('P22_ADMIN_CONTACT');
    }
    if (view != null) {
      final shown = items
          .where((r) => r['kind'] == 'HANDOFF' && r['seen'] == false)
          .map((r) => r['eventKey'])
          .toSet();
      if (view is! Map ||
          view['keys'] is! List ||
          (view['keys'] as List).length != shown.length ||
          !(view['keys'] as List).every(shown.contains)) {
        throw const FormatException('P22_ADMIN_CONTACT');
      }
    }
    _contact = data;
  }

  bool _belongs(P22AdminCommand command) => switch (widget.detail) {
    P22AdminDetail.catalog =>
      command == P22AdminCommand.integrity ||
          command == P22AdminCommand.rebuild,
    P22AdminDetail.statistics => command == P22AdminCommand.contactAck,
    P22AdminDetail.iam => command == P22AdminCommand.iamRole && P22StagingClient.iamWritesEnabled && _iamActor?.canManage == true,
    P22AdminDetail.diagnostics =>
      widget.includeIncidents && command == P22AdminCommand.incidentAck,
    _ => false,
  };

  Future<void> _execute(P22AdminIntent intent) => _run(() async {
    if (intent.command == P22AdminCommand.iamRole) {
      // runAdminCommand checks current canonical actor, role and generation
      // before writing or retrying the exact durable intent.
      // Do not infer success from the previous lookup while the change is pending.
      _lookup = null;
    }
    final receipt = await _signals.client.runAdminCommand(intent);
    if (!_active) return;
    _pending = null;
    final confirmation = _receiptText(intent, receipt);
    _notice = confirmation;
    _data = null;
    if(intent.command==P22AdminCommand.iamRole&&receipt['source']=='gas7-authority'){
      // Display the actual GAS7 account already read by the completed
      // operation; do not substitute another SQL projection or re-send.
      _lookup={'source':'gas7-authority','account':receipt['account']};
    }
    try {
      await _read();
      if (intent.command == P22AdminCommand.iamRole && receipt['source']!='gas7-authority') {
        final current = await _signals.client.adminDetail(P22AdminDetail.lookup, {
          'by':'accountId','value':intent.body['accountId'],
        });
        if (!_active) {
          return;
        }
        final raw = current['account'];
        if (raw is! Map) {
          throw const FormatException('P22_IAM_READBACK');
        }
        final readback = P22IamAccount(raw);
        final applied = P22IamAccount(receipt['account'] as Map);
        if (readback.accountId != applied.accountId || readback.roleVersion < applied.roleVersion ||
            readback.roleVersion == applied.roleVersion &&
              (readback.role != applied.role || readback.lead != applied.lead)) {
          throw const FormatException('P22_IAM_READBACK');
        }
        _lookup = current;
        _notice = readback.roleVersion == applied.roleVersion && readback.role == applied.role && readback.lead == applied.lead
            ? '$confirmation Актуальные полномочия сверены.'
            : '$confirmation После операции полномочия изменились; показано текущее состояние.';
      }
    } catch (_) {
      if (_active) _notice = '$confirmation Детали пока не обновились.';
      rethrow;
    }
  });

  String _receiptText(
    P22AdminIntent intent,
    Map receipt,
  ) => switch (intent.command) {
    P22AdminCommand.integrity ||
    P22AdminCommand.rebuild => switch (receipt['status']) {
      'FAIL' => 'Проверка каталога выявила ошибку (${receipt['code']}).',
      'PASS' => 'Связи снимка в SQL проверены. Байты хранилища отдельно не проверялись.',
      'SQL_FALLBACK_VERIFIED' => 'Снимок SQL проверен, обновление проекции поставлено в очередь. Доставка в KV ещё не подтверждена.',
      _ => 'Связи снимка проверены частично. Байты хранилища не проверялись.',
    },
    P22AdminCommand.incidentAck =>
      'Просмотр записи подтверждён. Инцидент этим действием не закрывается.',
    P22AdminCommand.contactAck => 'Просмотр выбранного перехода подтверждён.',
    P22AdminCommand.iamRole => receipt['source']=='gas7-authority'
      ? (receipt['receipt']==null?'GAS7: изменение подтверждено чтением точной операции из реестра.':
        'GAS7: квитанция изменения получена, текущая роль сверена.')
      : 'Сервер подтвердил изменение полномочий.',
  };

  Future<void> _catalogAction(P22AdminCommand command, String snapshot) async {
    final rebuild = command == P22AdminCommand.rebuild;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          rebuild
              ? 'Обновить проекцию каталога?'
              : 'Проверить целостность каталога?',
        ),
        content: const Text(
          'Команда действует только на показанную редакцию каталога.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Подтвердить'),
          ),
        ],
      ),
    );
    if (confirmed != true || !_active) return;
    await _execute(
      P22AdminIntent(command, {
        'requestId': newId(),
        'expectedSnapshotId': snapshot,
      }),
    );
  }

  Future<void> _lookupAccount() => _run(() async {
    _lookup = null;
    final result = await _signals.client.adminDetail(P22AdminDetail.lookup, {
      'by': _lookupBy,
      'value': _query.text.trim(),
    });
    if (_active) _lookup = result;
  });

  P22IamAccount? get _targetIam {
    final raw = _lookup?['account'];
    if (raw is! Map) {
      return null;
    }
    try {
      return P22IamAccount(raw);
    } catch (_) {
      return null;
    }
  }

  Future<void> _changeIam() async {
    final actor = _iamActor, target = _targetIam;
    if (_busy || !_active || _pending != null || actor == null ||
        target == null || !actor.canEdit(target)) {
      return;
    }
    final intent = await showP22IamEditor(context,actor,target);
    if (intent == null || !_active) {
      return;
    }
    await _execute(intent);
  }

  Future<void> _confirmStaff(Map link) async {
    final target=_targetIam,actor=_iamActor;
    if(!_active||_busy||_pending!=null||target==null||actor==null||!actor.canEdit(target))return;
    final iid=link['iid'] as String,trust=link['trustRevision'] as String;
    final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Подтвердить STAFF'),
      content:Text('Допустить устройство $iid к служебной роли ${target.role}?'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Отмена')),
        TextButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Подтвердить'))]));
    if(yes!=true||!_active)return;
    await _run(() async {
      _lookup=null; // Unknown result requires a fresh authoritative lookup, never automatic resend.
      await _signals.client.confirmStaff(target,iid,trust,newId());
      if(_active)_notice='Служебный допуск подтверждён. Обновите поиск.';
    });
  }

  static const _dimensionLabels = {
    'immersion': 'Погружение',
    'comfort': 'Комфорт',
    'result': 'Результат',
    'overall': 'Общая оценка',
  };

  bool _validScale(Object? value) {
    if (value is! Map || value.length != 2 || !value.containsKey('average')) {
      return false;
    }
    final count = value['count'], average = value['average'];
    return count is int &&
        count >= 0 &&
        (count == 0
            ? average == null
            : average is num && average >= 1 && average <= 5);
  }

  Future<void> _lookupRatings() => _run(() async {
    _rating = null;
    final programme = _query.text.trim(), epoch = _epoch.text.trim();
    if (!p22AdminId(programme) || !p22AdminId(epoch)) {
      throw const FormatException('P22_RATING_LOOKUP');
    }
    final result = await _signals.client.adminDetail(P22AdminDetail.ratings, {
      'programId': programme,
      'ratingEpochId': epoch,
    });
    final scales = result['scales'];
    if (result['programId'] != programme ||
        result['ratingEpochId'] != epoch ||
        scales is! Map ||
        scales.length != _dimensionLabels.length ||
        !_dimensionLabels.keys.every((key) => _validScale(scales[key]))) {
      throw const FormatException('P22_RATING_DETAIL');
    }
    if (_active) _rating = result;
  });

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _signals,
    builder: (context, _) {
      if (!_active) {
        return const ListTile(
          title: Text('Подтверждённые детали P22 недоступны'),
        );
      }
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          OutlinedButton(
            onPressed: _busy ? null : () => _run(_read),
            child: const Text('Обновить детали'),
          ),
          if (_busy) const LinearProgressIndicator(),
          if (_notice != null)
            Padding(padding: const EdgeInsets.all(8), child: Text(_notice!)),
          if (_pending case final pending?)
            if (_belongs(pending.command)) ...[
              if (pending.command == P22AdminCommand.iamRole)
                Text('Не подтверждено: ${pending.body['accountId']} → ${iamRoleLabel(pending.body['role'] as String,pending.body['canManageSubordinateRoles'] as bool)}'),
              OutlinedButton(
                onPressed: _busy ? null : () => _execute(pending),
                child: Text(pending.command==P22AdminCommand.iamRole&&P22StagingClient.r1Enabled
                  ?'Проверить результат в GAS7':'Повторить неподтверждённую команду'),
              ),
            ],
          if (_data case final data?)
            ...switch (widget.detail) {
              P22AdminDetail.catalog => _catalog(data),
              P22AdminDetail.statistics => _statistics(data),
              P22AdminDetail.diagnostics => _diagnostics(data),
              P22AdminDetail.iam => _iam(data),
              _ => const <Widget>[],
            },
        ],
      );
    },
  );

  Iterable<Widget> _counts(Map? values, Map<String, String> labels) sync* {
    for (final entry in labels.entries) {
      final count = values?[entry.key];
      yield ListTile(
        dense: true,
        title: Text(entry.value),
        trailing: Text(count is int && count >= 0 ? '$count' : 'Нет данных'),
      );
    }
  }

  List<Widget> _catalog(Map data) {
    final head = data['head'], published = data['published'];
    final id = head is Map ? head['snapshotId'] : null;
    final canAct =
        !_busy &&
        _pending == null &&
        id is String &&
        RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(id);
    return [
      if (head is Map && head['catalogRevision'] is int)
        ListTile(title: Text('Редакция каталога ${head['catalogRevision']}')),
      ..._counts(published is Map ? published : null, const {
        'programs': 'Программы',
        'courses': 'Курсы',
        'modules': 'Модули',
        'tracks': 'Треки',
        'unclassified': 'Без классификации',
      }),
      if (data['observedAt'] is String &&
          data['coverage'] == 'current-exact-catalog-head')
        ListTile(
          dense: true,
          title: const Text('Источник: текущий снимок SQL'),
          subtitle: Text(data['observedAt'] as String),
        ),
      OutlinedButton(
        onPressed: canAct
            ? () => _catalogAction(P22AdminCommand.integrity, id)
            : null,
        child: const Text('Проверить целостность'),
      ),
      OutlinedButton(
        onPressed: canAct
            ? () => _catalogAction(P22AdminCommand.rebuild, id)
            : null,
        child: const Text('Обновить проекцию каталога'),
      ),
    ];
  }

  List<Widget> _statistics(Map data) => [
    if (data['coverageSince'] is String && data['observedAt'] is String)
      ListTile(
        title: const Text('Подтверждённые события P22'),
        subtitle: Text('С ${data['coverageSince']} по ${data['observedAt']}'),
      ),
    ..._counts(data, const {
      'downloads': 'Подтверждённые скачивания',
      'telegramHandoffs': 'Переходы в Telegram',
      'emailHandoffs': 'Переходы в почту',
      'contactOpens': 'Открытия контактов',
      'activeTransferErrors': 'Наблюдаемые ошибки передачи',
      'unseenContactTransitions': 'Непросмотренные переходы',
    }),
    if (_contact case final contact?) ...[
      for (final row in contact['items'] as List)
        ListTile(
          title: Text(
            row['kind'] == 'OPENED'
                ? 'Открытие контактов'
                : row['channel'] == 'email'
                ? 'Переход в почту'
                : 'Переход в Telegram',
          ),
          subtitle: Text(
            '${DateTime.fromMillisecondsSinceEpoch(row['receivedAt'] as int).toLocal()}',
          ),
          trailing:
              row['kind'] == 'HANDOFF' &&
                  row['seen'] == false &&
                  contact['view'] != null
              ? TextButton(
                  onPressed: _busy || _pending != null
                      ? null
                      : () => _execute(
                          P22AdminIntent(P22AdminCommand.contactAck, {
                            'requestId': newId(),
                            'eventKeys': [row['eventKey']],
                            'view': contact['view'],
                          }),
                        ),
                  child: const Text('Просмотрено'),
                )
              : null,
        ),
      if (contact['next'] is Map)
        TextButton(
          onPressed: _busy
              ? null
              : () => _run(() => _readContact(contact['next'])),
          child: const Text('Более ранние события'),
        ),
    ],
    const ListTile(title: Text('Оценки по программе и редакции рейтинга')),
    TextField(
      controller: _query,
      maxLength: 128,
      decoration: const InputDecoration(labelText: 'ID программы'),
    ),
    TextField(
      controller: _epoch,
      maxLength: 128,
      decoration: const InputDecoration(labelText: 'ID редакции рейтинга'),
    ),
    OutlinedButton(
      onPressed: _busy ? null : _lookupRatings,
      child: const Text('Найти оценки'),
    ),
    if (_rating case final rating?)
      for (final entry in _dimensionLabels.entries)
        _scaleTile(entry.value, rating['scales'][entry.key] as Map),
  ];

  Widget _scaleTile(String label, Map scale) => ListTile(
    title: Text(label),
    subtitle: Text('Ответов: ${scale['count']}'),
    trailing: scale['average'] is num
        ? Text((scale['average'] as num).toStringAsFixed(2))
        : null,
  );

  List<Widget> _diagnostics(Map data) {
    final incidents = data['incidents'], ops = data['operations'];
    if (data['userDataIncluded'] != false) {
      return const [ListTile(title: Text('Детали диагностики недоступны'))];
    }
    return [
      if (!widget.includeIncidents)
        ..._counts(data['queue'] is Map ? data['queue'] as Map : null, const {
          'queued': 'В очереди',
          'running': 'Выполняются',
        }),
      if (!widget.includeIncidents && ops is List && ops.length <= 30)
        for (final row in ops)
          if (row is Map &&
              row['kind'] == 'CAPSULE_PROOF' &&
              p22AdminId(row['state']) &&
              row['attempts'] is int)
            ListTile(
              title: const Text('Проверка капсулы'),
              subtitle: Text('${row['state']} · попыток ${row['attempts']}'),
            ),
      if (widget.includeIncidents &&
          incidents is List &&
          incidents.length <= 30)
        for (final row in incidents)
          if (row is Map &&
              p22AdminId(row['code']) &&
              p22AdminId(row['incidentId']) &&
              row['observedAt'] is int &&
              row['seen'] is bool)
            ListTile(
              title: Text(row['code'] as String),
              subtitle: Text(row['resolvedAt'] == null ? 'Открыт' : 'Закрыт'),
              trailing: row['seen'] == false
                  ? TextButton(
                      onPressed: _busy || _pending != null
                          ? null
                          : () => _execute(
                              P22AdminIntent(P22AdminCommand.incidentAck, {
                                'requestId': newId(),
                                'incidentId': row['incidentId'],
                                'observedAt': row['observedAt'],
                              }),
                            ),
                      child: const Text('Просмотрено'),
                    )
                  : null,
            ),
    ];
  }

  List<Widget> _iam(Map data) {
    final roles = data['roles'],
        owners = data['ownerComposition'],
        account = _lookup?['account'];
    final installs = _lookup?['installations'],staffLinks=_lookup?['staffLinks'];
    return [
      ..._counts(data, const {
        'registeredAccounts': 'Учётные записи',
        'newAccounts24h': 'За 24 часа',
        'newAccounts48h': 'За 48 часов',
        'newAccounts7d': 'За 7 дней',
        'unauthorizedOwnerRows': 'Неподтверждённые роли OWNER',
      }),
      if (owners is Map)
        ..._counts(owners, const {
          'configured': 'Настроено OWNER',
          'registered': 'Зарегистрировано OWNER',
        }),
      if(P22StagingClient.r1Enabled)
        const Text('Сводка ролей и установок — SQL-проекция. Точная роль аккаунта для редактирования проверяется в GAS7.'),
      if (roles is List && roles.length <= 12)
        for (final role in roles)
          if (role is Map &&
              p22AdminId(role['role']) &&
              role['lead'] is bool &&
              role['count'] is int)
            ListTile(
              title: Text(
                role['lead'] == true ? 'Главный ADMIN' : role['role'] as String,
              ),
              trailing: Text('${role['count']}'),
            ),
      DropdownButton<String>(
        value: _lookupBy,
        items: [
          const DropdownMenuItem(value: 'accountId', child: Text('ID аккаунта')),
          const DropdownMenuItem(
            value: 'installationId',
            child: Text('ID установки'),
          ),
          if (!P22StagingClient.r1Enabled)
            const DropdownMenuItem(
              value: 'verifiedEmail',
              child: Text('Подтверждённый email'),
            ),
        ],
        onChanged: _busy
            ? null
            : (value) => setState(() {
                _lookupBy = value!;
                _query.clear();
                _lookup = null;
              }),
      ),
      TextField(
        controller: _query,
        maxLength: 254,
        autocorrect: false,
        decoration: const InputDecoration(labelText: 'Точное значение'),
      ),
      OutlinedButton(
        onPressed: _busy ? null : _lookupAccount,
        child: const Text('Найти аккаунт'),
      ),
      if (_lookup != null && account == null)
        const ListTile(title: Text('Совпадение не найдено')),
      if (account is Map &&
          p22AdminId(account['accountId']) &&
          p22AdminId(account['role']) &&
          account['roleVersion'] is int)
        ListTile(
          title: Text(account['accountId'] as String),
          subtitle: Text(
            '${account['role']} · редакция прав ${account['roleVersion']}${_lookup?['source']=='gas7-authority'?' · GAS7':''}',
          ),
        ),
      if (P22StagingClient.iamWritesEnabled && _targetIam != null && _iamActor != null && _iamActor!.canEdit(_targetIam!))
        OutlinedButton(
          key: const Key('iam-edit-role'),
          onPressed: _busy || _pending != null ? null : _changeIam,
          child: const Text('Изменить полномочия'),
        ),
      if (staffLinks is List && staffLinks.length<=20)
        for(final link in staffLinks)
          if(link is Map&&p22AdminId(link['iid'])&&link['trustRevision'] is String)
            ListTile(title:Text('MASTER ${link['iid']}'),subtitle:Text('${link['admissionScope']} · ${link['status']}'),
              trailing:link['admissionScope']=='BASE'&&link['status']=='ACTIVE'&&link['blocked']==false&&
                _targetIam!=null&&_iamActor!=null&&_iamActor!.canEdit(_targetIam!)&&const ['ADMIN','EDITOR'].contains(_targetIam!.role)
                ?TextButton(onPressed:_busy||_pending!=null?null:()=>_confirmStaff(link),child:const Text('STAFF')):null),
      if (installs is List && installs.length <= 20)
        for (final installation in installs)
          if (installation is Map &&
              p22AdminId(installation['installationId']) &&
              installation['blocked'] is bool)
            ListTile(
              title: Text(installation['installationId'] as String),
              subtitle: Text(
                installation['blocked'] == true ? 'Заблокирована' : 'Доступна',
              ),
            ),
      if (_lookup?['installationsTruncated'] == true)
        const ListTile(title: Text('Показаны первые 20 установок')),
    ];
  }
}

class P22DriveRefresh extends StatefulWidget {
  const P22DriveRefresh({super.key, required this.signals});
  final P22AdminSignals signals;
  @override
  State<P22DriveRefresh> createState() => _P22DriveRefreshState();
}

class _P22DriveRefreshState extends State<P22DriveRefresh> {
  bool _loading = false;
  String? _result;

  Future<void> _refresh() async {
    final signals = widget.signals;
    final identity = (signals.client.owner(), signals.client.epoch());
    bool active() =>
        mounted &&
        signals.v1DetailsAvailable &&
        identity == (signals.client.owner(), signals.client.epoch());
    setState(() {
      _loading = true;
      _result = null;
    });
    try {
      final read = await signals.withV1Details(
        signals.client.refreshAdminDrive,
      );
      if (!active()) return;
      await signals.observeV1Details({
        'server': {'drive': read.observation},
      });
      _result = read.refreshed
          ? 'Квота Drive получена'
          : 'Новое измерение Drive недоступно';
    } catch (_) {
      _result = 'Новое измерение Drive не подтверждено';
    } finally {
      if (active()) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    children: [
      OutlinedButton(
        onPressed: _loading ? null : _refresh,
        child: const Text('Обновить квоту Google Drive'),
      ),
      if (_result != null) Text(_result!),
    ],
  );
}
