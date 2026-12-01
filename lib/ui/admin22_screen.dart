import 'catalog22_batch_screen.dart';
import 'course22_editor.dart';

import 'dart:convert';

import 'package:flutter/material.dart';

import '../models/session_plan.dart' show newId;
import '../models/admin22_presentation.dart';
import 'alchemist_catalog_screen.dart';
import 'design.dart';
import 'alchemist_sync_screen.dart';
import '../services/alchemist_errors.dart';
import '../services/p22_staging_client.dart';
import '../services/project22_runtime.dart';
import '../services/session_controller.dart';
import 'alchemist_store_screen.dart';
import 'rating22_summary.dart';
import 'vitrine_settings_screen.dart';
import 'rating_policy22_screen.dart';

export '../models/admin22_presentation.dart';

const metricLabels22 = {
  'published': 'Опубликовано',
  'drafts': 'Черновики',
  'pending': 'Ожидают',
  'errors': 'Ошибки',
  'installs': 'Установки',
  'downloads': 'Загрузки',
  'consentedFeedback': 'Добровольные отзывы',
  'ratingTargets': 'Материалы с оценками',
  'queued': 'В очереди',
  'incidents': 'Инциденты',
  'metadata': 'API',
  'storageQuota': 'Storage',
  'databaseQuota': 'БД',
  'outbound': 'Исходящий трафик',
  'apiQuota': 'Лимит API',
  'verifiedIdentities': 'Подтверждённые пользователи',
  'roleAssignments': 'Назначения ролей',
  'lastUploaded': 'Последняя копия',
  'restoreVerified': 'Проверено восстановление',
};
Iterable<MapEntry<String, dynamic>> summaryMetrics22(Map metrics) => [
  for (final k in metricLabels22.keys.where(metrics.containsKey))
    MapEntry(k, metrics[k]),
  for (final k in metrics.keys.where((k) => !metricLabels22.containsKey(k)))
    MapEntry(k.toString(), metrics[k]),
].take(3);

String adminState22(Map? section, {bool stale = false}) {
  final metrics =
      (section?['metrics'] as Map?)?.values.cast<Map>().toList() ?? [];
  if (metrics.any((m) => m['state'] == 'problem')) return 'problem';
  if (stale ||
      metrics.isEmpty ||
      metrics.any((m) => m['state'] != 'verified')) {
    return 'unknown';
  }
  return 'healthy';
}

Color adminColor22(String state) => switch (state) {
  'problem' => const Color(0xffff2868),
  'healthy' => const Color(0xffa6ff44),
  _ => const Color(0xffffe34d),
};

class Admin22Screen extends StatefulWidget {
  const Admin22Screen({super.key, required this.controller});
  final SessionController controller;
  @override
  State<Admin22Screen> createState() => _Admin22ScreenState();
}

class _Admin22ScreenState extends State<Admin22Screen> {
  Project22Runtime? get r => widget.controller.project22;
  bool busy = false;
  void changed() {
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    r?.addListener(changed);
    widget.controller.policy.addListener(changed);
    widget.controller.addListener(changed);
    // Startup already requests the shared snapshot. Opening this screen does
    // not enqueue a duplicate refresh. Manual refresh uses the existing queue.
  }

  @override
  void dispose() {
    r?.removeListener(changed);
    widget.controller.policy.removeListener(changed);
    widget.controller.removeListener(changed);
    super.dispose();
  }

  bool get allowed => !widget.controller.policy.clientEdition &&
      (widget.controller.policy.isAuthor || r?.admin == true);

  bool get stale => (r?.stale ?? true) ||
      !adminOverviewFresh22(r?.overview, DateTime.now());

