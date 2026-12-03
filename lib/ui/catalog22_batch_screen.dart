import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:sqflite/sqflite.dart';

import '../models/ratings22.dart';
import '../models/session_plan.dart' show newId;
import '../services/p22_catalog_metadata_batch.dart';
import '../services/session_controller.dart';
import '../services/p22_staging_client.dart';
import 'p22_catalog_metadata_panel.dart';

/// Metadata-only batches on the existing catalog/jobs contract. Selection
/// pins the displayed revision; pending requests are immutable and account
/// scoped. Never install, delete or rewrite local audio here.
class Catalog22BatchScreen extends StatelessWidget {
  const Catalog22BatchScreen({super.key, required this.controller, this.initialContentId});
  final SessionController controller;
  final String? initialContentId;

  @override
  Widget build(BuildContext context) {
    if (!P22StagingClient.transferEnabled) {
      return _LegacyCatalog22BatchScreen(controller: controller);
    }
    final client = controller.p22Media;
    if (client == null) {
      return const Scaffold(body: Center(child: Text('P22 не подключён')));
    }
    bool allowed() => !controller.policy.clientEdition &&
        (controller.policy.isAuthor || controller.project22?.admin == true);
    return P22CatalogMetadataPanel(
      client: client, initialContentId: initialContentId,
      allowed: allowed,
      batchService: P22MetadataBatchService(client,
        previewRpc: client.metadataBatchPreviewRaw,
        applyRpc: client.metadataBatchApplyRaw, allowed: allowed),
      identityChanges: controller,
      onCommitted: () async {
        final sync = controller.p22Catalog;
        if (sync != null) {
          await sync.request(P22StagingClient.scope, controller.cloudQueue);
        }
      },
    );
  }
}

class _LegacyCatalog22BatchScreen extends StatefulWidget {
  const _LegacyCatalog22BatchScreen({required this.controller});
  final SessionController controller;
  @override
  State<_LegacyCatalog22BatchScreen> createState() => _Catalog22BatchScreenState();
}

class _Catalog22BatchScreenState extends State<_LegacyCatalog22BatchScreen> {
  final query = TextEditingController(),
      author = TextEditingController(),
      categories = TextEditingController(),
      description = TextEditingController(),
      tags = TextEditingController();

  // contentId -> exact displayed record identity (including metadata revision).
  final selected = <String, String>{};
  List<Map<String, dynamic>> rows = [];
  late final String? owner;
  late final int generation;
  String get key => 'catalog22_batch:${digest22(owner)}';
  String action = 'quietEdit',
      status = 'Выберите до 50 материалов. Аудио и история не заменяются.';
  String? type, state, visibility, category;
  Map<String, dynamic>? pending;
  bool busy = true, loaded = false, sourceReady = false;
  bool get allowed => !widget.controller.policy.clientEdition &&
      widget.controller.policy.isAuthor;
  bool get sameIdentity => owner == widget.controller.transferOwner &&
      generation == (widget.controller.diary?.api?.identityGeneration ?? 0);
  bool get locked => busy || !loaded || !sourceReady || pending != null || !allowed || !sameIdentity;
  bool get canRetry => !busy && loaded && pending != null && allowed && sameIdentity;
  static const types = {
    'course': 'Курс', 'template': 'Программа', 'module': 'Модуль',
    'track': 'Трек', 'package': 'Пакет', 'collection': 'Сборка',
    'session': 'Сессия',
  };
  static const states = {
    'draft': 'Черновик', 'published': 'Опубликовано',
    'withdrawn': 'Снято с публикации', 'archived': 'Архив',
  };
  List<String> listField(Map row, String name) =>
      (row[name] as List? ?? []).whereType<String>().toList();
  List<String> entries(TextEditingController field) => field.text
      .split(',').map((v) => v.trim()).where((v) => v.isNotEmpty).toSet().toList();
  String publicLabel(Map row) => switch (row['public']) {
    true => 'Общедоступный',
    false => 'Закрытый',
    _ => 'Неизвестно',
  };
  String identity(Map row) => digest22([
    row['contentId'], row['revisionId'], row['metadataRevisionId'],
    row['state'], row['public'],
  ]);
  Iterable<Map<String, dynamic>> get visible => rows.where((r) =>
      (type == null || r['type'] == type) &&
      (state == null || r['state'] == state) &&
      (visibility == null || publicLabel(r) == visibility) &&
      (category == null || listField(r, 'categoryIds').contains(category)) &&
      '${r['title']} ${r['contentId']}'.toLowerCase().contains(query.text.trim().toLowerCase()));
  List<String> options(String name) =>
      rows.map((r) => r[name]).whereType<String>().toSet().toList()..sort();
  List<String> get categoryOptions =>
      rows.expand((r) => listField(r, 'categoryIds')).toSet().toList()..sort();

