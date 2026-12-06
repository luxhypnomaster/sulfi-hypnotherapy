import 'dart:async';

import 'alchemist_errors.dart';
import 'diary_api.dart';
import 'p22_capsule_meta.dart';
import 'p22_v2_transfer.dart';
import 'alchemist_work_queue.dart';
import '../models/diary_entry.dart';
import 'alchemist_content_upload.dart';

import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as p;

import 'alchemist_media_transfer.dart';
import 'cover_lifecycle.dart';

import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import '../models/session_plan.dart';
import 'alchemist_api.dart';
import 'local_content_catalog.dart';
import 'session_controller.dart';

/// Drafts/outbox references live in existing private SQLite, never in an APK.
class AlchemistCatalog {
  AlchemistCatalog(this.controller, {this.api});
  final SessionController controller;
  final AlchemistApi? api;
  Database get db => controller.capsules!.database;
  Future<List<Map<String, dynamic>>> drafts() async {
    if (controller.policy.serverIdentityRequired &&
        !controller.policy.isAuthor) {
      return [];
    }
    final owner = api?.ownerBinding;
    return (await db.query(
          'app_settings',
          where: 'name LIKE ?',
          whereArgs: ['alchemist_card:%'],
        ))
        .map((r) => Map<String, dynamic>.from(jsonDecode(r['value'] as String)))
        .where((d) => d['ownerBinding'] == null || d['ownerBinding'] == owner)
        .toList();
  }