  Future<void> refresh() async {
    if (busy || !allowed) return;
    setState(() => busy = true);
    try {
      await Future.wait([
        if (r != null) r!.refresh(widget.controller.cloudQueue),
        if (widget.controller.metadata != null)
          widget.controller.metadata!.refresh(widget.controller.cloudQueue),
      ]);
    } catch (_) {
      /* LastGood status is retained. */
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Map? section(String id) => adminSection22(r?.overview, id);
  Future<void> open(String id) async {
    if (!allowed) return;
    final c = widget.controller;
    final originalGeneration = c.diary?.api?.identityGeneration ?? 0;
    final p22 = id == 'server' || id == 'backups' ? c.p22Admin : null;
    final p22Epoch = p22?.epoch();
    final page = switch (id) {
      'publications' =>
        c.diary == null
            ? Scaffold(appBar: AppBar(title: const Text('Публикации и витрина')), body: const Center(child: Text('Дневник недоступен')))
            : PublicationsVitrineScreen(diary: c.diary!),
      'catalog' => AdminPair22(
        title: 'Каталог и материалы',
        tabs: const ['Материалы', 'Структура каталога'],
        children: [
          AdminCatalogMaterialPanel22(controller: c, runtime: r),
          CategoryPanel22(runtime: r),
        ],
      ),
      'statistics' => Statistics22Screen(runtime: r),
      'operations' => AdminPair22(
        title: 'Операции и диагностика',
        tabs: const ['Операции', 'Журнал и диагностика'],
        children: [
          RemotePanel22(
            runtime: r,
            operation: 'project.operations',
            listKey: 'jobs',
            allowRun: false,
            header: Column(children: [
              const Text('Серверные операции (прежний контракт)'),
              TextButton(
                onPressed: c.capsules != null && c.transferOwner != null
                    ? () => AlchemistSyncScreen.open(navigator: Navigator.of(context), controller: c)
                    : null,
                child: const Text('Локальная очередь Android'),
              ),
            ]),
          ),
          RemotePanel22(
            runtime: r,
            operation: 'project.incidents',
            listKey: 'incidents',
            header: const Column(children: [
              Text('Журнал серверных инцидентов (прежний контракт)'),
              OutlinedButton(onPressed: null, child: Text('Экспорт диагностического отчёта')),
            ]),
          ),
        ],
      ),
      'server' => MetricDashboard22(
        title: 'Состояние сервера и лимиты',
        section: section('server'),
        stale: stale,
        p22Overview: p22?.adminOverview(),
      ),
      'users' => AdminPair22(
        title: 'Пользователи и доступ',
        tabs: const ['Пользователи', 'Роли и права'],
        children: [
          const AdminUsersScaffold22(),
          const AdminRolesScaffold22(),
        ],
      ),
      _ => AdminPair22(
        title: 'Резервные копии',
        tabs: const ['Резервные копии', 'Настройки и восстановление'],
        children: [
          if (p22 != null)
            P22BackupReadPanel(client: p22)
          else
            RemotePanel22(
              runtime: r,
              operation: 'project.backups',
              listKey: 'backups',
            ),
          const AdminRecoveryScaffold22(),
        ],
      ),
    };
    final originalOwner = c.transferOwner;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => ListenableBuilder(
          listenable: Listenable.merge([c.policy, c, ?c.diary, ?r]),
          builder: (_, child) =>
              allowed && c.transferOwner == originalOwner &&
                  originalGeneration == (c.diary?.api?.identityGeneration ?? 0) &&
                  p22?.epoch() == p22Epoch &&
                  (p22 != null || r == null ||
                      ['publications', 'catalog'].contains(id) ||
                      !r!.accessDenied)
              ? page
              : const Scaffold(body: Center(child: Text('Доступ изменён'))),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!allowed) {
      return Scaffold(appBar: AppBar(title: const Text('Доступ недоступен')));
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text('Управление'),
        actions: [
          IconButton(
            tooltip: 'Обновить всё',
            onPressed: busy || (r == null && widget.controller.metadata == null) ? null : refresh,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        children: [
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(
              r?.status ?? 'Серверный протокол №22 выключен. Доступные локальные функции сохранены; серверные показатели не получены.',
            ),
          ),
          for (final item in admin22Sections)
            AdminOverviewRow22(
              id: item.$1, title: item.$2, section: section(item.$1),
              stale: stale, onTap: () => open(item.$1),
            ),
          if (r?.overview != null)
            Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                'Источник: ${r!.overview!['source']} · ${r!.overview!['updatedAt']}',
              ),
            ),
        ],
      ),
    );
  }
}

class AdminPair22 extends StatelessWidget {
  const AdminPair22({
    super.key,
    required this.title,
    required this.tabs,
    required this.children,
  });
  final String title;
  final List<String> tabs;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    child: Scaffold(
      appBar: AppBar(
        title: Text(title),
        bottom: TabBar(isScrollable: true, tabs: [for (final t in tabs) Tab(text: t)]),
      ),
      body: TabBarView(children: children),
    ),
  );
}

