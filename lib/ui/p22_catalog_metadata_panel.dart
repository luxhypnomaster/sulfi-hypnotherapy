import 'package:flutter/material.dart';

import '../models/session_plan.dart' show newId;
import '../services/alchemist_errors.dart';
import '../services/p22_catalog_metadata.dart';
import '../services/p22_staging_client.dart';
import '../services/p22_catalog_metadata_batch.dart';
import 'p22_catalog_metadata_batch_panel.dart';

/// Published-material mode of the existing catalog management screen.
class P22CatalogMetadataPanel extends StatefulWidget {
  const P22CatalogMetadataPanel({super.key, required this.client,
    required this.allowed, required this.identityChanges, this.initialContentId,
    this.onCommitted, this.batchService});
  final P22StagingClient client;
  final bool Function() allowed;
  final Listenable identityChanges;
  final String? initialContentId;
  final Future<void> Function()? onCommitted;
  final P22MetadataBatchService? batchService;

  @override
  State<P22CatalogMetadataPanel> createState() => _P22CatalogMetadataPanelState();
}

class _P22CatalogMetadataPanelState extends State<P22CatalogMetadataPanel> {
  late final (String?, int) identity;
  final query = TextEditingController();
  P22MetadataCatalog? catalog;
  P22MetadataIntent? pending;
  bool busy = true, loaded = false, batchPending = false;
  String status = 'Получение актуального снимка P22…';

  bool get active => mounted && widget.allowed() &&
      identity == (widget.client.owner(), widget.client.epoch());
  bool get ready => active && loaded && !busy && pending == null && !batchPending && catalog != null;

  @override
  void initState() {
    super.initState();
    identity = (widget.client.owner(), widget.client.epoch());
    query.text = widget.initialContentId ?? '';
    widget.identityChanges.addListener(changed);
    load();
  }

  void changed() {
    if (!active && mounted) {
      setState(() {
        catalog = null;
        pending = null;
        loaded = false;
      });
    }
  }

  @override
  void dispose() {
    widget.identityChanges.removeListener(changed);
    query.dispose();
    super.dispose();
  }

  Future<void> load() async {
    if (!active) return;
    setState(() {
      busy = true;
      catalog = null;
      loaded = false;
    });
    try {
      final saved = await widget.client.pendingMetadataEdit();
      if (!active) return;
      final savedBatch = await widget.batchService?.pending();
      if (!active) return;
      setState(() {
        pending = saved;
        batchPending = savedBatch != null;
        loaded = true;
      });
      final snapshot = await widget.client.metadataCatalog();
      if (!active) return;
      setState(() {
        catalog = snapshot;
        status = 'Актуальная редакция каталога: ${snapshot.head['catalogRevision']}.';
      });
    } catch (e) {
      if (active) setState(() => status = AlchemistFailure.from(e).message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> openBatch() async {
    final service = widget.batchService;
    if (!active || busy || service == null || !loaded || pending != null) return;
    await Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) =>
      P22CatalogMetadataBatchPanel(service: service, identityChanges: widget.identityChanges,
        onCommitted: widget.onCommitted)));
    if (active) await load();
  }

