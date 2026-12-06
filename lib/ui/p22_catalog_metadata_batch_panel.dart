import 'package:flutter/material.dart';

import '../models/session_plan.dart' show newId;
import '../services/alchemist_errors.dart';
import '../services/p22_catalog_metadata.dart';
import '../services/p22_catalog_metadata_batch.dart';
import '../services/p22_staging_client.dart';

class P22CatalogMetadataBatchPanel extends StatefulWidget {
  const P22CatalogMetadataBatchPanel({super.key, required this.service,
    required this.identityChanges, this.onCommitted});
  final P22MetadataBatchService service;
  final Listenable identityChanges;
  final Future<void> Function()? onCommitted;
  @override
  State<P22CatalogMetadataBatchPanel> createState() => _P22CatalogMetadataBatchPanelState();
}

const _labels = {
  'authorDisplayName': 'Автор',
  'categoryIds': 'ID категорий (по одному на строку)',
  'tags': 'Теги (по одному на строку)',
  'language': 'Язык',
};

class _P22CatalogMetadataBatchPanelState extends State<P22CatalogMetadataBatchPanel> {
  late final (String?, int) identity;
  final selected = <String>{};
  final enabledFields = <String>{};
  final query = TextEditingController();
  final fields = {for (final key in p22BatchFields) key: TextEditingController()};
  P22MetadataCatalog? catalog;
  P22MetadataBatchIntent? pending;
  P22ProjectionMetadataIntent? projectionPending;
  bool busy = true, loaded = false;
  String status = 'Получение актуального снимка P22…';
  P22MetadataBatchService get service => widget.service;
  P22StagingClient get client => service.client;
  bool get active => mounted && service.allowed() &&
      identity == (client.owner(), client.epoch());
  bool get ready => active && loaded && !busy && pending == null && projectionPending == null && catalog != null;

  @override
  void initState() {
    super.initState();
    identity = (client.owner(), client.epoch());
    widget.identityChanges.addListener(changed);
    load();
  }
  void changed() {
    if (!active && mounted) {
      setState(() {
        selected.clear();
        catalog = null;
        pending = null;
        projectionPending = null;
        loaded = false;
      });
    }
  }
  @override
  void dispose() {
    widget.identityChanges.removeListener(changed);
    query.dispose();
    for (final field in fields.values) {
      field.dispose();
    }
    super.dispose();
  }