class MetricDashboard22 extends StatelessWidget {
  const MetricDashboard22({
    super.key,
    required this.title,
    required this.section,
    required this.stale,
    this.p22Overview,
  });
  final String title;
  final Map? section;
  final bool stale;
  final Future<P22AdminOverview>? p22Overview;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(title)),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text('Ресурсные показатели обновляются при открытии раздела.'),
        const AdminMetricGrid22(id: 'server'),
        const Text('KV: занятый объём / применимый лимит. Порог внимания 80%, критический порог прибора 95%. Без двух измерений процент не рассчитывается.'),
        if (section == null)
          const Text('Источник не предоставил подтверждённых измерений.'),
        if (stale) const Text('Актуальность данных не подтверждена'),
        if (p22Overview != null)
          FutureBuilder<P22AdminOverview>(
            future: p22Overview,
            builder: (context, snapshot) {
              if (snapshot.hasError) {
                return const ListTile(title: Text('Сводка P22 недоступна'));
              }
              final data = snapshot.data;
              if (data == null) {
                return const ListTile(title: Text('Запрашиваю сводку P22…'));
              }
              return Column(
                children: [
                  ListTile(
                    title: const Text('P22 STAGING · PostgreSQL'),
                    subtitle: Text(
                      'Пользователи: ${data.accounts} · '
                      'Заблокированные установки: ${data.blockedInstallations}\n'
                      'События в очереди: ${data.pendingProjectionEvents} · '
                      'Редакция каталога: ${data.catalogRevision ?? 'нет данных'}\n'
                      '${data.observedAt.toLocal()}',
                    ),
                  ),
                  _DriveQuota22(quota: data.driveQuota),
                ],
              );
            },
          ),
        if (p22Overview == null) const _DriveQuota22(quota: null),
        if (section?['metrics'] is Map)
          const Text('Данные прежнего контракта (не сводка P22)'),
        for (final e in (section?['metrics'] as Map? ?? {}).entries.where((e) => e.value is Map))
          ListTile(
            title: Text(metricLabels22[e.key] ?? e.key),
            subtitle: Text(
              'Источник: ${e.value['source']} · ${e.value['updatedAt']}',
            ),
            trailing: Text('${e.value['value'] ?? 'Нет данных'}'),
          ),
      ],
    ),
  );
}

class _DriveQuota22 extends StatelessWidget {
  const _DriveQuota22({required this.quota});
  final P22DriveQuota? quota;

  @override
  Widget build(BuildContext context) {
    final value = quota;
    if (value == null) {
      return const ListTile(title: Text('Google Drive'), subtitle: Text('Нет данных об объёме'));
    }
    final used = value.usedBytes, limit = value.limitBytes;
    final percent = limit != null && limit > BigInt.zero
        ? (used * BigInt.from(100)) ~/ limit
        : null;
    final critical = percent != null && percent >= BigInt.from(95);
    final alert = percent != null && percent >= BigInt.from(80);
    return ListTile(
      leading: Icon(Icons.storage_outlined, color: adminColor22(
        percent == null ? 'unknown' : critical ? 'problem' : alert ? 'warning' : 'healthy',
      )),
      title: Text('Google Drive', style: TextStyle(color: alert ? adminColor22('problem') : null)),
      subtitle: Text(
        'Занято: $used байт · Лимит: ${limit == null ? 'нет данных' : '$limit байт'}\n'
        '${value.observedAt.toLocal()}',
      ),
      trailing: percent == null ? null : Text('$percent%'),
    );
  }
}

