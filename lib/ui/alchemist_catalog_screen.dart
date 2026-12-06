import 'catalog22_batch_screen.dart';
import 'dart:io';

import 'package:file_picker/file_picker.dart';

import 'dart:async';

import '../services/alchemist_announcement.dart';
import '../services/alchemist_errors.dart';
import '../services/cover_lifecycle.dart';
import '../services/alchemist_work_queue.dart';
import 'diary_editor.dart';
import '../models/diary_entry.dart';

import 'package:flutter/material.dart';

import '../models/content_revision.dart';
import '../services/alchemist_catalog.dart';
import '../services/local_content_catalog.dart';
import '../services/p22_package_transfer.dart';
import '../services/p22_staging_client.dart';
import '../services/p22_capsule_meta.dart';
import '../services/session_controller.dart';
import 'design.dart';
import 'alchemist_sync_screen.dart';
import '../services/catalog_categories.dart';
import 'session_actions.dart';

Future<void> preparePublication(
  BuildContext context,
  SessionController c,
  ContentType type,
  String id, {
  bool catalogOnly = false,
}) async {
  await showActionError(context, () async {
    final index = await LocalCatalogSource.currentIndex(c.capsules!);
    final root = index.singleWhere(
      (r) => r.key.content.type == type && r.key.content.id == id,
    );
    final draft = await c.catalog.prepare(root);
    if (!catalogOnly) {
      final receipt = await c.catalog.remote.call('catalog.get', {
        'catalogItemId': draft['catalogItemId'],
      });
      if (receipt['publicationState'] != 'published' ||
          receipt['immutableRevisionId'] != root.key.revision) {
        throw const FormatException(
          'Сначала добавьте эту версию в каталог отдельной командой.',
        );
      }
    }
    final announcement = catalogOnly
        ? null
        : await prepareCatalogAnnouncement(c.catalog, draft);
    if (context.mounted) {
      await Navigator.push<void>(
        context,
        MaterialPageRoute(
          builder: (_) => catalogOnly
              ? CatalogCardEditor(service: c.catalog, draft: draft)
              : DiaryEditor(diary: c.diary!, entry: announcement!),
        ),
      );
    }
  });
}

class CatalogCardEditor extends StatefulWidget {
  const CatalogCardEditor({
    super.key,
    required this.service,
    required this.draft,
  });
  final AlchemistCatalog service;
  final Map<String, dynamic> draft;
  @override
  State<CatalogCardEditor> createState() => _CatalogCardEditorState();
}

class _CatalogCardEditorState extends State<CatalogCardEditor> {
  late final Map<String, dynamic> draft = Map.from(widget.draft);
  late final Map<String, dynamic> card = Map.from(draft['card']);
  final fields = <String, TextEditingController>{};
  bool busy = false;
  String? error;
  String progress = '';
  bool paused = false;
  Timer? autosave;
  bool get p22Supported => const [
    'package', 'template', 'module', 'track',
  ].contains(draft['type']);
  bool get useP22 => p22Supported && widget.service.controller.p22Media != null;

  String? get p22ContentId =>
      (draft['p22V2Publication']?['pin']?['contentId'] ?? draft['p22Publication']?['item']?['contentId']) as String?;

  Map<String, dynamic>? get p22Work {
    if (draft['p22V2Publication'] case final Map frozen) {
      final controller = widget.service.controller;
      return controller.cloudQueue.rows.where((row) => row['ownerBinding'] == controller.transferOwner &&
        row['download']?['kind'] == 'p22FilesV2' && row['download']?['stageId'] == frozen['stageId']).firstOrNull;
    }
    final frozen = draft['p22Publication'];
    if (frozen is! Map || frozen['item'] is! Map) return null;
    final item = Map<String, dynamic>.from(frozen['item']);
    final command = P22PackageTransfer.capsuleUpload(item);
    final owner = widget.service.controller.transferOwner;
    return widget.service.controller.cloudQueue.rows.where((row) =>
        owner != null &&
        row['ownerBinding'] == owner &&
        row['download']?['kind'] == 'p22Package' &&
        row['download']?['command']?['operationId'] == command['operationId'] &&
        canonicalContent(row['download']?['publishCapsule']) ==
            canonicalContent(item)).firstOrNull;
  }