  Future<void> load() async {
    if (!active) return;
    setState(() { busy = true; loaded = false; catalog = null; });
    try {
      final v2=await service.pendingProjection();
      if(!active)return;
      if(v2!=null){
        setState((){
          projectionPending=v2;pending=null;loaded=false;
          status='Сохранена точная команда метаданных v2. До подтверждения новые правки закрыты.';
        });
        return;
      }
      final saved = await service.pending();
      if (!active) return;
      final single = await client.pendingMetadataEdit();
      if (!active) return;
      setState(() { pending = saved; loaded = single == null; });
      if (single != null) {
        setState(() => status = 'Сначала завершите сохранённую одиночную правку.');
        return;
      }
      final current = await client.metadataCatalog();
      if (!active) return;
      setState(() {
        catalog = current;
        selected.clear();
        status = 'Редакция каталога: ${current.head['catalogRevision']}.';
      });
    } catch (e) {
      if (active) setState(() => status = AlchemistFailure.from(e).message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Map<String, dynamic> patch() => {
    for (final key in enabledFields)
      key: switch (key) {
        'categoryIds' || 'tags' => fields[key]!.text.split('\n')
          .map((s) => s.trim()).where((s) => s.isNotEmpty).toList(),
        'language' => fields[key]!.text.trim().isEmpty ? null : fields[key]!.text.trim(),
        _ => fields[key]!.text.trim(),
      },
  };

  String display(Object? value) => value is List
      ? (value.isEmpty ? '—' : value.join(', '))
      : value == null || value == '' ? '—' : value.toString();

  Future<void> preview() async {
    if (!ready || selected.isEmpty || enabledFields.isEmpty) return;
    final pinned = catalog!;
    final changes = patch();
    setState(() => busy = true);
    try {
      final batch = P22MetadataBatch.fromSelection(pinned, selected, changes);
      final previewId = await service.preview(batch);
      if (!mounted || !active) return;
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('Предпросмотр P22 · ${batch.edits.length} материалов'),
          content: SizedBox(width: 520, child: SingleChildScrollView(child: Column(
            mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('Сервер подтвердил точные редакции. Все изменения применяются вместе.'),
              for (final edit in batch.edits) ...[
                const Divider(),
                Text(pinned.items.firstWhere((v) => v['contentId'] == edit.contentId)['title']?.toString() ?? edit.contentId,
                  style: const TextStyle(fontWeight: FontWeight.bold)),
                Text('ID: ${edit.contentId}'),
                for (final key in changes.keys)
                  Text('${_labels[key]}: ${display(p22MetadataFields(pinned.items.firstWhere((v) => v['contentId'] == edit.contentId), defaults: true)[key])} → ${display(edit.metadata[key])}'),
              ],
              const Text('Остальные метаданные, содержание, аудио, обложки и история не изменяются.'),
            ],
          ))),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Отмена')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Применить пакет P22')),
          ],
        ),
      );
      if (confirmed != true || !active || !identical(pinned, catalog)) return;
      await apply(P22MetadataBatchIntent(batch, previewId, newId()));
    } catch (e) {
      if (active) setState(() => status = '${AlchemistFailure.from(e).message} Проверьте поля и обновите снимок.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> apply(P22MetadataBatchIntent intent) async {
    if (!active) return;
    setState(() => busy = true);
    try {
      final result = await service.apply(intent);
      if (!active) return;
      setState(() {
        pending = null;
        catalog = result.catalog;
        selected.clear();
        status = result.matchesReadback
          ? 'Пакет подтверждён квитанцией P22 и текущим снимком.'
          : 'Пакет подтверждён; одна или несколько карточек уже изменены позднее.';
      });
      try {
        await widget.onCommitted?.call();
      } catch (_) {
        if (active) setState(() => status += ' Обновление локального каталога не подтверждено.');
      }
    } catch (e) {
      if (!active) return;
      final failure = AlchemistFailure.from(e);
      try {
        final saved = await service.pending();
        if (active) {
          setState(() {
            pending = saved;
            catalog = null;
            status = saved == null
              ? '${failure.message} Обновите снимок перед новым предпросмотром.'
              : '${failure.message} Повторите сохранённый пакет без изменений.';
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

  Future<void> recoverProjection() async {
    final intent=projectionPending;
    if(!active||busy||intent==null||!P22StagingClient.projectionEffectsEnabled)return;
    setState(()=>busy=true);
    try{
      await service.applyProjection(intent);
      if(!active)return;
      setState(()=>projectionPending=null);
      await load();
      await widget.onCommitted?.call();
    }catch(e){
      if(active)setState(()=>status=AlchemistFailure.from(e).message);
    }finally{if(mounted)setState(()=>busy=false);}
  }

  @override
  Widget build(BuildContext context) {
    if (!active) return const Scaffold(body: Center(child: Text('Доступ или аккаунт изменён')));
    final rows = catalog?.items ?? const <Map<String, dynamic>>[];
    final search = query.text.trim().toLowerCase();
    return Scaffold(
      appBar: AppBar(title: const Text('Пакетные метаданные P22'),
        actions: [IconButton(tooltip: 'Обновить список материалов',
          onPressed: busy ? null : load, icon: const Icon(Icons.refresh))]),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: Text(status, key: const ValueKey('p22-batch-status')),
        ),
        if (busy) const LinearProgressIndicator(),
        Expanded(child: ListView(padding: const EdgeInsets.all(16), children: [
        if(projectionPending case final intent?) ...[
          Text('Неподтверждённая команда v2: '+intent.requestId),
          OutlinedButton(onPressed:busy||!P22StagingClient.projectionEffectsEnabled?null:recoverProjection,
            child:const Text('Сверить сохранённую команду v2')),
          if(!P22StagingClient.projectionEffectsEnabled)
            const Text('Применение ожидает допуска projection. Команда сохранена.'),
        ],
        if (pending case final intent?) ...[
          Text('Неподтверждённый пакет: ${intent.batch.edits.length} материалов'),
          Text('ID запроса: ${intent.requestId}'),
          for (final edit in intent.batch.edits) Text(edit.contentId),
          OutlinedButton(onPressed: busy || !loaded ? null : () => apply(intent),
            child: const Text('Сверить или повторить сохранённый пакет')),
        ],
        const Text('Отметьте только поля, которые хотите заменить. Пустое отмеченное поле очищает его значение.'),
        for (final entry in fields.entries) ...[
          CheckboxListTile(
            key: ValueKey('p22-batch-enable-${entry.key}'),
            title: Text(_labels[entry.key]!),
            value: enabledFields.contains(entry.key),
            onChanged: ready ? (value) => setState(() {
              if (value == true) { enabledFields.add(entry.key); } else { enabledFields.remove(entry.key); }
            }) : null,
          ),
          if (enabledFields.contains(entry.key))
            TextField(key: ValueKey('p22-batch-field-${entry.key}'),
              controller: entry.value, enabled: ready,
              maxLines: entry.key == 'tags' || entry.key == 'categoryIds' ? 3 : 1,
              decoration: InputDecoration(labelText: _labels[entry.key])),
        ],
        TextField(controller: query, decoration: const InputDecoration(labelText: 'Поиск материалов'),
          onChanged: (_) => setState(() {})),
        Text('Выбрано: ${selected.length} / 20'),
        FilledButton(onPressed: ready && selected.isNotEmpty && enabledFields.isNotEmpty ? preview : null,
          child: const Text('Предпросмотр пакета P22')),
        for (final item in rows.where((v) =>
          '${v['title']} ${v['contentId']}'.toLowerCase().contains(search)))
          CheckboxListTile(
            key: ValueKey('p22-batch-item-${item['contentId']}'),
            title: Text(item['title']?.toString() ?? item['contentId'] as String),
            subtitle: Text(item['contentId'] as String),
            value: selected.contains(item['contentId']),
            onChanged: ready && (selected.length < 20 || selected.contains(item['contentId']))
              ? (value) => setState(() {
                final id = item['contentId'] as String;
                if (value == true) { selected.add(id); } else { selected.remove(id); }
              }) : null,
          ),
        ])),
      ]),
    );
  }
}