class Statistics22Screen extends StatelessWidget {
  const Statistics22Screen({super.key, required this.runtime});
  final Project22Runtime? runtime;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Статистика и оценки')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        const Text(
          'Установки программ, загрузки, оценки и переходы к записи учитываются отдельно. Личные записи не запрашиваются.',
        ),
        AdminMetricGrid22(id: 'statistics', section: adminSection22(runtime?.overview, 'statistics')),
        const Text('Запись к мастеру', style: TextStyle(fontWeight: FontWeight.bold)),
        const Text('Открытия окна: Нет данных · Переходы к контакту: Нет данных'),
        const OutlinedButton(onPressed: null, child: Text('Отметить просмотренные переходы')),
        const Text('Подключение событий и подтверждение просмотра ожидают серверного контракта.'),
        if (runtime?.ratings == null)
          const Text('Нет подтверждённой сводки оценок'),
        for (final s in runtime?.ratings?['snapshot']?['items'] as List? ?? [])
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${s['target']['type']} · ${s['target']['contentId']}'),
                Rating22Summary(
                  value: Map<String, dynamic>.from(s),
                  stale: runtime!.stale,
                ),
                Text(
                  'Рассчитано: ${s['computedAt']} · ${s['weighted']['algorithmId']}@${s['weighted']['algorithmVersion']}',
                ),
              ],
            ),
          ),
        OutlinedButton(
          onPressed: runtime?.admin == true
              ? () => Navigator.push<void>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => RatingPolicy22Screen(runtime: runtime!),
                  ),
                )
              : null,
          child: const Text('Модель рейтинга'),
        ),
      ],
    ),
  );
}

class RemotePanel22 extends StatefulWidget {
  const RemotePanel22({
    super.key,
    required this.runtime,
    required this.operation,
    required this.listKey,
    this.allowRun = false,
    this.header,
  });
  final Project22Runtime? runtime;
  final String operation, listKey;
  final bool allowRun;
  final Widget? header;
  @override
  State<RemotePanel22> createState() => _RemotePanel22State();
}