  final _preparing = <String, Future<Map<String, dynamic>>>{};
  Future<void> _store(
    Map<String, dynamic> card, {
    bool enqueue = false,
    bool coverEdit = false,
  }) async {
    Object? previousCover;
    final owner = api?.ownerBinding;
    final generation = controller.diary?.api?.identityGeneration ?? 0;
    void checkEdit() {
      if (coverEdit &&
          (!controller.policy.isAuthor ||
              owner != api?.ownerBinding ||
              generation != (controller.diary?.api?.identityGeneration ?? 0))) {
        throw const FormatException('ACCOUNT_CHANGED');
      }
    }
    await db.transaction((tx) async {
      final name = 'alchemist_card:${card['catalogItemId']}';
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [name],
      );
      if (rows.isNotEmpty) {
        final previous = jsonDecode(rows.single['value'] as String);
        if (coverEdit) {
          checkEdit();
          previousCover = previous['localCover'];
          final hadCover = previousCover != null ||
              previous['card']?['coverAssetId'] != null;
          final hasCover = card['localCover'] != null ||
              card['card']?['coverAssetId'] != null;
          if (hadCover && !hasCover) {
            throw const FormatException('MASTER_COVER_REPLACEMENT_REQUIRED');
          }
          if (previous['pending'] != null &&
              !sameLocalCover(previousCover, card['localCover'])) {
            throw const FormatException('REVISION_IN_FLIGHT');
          }
        }
        final work = previous['_work'];
        final runner = Zone.current[#alchemistTask];
        final executing =
            controller.backgroundWorker ||
            runner is String && work is Map && runner == work['taskId'];
        if (!executing &&
            work is Map &&
            const [
              'queued',
              'preparing',
              'running',
              'pausing',
            ].contains(work['phase']) &&
            queueRevision(card) !=
                queueRevision(Map<String, dynamic>.from(previous))) {
          throw const AlchemistFailure(
            'Предыдущая редакция ещё передаётся. Новые правки остаются в редакторе.',
            409,
            'REVISION_IN_FLIGHT',
          );
        }
        if (work != null) card['_work'] = work;
      }
      if (enqueue) {
        final revision = queueRevision(card), work = card['_work'];
        if (work is Map &&
            work['revision'] != revision &&
            const [
              'running',
              'preparing',
              'pausing',
              'queued',
            ].contains(work['phase'])) {
          throw const AlchemistFailure(
            'Дождитесь текущей передачи перед новой редакцией.',
            409,
            'REVISION_IN_FLIGHT',
          );
        }
        if (work is! Map || work['revision'] != revision) {
          card['_work'] = initialQueuedWork(card, api!.ownerBinding!);
        }
      }
      checkEdit();
      await tx.insert('app_settings', {
        'name': name,
        'value': jsonEncode(card),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      checkEdit();
    });
    if (coverEdit && !sameLocalCover(previousCover, card['localCover'])) {
      await releaseUnreferencedCover(db, controller.diary?.mediaStore, previousCover);
    }
  }

  Future<void> save(Map<String, dynamic> card, {bool enqueue = false}) async {
    if (!controller.library.policy.isAuthor) {
      throw const FormatException('Авторский режим недоступен');
    }
    final owner = api?.ownerBinding;
    if (card['ownerBinding'] != null && card['ownerBinding'] != owner) {
      throw const AlchemistFailure(
        'Задача принадлежит другому аккаунту.',
        401,
        'ACCOUNT_CHANGED',
      );
    }
    if (owner != null) card['ownerBinding'] = owner;
    if (enqueue && owner == null) {
      throw const AlchemistFailure(
        'Нужен Google-вход.',
        401,
        'AUTH_REQUIRED',
        DiaryFailure.authorization,
      );
    }
    await _store(card, enqueue: enqueue, coverEdit: true);
    final author = (card['card']?['authorDisplayName'] as String? ?? '').trim();
    if (author.isNotEmpty) {
      await db.insert('app_settings', {
        'name': 'alchemist_author_profile:${owner ?? 'device'}',
        'value': author,
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    }
  }

  Future<String> authorDefault() async {
    final rows = await db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: ['alchemist_author_profile:${api?.ownerBinding ?? 'device'}'],
    );
    return rows.firstOrNull?['value'] as String? ?? '';
  }

  Future<Map<String, dynamic>> prepare(
    ContentRevision root, {
    bool reuse = true,
  }) {
    final key = '${api?.ownerBinding}:${root.key.token}';
    if (!reuse) return _prepare(root, reuse: false);
    return _preparing.putIfAbsent(
      key,
      () => _prepare(root, reuse: true).whenComplete(() {
        _preparing.remove(key);
      }),
    );
  }

  Future<Map<String, dynamic>> _prepare(
    ContentRevision root, {
    required bool reuse,
  }) async {
    if (reuse) {
      for (final d in await drafts()) {
        if (d['type'] == root.key.content.type.name &&
            d['root'] != null &&
            ContentRevision.fromMap(Map<String, dynamic>.from(d['root']))
                    .key
                    .token ==
                root.key.token) {
          return d;
        }
      }
    }
    final title = root.payload['title'] ?? root.payload['name'] ?? 'Материал';
    final draft = <String, dynamic>{
      'catalogItemId': newId(),
      'type': root.key.content.type.name,
      'root': root.toMap(),
      'status': 'draft',
      'createRequestId': newId(),
      'publishRequestId': newId(),
      'card': {
        'title': title,
        'shortAnnotation': root.payload['description'] ?? '',
        'description': root.payload['description'] ?? '',
        'categoryIds': <String>[],
        'tags': <String>[],
        'language': 'ru',
        'authorDisplayName': await authorDefault(),
        'visibility': 'private',
        'releaseNotes': '',
        'coverAssetId': null,
      },
    };
    await save(draft);
    return draft;
  }

  Future<Map<String, dynamic>> prepareCollection(
    List<ContentRevision> roots,
    String title,
  ) async {
    if (roots.isEmpty) {
      throw const FormatException('Выберите материалы для сборки');
    }
    resolveContentRoots(
      roots.map((r) => r.key).toList(),
      await LocalCatalogSource.currentIndex(controller.capsules!),
    );
    final draft = await prepare(roots.first, reuse: false);
    draft['type'] = 'collection';
    draft['logicalId'] = newId();
    draft['roots'] = roots.map((r) => r.toMap()).toList();
    draft['card']['title'] = title;
    await _store(draft);
    return draft;
  }

  Future<({
    String hash,
    String path,
    int bytes,
    List<ContentRevision> roots,
  })> _stagePackage(File source, {RevisionKey? exactRoot}) async {
    final local = await LocalCatalogSource.open(controller.capsules!, source);
    try {
      for (final table in local.preview.records.entries) {
        if (![
              'audio_assets',
              'module_definitions',
              'session_templates',
              'content_revisions',
            ].contains(table.key) &&
            (table.value as List).isNotEmpty) {
          throw const FormatException(
            'Для публикации нужен выборочный ZIP без личной истории и дневника',
          );
        }
      }
      final children = {
        for (final r in local.revisions)
          for (final d in r.dependencies) d.token,
      };
      final roots = local.revisions
          .where((r) => !children.contains(r.key.token))
          .toList();
      if (roots.isEmpty) {
        throw const FormatException(
          'ZIP не содержит устанавливаемых материалов',
        );
      }
      if (exactRoot != null) {
        if (roots.length != 1 ||
            canonicalContent(roots.single.key.toMap()) !=
                canonicalContent(exactRoot.toMap()) ||
            resolveContent(exactRoot, local.revisions).revisions.length !=
                local.revisions.length) {
          throw const FormatException(
            'Выбранная редакция изменилась. Откройте актуальную карточку.',
          );
        }
      }
      final hash = (await sha256.bind(source.openRead()).first).toString();
      final folder = Directory(
        p.join(controller.library.directory.parent.path, 'alchemist_packages'),
      );
      await folder.create(recursive: true);
      final target = File(p.join(folder.path, '$hash.zip'));
      if (!await target.exists()) {
        final temporary = File(p.join(folder.path, '$hash.${newId()}.part'));
        try {
          await source.copy(temporary.path);
          if ((await sha256.bind(temporary.openRead()).first).toString() != hash) {
            throw const FormatException('ZIP изменился');
          }
          if (!await target.exists()) await temporary.rename(target.path);
        } finally {
          if (await temporary.exists()) await temporary.delete();
        }
      }
      if ((await sha256.bind(target.openRead()).first).toString() != hash) {
        throw const FormatException('ZIP изменился');
      }
      return (
        hash: hash,
        path: target.path,
        bytes: await target.length(),
        roots: roots,
      );
    } finally {
      await local.close();
    }
  }

  Future<Map<String, dynamic>> preparePackage(File source) async {
    final package = await _stagePackage(source);
    final draft = await prepare(package.roots.first, reuse: false);
    draft['type'] = 'package';
    draft['logicalId'] = newId();
    draft['zipPath'] = package.path;
    draft['packageHash'] = package.hash;
    draft['packageBytes'] = package.bytes;
    draft['packageRoots'] = package.roots.map((r) => r.key.toMap()).toList();
    draft['card']['title'] = p.basenameWithoutExtension(source.path);
    await _store(draft);
    return draft;
  }

  /// Adapt an ordinary author card to the existing public P22 package wire.
  /// The frozen publication intent lives in the same card, not in a second
  /// catalog. Retrying never re-exports a timestamped ZIP or changes its ID.
  Future<({Map<String, dynamic> item, String path})> prepareP22Publication(
    Map<String, dynamic> draft,
  ) async {
    final account = controller.transferOwner;
    final generation = controller.diary?.api?.identityGeneration ?? 0;
    void check() {
      if (!controller.policy.isAuthor ||
          account == null ||
          account == 'public' ||
          account != controller.transferOwner ||
          generation != (controller.diary?.api?.identityGeneration ?? 0) ||
          (draft['ownerBinding'] != null && draft['ownerBinding'] != account)) {
        throw AlchemistFailure.server(403, 'PACKAGE_PUBLISH_DENIED');
      }
    }

    check();
    final card = draft['card'];
    final type = draft['type'];
    if (card is! Map ||
        card['visibility'] != 'public' ||
        !const ['package', 'template', 'module', 'track'].contains(type)) {
      throw const FormatException('Для P22 нужен общедоступный материал');
    }
    final title = (card['title'] as String? ?? '').trim();
    if (title.isEmpty) throw const FormatException('METADATA_REQUIRED');
    final contentId =
        (type == 'package' ? draft['logicalId'] : draft['catalogItemId']) as String;
    final expectedRoot = type == 'package'
        ? null
        : ContentRevision.fromMap(
            Map<String, dynamic>.from(draft['root']),
          ).key;
    if (expectedRoot != null && expectedRoot.content.type.name != type) {
      throw const FormatException('P22_ROOT_MISMATCH');
    }
    final frozen = draft['p22Publication'];
    if (frozen is Map) {
      final item = Map<String, dynamic>.from(frozen['item']);
      final hash = item['sha256'];
      final path = frozen['path'] as String;
      final expectedPath = p.join(
        controller.library.directory.parent.path,
        'alchemist_packages',
        '$hash.zip',
      );
      if (item['contentId'] != contentId ||
          item['title'] != title ||
          item['revisionId'] != hash ||
          hash is! String ||
          !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash) ||
          path != expectedPath ||
          (expectedRoot != null &&
              canonicalContent(item['capsuleRoots']) !=
                  canonicalContent([expectedRoot.toMap()]))) {
        throw const FormatException(
          'Подготовленная публикация отличается. Изменение опубликованной редакции в P22 ещё не подключено.',
        );
      }
      final file = File(path);
      if (!await file.exists() ||
          await file.length() != item['byteLength'] ||
          (await sha256.bind(file.openRead()).first).toString() != hash) {
        throw const FormatException(
          'Подготовленный ZIP повреждён или отсутствует. Повтор не выполнен.',
        );
      }
      check();
      return (item: item, path: path);
    }

    String hash, path;
    int bytes;
    List<dynamic> roots;
    if (type == 'package') {
      hash = draft['packageHash'] as String;
      path = draft['zipPath'] as String;
      bytes = draft['packageBytes'] as int;
      roots = List<dynamic>.from(draft['packageRoots']);
      final staged = await _stagePackage(File(path));
      if (staged.hash != hash ||
          staged.bytes != bytes ||
          staged.path != path ||
          canonicalContent(staged.roots.map((r) => r.key.toMap()).toList()) !=
              canonicalContent(roots)) {
        throw const FormatException('P22_PACKAGE_CHANGED');
      }
    } else {
      final id = expectedRoot!.content.id;
      final zip = await controller.capsules!.export(
        templateId: type == 'template' ? id : null,
        moduleId: type == 'module' ? id : null,
        trackId: type == 'track' ? id : null,
      );
      try {
        check();
        final staged = await _stagePackage(zip, exactRoot: expectedRoot);
        hash = staged.hash;
        path = staged.path;
        bytes = staged.bytes;
        roots = staged.roots.map((r) => r.key.toMap()).toList();
      } finally {
        if (await zip.exists()) await zip.delete();
        if (await zip.parent.exists() && await zip.parent.list().isEmpty) {
          await zip.parent.delete();
        }
      }
    }
    check();
    final item = <String, dynamic>{
      'contentId': contentId,
      'revisionId': hash,
      'sha256': hash,
      'mime': 'application/zip',
      'byteLength': bytes,
      'title': title,
      'dependencies': <dynamic>[],
      'capsuleRoots': roots,
    };
    draft['p22Publication'] = {'item': item, 'path': path};
    await save(draft);
    check();
    return (item: item, path: path);
  }

  Future<Map<String, dynamic>?> prepareP22V2Publication(Map<String, dynamic> draft) async {
    final v2 = controller.p22V2;
    final type = draft['type'];
    if (v2 == null || !const ['track','module','template'].contains(type) || draft['p22Publication'] != null) return null;
    final account = controller.transferOwner, epoch = v2.client.epoch();
    if (account == null || account == 'public' || !controller.policy.isAuthor ||
        (draft['ownerBinding'] != null && draft['ownerBinding'] != account)) {
      throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    }
    if (!(await v2.client.contentCapabilities()).contains(p22FilesCapability)) {
      if (draft['p22V2Publication'] != null) throw AlchemistFailure.server(409,'V2_CAPABILITY_REQUIRED');
      return null;
    }
    void check() {
      if (controller.transferOwner != account || v2.client.epoch() != epoch || !controller.policy.isAuthor) {
        throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      }
    }
    check();
    final card = p22Map(draft['card']);
    if (card['visibility'] != 'public') throw AlchemistFailure.server(403,'SCOPE_DENIED');
    final title = (card['title'] as String).trim(), item = draft['catalogItemId'] as String;
    final root = ContentRevision.fromMap(p22Map(draft['root'])).key;
    final staged = draft['p22V2Publication'];
    final editorial=draft['projectionEditorial'];
    if(editorial!=null){
      v2.client.requireProjectionEffects();
      if(editorial is! Map||editorial.length!=3||editorial['editorial'] is! Map||
          editorial['expectedSnapshotId'] is! String||editorial['expectedProjectionId'] is! String){
        throw const FormatException('PROJECTION_EDITORIAL_REQUIRED');
      }
    }
    if (staged != null) {
      final frozen = p22Map(staged);
      final meta = p22Map(frozen['meta']);
      if (meta['title'] != title || frozen['pin']?['contentId'] != item ||
          frozen['pin']?['revisionId'] != root.revision ||
          !p22Equal(frozen['projectionEditorial'],editorial)) {
        throw const FormatException('V2_DRAFT_CHANGED');
      }
      return frozen;
    }
    final id = newId(), source = root.content.id;
    final directory = P22V2Transfer.publicationDirectory(controller.capsules!, account, id);
    final manifest = await controller.capsules!.exportDetached(
      trackId:type == 'track' ? source : null,
      moduleId:type == 'module' ? source : null,
      templateId:type == 'template' ? source : null,
      destination:directory,
    );
    try {
      check();
      final meta = P22CapsuleMeta(manifest);
      if (!p22Equal(meta.root.key.toMap(), root.toMap())) throw const FormatException('V2_DRAFT_REVISION_CHANGED');
      final frozen = {'direction':'upload','stageId':id,'title':title,
        'pin':meta.pin(item,title),'meta':meta.requestMeta(title),
        if(editorial!=null)'projectionEditorial':jsonDecode(jsonEncode(editorial)),
        if(editorial!=null&&draft['cascade']==true)'cascade':true};
      draft['p22V2Publication'] = frozen;
      await save(draft);
      return frozen;
    } catch (_) {
      // Keep staged bytes if saving the durable intent had an ambiguous outcome.
      if (draft['p22V2Publication'] == null && await directory.exists()) await directory.delete(recursive:true);
      rethrow;
    }
  }

  Future<Map<String, dynamic>> prepareCurrentSession() async {
    if (controller.draft.plan.allSteps.isEmpty ||
        controller.draft.unavailableStepIds.isNotEmpty) {
      throw const FormatException(
        'В текущей конфигурации нет доступного состава',
      );
    }
    final index = await LocalCatalogSource.currentIndex(controller.capsules!);
    final template = SessionTemplate(
      id: newId(),
      name: controller.draft.baseTemplateName ?? 'Сессия',
      plan: controller.draft.plan,
      createdAt: DateTime.now().toUtc(),
      updatedAt: DateTime.now().toUtc(),
    );
    final records = <String, dynamic>{
      'audio_assets': index
          .where((r) => r.key.content.type == ContentType.track)
          .map((r) => Map<String, dynamic>.from(r.payload))
          .toList(),
      'module_definitions': index
          .where((r) => r.key.content.type == ContentType.module)
          .map(
            (r) => {'id': r.key.content.id, 'payload': jsonEncode(r.payload)},
          )
          .toList(),
      'session_templates': [
        {'id': template.id, 'payload': jsonEncode(template.toMap())},
      ],
    };
    final root = LocalCatalogSource.indexRecords(records)
        .singleWhere((r) => r.key.content.id == template.id);
    final draft = await prepare(root);
    draft['type'] = 'session';
    draft['embeddedRoot'] = true;
    await _store(draft);
    return draft;
  }

  Future<int> synchronize() async {
    var count = 0;
    String? cursor;
    final locals = {for (final d in await drafts()) d['catalogItemId']: d};
    do {
      final page = await remote.call('catalog.list', {
        'ownedOnly': true,
        'cursor': ?cursor,
        'limit': 50,
      });
      for (final raw in page['items'] as List) {
        if (raw['type'] == 'diaryEntry') continue;
        final item = await remote.call('catalog.get', {
          'catalogItemId': raw['catalogItemId'],
        });
        final existing = locals[item['catalogItemId']];
        if (existing != null) {
          final root = existing['root'];
          final localRevision = existing['type'] == 'package'
              ? existing['packageHash']
              : existing['type'] == 'collection'
              ? contentDigest({
                  'roots': (existing['roots'] as List)
                      .map(
                        (v) => ContentRevision.fromMap(
                          Map<String, dynamic>.from(v),
                        ).key.toMap(),
                      )
                      .toList(),
                })
              : root?['revision'];
          final dirty =
              canonicalContent(existing['card']) !=
                  canonicalContent(existing['syncedCard']) ||
              ![
                'published',
                'withdrawn',
                'archived',
              ].contains(existing['status']) ||
              existing['remoteOnly'] != true &&
                  localRevision != existing['remoteRevision'];
          if (dirty) {
            if (existing['etag'] != item['etag']) {
              existing['remoteConflict'] = true;
              await save(existing);
            }
            continue;
          }
        }
        final changed =
            existing != null &&
            existing['remoteRevision'] != item['immutableRevisionId'];
        final draft = <String, dynamic>{
          ...?existing,
          'catalogItemId': item['catalogItemId'],
          'type': item['type'],
          'logicalId': item['logicalContentId'],
          'card': item['card'],
          'syncedCard': item['card'],
          'etag': item['etag'],
          'remoteRevision': item['immutableRevisionId'],
          'publishedRevision': item['immutableRevisionId'],
          'status': item['publicationState'],
          'remoteStatus': item['publicationState'],
          if (existing == null || changed) 'remoteOnly': true,
        };
        await _store(draft);
        count++;
      }
      cursor = page['nextPage'];
    } while (cursor != null);
    return count;
  }

  Future<void> _publishRemoteMetadata(
    Map<String, dynamic> draft,
    Map<String, dynamic> card,
  ) async {
    if (canonicalContent(draft['syncedCard']) != canonicalContent(card)) {
      await _mutation(draft, 'catalog.updateMetadata', {
        'catalogItemId': draft['catalogItemId'],
        'ifMatch': draft['etag'],
        'card': card,
      });
    }
    if (draft['remoteStatus'] != 'published') {
      await _mutation(draft, 'catalog.publish', {
        'catalogItemId': draft['catalogItemId'],
        'ifMatch': draft['etag'],
      });
    }
    final checked = await remote.call('catalog.get', {
      'catalogItemId': draft['catalogItemId'],
    });
    if (checked['publicationState'] != 'published' ||
        checked['etag'] != draft['etag']) {
      throw const FormatException('Публикация не подтверждена сервером');
    }
    draft['status'] = 'published';
    draft.remove('error');
    await _store(draft);
  }

  AlchemistApi get remote =>
      api ??
      (throw const FormatException(
        'Сервер ещё не подключён. Черновик сохранён на телефоне.',
      ));
  Future<Map<String, dynamic>> _mutation(
    Map<String, dynamic> draft,
    String operation,
    Map<String, dynamic> parameters,
  ) async {
    if (draft['ownerBinding'] != null &&
        draft['ownerBinding'] != remote.ownerBinding) {
      throw const AlchemistFailure(
        'Аккаунт изменился.',
        401,
        'ACCOUNT_CHANGED',
      );
    }
    final pending = <String, dynamic>{
      'operation': operation,
      'parameters': {'requestId': newId(), ...parameters},
    };
    draft['pending'] = pending;
    await _store(draft);
    return _recover(draft);
  }

  Future<Map<String, dynamic>> _recover(Map<String, dynamic> draft) async {
    if (draft['ownerBinding'] != null &&
        draft['ownerBinding'] != remote.ownerBinding) {
      throw const AlchemistFailure(
        'Аккаунт изменился.',
        401,
        'ACCOUNT_CHANGED',
      );
    }
    final pending = Map<String, dynamic>.from(draft['pending']);
    if (pending['attempted'] == true) {
      await remote.reconcileUncertain(
        pending['operation'],
        Map<String, dynamic>.from(pending['parameters']),
      );
    }
    pending['attempted'] = true;
    draft['pending'] = pending;
    await _store(draft);
    final result = await remote.call(
      pending['operation'],
      Map<String, dynamic>.from(pending['parameters']),
    );
    // Keep the exact request/ETag until the remote receipt is received.
    draft['etag'] = result['etag'];
    draft['remoteStatus'] = result['publicationState'];
    if (pending['operation'] == 'catalog.publish') {
      draft['publishedRevision'] = result['immutableRevisionId'];
    }
    if (result['card'] != null) draft['syncedCard'] = result['card'];
    if (result['immutableRevisionId'] != null) {
      draft['remoteRevision'] = result['immutableRevisionId'];
    }
    draft['lastReceipt'] = {
      'operation': pending['operation'],
      'requestId': pending['parameters']['requestId'],
      'etag': result['etag'],
      'publicationState': result['publicationState'],
      'confirmedAtMs': DateTime.now().millisecondsSinceEpoch,
    };
    draft.remove('pending');
    await _store(draft);
    return result;
  }

  Future<void> transition(Map<String, dynamic> draft, String action) async {
    if (!['withdraw', 'archive', 'restore'].contains(action)) {
      throw const FormatException('Неизвестное действие публикации');
    }
    if (controller.nativeTransfers) {
      draft['requestedAction'] = action;
      await _store(draft, enqueue: true);
      await controller.cloudQueue.enqueue(
        'alchemist_card:${draft['catalogItemId']}',
      );
      return;
    }
    final operation = 'catalog.$action';
    final recoveredSame = draft['pending']?['operation'] == operation;
    if (draft['pending'] != null) await _recover(draft);
    // Resume the persisted intent after an uncertain reply / process death.
    // Do not manufacture a fresh requestId for an already receipted transition.
    final last = draft['lastReceipt'];
    if (!recoveredSame &&
        !(last is Map &&
            last['operation'] == operation &&
            last['etag'] == draft['etag'])) {
      await _mutation(draft, operation, {
        'catalogItemId': draft['catalogItemId'],
        'ifMatch': draft['etag'],
      });
    }
    draft['status'] = draft['remoteStatus'];
    draft.remove('requestedAction');
    await _store(draft);
  }

  Future<void> publish(
    Map<String, dynamic> draft, {
    void Function(int, int)? progress,
    bool Function()? interrupted,
    void Function(String)? onStage,
  }) async {
    if (!controller.library.policy.isAuthor) {
      throw const FormatException('Авторский режим недоступен');
    }
    await save(draft);
    final owner = remote.ownerBinding, epoch = remote.identityEpoch?.call();
    void checkOwner() {
      if (owner != remote.ownerBinding ||
          epoch != remote.identityEpoch?.call() ||
          interrupted?.call() == true) {
        throw const AlchemistFailure(
          'Задача приостановлена.',
          401,
          'ACCOUNT_CHANGED',
        );
      }
    }

    final card = Map<String, dynamic>.from(draft['card'])
      ..putIfAbsent('coverAssetId', () => null);
    draft['card'] = card;
    if ((card['title'] as String).trim().isEmpty ||
        (card['shortAnnotation'] as String).trim().isEmpty) {
      throw const FormatException('Заполните название и аннотацию');
    }
    draft['status'] = 'uploading';
    await _store(draft);
    try {
      if (interrupted?.call() == true) {
        throw const FormatException('Публикация приостановлена');
      }
      checkOwner();
      final cover = draft['localCover'];
      if (cover is Map) {
        final m = DiaryMedia.fromMap(Map<String, dynamic>.from(cover));
        final file = controller.diary?.mediaStore?.file(m);
        if (file == null || !await file.exists()) {
          throw const FormatException(
            'Выбранная обложка недоступна. Выберите другую.',
          );
        }
        draft['coverStatus'] = 'transferring';
        await _store(draft);
        final receipt = await AlchemistMediaTransfer(db, remote).upload(
          file,
          logicalId: m.assetId,
          revisionId: m.hash!,
          mime: m.mime,
          expectedHash: m.hash,
          interrupted: () =>
              interrupted?.call() == true ||
              owner != remote.ownerBinding ||
              epoch != remote.identityEpoch?.call(),
          onStage: onStage,
          taskId: draft['catalogItemId'],
        );
        checkOwner();
        card['coverAssetId'] = receipt['assetRevisionId'];
        draft['card'] = card;
        draft['coverStatus'] = 'verified';
        await _store(draft);
      }
      if (draft['pending'] != null) await _recover(draft);
      checkOwner();
      if (draft['remoteOnly'] == true) {
        draft['status'] = 'publishing';
        await _store(draft);
        onStage?.call('publishing');
        await _publishRemoteMetadata(draft, card);
        return;
      }
      final roots = (draft['roots'] as List? ?? [draft['root']])
          .map((v) => ContentRevision.fromMap(Map<String, dynamic>.from(v)))
          .toList();
      final root = roots.first;
      final contentRevision = draft['type'] == 'package'
          ? draft['packageHash'] as String
          : draft['type'] == 'collection'
          ? contentDigest({'roots': roots.map((r) => r.key.toMap()).toList()})
          : root.key.revision;
      if (draft['remoteRevision'] != contentRevision) {
        if (draft['type'] == 'package') {
          final uploaded = await AlchemistMediaTransfer(db, remote).upload(
            File(draft['zipPath']),
            logicalId: draft['logicalId'],
            revisionId: contentRevision,
            mime: 'application/zip',
            expectedHash: contentRevision,
            progress: progress,
            interrupted: () =>
                interrupted?.call() == true ||
                owner != remote.ownerBinding ||
                epoch != remote.identityEpoch?.call(),
            onStage: onStage,
            taskId: draft['catalogItemId'],
          );
          checkOwner();
          final parameters = <String, dynamic>{
            'catalogItemId': draft['catalogItemId'],
            'card': card,
            'immutableRevisionId': contentRevision,
            'manifest': {
              'schemaVersion': 1,
              'dependencyRefs': [
                {
                  'logicalId': uploaded['logicalId'],
                  'revisionId': uploaded['revisionId'],
                  'sha256': uploaded['sha256'],
                },
              ],
              'package': {
                'sha256': uploaded['sha256'],
                'byteLength': uploaded['byteLength'],
                'selectionRoots': draft['packageRoots'],
              },
            },
          };
          if (draft['etag'] == null) {
            parameters.addAll({
              'type': 'package',
              'logicalContentId': draft['logicalId'],
            });
            await _mutation(draft, 'catalog.createDraft', parameters);
          } else {
            parameters['ifMatch'] = draft['etag'];
            await _mutation(draft, 'catalog.patchDraft', parameters);
          }
        } else {
          final refs = await registerAlchemistContent(
            controller.capsules!,
            remote,
            roots.map((r) => r.key).toList(),
            embedded: draft['embeddedRoot'] == true ? [root] : [],
            interrupted: () =>
                interrupted?.call() == true ||
                owner != remote.ownerBinding ||
                epoch != remote.identityEpoch?.call(),
            onStage: onStage,
            taskId: draft['catalogItemId'],
            progress: progress,
          );
          checkOwner();
          final parameters = <String, dynamic>{
            'catalogItemId': draft['catalogItemId'],
            'card': card,
            'immutableRevisionId': contentRevision,
            'manifest': {
              'schemaVersion': 1,
              'dependencyRefs': roots.map((r) => refs[r.key.token]).toList(),
              if (draft['type'] == 'collection')
                'roots': roots.map((r) => r.key.toMap()).toList(),
            },
          };
          if (draft['etag'] == null) {
            parameters.addAll({
              'type': draft['type'],
              'logicalContentId': draft['logicalId'] ?? root.key.content.id,
            });
            await _mutation(draft, 'catalog.createDraft', parameters);
          } else {
            parameters['ifMatch'] = draft['etag'];
            await _mutation(draft, 'catalog.patchDraft', parameters);
          }
        }
      }
      if (interrupted?.call() == true) {
        throw const FormatException('Публикация приостановлена');
      }
      if (canonicalContent(draft['syncedCard']) != canonicalContent(card)) {
        await _mutation(draft, 'catalog.updateMetadata', {
          'catalogItemId': draft['catalogItemId'],
          'ifMatch': draft['etag'],
          'card': card,
        });
      }
      if (interrupted?.call() == true) {
        throw const FormatException('Публикация приостановлена');
      }
      draft['status'] = 'publishing';
      await _store(draft);
      onStage?.call('publishing');
      if (draft['remoteStatus'] != 'published' ||
          draft['publishedRevision'] != contentRevision) {
        await _mutation(draft, 'catalog.publish', {
          'catalogItemId': draft['catalogItemId'],
          'ifMatch': draft['etag'],
        });
      }
      final verified = await remote.call('catalog.get', {
        'catalogItemId': draft['catalogItemId'],
      });
      if (verified['publicationState'] != 'published' ||
          verified['etag'] != draft['etag']) {
        throw const FormatException(
          'Публикация не подтверждена чтением с сервера',
        );
      }
      draft['publishedRevision'] = contentRevision;
      checkOwner();
      draft['status'] = 'published';
      if (draft['localCover'] != null) draft['coverStatus'] = 'published';
      draft.remove('error');
      await _store(draft);
    } catch (e) {
      draft['status'] = interrupted?.call() == true ? 'paused' : 'failed';
      if (draft['localCover'] != null &&
          !const ['verified', 'published'].contains(draft['coverStatus'])) {
        draft['coverStatus'] = 'failed';
      }
      final failure = AlchemistFailure.from(e);
      draft['error'] = failure.message;
      draft['errorCode'] = failure.code;
      await _store(draft);
      rethrow;
    }
  }
}