  Future<void> confirmCascadePreview() async {
    final controller=widget.service.controller,row=p22Work,client=controller.p22V2?.client;
    if(row==null||client==null||busy||!P22StagingClient.projectionEffectsEnabled)return;
    final account=controller.transferOwner,epoch=client.epoch(),work=p22Map(row['_work']);
    final preview=p22Map(p22Map(work['p22V2'])['cascadePreview']);
    if(account==null||work['code']!='V2_CASCADE_CONFIRM_REQUIRED'||
        !p22Sha(preview['cascadeHash']))return;
    final accepted=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Подтвердить каскад публикации'),
      content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
        Text('Hash: '+(preview['cascadeHash'] as String)),
        for(final a in p22List(preview['affected']).map(p22Map))
          ListTile(title:Text(a['logicalId'].toString()),
            subtitle:Text(canonicalContent(a['oldPin'])+' → '+canonicalContent(a['newPin']))),
      ])),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Отмена')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Подтвердить точные редакции'))],
    ));
    if(accepted!=true||!mounted||controller.transferOwner!=account||client.epoch()!=epoch)return;
    try{
      await controller.confirmP22Cascade(row['_name'] as String,preview,
        expectedRevision:work['revision'] as String,expectedOwner:account,expectedEpoch:epoch);
      if(mounted)setState((){});
    }catch(e){
      if(mounted)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(AlchemistFailure.from(e).message)));
    }
  }

  String? get p22Status {
    final row = p22Work;
    if (row == null) {
      return (draft['p22Publication'] != null || draft['p22V2Publication'] != null)
          ? 'P22: публикация подготовлена; подтверждения нет.'
          : null;
    }
    final work = row['_work'];
    if (work is! Map) return null;
    final receipt = work['receipt'], head = work['p22PublishedHead'];
    if (row['download']['kind'] == 'p22FilesV2') {
      return work['phase'] == 'complete' && receipt?['status'] == 'PUBLISHED'
        ? 'P22: публикация подтверждена сервером.' : 'P22: ${alchemistWorkLabel(work)}';
    }
    final command = row['download']['command'];
    if (work['phase'] == 'complete' &&
        receipt is Map &&
        receipt['verified'] == true &&
        receipt['direction'] == 'upload' &&
        receipt['operationId'] == command['operationId'] &&
        receipt['manifestHash'] == command['manifestHash'] &&
        head is Map &&
        head['catalogRevision'] is int &&
        head['snapshotHash'] is String) {
      return 'P22: публикация подтверждена сервером.';
    }
    return work['phase'] == 'complete'
        ? 'P22: подтверждение публикации отсутствует.'
        : 'P22: ${alchemistWorkLabel(work)}';
  }

  bool get transferring {
    final p22 = p22Work;
    return widget.service.controller.cloudQueue.rows.any(
      (r) =>
          (r['catalogItemId'] == draft['catalogItemId'] || identical(r, p22)) &&
          !const [
            'complete',
            'failed',
            'failed_permanent',
            'paused',
            'cancelled',
          ].contains(r['_work']?['phase']),
    );
  }
  void queueChanged() {
    final row = widget.service.controller.cloudQueue.rows
        .where((r) => r['catalogItemId'] == draft['catalogItemId'])
        .firstOrNull;
    if (row != null) {
      for (final key in [
        'status',
        'coverStatus',
        'etag',
        'remoteStatus',
        'publishedRevision',
        'remoteRevision',
        'pending',
        'error',
        'errorCode',
      ]) {
        if (row.containsKey(key)) {
          draft[key] = row[key];
        } else {
          draft.remove(key);
        }
      }
      if (row['card'] is Map) {
        card['coverAssetId'] = row['card']['coverAssetId'];
      }
    }
    if (mounted) setState(() {});
  }

  void scheduleSave() {
    autosave?.cancel();
    autosave = Timer(const Duration(milliseconds: 500), () {
      if (mounted &&
          !busy &&
          !transferring &&
          widget.service.controller.policy.isAuthor) {
        unawaited(save(background: true));
      }
    });
  }

  void _identityChanged() {
    if (!widget.service.controller.policy.isAuthor) paused = true;
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    widget.service.controller.policy.addListener(_identityChanged);
    widget.service.controller.cloudQueue.addListener(queueChanged);
    for (final k in [
      'title',
      'shortAnnotation',
      'description',
      'language',
      'authorDisplayName',
      'releaseNotes',
    ]) {
      fields[k] = TextEditingController(text: card[k] as String? ?? '');
    }
    fields['tags'] = TextEditingController(
      text: (card['tags'] as List? ?? []).join(', '),
    );
    fields['categoryIds'] = TextEditingController(
      text: (card['categoryIds'] as List? ?? []).join(', '),
    );
    for (final field in fields.values) {
      field.addListener(scheduleSave);
    }
  }

  Future<void> save({
    bool publish = false,
    bool background = false,
    bool publishP22 = false,
  }) async {
    if (busy) return;
    if (!background) {
      setState(() {
        busy = true;
        paused = false;
      });
    }
    autosave?.cancel();
    try {
      for (final f in fields.entries) {
        card[f.key] = ['tags', 'categoryIds'].contains(f.key)
            ? f.value.text
                  .split(',')
                  .map((s) => s.trim())
                  .where((s) => s.isNotEmpty)
                  .toList()
            : f.value.text;
      }
      draft['card'] = card;
      if (publish || publishP22) {
        if ((card['title'] as String).trim().isEmpty ||
            (card['shortAnnotation'] as String).trim().isEmpty) {
          throw const AlchemistFailure(
            'Заполните название и аннотацию.',
            422,
            'METADATA_REQUIRED',
          );
        }
        final controller = widget.service.controller;
        final String focusName;
        if (publishP22) {
          final owner = controller.transferOwner;
          final generation = controller.diary?.api?.identityGeneration ?? 0;
          final v2Intent = await widget.service.prepareP22V2Publication(draft);
          if (v2Intent != null) {
            focusName = await controller.queueP22V2(v2Intent);
          } else {
            final prepared = await widget.service.prepareP22Publication(draft);
            if (owner != controller.transferOwner ||
                generation != (controller.diary?.api?.identityGeneration ?? 0)) {
              throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
            }
            final item = prepared.item;
            focusName = await controller.queueP22Package(
              P22PackageTransfer.capsuleUpload(item),
              title: item['title'] as String,
              localFiles: {item['sha256'] as String: prepared.path},
              publishCapsule: item,
            );
          }

        } else {
          await controller.ensurePublicationIdentity();
          await widget.service.save(draft, enqueue: true);
          focusName = 'alchemist_card:${draft['catalogItemId']}';
          await controller.cloudQueue.enqueue(focusName);
        }
        progress = 'В очереди приложения.';
        if (mounted) {
          unawaited(
            Navigator.pushReplacement<void, void>(
              context,
              MaterialPageRoute(
                builder: (_) => AlchemistSyncScreen(
                  controller: controller,
                  focusName: focusName,
                ),
              ),
            ),
          );
        }
      } else {
        await widget.service.save(draft);
      }
      if (mounted) setState(() => error = null);
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    } finally {
      if (mounted && !background) setState(() => busy = false);
    }
  }

  Future<void> transition(String action) async {
    setState(() => busy = true);
    try {
      await widget.service.transition(draft, action);
      if (mounted) setState(() => error = null);
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> cover() async {
    final service = widget.service;
    final controller = service.controller;
    if (busy || transferring || !controller.policy.isAuthor) return;
    final owner = controller.transferOwner;
    final generation = controller.diary?.api?.identityGeneration ?? 0;
    final store = controller.diary?.mediaStore;
    Map<String, Object?>? imported;
    setState(() => busy = true);
    try {
      if (store == null) {
        throw const FormatException('Импорт изображений недоступен');
      }
      final block = await store.import(DiaryBlockType.image);
      if (block == null) return;
      final nextCover = block.media!.toMap();
      imported = nextCover;
      if (!mounted || !controller.policy.isAuthor ||
          owner != controller.transferOwner ||
          generation != (controller.diary?.api?.identityGeneration ?? 0)) {
        return;
      }
      final nextCard = Map<String, dynamic>.from(card)..['coverAssetId'] = null;
      final nextDraft = Map<String, dynamic>.from(draft)
        ..['localCover'] = nextCover
        ..['coverStatus'] = 'local'
        ..['card'] = nextCard;
      await service.save(nextDraft);
      imported = null;
      if (mounted) {
        setState(() {
          card..clear()..addAll(nextCard);
          draft..clear()..addAll(nextDraft);
          draft['card'] = card;
          error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    } finally {
      if (imported != null) {
        await releaseUnreferencedCover(service.db, store, imported);
      }
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> categories() async {
    final selected = fields['categoryIds']!.text
        .split(',')
        .map((v) => v.trim())
        .where((v) => v.isNotEmpty)
        .toSet();
    final known = <String>{
      ...selected,
      'Расслабление',
      'Самогипноз',
      'Ресурс',
      'Сон',
    };
    for (final d in await widget.service.drafts()) {
      known.addAll(List<String>.from(d['card']['categoryIds'] ?? []));
    }
    if (!mounted) return;
    final input = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, refresh) => AlertDialog(
          title: const Text('Категории материала'),
          content: SizedBox(
            width: 320,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final value in known)
                    CheckboxListTile(
                      title: Text(value),
                      value: selected.contains(value),
                      onChanged: (v) => refresh(() {
                        if (v == true) {
                          selected.add(value);
                        } else {
                          selected.remove(value);
                        }
                      }),
                    ),
                  TextField(
                    controller: input,
                    maxLength: 60,
                    decoration: const InputDecoration(
                      labelText: 'Новая категория для этой карточки',
                    ),
                  ),
                  TextButton(
                    onPressed: () {
                      final value = newCatalogCategory(input.text, known);
                      if (value == null) return;
                      refresh(() {
                        known.add(value);
                        selected.add(value);
                        input.clear();
                      });
                    },
                    child: const Text('Добавить значение'),
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx),
              child: const Text('Готово'),
            ),
          ],
        ),
      ),
    );
    fields['categoryIds']!.text = selected.join(', ');
    // Controller lives until the dialog route finishes disposing its text field.
    WidgetsBinding.instance.addPostFrameCallback((_) => input.dispose());
  }

  @override
  void dispose() {
    if (autosave?.isActive == true &&
        !transferring &&
        widget.service.controller.policy.isAuthor) {
      for (final f in fields.entries) {
        card[f.key] = ['tags', 'categoryIds'].contains(f.key)
            ? f.value.text
                  .split(',')
                  .map((s) => s.trim())
                  .where((s) => s.isNotEmpty)
                  .toList()
            : f.value.text;
      }
      draft['card'] = card;
      unawaited(widget.service.save(draft).catchError((Object _) {}));
    }
    autosave?.cancel();
    widget.service.controller.cloudQueue.removeListener(queueChanged);
    widget.service.controller.policy.removeListener(_identityChanged);
    for (final f in fields.values) {
      f.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      !widget.service.controller.policy.isAuthor
      ? const Scaffold(
          body: Center(child: Text('Авторские возможности недоступны')),
        )
      : LeatherScaffold(
          title: 'Карточка публикации',
          child: ListView(
            children: [
              if (error != null)
                Text(error!, style: const TextStyle(color: neonPink)),
              Text(
                'Статус: ${const {'draft': 'Черновик на телефоне', 'uploading': 'Передача файлов', 'publishing': 'Ожидаем ответ сервера', 'published': 'Опубликовано', 'failed': 'Сбой — можно повторить', 'paused': 'Приостановлено', 'archived': 'Архив', 'withdrawn': 'Публикация снята'}[draft['status']] ?? draft['status']}',
              ),
              if (busy) const LinearProgressIndicator(),
              if (busy && draft['status'] != 'publishing')
                TextButton(
                  onPressed: () => setState(() => paused = true),
                  child: const Text('Приостановить'),
                ),
              if (progress.isNotEmpty) Text(progress),
              if (p22Status case final String state) Text(state),
              if(p22Work?['_work']?['code']=='V2_CASCADE_CONFIRM_REQUIRED')
                OutlinedButton(onPressed:busy||!P22StagingClient.projectionEffectsEnabled?null:confirmCascadePreview,
                  child:const Text('Проверить и подтвердить каскад')),
              if (useP22)
                const Text(
                  'P22: передаётся выбранный материал и его точные зависимости. '
                  'В текущем серверном формате публикуются название и состав; '
                  'остальные поля карточки сохранены локально.',
                ),
              Text(
                'Тип: ${draft['type']} · версия ${draft['etag'] ?? 'локальная'}',
              ),
              for (final root in draft['roots'] as List? ?? [draft['root']])
                if (root != null)
                  ListTile(
                    title: Text(
                      root['payload']['title'] ??
                          root['payload']['name'] ??
                          'Материал',
                    ),
                    subtitle: Text(
                      'Точных зависимостей: ${(root['dependencies'] as List).length}',
                    ),
                  ),
              if (draft['localCover'] is Map)
                Builder(
                  builder: (context) {
                    File? file;
                    try {
                      file = widget.service.controller.diary?.mediaStore?.file(
                        DiaryMedia.fromMap(
                          Map<String, dynamic>.from(draft['localCover']),
                        ),
                      );
                    } catch (_) {}
                    return file == null
                        ? const Text('Обложка недоступна — выберите другую')
                        : Image.file(
                            file,
                            height: 160,
                            fit: BoxFit.contain,
                            errorBuilder: (_, _, _) => const Text(
                              'Обложка недоступна — выберите другую',
                            ),
                          );
                  },
                ),
              if (draft['coverStatus'] != null)
                Text(
                  'Обложка: ${const {'local': 'на телефоне', 'transferring': 'передаётся', 'verified': 'проверена сервером', 'published': 'опубликована', 'failed': 'сбой; файл сохранён'}[draft['coverStatus']] ?? 'на телефоне'}',
                ),
              TextButton.icon(
                onPressed: busy || transferring ? null : cover,
                icon: const Icon(Icons.image_outlined),
                label: Text(
                  card['coverAssetId'] == null && draft['localCover'] == null
                      ? 'Добавить обложку'
                      : 'Заменить обложку',
                ),
              ),
              if (draft['type'] != 'package' &&
                  draft['embeddedRoot'] != true &&
                  draft['remoteOnly'] != true)
                TextButton(
                  onPressed: busy
                      ? null
                      : () async {
                          try {
                            final index = await LocalCatalogSource.currentIndex(
                              widget.service.controller.capsules!,
                            );
                            final old =
                                draft['roots'] as List? ?? [draft['root']];
                            final next = old
                                .map(
                                  (r) => index
                                      .singleWhere(
                                        (v) =>
                                            v.key.content.id ==
                                                r['logicalId'] &&
                                            v.key.content.type.name ==
                                                r['type'],
                                      )
                                      .toMap(),
                                )
                                .toList();
                            if (draft['roots'] != null) {
                              draft['roots'] = next;
                            } else {
                              draft['root'] = next.single;
                            }
                            await widget.service.save(draft);
                            if (mounted) setState(() => error = null);
                          } catch (e) {
                            if (mounted) {
                              setState(
                                () => error = AlchemistFailure.from(e).message,
                              );
                            }
                          }
                        },
                  child: const Text('Обновить состав из библиотеки'),
                ),
              for (final item in const {
                'title': 'Название',
                'shortAnnotation': 'Аннотация',
                'description': 'Описание',
                'tags': 'Теги через запятую',
                'language': 'Язык',
                'authorDisplayName': 'Автор / правообладатель',
                'releaseNotes': 'Что нового',
              }.entries)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: TextField(
                    key: ValueKey('catalog-${item.key}'),
                    controller: fields[item.key],
                    enabled: !busy && !transferring,
                    maxLines:
                        ['description', 'shortAnnotation'].contains(item.key)
                        ? 3
                        : 1,
                    decoration: InputDecoration(
                      labelText: item.value,
                      helperText: item.key == 'shortAnnotation'
                          ? 'Кратко: кому и чем поможет материал'
                          : item.key == 'description'
                          ? 'Подробности, состав и рекомендации'
                          : null,
                      helperMaxLines: 2,
                    ),
                  ),
                ),
              TextButton.icon(
                onPressed: busy || transferring ? null : categories,
                icon: const Icon(Icons.category_outlined),
                label: Text(
                  'Категории: ${fields['categoryIds']!.text.isEmpty ? 'выбрать ▾' : fields['categoryIds']!.text} ▾',
                ),
              ),
              DropdownButtonFormField<String>(
                isExpanded: true,
                initialValue: card['visibility'] as String? ?? 'private',
                decoration: const InputDecoration(labelText: 'Видимость'),
                items: const [
                  DropdownMenuItem(
                    value: 'private',
                    child: Text(
                      'Личный материал',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  DropdownMenuItem(
                    value: 'public',
                    child: Text(
                      'Для всех читателей',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ],
                onChanged: busy || transferring
                    ? null
                    : (v) {
                        card['visibility'] = v;
                        scheduleSave();
                      },
              ),
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 12),
                child: Text(
                  'Публикация выполняется только после проверки файлов и ответа сервера. Сохранение черновика не публикует материал.',
                ),
              ),
              Wrap(
                spacing: 8,
                children: [
                  TextButton(
                    onPressed: busy ? null : () => save(),
                    child: const Text('Сохранить черновик'),
                  ),
                  if (useP22 && p22ContentId != null)
                    TextButton(
                      onPressed: busy || transferring ? null : () => Navigator.push<void>(context, MaterialPageRoute(
                        builder: (_) => Catalog22BatchScreen(controller: widget.service.controller,
                          initialContentId: p22ContentId!),
                      )),
                      child: const Text('Правка опубликованных метаданных P22'),
                    ),
                  if (draft['etag'] != null && !useP22) ...[
                    if (draft['status'] == 'published')
                      TextButton(
                        onPressed: busy ? null : () => transition('withdraw'),
                        child: const Text('Снять публикацию'),
                      ),
                    TextButton(
                      onPressed: busy
                          ? null
                          : () => transition(
                              draft['status'] == 'archived'
                                  ? 'restore'
                                  : 'archive',
                            ),
                      child: Text(
                        draft['status'] == 'archived'
                            ? 'Восстановить'
                            : 'В архив',
                      ),
                    ),
                  ],
                  FilledButton(
                    onPressed: busy || transferring ||
                            (useP22 && card['visibility'] != 'public')
                        ? null
                        : () => useP22
                            ? save(publishP22: true)
                            : save(publish: true),
                    child: Text(useP22
                        ? 'Добавить в каталог P22'
                        : 'Добавить в каталог'),
                  ),
                ],
              ),
            ],
          ),
        );
}

class AlchemistCatalogScreen extends StatefulWidget {
  const AlchemistCatalogScreen({super.key, required this.service});
  final AlchemistCatalog service;
  @override
  State<AlchemistCatalogScreen> createState() => _AlchemistCatalogScreenState();
}

class _AlchemistCatalogScreenState extends State<AlchemistCatalogScreen> {
  List<Map<String, dynamic>> cards = [];
  String filter = 'draft', query = '';
  String? error;
  void _identityChanged() {
    if (!widget.service.controller.policy.isAuthor) cards = [];
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    widget.service.controller.policy.removeListener(_identityChanged);
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    widget.service.controller.policy.addListener(_identityChanged);
    load();
  }

  Future<void> load() async {
    try {
      final values = await widget.service.drafts();
      if (mounted) setState(() => cards = values);
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    }
  }

  Future<void> openDraft(Map<String, dynamic> draft) async {
    if (!mounted) return;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) =>
            CatalogCardEditor(service: widget.service, draft: draft),
      ),
    );
    await load();
  }

  Future<void> createCollection() async {
    try {
      final index = await LocalCatalogSource.currentIndex(
        widget.service.controller.capsules!,
      );
      if (!mounted) return;
      final selected = <String>{};
      final chosen = await showDialog<bool>(
        context: context,
        builder: (ctx) => StatefulBuilder(
          builder: (ctx, refresh) => AlertDialog(
            title: const Text('Выберите состав сборки'),
            content: SizedBox(
              width: 340,
              height: 360,
              child: ListView(
                children: [
                  for (final r in index)
                    CheckboxListTile(
                      value: selected.contains(r.key.token),
                      title: Text(
                        r.payload['title'] ??
                            r.payload['name'] ??
                            r.key.content.id,
                      ),
                      subtitle: Text(r.key.content.type.name),
                      onChanged: (v) => refresh(() {
                        if (v == true) {
                          selected.add(r.key.token);
                        } else {
                          selected.remove(r.key.token);
                        }
                      }),
                    ),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Отмена'),
              ),
              FilledButton(
                onPressed: selected.isEmpty
                    ? null
                    : () => Navigator.pop(ctx, true),
                child: const Text('Создать сборку'),
              ),
            ],
          ),
        ),
      );
      if (chosen == true) {
        await openDraft(
          await widget.service.prepareCollection(
            index.where((r) => selected.contains(r.key.token)).toList(),
            'Новая сборка',
          ),
        );
      }
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    }
  }

  Future<void> createPackage() async {
    try {
      final f = await FilePicker.pickFile(
        type: FileType.custom,
        allowedExtensions: ['zip'],
      );
      if (f?.path != null) {
        await openDraft(await widget.service.preparePackage(File(f!.path!)));
      }
    } catch (e) {
      if (mounted) setState(() => error = AlchemistFailure.from(e).message);
    }
  }

  @override
  Widget build(BuildContext context) =>
      !widget.service.controller.policy.isAuthor
      ? const Scaffold(
          body: Center(child: Text('Авторские возможности недоступны')),
        )
      : LeatherScaffold(
          title: 'Каталог публикаций',
          child: RefreshIndicator(
            onRefresh: load,
            child: ListView(
              children: [
                Wrap(
                  spacing: 8,
                  children: [
                    TextButton.icon(
                      onPressed: () async {
                        try {
                          await openDraft(
                            await widget.service.prepareCurrentSession(),
                          );
                        } catch (e) {
                          if (mounted) {
                            setState(
                              () => error = AlchemistFailure.from(e).message,
                            );
                          }
                        }
                      },
                      icon: const Icon(Icons.playlist_add),
                      label: const Text('Текущая сессия'),
                    ),
                    if (widget.service.controller.p22Media != null || widget.service.controller.project22 != null)
                      TextButton.icon(
                        icon: const Icon(Icons.checklist),
                        label: Text(widget.service.controller.p22Media != null ? 'Метаданные P22' : 'Массовые операции'),
                        onPressed: () async {
                          await Navigator.push<void>(context, MaterialPageRoute(
                            builder: (_) => Catalog22BatchScreen(
                              controller: widget.service.controller,
                            ),
                          ));
                          if (mounted) await load();
                        },
                      ),
                    TextButton.icon(
                      onPressed: createCollection,
                      icon: const Icon(Icons.add),
                      label: const Text('Создать сборку'),
                    ),
                    TextButton.icon(
                      onPressed: createPackage,
                      icon: const Icon(Icons.folder_zip_outlined),
                      label: const Text('Подготовить ZIP'),
                    ),
                    TextButton.icon(
                      onPressed: () async {
                        try {
                          await widget.service.synchronize();
                          await load();
                        } catch (e) {
                          if (mounted) {
                            setState(
                              () => error = AlchemistFailure.from(e).message,
                            );
                          }
                        }
                      },
                      icon: const Icon(Icons.sync),
                      label: const Text('Синхронизировать каталог'),
                    ),
                  ],
                ),
                Wrap(
                  children: [
                    for (final t in const {
                      'draft': 'Черновики',
                      'published': 'Опубликовано',
                      'archived': 'Архив',
                    }.entries)
                      ChoiceChip(
                        label: Text(t.value),
                        selected: filter == t.key,
                        onSelected: (_) => setState(() => filter = t.key),
                      ),
                  ],
                ),
                TextField(
                  decoration: const InputDecoration(
                    labelText: 'Поиск публикаций',
                  ),
                  onChanged: (v) => setState(() => query = v.toLowerCase()),
                ),
                if (error != null) Text(error!),
                for (final c in cards.where(
                  (c) =>
                      (filter == 'draft'
                          ? c['status'] != 'published' &&
                                c['status'] != 'archived'
                          : c['status'] == filter) &&
                      '${c['card']['title']} ${c['card']['shortAnnotation']}'
                          .toLowerCase()
                          .contains(query),
                ))
                  ListTile(
                    title: Text(c['card']['title']),
                    subtitle: Text(
                      '${c['card']['shortAnnotation']}\n${c['status']}',
                    ),
                    onTap: () async {
                      await Navigator.push<void>(
                        context,
                        MaterialPageRoute(
                          builder: (_) => CatalogCardEditor(
                            service: widget.service,
                            draft: c,
                          ),
                        ),
                      );
                      await load();
                    },
                  ),
                if (cards.isEmpty)
                  const ListTile(
                    title: Text('Публикаций пока нет'),
                    subtitle: Text(
                      'Выберите материал в библиотеке и нажмите «Подготовить к публикации».',
                    ),
                  ),
              ],
            ),
          ),
        );
}