class _RemotePanel22State extends State<RemotePanel22> {
  List rows = [];
  String? status;
  bool busy = false, received = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    if (widget.runtime?.admin != true) {
      setState(() => status = 'Серверный источник недоступен; режим чтения.');
      return;
    }
    setState(() => busy = true);
    try {
      final v = await widget.runtime!.call(widget.operation, {});
      if (mounted) {
        final data = v[widget.listKey];
        if (data is! List) throw const FormatException('INVALID_ADMIN_LIST');
        setState(() { rows = data; received = true; status = null; });
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => status = 'Обновление недоступно. Предыдущие данные сохранены.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> run(Map job) async {
    setState(() => busy = true);
    try {
      await widget.runtime!.call('project.runOperation', {
        'operationId': job['operationId'],
      });
      await load();
    } catch (_) {
      if (mounted) {
        setState(
          () => status = 'Сервер не подтвердил выполнение; операция сохранена.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(12),
    children: [
      ?widget.header,
      if (status != null) Text(status!),
      TextButton(
        onPressed: busy || widget.runtime?.admin != true ? null : load,
        child: const Text('Запросить актуальные данные'),
      ),
      if (rows.isEmpty && !busy)
        Text(received ? 'Записей от источника нет' : 'Нет подтверждённых данных'),
      if (widget.operation == 'project.backups') ...const [
        AdminMetricGrid22(id: 'backups'),
        OutlinedButton(onPressed: null, child: Text('Создать резервную копию')),
        OutlinedButton(onPressed: null, child: Text('Проверить целостность')),
        OutlinedButton(onPressed: null, child: Text('Изолированный тест восстановления')),
        OutlinedButton(onPressed: null, child: Text('Подтвердить просмотр аварийного восстановления')),
        Text('Штатные команды P22 ожидают подключения проверенного API. Это не GAS6.'),
      ],
      for (final raw in rows.whereType<Map>())
        ListTile(
          title: Text(
            '${raw['state'] ?? raw['role'] ?? raw['code'] ?? raw['at'] ?? raw['uid'] ?? raw['id'] ?? 'Запись'}',
          ),
          subtitle: Text(const JsonEncoder.withIndent('  ').convert(raw)),
          trailing:
              widget.allowRun && ['QUEUED', 'WAITING'].contains(raw['state'])
              ? IconButton(
                  tooltip: 'Выполнить очередной шаг',
                  onPressed: busy ? null : () => run(raw),
                  icon: const Icon(Icons.play_arrow),
                )
              : null,
        ),
    ],
  );
}

class CategoryPanel22 extends StatefulWidget {
  const CategoryPanel22({super.key, required this.runtime});
  final Project22Runtime? runtime;
  @override
  State<CategoryPanel22> createState() => _CategoryPanel22State();
}

class _CategoryPanel22State extends State<CategoryPanel22> {
  List rows = [];
  String? status;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    try {
      if (widget.runtime?.admin != true) return;
      final r = await widget.runtime!.call('project.categories', {});
      if (mounted) setState(() => rows = r['categories']);
    } catch (_) {
      if (mounted) setState(() => status = 'Категории не получены.');
    }
  }

  Future<void> edit([Map? row]) async {
    final c = TextEditingController(text: row?['name']);
    String? parent = row?['parentId'];
    bool archived = row?['archived'] == true;
    final name = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Категория'),
        content: StatefulBuilder(
          builder: (_, update) => Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(controller: c, autofocus: true),
              DropdownButton<String>(
                value: parent ?? '',
                isExpanded: true,
                items: [
                  const DropdownMenuItem(
                    value: '',
                    child: Text('Корневая категория'),
                  ),
                  for (final r in rows.where((r) => r['id'] != row?['id']))
                    DropdownMenuItem(value: r['id'], child: Text(r['name'])),
                ],
                onChanged: (v) => update(() => parent = v!.isEmpty ? null : v),
              ),
              CheckboxListTile(
                value: archived,
                onChanged: (v) => update(() => archived = v!),
                title: const Text('Архивировать категорию'),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, c.text),
            child: const Text('Сохранить'),
          ),
        ],
      ),
    );
    c.dispose();
    if (name == null) return;
    try {
      await widget.runtime!.call('project.categoryEdit', {
        'requestId': newId(),
        'id': row?['id'] ?? newId(),
        'name': name,
        'parentId': parent,
        'archived': archived,
      });
      await load();
    } catch (_) {
      if (mounted) {
        setState(
          () => status =
              'Не сохранено: проверьте дубликат имени, права и подключение.',
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(12),
    children: [
      if (status != null) Text(status!),
      if (widget.runtime?.admin != true)
        const Text('Серверный источник структуры недоступен'),
      for (final r in rows)
        ListTile(
          title: Text(r['name']),
          subtitle: Text(r['parentId'] ?? 'Корневой раздел'),
          onTap: widget.runtime?.admin == true ? () => edit(r) : null,
        ),
      OutlinedButton(
        onPressed: widget.runtime?.admin == true ? () => edit() : null,
        child: const Text('Создать категорию'),
      ),
    ],
  );
}

/// Reuse existing editors. At large font sizes keep the actions scrollable
/// instead of squeezing the nested catalog list into a few pixels.
class AdminCatalogMaterialPanel22 extends StatelessWidget {
  const AdminCatalogMaterialPanel22({super.key, required this.controller, required this.runtime});
  final SessionController controller;
  final Project22Runtime? runtime;
  @override
  Widget build(BuildContext context) {
    final c = controller;
    final actions = <Widget>[
      if (c.policy.isAuthor && c.capsules != null)
        TextButton(
          onPressed: () => Navigator.push<void>(context, MaterialPageRoute(
            builder: (_) => AlchemistCatalogScreen(service: c.catalog),
          )),
          child: const Text('Карточки публикаций и черновики'),
        ),
      const Padding(
        padding: EdgeInsets.all(8),
        child: Text('Курсы · программы · модули · треки: статистика и проверка целостности пока не подключены.'),
      ),
      TextButton(
        onPressed: c.policy.isAuthor && c.capsules != null
            ? () => Navigator.push<void>(context, MaterialPageRoute(
                builder: (_) => Course22Drafts(controller: c),
              ))
            : null,
        child: const Text('Создать курс'),
      ),
      TextButton(
        onPressed: runtime?.admin == true
            ? () => Navigator.push<void>(context, MaterialPageRoute(
                builder: (_) => Catalog22BatchScreen(controller: c),
              ))
            : null,
        child: const Text('Управление материалами'),
      ),
    ];
    final catalogAvailable = c.capsules != null &&
        (c.catalog.api != null || c.metadata != null || c.p22Catalog != null);
    return LayoutBuilder(builder: (context, constraints) {
      if (MediaQuery.textScalerOf(context).scale(14) >= 24 || constraints.maxHeight < 400 || !catalogAvailable) {
        return ListView(children: [
          ...actions,
          TextButton(
            onPressed: !catalogAvailable ? null : () => Navigator.push<void>(context, MaterialPageRoute(
              builder: (_) => AlchemistStoreScreen(controller: c),
            )),
            child: const Text('Открыть каталог'),
          ),
          if (!catalogAvailable) const Text('Серверный каталог не подключён'),
        ]);
      }
      return Column(children: [
        ...actions,
        Expanded(child: AlchemistStoreScreen(controller: c)),
      ]);
    });
  }
}

/// No full user listing or role mutation until the approved address-search
/// and verified role hierarchy are connected. This is intentionally inert.
class AdminUsersScaffold22 extends StatelessWidget {
  const AdminUsersScaffold22({super.key});
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: const [
      AdminMetricGrid22(id: 'users'),
      Text('Поиск конкретного аккаунта'),
      TextField(enabled: false, decoration: InputDecoration(labelText: 'Email или ID аккаунта')),
      OutlinedButton(onPressed: null, child: Text('Найти аккаунт')),
      Text('Адресный поиск не подключён. Полный реестр не запрашивается.'),
      OutlinedButton(onPressed: null, child: Text('Отметить просмотренным')),
      Text('VIP: платёжная система не подключена.'),
    ],
  );
}

class AdminRolesScaffold22 extends StatelessWidget {
  const AdminRolesScaffold22({super.key});
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: const [
      Text('OWNER · Главные ADMIN · ADMIN · EDITOR · AUTHOR · CLIENT'),
      Text('Состав и полномочия: Нет подтверждённых данных'),
      Text('Назначение и отзыв прав выполняются только по серверной матрице IAM после выбора подтверждённого аккаунта.'),
      OutlinedButton(onPressed: null, child: Text('Назначить роль')),
      OutlinedButton(onPressed: null, child: Text('Отозвать роль')),
    ],
  );
}

class P22BackupReadPanel extends StatefulWidget {
  const P22BackupReadPanel({super.key, required this.client});
  final P22StagingClient client;