  Future<void> apply(P22MetadataIntent intent) async {
    if (!active || batchPending) return;
    setState(() => busy = true);
    try {
      if (await widget.batchService?.pending() != null) {
        if (active) {
          setState(() {
            batchPending = true;
            status = 'Сначала завершите сохранённый пакет.';
          });
        }
        return;
      }
      if (!active) return;
      final result = await widget.client.applyMetadataEdit(intent);
      if (!active) return;
      setState(() {
        pending = null;
        catalog = result.catalog;
        status = result.matchesReadback
            ? 'Метаданные подтверждены квитанцией P22 и текущим снимком.'
            : 'Квитанция подтверждена; карточка уже изменена более поздней операцией.';
      });
      // Refresh the existing shared catalog via its existing queue if enabled.
      try {
        await widget.onCommitted?.call();
      } catch (_) {
        // The metadata commit is already confirmed; library sync is separate.
      }
    } catch (e) {
      if (!active) return;
      final failure = AlchemistFailure.from(e);
      try {
        final saved = await widget.client.pendingMetadataEdit();
        if (active) {
          setState(() {
            pending = saved;
            catalog = null;
            status = saved == null
                ? '${failure.message} Обновите снимок перед новым предпросмотром.'
                : '${failure.message} Повторите сохранённый запрос без изменений.';
          });
        }
      } catch (_) {
        if (active) {
          setState(() {
            loaded = false;
            catalog = null;
            status = 'Журнал запросов недоступен. Новые правки заблокированы.';
          });
        }
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> edit(Map<String, dynamic> item) async {
    if (!ready) return;
    final pinned = catalog!;
    final Map<String, dynamic> old;
    try {
      old = p22MetadataFields(item, defaults: true);
    } catch (_) {
      setState(() => status = 'Метаданные карточки не прошли проверку. Правка недоступна.');
      return;
    }
    final proposed = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _P22MetadataFieldsDialog(
        title: item['title'] as String? ?? item['contentId'] as String,
        metadata: old),
    );
    if (proposed == null || !ready || !identical(pinned, catalog)) return;
    setState(() => busy = true);
    try {
      final edit = P22MetadataEdit.fromItem(item, pinned.head['catalogRevision'] as int, proposed);
      final previewId = await widget.client.metadataPreview(edit);
      if (!mounted || !active) return;
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Предпросмотр P22 подтверждён сервером'),
          content: SingleChildScrollView(child: Column(
            mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Материал: ${item['title'] ?? edit.contentId}'),
              Text('Редакция: ${edit.revisionId}'),
              for (final entry in proposed.entries)
                Text('${_labels[entry.key]}: ${old[entry.key] ?? '—'} → ${entry.value ?? '—'}'),
              const Text('Состав, название, описание, обложка, аудио и история не изменяются.'),
            ],
          )),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Применить правку P22')),
          ],
        ),
      );
      if (confirmed != true || !active) return;
      await apply(P22MetadataIntent(edit, previewId, newId()));
    } catch (e) {
      if (active) {
        setState(() {
          catalog = null;
          status = '${AlchemistFailure.from(e).message} Обновите снимок.';
        });
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!active) return const Scaffold(body: Center(child: Text('Доступ или аккаунт изменён')));
    final rows = catalog?.items ?? const <Map<String, dynamic>>[];
    final search = query.text.trim().toLowerCase();
    return Scaffold(
      appBar: AppBar(title: const Text('Управление материалами P22'),
        actions: [IconButton(tooltip: 'Обновить список материалов',
          onPressed: busy ? null : load, icon: const Icon(Icons.refresh))]),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        const Text('Опубликованные материалы · одиночная правка метаданных'),
        if (widget.batchService == null)
          const Text('Пакетная правка ожидает подключения. Не используются прежние серверные операции.')
        else ...[
          OutlinedButton(onPressed: busy || !loaded || pending != null ? null : openBatch,
            child: Text(batchPending ? 'Продолжить сохранённый пакет' : 'Пакетное редактирование P22')),
          if (batchPending) const Text('Одиночные правки заблокированы до завершения пакета.'),
        ],
        Text(status),
        if (busy) const LinearProgressIndicator(),
        if (pending case final intent?) ...[
          Text('Неподтверждённая правка: ${intent.edit.contentId}'),
          Text('ID запроса: ${intent.requestId}'),
          OutlinedButton(onPressed: busy || !loaded || batchPending ? null : () => apply(intent),
            child: const Text('Сверить или повторить сохранённый запрос')),
        ],
        TextField(controller: query, decoration: const InputDecoration(labelText: 'Поиск материалов'),
          onChanged: (_) => setState(() {})),
        for (final item in rows.where((v) =>
            '${v['title']} ${v['contentId']}'.toLowerCase().contains(search)))
          ListTile(
            key: ValueKey('p22-metadata-${item['contentId']}'),
            title: Text(item['title'] as String? ?? item['contentId'] as String),
            subtitle: Text([
              if (item['course'] != null) 'Курс' else 'Материал',
              item['authorDisplayName'] ?? 'Автор не задан',
              item['language'] ?? 'Язык не задан',
            ].join(' · ')),
            trailing: const Icon(Icons.edit_outlined),
            onTap: ready ? () => edit(item) : null,
          ),
      ]),
    );
  }
}

const _labels = {
  'authorDisplayName': 'Автор',
  'categoryIds': 'ID категорий (по одному на строку)',
  'tags': 'Теги (по одному на строку)',
  'language': 'Язык (например, ru)',
};

class _P22MetadataFieldsDialog extends StatefulWidget {
  const _P22MetadataFieldsDialog({required this.title, required this.metadata});
  final String title;
  final Map<String, dynamic> metadata;
  @override
  State<_P22MetadataFieldsDialog> createState() => _P22MetadataFieldsDialogState();
}

class _P22MetadataFieldsDialogState extends State<_P22MetadataFieldsDialog> {
  late final Map<String, TextEditingController> fields;
  String? error;

  @override
  void initState() {
    super.initState();
    fields = {for (final e in widget.metadata.entries) e.key: TextEditingController(
      text: e.value is List ? (e.value as List).join('\n') : e.value?.toString() ?? '')};
  }

  @override
  void dispose() {
    for (final field in fields.values) {
      field.dispose();
    }
    super.dispose();
  }

  void submit() {
    List<String> list(String key) => fields[key]!.text.split('\n')
        .map((v) => v.trim()).where((v) => v.isNotEmpty).toList();
    try {
      final metadata = p22MetadataFields({
        'authorDisplayName': fields['authorDisplayName']!.text.trim(),
        'categoryIds': list('categoryIds'), 'tags': list('tags'),
        'language': fields['language']!.text.trim().isEmpty ? null : fields['language']!.text.trim(),
      });
      Navigator.pop(context, metadata);
    } catch (_) {
      setState(() => error = 'Проверьте длину, уникальность и формат полей. До 32 категорий и 32 тегов.');
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text('Метаданные: ${widget.title}'),
    content: SingleChildScrollView(child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final field in fields.entries)
          TextField(controller: field.value, key: ValueKey('p22-field-${field.key}'),
            maxLines: field.key == 'categoryIds' || field.key == 'tags' ? 3 : 1,
            decoration: InputDecoration(labelText: _labels[field.key])),
        const Text('Поля заполнены из актуальной карточки. Очистка поля удаляет только его значение.'),
        if (error != null) Text(error!),
      ],
    )),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Отмена')),
      FilledButton(onPressed: submit, child: const Text('Предпросмотр P22')),
    ],
  );
}