  @override
  void initState() {
    super.initState();
    // Capture identity now, not lazily after the first network response.
    owner = widget.controller.transferOwner;
    generation = widget.controller.diary?.api?.identityGeneration ?? 0;
    widget.controller.addListener(identityChanged);
    load(restore: true);
  }

  void identityChanged() {
    if (mounted && !sameIdentity) {
      setState(() {
        rows = [];
        selected.clear();
        pending = null;
        loaded = false;
        sourceReady = false;
      });
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(identityChanged);
    query.dispose();
    author.dispose();
    categories.dispose();
    description.dispose();
    tags.dispose();
    super.dispose();
  }

  void check() {
    if (!sameIdentity || !allowed) throw const FormatException('ACCOUNT_CHANGED');
  }

  Future<void> load({bool restore = false}) async {
    if (!sameIdentity || !allowed) {
      if (mounted) setState(() => busy = false);
      return;
    }
    if (mounted) {
      setState(() {
        busy = true;
        sourceReady = false;
      });
    }
    try {
      final db = widget.controller.capsules!.database;
      if (restore) {
        final local = await db.query('app_settings', where: 'name=?', whereArgs: [key]);
        check();
        if (!mounted) return;
        if (local.isNotEmpty) {
          final value = jsonDecode(local.single['value'] as String);
          pending = value['pending'] == null ? null :
              Map<String, dynamic>.from(value['pending']);
          author.text = value['author'] as String? ?? '';
          categories.text = value['categories'] as String? ?? '';
          description.text = value['description'] as String? ?? '';
          tags.text = value['tags'] as String? ?? '';
        }
        loaded = true;
      }
      final data = await widget.controller.project22!.call('project.catalogList', {});
      check();
      if (!mounted) return;
      final next = List<Map<String, dynamic>>.from(data['records']);
      final ids = <String>{};
      if (next.any((r) => r['contentId'] is! String ||
          r['revisionId'] is! String || r['title'] is! String ||
          !ids.add(r['contentId'] as String))) {
        throw const FormatException('CATALOG_SCHEMA');
      }
      final before = selected.length;
      selected.removeWhere((id, pin) => !next.any((r) =>
          r['contentId'] == id && identity(r) == pin));
      setState(() {
        rows = next;
        sourceReady = true;
        if (!options('type').contains(type)) type = null;
        if (!options('state').contains(state)) state = null;
        if (!categoryOptions.contains(category)) category = null;
        if (before != selected.length) {
          status = 'Изменившиеся материалы исключены из выбора. Проверьте редакции.';
        }
      });
    } catch (_) {
      if (mounted && sameIdentity) {
        setState(() => status = 'Источник не получен. Сохранённый запрос доступен для повтора.');
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> persist() async {
    check();
    await widget.controller.capsules!.database.transaction((tx) async {
      check();
      await tx.insert('app_settings', {
        'name': key,
        'value': jsonEncode({
          'pending': pending,
          'author': author.text,
          'categories': categories.text,
          'description': description.text,
          'tags': tags.text,
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check();
    });
  }

  void toggle(Map<String, dynamic> row, bool value) {
    if (locked) return;
    final id = row['contentId'] as String;
    setState(() {
      if (!value) {
        selected.remove(id);
      } else if (selected.length < 50 || selected.containsKey(id)) {
        selected[id] = identity(row);
      } else {
        status = 'Лимит одной операции — 50 материалов.';
      }
    });
  }

  void selectVisible() {
    if (locked) return;
    final matches = visible.toList();
    final count = {...selected.keys, ...matches.map((r) => r['contentId'])}.length;
    setState(() {
      if (count > 50) {
        status = 'Сузьте фильтр: операция допускает не более 50 материалов.';
        return;
      }
      for (final row in matches) {
        selected[row['contentId'] as String] = identity(row);
      }
    });
  }

  Future<void> submit({bool resume = false}) async {
    if (resume ? !canRetry : locked || selected.isEmpty) return;
    setState(() => busy = true);
    try {
      check();
      if (!resume) {
        final targets = rows.where((r) => selected.containsKey(r['contentId'])).toList();
        if (targets.length != selected.length ||
            targets.any((r) => selected[r['contentId']] != identity(r))) {
          throw const FormatException('REVISION_CONFLICT');
        }
        if (action == 'quietEdit' && targets.any((r) => r['state'] != 'published')) {
          throw const FormatException('Выберите только опубликованные материалы для тихой правки.');
        }
        final patch = <String, dynamic>{
          if (author.text.trim().isNotEmpty) 'authorDisplayName': author.text.trim(),
          if (categories.text.trim().isNotEmpty) 'categoryIds': entries(categories),
          if (description.text.trim().isNotEmpty) 'description': description.text.trim(),
          if (tags.text.trim().isNotEmpty) 'tags': entries(tags),
        };
        final changes = [
          for (final row in targets)
            {
              'contentId': row['contentId'],
              'action': action,
              'expectedRevisionId': row['revisionId'],
              'patch': patch,
            },
        ];
        final yes = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Предпросмотр пакетной правки'),
            content: SingleChildScrollView(child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${changes.length} материалов · ${actionLabel(action)}'),
                Text('Вне текущего фильтра: ${targets.where((r) => !visible.contains(r)).length}'),
                for (final field in patch.entries)
                  Text('${patchLabel(field.key)}: ${field.value}'),
                if (patch.isEmpty) const Text('Метаданные без изменений.'),
                const Text('Выбранные редакции:'),
                for (final row in targets)
                  Text('${row['title']} · ${row['revisionId']}'),
                const Text('Публикация и снятие с публикации требуют подтверждения сервера.'),
              ],
            )),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
              FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Подтвердить правку')),
            ],
          ),
        );
        if (yes != true || !mounted) return;
        check();
        pending = {'requestId': newId(), 'changes': changes};
      }
      // Even on resume, the exact intent must be durable before any RPC.
      await persist();
      check();
      final intent = pending!;
      final r = widget.controller.project22!;
      final job = await r.call('project.catalogBatch', intent);
      check();
      final done = await r.call('project.runOperation', {'operationId': job['operationId']});
      check();
      if (done['state'] != 'SUCCEEDED' || done['receipt']?['outcome'] != 'COMMITTED') {
        throw const FormatException('BATCH_NOT_COMMITTED');
      }
      final result = await r.call('project.operationResult', {'operationId': job['operationId']});
      check();
      final expected = (intent['changes'] as List).map((c) => c['contentId']).toSet();
      final changed = result['changed'];
      if (result['requestId'] != intent['requestId'] ||
          digest22(result) != done['receipt']['preparedHash'] ||
          changed is! List || changed.length != expected.length ||
          changed.any((c) => c is! Map || c['revisionId'] is! String) ||
          !expected.containsAll(changed.map((c) => c['contentId'])) ||
          changed.map((c) => c['contentId']).toSet().length != expected.length) {
        throw const FormatException('BATCH_RECEIPT');
      }
      pending = null;
      try {
        await persist();
      } catch (_) {
        pending = intent;
        rethrow;
      }
      selected.clear();
      if (!mounted) return;
      await load();
      if (mounted && sameIdentity) {
        setState(() => status = 'Пакетная правка подтверждена серверной квитанцией');
      }
    } catch (e) {
      if (mounted && sameIdentity) {
        setState(() => status = pending == null
            ? (e is FormatException ? e.message.toString() : 'Правка не начата.')
            : 'Правка не подтверждена. Сохраните тот же запрос для безопасного повтора.');
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  static String actionLabel(String a) => switch (a) {
    'publish' => 'Опубликовать',
    'withdraw' => 'Снять с публикации',
    _ => 'Тихая правка метаданных',
  };
  static String patchLabel(String a) => switch (a) {
    'authorDisplayName' => 'Автор',
    'categoryIds' => 'Категории (замена списка)',
    'description' => 'Описание',
    _ => 'Теги (замена списка)',
  };

  Widget filter(String label, String? value, List<String> values,
      ValueChanged<String?> changed, Map<String, String> labels) =>
      DropdownButtonFormField<String>(
        key: ValueKey('batch-filter-$label-$value'),
        initialValue: value ?? '',
        isExpanded: true,
        decoration: InputDecoration(labelText: label),
        items: [
          const DropdownMenuItem(value: '', child: Text('Все')),
          for (final v in values)
            DropdownMenuItem(value: v, child: Text(labels[v] ?? v)),
        ],
        onChanged: busy ? null : (v) => setState(() => changed(v == '' ? null : v)),
      );

  @override
  Widget build(BuildContext context) {
    if (!sameIdentity) return const Scaffold(body: Center(child: Text('Аккаунт изменён')));
    if (!allowed) return const Scaffold(body: Center(child: Text('Управление материалами недоступно')));
    final shown = visible.toList();
    return Scaffold(
      appBar: AppBar(
        title: const Text('Управление материалами'),
        actions: [IconButton(
          tooltip: 'Обновить список материалов',
          onPressed: busy ? null : () => load(restore: !loaded),
          icon: const Icon(Icons.refresh),
        )],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(status),
          if (busy) const LinearProgressIndicator(),
          if (pending != null) const Text('Есть неподтверждённый запрос. Новая операция недоступна до сверки.'),
          TextField(
            key: const Key('catalog22-search'),
            controller: query,
            decoration: const InputDecoration(labelText: 'Поиск материалов'),
            onChanged: (_) => setState(() {}),
          ),
          filter('Тип', type, options('type'), (v) => type = v, types),
          filter('Статус', state, options('state'), (v) => state = v, states),
          filter('Видимость', visibility,
              rows.map(publicLabel).toSet().toList(), (v) => visibility = v, const {}),
          filter('Категория', category, categoryOptions, (v) => category = v, const {}),
          Text('Выбрано: ${selected.length} из 50 · Вне фильтра: ${selected.keys.where((id) => !shown.any((r) => r['contentId'] == id)).length}'),
          Wrap(spacing: 8, children: [
            TextButton(onPressed: locked || shown.isEmpty ? null : selectVisible,
                child: const Text('Выбрать видимые')),
            TextButton(onPressed: locked || selected.isEmpty ? null : () => setState(selected.clear),
                child: const Text('Снять выбор')),
          ]),
          for (final row in shown)
            CheckboxListTile(
              key: ValueKey('batch22-${row['contentId']}'),
              title: Text(row['title']),
              subtitle: Text([
                types[row['type']] ?? row['type'],
                states[row['state']] ?? row['state'],
                publicLabel(row),
                ...listField(row, 'categoryIds'),
              ].join(' · ')),
              value: selected.containsKey(row['contentId']),
              onChanged: locked ? null : (v) => toggle(row, v == true),
            ),
          TextField(controller: author, enabled: !locked,
              decoration: const InputDecoration(labelText: 'Автор (пусто — сохранить прежнего)')),
          TextField(controller: categories, enabled: !locked,
              decoration: const InputDecoration(labelText: 'ID категорий через запятую (замена списка)')),
          TextField(controller: description, enabled: !locked,
              decoration: const InputDecoration(labelText: 'Описание (пусто — сохранить)')),
          TextField(controller: tags, enabled: !locked,
              decoration: const InputDecoration(labelText: 'Теги через запятую (замена списка)')),
          DropdownButton<String>(
            value: action,
            isExpanded: true,
            items: [
              for (final a in ['quietEdit', 'publish', 'withdraw'])
                DropdownMenuItem(value: a, child: Text(actionLabel(a))),
            ],
            onChanged: locked ? null : (v) => setState(() => action = v!),
          ),
          FilledButton(
            onPressed: locked || selected.isEmpty ? null : () => submit(),
            child: const Text('Предпросмотр и применение'),
          ),
          if (pending != null)
            OutlinedButton(
              onPressed: canRetry ? () => submit(resume: true) : null,
              child: const Text('Сверить или повторить сохранённый запрос'),
            ),
        ],
      ),
    );
  }
}