  @override
  State<P22BackupReadPanel> createState() => _P22BackupReadPanelState();
}

class _P22BackupReadPanelState extends State<P22BackupReadPanel> {
  P22BackupOverview? data;
  bool busy = true;
  String? error;

  @override
  void initState() {
    super.initState();
    refresh();
  }

  String status(String? value) => switch (value) {
    'PASS' => 'Подтверждено',
    'FAIL' => 'Ошибка',
    'RUNNING' => 'Идёт проверка',
    'NOT_PERFORMED' => 'Не выполнялось',
    _ => 'Нет данных',
  };

  Future<void> refresh({String? acknowledge}) async {
    final client = widget.client;
    final identity = (client.owner(), client.epoch());
    bool active() => mounted && identity == (client.owner(), client.epoch());
    setState(() {
      busy = true;
      error = null;
    });
    try {
      if (acknowledge != null) {
        await client.acknowledgeRecovery(acknowledge);
        if (!active()) return;
      }
      final latest = await client.backupOverview();
      if (active()) setState(() => data = latest);
    } catch (failure) {
      if (!mounted) return;
      final problem = AlchemistFailure.from(failure);
      setState(() {
        if (problem.status == 401 || problem.status == 403) data = null;
        error = problem.message;
      });
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          if (!active()) data = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      if (busy) const LinearProgressIndicator(),
      if (error != null) ListTile(title: Text(error!)),
      if (data case final overview?) ...[
        if (overview.recoveryAlert)
          ListTile(
            leading: Icon(Icons.warning_amber, color: adminColor22('problem')),
            title: const Text('Есть непросмотренное аварийное восстановление'),
          ),
        for (final event in overview.unacknowledged)
          ListTile(
            title: Text('Восстановление от ${event.at.toLocal()}'),
            subtitle: Text(event.status == 'PASS' ? 'Подтверждено оператором' : status(event.status)),
            trailing: TextButton(
              onPressed: busy || error != null ? null : () => refresh(acknowledge: event.id),
              child: const Text('Я ознакомился'),
            ),
          ),
        ListTile(
          title: const Text('Последнее аварийное восстановление'),
          subtitle: Text(overview.lastRecovery == 'PASS'
              ? 'Подтверждено оператором' : status(overview.lastRecovery)),
        ),
        if (overview.items.isEmpty) const ListTile(title: Text('В журнале копий пока нет')),
        for (final backup in overview.items)
          ListTile(
            leading: Icon(backup.pinned ? Icons.push_pin_outlined : Icons.backup_outlined),
            title: Text('${backup.createdAt.toLocal()}'),
            subtitle: Text(
              'Целостность: ${status(backup.integrity)} · Восстановление: ${status(backup.restore)}\n'
              '${backup.bytes} байт · SHA-256 манифеста ${backup.manifestHash}',
            ),
          ),
      ],
      TextButton(onPressed: busy ? null : () => refresh(), child: const Text('Обновить журнал')),
    ],
  );
}

class AdminRecoveryScaffold22 extends StatelessWidget {
  const AdminRecoveryScaffold22({super.key});
  @override
  Widget build(BuildContext context) => ListView(
    padding: const EdgeInsets.all(16),
    children: const [
      Text('Штатное резервирование P22', style: TextStyle(fontWeight: FontWeight.bold)),
      Text('Критические данные — при изменении; БД — ежедневно при изменениях; медиа — при изменениях.'),
      Text('Утверждённая политика хранения: 7 обычных, 3 проверенных восстановлением, 6 ежемесячных, закреплённые копии. Фактическое применение не подтверждено.'),
      OutlinedButton(onPressed: null, child: Text('Настроить резервирование')),
      OutlinedButton(onPressed: null, child: Text('Подготовить ручное восстановление')),
      Divider(),
      Text('GAS6 Recovery', key: Key('admin22-gas6'), style: TextStyle(fontWeight: FontWeight.bold)),
      Text('Не подключено · NOMINAL / после MVP'),
      Text('Независимая доступность, список копий, состояние восстановления и журнал не подтверждены.'),
      OutlinedButton(key: Key('gas6-list'), onPressed: null, child: Text('Доступные резервные копии')),
      OutlinedButton(key: Key('gas6-start'), onPressed: null, child: Text('Запустить аварийное восстановление')),
      OutlinedButton(key: Key('gas6-status'), onPressed: null, child: Text('Проверить состояние восстановления')),
      OutlinedButton(key: Key('gas6-ack'), onPressed: null, child: Text('Просмотреть журнал восстановления')),
      Text('В MVP действующий GAS6 не изменяется. Штатное резервирование и проверенный ручной runbook остаются обязательными.'),
    ],
  );
}

IconData adminIcon22(String id) => switch (id) {
  'publications' => Icons.view_carousel_outlined,
  'catalog' => Icons.inventory_2_outlined,
  'statistics' => Icons.bar_chart,
  'operations' => Icons.rule,
  'server' => Icons.dns_outlined,
  'users' => Icons.manage_accounts_outlined,
  _ => Icons.backup_outlined,
};

class AdminMetricGrid22 extends StatelessWidget {
  const AdminMetricGrid22({super.key, required this.id, this.section});
  final String id;
  final Map? section;
  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 8, runSpacing: 4,
    children: [
      for (final slot in adminSlots22[id] ?? const <AdminSlot22>[])
        Container(
          key: Key('admin22-metric-$id-${slot.id}'),
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
          decoration: BoxDecoration(
            border: Border.all(color: antiqueGold.withValues(alpha: .5)),
            borderRadius: BorderRadius.circular(6),
          ),
          child: Text(
            '${slot.label}: ${adminSlotMetric22(id, slot.id, section)?['value'] ?? (slot.id == 'vip' || slot.id == 'vipNew' ? 'Не подключено' : 'Нет данных')}',
            style: const TextStyle(fontSize: 12),
          ),
        ),
    ],
  );
}

class AdminOverviewRow22 extends StatelessWidget {
  const AdminOverviewRow22({super.key, required this.id, required this.title,
    required this.section, required this.stale, required this.onTap});
  final String id, title;
  final Map? section;
  final bool stale;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final state = adminApprovedState22(id, section, stale: stale);
    final color = adminColor22(state);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      child: Material(
        color: const Color(0xFF21131F),
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          key: Key('admin22-$id'),
          borderRadius: BorderRadius.circular(12),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(children: [
                  Icon(adminIcon22(id), color: color),
                  const SizedBox(width: 8),
                  Expanded(child: Text(title, style: TextStyle(
                    color: color, fontWeight: FontWeight.w700,
                  ))),
                  const Icon(Icons.chevron_right),
                ]),
                const SizedBox(height: 8),
                AdminMetricGrid22(id: id, section: section),
                if (state == 'problem')
                  const Text('Подтверждена нерешённая проблема'),
                if (stale)
                  const Text('Актуальность не подтверждена', style: TextStyle(fontSize: 11)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
