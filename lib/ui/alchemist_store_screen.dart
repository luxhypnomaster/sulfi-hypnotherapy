import 'course22_screen.dart';
import '../services/p22_capsule_meta.dart';
import '../services/p22_staging_client.dart';
import '../services/p22_package_transfer.dart';
import '../services/alchemist_errors.dart';
import '../services/p22_client_events.dart';
import '../services/catalog_snapshot_sync.dart';
import 'alchemist_sync_screen.dart';

import 'dart:io';
import 'dart:convert';
import 'dart:async';

import 'package:flutter/material.dart';

import '../models/content_revision.dart';
import '../services/alchemist_api.dart';
import '../services/alchemist_install.dart';
import '../services/session_controller.dart';
import 'alchemist_catalog_screen.dart';
import 'design.dart';
import 'rating22_summary.dart';

/// No automatic media transfer: loading cards only fetches metadata.
class AlchemistStoreScreen extends StatefulWidget {
  const AlchemistStoreScreen({super.key, required this.controller, this.productKind});
  final SessionController controller;
  final String? productKind;
  @override
  State<AlchemistStoreScreen> createState() => _AlchemistStoreScreenState();
}

class _AlchemistStoreScreenState extends State<AlchemistStoreScreen>
    with WidgetsBindingObserver {
  final query = TextEditingController();
  final category = TextEditingController(), tag = TextEditingController();
  List<Map<String, dynamic>> cards = [];
  final installed = <String, String>{};
  String? error, cursor, kind, busyId;
  String progress = '';
  bool paused = false, loading = false, authenticated = false;
  int _loadGeneration = 0;
  String _scope = 'public';
  bool get directCatalog => widget.controller.diary?.api?.usesR1Identity == true;
  List<Map<String,dynamic>> p22Items = [];
  bool p22SnapshotReady = false;
  int? _identityGeneration;
  int _p22ReadSerial = 0;
  Set<String> _p22Capabilities = {};
  Future<void> p22Changed() async {
    final generation = _loadGeneration;
    final serial = ++_p22ReadSerial;
    final owner = widget.controller.transferOwner;
    final identity = widget.controller.diary?.api?.identityGeneration;
    final view = await widget.controller.p22Catalog?.lastGood(P22StagingClient.scope);
    final capabilities = await widget.controller.p22V2?.client.contentCapabilities() ?? <String>{};
    if (!mounted || !p22ReadIsCurrent((generation, serial, owner, identity), (_loadGeneration, _p22ReadSerial, widget.controller.transferOwner, widget.controller.diary?.api?.identityGeneration))) return;
    setState(() {
      _p22Capabilities = capabilities;
      p22SnapshotReady = view != null;
      p22Items = view == null ? [] : (view['snapshot']['items'] as List).map((x) => Map<String,dynamic>.from(x as Map)).toList();
    });
  }
  void onP22Changed() { unawaited(p22Changed().catchError((Object _) {})); }
  P22RatingViewBinding? _visibleRatingView;
  bool get _ratingForeground => mounted &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;

  void _closeRatingView(P22RatingViewBinding? view) {
    view?.close();
    if (identical(_visibleRatingView,view)) _visibleRatingView = null;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) _closeRatingView(_visibleRatingView);
  }

  Future<P22RatingViewBinding?> _openRatingView(Map head, Map snapshot,
      Iterable<P22RatingPin> pins, {VerifiedCatalogProjection? projection}) async {
    _closeRatingView(_visibleRatingView);
    final selected = pins.take(12).toList(growable:false);
    if (!_ratingForeground || selected.isEmpty) return null;
    final controller = widget.controller;
    final view = await controller.openP22RatingView(head,snapshot,
      foreground:()=>_ratingForeground,projection:projection);
    if (view == null) return null;
    if (!_ratingForeground || !view.isCurrent) {
      view.close();
      return null;
    }
    _visibleRatingView = view;
    unawaited(() async {
      for (final pin in selected) {
        if (!view.isCurrent) break;
        await controller.refreshP22RatingView(view,pin);
      }
    }());
    return view;
  }

  Future<void> metadataChanged() async {
    final generation = _loadGeneration;
    final cached = await widget.controller.metadata?.cachedCards();
    if (mounted && generation == _loadGeneration && cached != null) {
      setState(() {
        cards = filterCached(cached);
        cursor = null;
      });
    }
  }

  Future<void> checkP22Catalogue(CatalogSnapshotSync staging) async {
    try {
      final owner = widget.controller.transferOwner;
      if (owner == null || owner == 'public') {
        throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
      }
      await staging.request(
        P22StagingClient.scope,
        widget.controller.cloudQueue,
      );
    } catch (failure) {
      if (!mounted) return;
      setState(() => error = AlchemistFailure.from(failure).message);
    }
  }

  // The new projection view is a separate qualified mode. No fallback to v1
  // on a denied/missing v2 response; no guessed cover URL or ready state.
  Future<void> showP22ProjectionCatalogue() async {
    final c=widget.controller,api=c.p22CoursesV2;
    if(api==null)throw const FormatException('V2_CAPABILITY_REQUIRED');
    final account=c.transferOwner,epoch=api.files.client.epoch();
    bool current()=>mounted&&account!=null&&account!='public'&&
        account==c.transferOwner&&epoch==api.files.client.epoch();
    final projection=await api.projection();
    if(!current())return;
    final initial=projectionCards(projection);
    final totals=projectionLibraryTotals(initial);
    final local=await api.files.verifiedLocalAudioIndex(
      List<Map<String,dynamic>>.from(totals['files'] as List));
    if(!current())return;
    // Recheck the authorized current pin after local I/O before disclosure.
    final latest=await api.files.client.headV2(P22StagingClient.scope);
    if(!current())return;
    if(!p22Equal(latest,projection.head))throw const FormatException('PROJECTION_BASE_CHANGED');
    final entries=projectionCards(projection,verifiedOwnerFiles:local);
    final categories=(projection.snapshot['categories'] as List).toList()
      ..sort((a,b)=>(a['order'] as int).compareTo(b['order'] as int));
    final selected=<String>{};
    // Only canonical v1 root pins can use the existing program-rating route.
    // The projected item must identify the same root/package, never a child.
    final basePins = <Object?, P22RatingPin>{};
    for (final raw in projection.baseSnapshot['items'] as List) {
      final item = raw as Map;
      final pin = c.ratingPinForCatalog(item);
      if (pin != null) basePins[item['contentId']] = pin;
    }
    final ratingPins = <Object?, P22RatingPin>{};
    for (final entry in entries) {
      final item = entry.item;
      final pin = basePins[item['contentId']];
      if (pin != null && item['revisionId'] == pin.pin['revisionId'] &&
          item['sha256'] == pin.pin['sha256'] &&
          item['packageClosureHash'] == pin.pin['closureHash']) {
        ratingPins[item['contentId']] = pin;
      }
    }
    final ratingView = await _openRatingView(projection.baseHead,
      projection.baseSnapshot,ratingPins.values,projection:projection);
    if (!current()) { _closeRatingView(ratingView); return; }
    try {
      await showDialog<void>(context:context,builder:(dialog)=>StatefulBuilder(
      builder:(context,refresh)=>ListenableBuilder(
        listenable:Listenable.merge([c,?ratingView]),builder:(_,__)=>SimpleDialog(
        title:const Text('Каталог P22'),
        children:!current()?const [ListTile(title:Text('Аккаунт изменён'))]:[
          if(c.policy.isAuthor)ListTile(
            title:Text('Уникальный объём аудио: '+projectionBytesLabel(totals['requiredBytes'] as int)),
            subtitle:Text('Сумма по карточкам: '+projectionBytesLabel(totals['logicalBytes'] as int))),
          if(categories.isNotEmpty)ExpansionTile(title:const Text('Категории'),children:[
            for(final category in categories)CheckboxListTile(
              title:Text(category['name'] as String),value:selected.contains(category['id']),
              onChanged:(v)=>refresh((){
                if(v==true){selected.add(category['id'] as String);}
                else{selected.remove(category['id']);}
              })),
          ]),
          for(final entry in entries.where((e)=>e.matches(query:query.text,categoryIds:selected,
              type:widget.productKind=='template'?'program':widget.productKind)))
            ListTile(
              // A cover descriptor alone is not a qualified local image.
              leading:entry.coverDescriptor==null?null:const Icon(Icons.image_outlined),
              title:Text(entry.card['title'] as String),
              subtitle:Text([
                entry.card['annotation'] as String,entry.card['description'] as String,
                projectionDurationLabel(entry.card['durationMs'],entry.card['durationEstimate'] as bool),
                entry.categoryNames.join(' · '),
                if (ratingView?.labelFor(ratingPins[entry.item['contentId']]) case final String label) label,
                'Объём аудио: '+projectionBytesLabel(entry.sizes['requiredBytes']),
                'Локально проверено: '+projectionBytesLabel(entry.sizes['localBytes']),
                'Осталось скачать: '+projectionBytesLabel(entry.sizes['missingBytes']),
              ].where((s)=>s.isNotEmpty).join('\n')),
            ),
        ],
      )),
      ));
    } finally { _closeRatingView(ratingView); }
  }

  Future<void> chooseP22Package({String? contentId}) async {
    try {
      if(contentId == null && P22StagingClient.projectionEffectsEnabled){
        await showP22ProjectionCatalogue();
        return;
      }
      final owner = widget.controller.transferOwner;
      final diary = widget.controller.diary;
      final generation = diary?.api?.identityGeneration;
      bool sameIdentity() =>
          mounted && owner == widget.controller.transferOwner &&
          generation == diary?.api?.identityGeneration;
      final view = await widget.controller.p22Catalog?.lastGood(
        P22StagingClient.scope,
      );
      if (!mounted || !sameIdentity()) return;
      if (view == null) {
        setState(() => error = 'Сначала проверьте каталог P22');
        return;
      }
      final v2 = widget.controller.p22V2;
      final capabilities = v2 == null ? <String>{} : await v2.client.contentCapabilities();
      if (!mounted || !sameIdentity()) return;
      final items = (view['snapshot']['items'] as List).cast<Map>().where((item) {
        if (item['course']?['schemaVersion'] == 2) return capabilities.contains(p22CoursesCapability);
        if (item['capsuleV2'] != null) return capabilities.contains(p22FilesCapability);
        return item['course'] == null;
      }).toList();
      if (items.isEmpty) {
        setState(() => error = 'В каталоге P22 пока нет материалов');
        return;
      }
      final ratingPins = <Object?, P22RatingPin>{};
      for (final item in items) {
        final pin = widget.controller.ratingPinForCatalog(item);
        if (pin != null) ratingPins[item['contentId']] = pin;
      }
      final ratingView = await _openRatingView(view['head'] as Map,
        view['snapshot'] as Map,ratingPins.values);
      if (!sameIdentity()) { _closeRatingView(ratingView); return; }
      Map<String,dynamic>? choice;
      try {
        if (contentId != null) {
          for (final item in items) {
            if (item['contentId'] == contentId) { choice = Map<String,dynamic>.from(item); break; }
          }
        } else {
        choice = await showDialog<Map<String, dynamic>>(
        context: context,
        builder: (dialog) => ListenableBuilder(
          listenable: Listenable.merge([widget.controller, ?diary, ?ratingView]),
          builder: (_, _) => SimpleDialog(
            title: const Text('Файлы каталога P22'),
            children: sameIdentity() ? [
              for (final item in items)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(dialog, Map<String, dynamic>.from(item)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(item['title'] as String? ?? item['contentId'] as String),
                      if (ratingView?.labelFor(ratingPins[item['contentId']]) case final String label)
                        Text(label),
                    ],
                  ),
                ),
            ] : const [ListTile(title: Text('Аккаунт изменён'))],
          ),
        ),
        );
        }
      } finally { _closeRatingView(ratingView); }
      if (!mounted || choice == null || !sameIdentity()) return;
      if (choice['course']?['schemaVersion'] == 2) {
        await Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) => Course22Screen(
          controller:widget.controller,contentId:choice!['contentId'],p22:true,
        )));
        return;
      }
      if (choice['capsuleV2'] != null) {
        final task = await widget.controller.queueP22V2({
          'direction':'download','pin':p22Pin(choice),
          'title':choice['title'] as String? ?? choice['contentId'] as String,
        });
        if (!sameIdentity() || !mounted) return;
        await Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) => AlchemistSyncScreen(
          controller:widget.controller,focusName:task,
        )));
        if (sameIdentity()) await widget.controller.reload();
        return;
      }
      final candidates = choice['capsuleRoots'] as List?;
      RevisionKey? selected;
      if (candidates != null) {
        final keys = candidates
            .map((raw) => RevisionKey.fromMap(Map<String, dynamic>.from(raw)))
            .toList();
        if (!mounted) return;
        selected = await showDialog<RevisionKey>(
          context: context,
          builder: (dialog) => SimpleDialog(
            title: const Text('Выбрать материал для установки'),
            children: [
              for (final (index, key) in keys.indexed)
                SimpleDialogOption(
                  onPressed: () => Navigator.pop(dialog, key),
                  child: Text(
                    '${switch (key.content.type) {
                      ContentType.track => 'Трек',
                      ContentType.module => 'Модуль',
                      ContentType.template => 'Программа',
                    }} ${index + 1}',
                  ),
                ),
            ],
          ),
        );
        if (selected == null || !sameIdentity()) return;
      }
      final task = await widget.controller.queueP22Package(
        P22PackageTransfer.downloadCommand(view, choice),
        title: choice['title'] as String? ?? choice['contentId'] as String,
        capsuleSelection: selected == null ? null : [selected],
      );
      if (!mounted || !sameIdentity()) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => AlchemistSyncScreen(
            controller: widget.controller,
            focusName: task,
          ),
        ),
      );
      if (sameIdentity()) await widget.controller.reload();
    } catch (failure) {
      if (mounted) {
        setState(() => error = AlchemistFailure.from(failure).message);
      }
    }
  }

  void projectChanged() {
    if (mounted) setState(() {});
  }

  List<Map<String, dynamic>> filterCached(List<Map<String, dynamic>> values) =>
      values.where((r) {
        final c = r['card'] as Map;
        return (kind == null || r['type'] == kind) &&
            '${c['title']} ${c['shortAnnotation']}'.toLowerCase().contains(
              query.text.trim().toLowerCase(),
            ) &&
            (category.text.trim().isEmpty ||
                (c['categoryIds'] as List? ?? []).contains(
                  category.text.trim(),
                )) &&
            (tag.text.trim().isEmpty ||
                (c['tags'] as List? ?? []).contains(tag.text.trim()));
      }).toList();
  void accountChanged() {
    final current = widget.controller.diary?.api?.readerScope ?? 'public';
    final signedIn = widget.controller.diary?.authenticated ?? false;
    final identity = widget.controller.diary?.api?.identityGeneration;
    if (current == _scope && authenticated == signedIn && identity == _identityGeneration) return;
    _identityGeneration = identity;
    _scope = current;
    _loadGeneration++;
    if (mounted) {
      setState(() {
        cards = [];
        p22Items = [];
        _p22Capabilities = {};
        p22SnapshotReady = false;
        cursor = null;
        authenticated = signedIn;
        loading = false;
      });
      if (directCatalog && signedIn) unawaited(load());
    }
  }

  AlchemistApi get api =>
      widget.controller.alchemistApi(authenticated: authenticated);
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    kind = widget.productKind;
    _scope = widget.controller.diary?.api?.readerScope ?? 'public';
    _identityGeneration = widget.controller.diary?.api?.identityGeneration;
    authenticated = widget.controller.diary?.authenticated ?? false;
    widget.controller.diary?.addListener(accountChanged);
    widget.controller.metadata?.addListener(metadataChanged);
    widget.controller.p22Catalog?.addListener(onP22Changed);
    widget.controller.project22?.addListener(projectChanged);
    load();
  }

  @override
  void dispose() {
    _closeRatingView(_visibleRatingView);
    WidgetsBinding.instance.removeObserver(this);
    paused = true;
    widget.controller.diary?.removeListener(accountChanged);
    widget.controller.metadata?.removeListener(metadataChanged);
    widget.controller.p22Catalog?.removeListener(onP22Changed);
    widget.controller.project22?.removeListener(projectChanged);
    query.dispose();
    category.dispose();
    tag.dispose();
    super.dispose();
  }

  Future<void> load({bool more = false}) async {
    if (loading) return;
    final generation = ++_loadGeneration;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      if (!more && widget.controller.project22 != null) {
        unawaited(
          widget.controller.project22!
              .refresh(widget.controller.cloudQueue)
              .catchError((Object _) {}),
        );
      }
      if (widget.controller.diary?.api?.usesR1Identity == true) {
        final staging = widget.controller.p22Catalog;
        if (staging == null) throw const FormatException('P22_CATALOG_UNAVAILABLE');
        await p22Changed();
        if (widget.controller.transferOwner != null && widget.controller.transferOwner != 'public') {
          await staging.request(P22StagingClient.scope, widget.controller.cloudQueue);
        }
        return; // Direct R1 must never fall back to legacy GAS RPC.
      }
      final runtime = widget.controller.metadata;
      if (runtime != null && !more) {
        final cached = await runtime.cachedCards();
        if (mounted && generation == _loadGeneration && cached != null) {
          setState(() {
            cards = filterCached(cached);
            cursor = null;
          });
        }
        final ready = await runtime.refresh(widget.controller.cloudQueue);
        if (ready || cached != null && runtime.gateway.state != 'legacy') {
          final receipts = await widget.controller.capsules!.database.query(
            'app_settings',
            where: 'name LIKE ?',
            whereArgs: ['alchemist_installed:%'],
          );
          installed.clear();
          for (final r in receipts) {
            final v = jsonDecode(r['value'] as String);
            installed[v['catalogItemId']] = v['immutableRevisionId'];
          }
          await metadataChanged();
          return;
        }
      }
      final result = await api.call('catalog.list', {
        'search': query.text.trim(),
        'state': 'published',
        'readerView': true,
        'type': ?kind,
        if (category.text.trim().isNotEmpty) 'category': category.text.trim(),
        if (tag.text.trim().isNotEmpty) 'tag': tag.text.trim(),
        'limit': 25,
        if (more && cursor != null) 'cursor': cursor,
      });
      final receipts = await widget.controller.capsules!.database.query(
        'app_settings',
        where: 'name LIKE ?',
        whereArgs: ['alchemist_installed:%'],
      );
      installed.clear();
      for (final r in receipts) {
        final value = jsonDecode(r['value'] as String);
        installed[value['catalogItemId']] = value['immutableRevisionId'];
      }
      if (mounted && generation == _loadGeneration) {
        setState(() {
          final items = (result['items'] as List).map(
            (x) => Map<String, dynamic>.from(x),
          );
          cards = more ? [...cards, ...items] : items.toList();
          cursor = result['nextPage'];
        });
      }
    } catch (e) {
      if (mounted && generation == _loadGeneration) {
        setState(() => error = e.toString());
      }
    } finally {
      if (mounted && generation == _loadGeneration) {
        setState(() => loading = false);
      }
    }
  }

  Future<void> install(Map<String, dynamic> c) async {
    if (c['type'] == 'course' && widget.controller.project22 != null) {
      await Navigator.push<void>(
        context,
        MaterialPageRoute(
          builder: (_) => Course22Screen(
            controller: widget.controller,
            contentId: c['logicalContentId'],
          ),
        ),
      );
      return;
    }
    final id = c['catalogItemId'] as String;
    final detail = await api.call('catalog.get', {'catalogItemId': id});
    if (detail['immutableRevisionId'] != c['immutableRevisionId']) {
      throw const FormatException('Каталог изменился. Обновите список.');
    }
    c = detail;
    if (busyId != null) return;
    final plan = await api.call('catalog.getInstallPlan', {
      'catalogItemId': id,
      'installed': [],
    });
    if (!mounted) return;
    final accepted = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(c['card']['title']),
        content: Text(
          '${c['card']['description']}\n\nЗависимостей: ${(plan['dependencies'] as List).length}. '
          'Полный объём: ${plan['downloadBytes']} байт. Уже имеющиеся проверенные файлы повторно не скачиваются. '
          'Пользовательские изменения автоматически не заменяются.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Установить'),
          ),
        ],
      ),
    );
    if (accepted != true || !mounted) return;
    setState(() {
      busyId = id;
      paused = false;
      error = null;
    });
    try {
      if (widget.controller.nativeTransfers) {
        final task = await widget.controller.installInBackground(c);
        if (mounted) {
          await Navigator.of(context).push<void>(
            MaterialPageRoute(
              builder: (_) => AlchemistSyncScreen(
                controller: widget.controller,
                focusName: task,
              ),
            ),
          );
        }
      } else {
        await AlchemistInstall(widget.controller.capsules!, api).install(
          c,
          interrupted: () => paused || !mounted,
          progress: (n, total) {
            if (mounted) setState(() => progress = '$n / $total байт');
          },
        );
      }
      await widget.controller.reload();
      await load();
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    } finally {
      if (mounted) {
        setState(() {
          busyId = null;
          progress = '';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => LeatherScaffold(
    title: switch (widget.productKind) {
      'course' => 'Официальные курсы',
      'template' => 'Официальные программы',
      _ => 'Облачный каталог',
    },
    child: RefreshIndicator(
      onRefresh: load,
      child: ListView(
        children: [
          Text(
            widget.controller.metadata?.gateway.label ??
                (widget.controller.diary?.api?.usesR1Identity == true
                    ? 'Каталог P22' : 'Каталог: прежний API; новый протокол выключен'),
            key: const Key('metadata-capability-status'),
            style: const TextStyle(fontSize: 11),
          ),
          if (widget.controller.p22Catalog case final staging?)
            TextButton.icon(
              icon: const Icon(Icons.cloud_outlined),
              label: const Text('Проверить каталог P22'),
              onPressed: busyId != null
                  ? null
                  : () => checkP22Catalogue(staging),
            ),
          if (widget.productKind == null && widget.controller.p22Media != null &&
              widget.controller.p22Catalog != null)
            TextButton.icon(
              icon: const Icon(Icons.download_outlined),
              label: const Text('Открыть материалы каталога P22'),
              onPressed: busyId != null ? null : chooseP22Package,
            ),
          Wrap(
            spacing: 8,
            children: [
              if (widget.controller.policy.isAuthor)
                TextButton.icon(
                  icon: const Icon(Icons.edit_note),
                  label: const Text('Мои публикации'),
                  onPressed: () => Navigator.push<void>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => AlchemistCatalogScreen(
                        service: widget.controller.catalog,
                      ),
                    ),
                  ),
                ),
              TextButton.icon(
                icon: const Icon(Icons.sync),
                label: const Text('Очередь передач'),
                onPressed: () => Navigator.push<void>(
                  context,
                  MaterialPageRoute(
                    builder: (_) =>
                        AlchemistSyncScreen(controller: widget.controller),
                  ),
                ),
              ),
              TextButton.icon(
                icon: const Icon(Icons.account_circle_outlined),
                label: Text(
                  authenticated
                      ? 'Выйти из Google'
                      : 'Войти для личных материалов',
                ),
                onPressed: busyId != null
                    ? null
                    : () async {
                        try {
                          final target = !authenticated;
                          if (!target) {
                            await widget.controller.signOutAlchemist();
                          } else {
                            await widget.controller.signInAlchemistReader();
                          }
                          if (mounted) {
                            final d = widget.controller.diary;
                            setState(
                              () => authenticated =
                                  d?.api?.supportsServerIdentity == true
                                  ? d!.authenticated
                                  : target,
                            );
                            if (target &&
                                d?.api?.supportsServerIdentity == true &&
                                !authenticated) {
                              setState(
                                () => error =
                                    d?.error ?? 'Вход не подтверждён сервером',
                              );
                              return;
                            }
                            await load();
                          }
                        } catch (e) {
                          if (mounted) setState(() => error = e.toString());
                        }
                      },
              ),
            ],
          ),
          TextField(
            controller: query,
            decoration: InputDecoration(
              labelText: 'Название или аннотация',
              suffixIcon: IconButton(
                onPressed: () => load(),
                icon: const Icon(Icons.search),
              ),
            ),
            onSubmitted: (_) => load(),
          ),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: category,
                  decoration: const InputDecoration(labelText: 'Категория'),
                  onSubmitted: (_) => load(),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: TextField(
                  controller: tag,
                  decoration: const InputDecoration(labelText: 'Тег'),
                  onSubmitted: (_) => load(),
                ),
              ),
            ],
          ),
          if (widget.productKind == null) DropdownButton<String?>(
            value: kind,
            isExpanded: true,
            items: [
              const DropdownMenuItem(value: null, child: Text('Все материалы')),
              const DropdownMenuItem(
                value: 'collection',
                child: Text('Сборки'),
              ),
              const DropdownMenuItem(
                value: 'package',
                child: Text('ZIP-пакеты'),
              ),
              const DropdownMenuItem(value: 'track', child: Text('Треки')),
              const DropdownMenuItem(value: 'module', child: Text('Модули')),
              const DropdownMenuItem(
                value: 'template',
                child: Text('Программы'),
              ),
              const DropdownMenuItem(value: 'session', child: Text('Сессии')),
              if (widget.controller.project22 != null)
                const DropdownMenuItem(value: 'course', child: Text('Курсы')),
            ],
            onChanged: loading
                ? null
                : (v) {
                    setState(() => kind = v);
                    load();
                  },
          ),
          if (loading || busyId != null) const LinearProgressIndicator(),
          if (progress.isNotEmpty) Text(progress),
          if (busyId != null)
            TextButton(
              onPressed: () => setState(() => paused = true),
              child: const Text('Приостановить'),
            ),
          if (error != null)
            Text(error!, style: const TextStyle(color: neonPink)),
          if (directCatalog && !p22SnapshotReady)
            const ListTile(title: Text('Ожидается подтверждённый снимок каталога P22')),
          if (directCatalog && p22SnapshotReady && p22Items.isEmpty)
            const ListTile(title: Text('Опубликованных материалов пока нет')),
          if (directCatalog)
            for (final item in p22Items.where((x) => p22MatchesFilters(x, kind: kind, query: query.text, category: category.text, tag: tag.text)))
              ListTile(title: Text((item['title'] ?? item['contentId']).toString()),
                trailing: p22CanInstall(item, _p22Capabilities) ? IconButton(icon: const Icon(Icons.download_outlined), tooltip: 'Установить материал',
                  onPressed: busyId != null ? null : () => chooseP22Package(contentId: item['contentId'] as String)) : null),
          for (final c in cards.where((c) => widget.productKind == null || c['type'] == widget.productKind))
            ListTile(
              leading: c['card']['coverAssetId'] == null
                  ? null
                  : SizedBox(
                      width: 56,
                      height: 56,
                      child: AlchemistCover(
                        key: ValueKey(c['card']['coverAssetId']),
                        controller: widget.controller,
                        api: api,
                        assetId: c['card']['coverAssetId'],
                      ),
                    ),
              title: Text(c['card']['title']),
              subtitle: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${c['card']['shortAnnotation']}\n${c['type']} · версия ${c['metadataRevision']} · файлы ${c['summary']?['downloadBytes'] ?? '—'} байт · '
                    '${installed[c['catalogItemId']] == c['immutableRevisionId']
                        ? 'Установлено'
                        : installed.containsKey(c['catalogItemId'])
                        ? 'Есть обновление'
                        : 'Не скачано'}',
                  ),
                  Rating22Summary(
                    publicOnly: widget.controller.policy.clientEdition,
                    value: widget.controller.project22?.summaryFor(
                      c['type'],
                      c['logicalContentId'] as String? ??
                          c['catalogItemId'] as String? ??
                          '',
                    ),
                    stale: widget.controller.project22?.stale ?? true,
                  ),
                ],
              ),
              trailing:
                  [
                    'track',
                    'module',
                    'template',
                    'collection',
                    'package',
                    'session',
                    if (widget.controller.project22 != null) 'course',
                  ].contains(c['type'])
                  ? IconButton(
                      tooltip: 'Состав и установка',
                      icon: const Icon(Icons.download_outlined),
                      onPressed: busyId != null
                          ? null
                          : () async {
                              try {
                                await install(c);
                              } catch (e) {
                                if (mounted) {
                                  setState(() => error = e.toString());
                                }
                              }
                            },
                    )
                  : null,
            ),
          if (!loading && cards.isEmpty && error == null && widget.controller.diary?.api?.usesR1Identity != true)
            ListTile(
              title: Text(
                cursor == null
                    ? 'Опубликованных материалов пока нет'
                    : 'На этой странице совпадений нет. Нажмите «Ещё».',
              ),
            ),
          if (cursor != null)
            TextButton(
              onPressed: loading ? null : () => load(more: true),
              child: const Text('Ещё'),
            ),
        ],
      ),
    ),
  );
}

class AlchemistCover extends StatefulWidget {
  const AlchemistCover({
    super.key,
    required this.controller,
    required this.api,
    required this.assetId,
  });
  final SessionController controller;
  final AlchemistApi api;
  final String assetId;
  @override
  State<AlchemistCover> createState() => _AlchemistCoverState();
}

class _AlchemistCoverState extends State<AlchemistCover> {
  File? file;
  bool loading = false;
  Future<void> load() async {
    if (loading) return;
    setState(() => loading = true);
    try {
      final d = await widget.api.call('media.getDescriptor', {
        'assetRevisionId': widget.assetId,
      });
      if (!(d['mime'] as String).startsWith('image/') ||
          (d['byteLength'] as int) > 20 * 1024 * 1024) {
        throw const FormatException('Обложка недоступна');
      }
      final f = await widget.controller.downloadAsset(d);
      if (mounted) setState(() => file = f);
    } catch (_) {
      if (mounted) setState(() => file = null);
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => loading
      ? const Center(child: CircularProgressIndicator())
      : file == null
      ? IconButton(
          tooltip: 'Загрузить обложку',
          onPressed: load,
          icon: const Icon(Icons.image_outlined),
        )
      : Image.file(
          file!,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => IconButton(
            tooltip: 'Повторить загрузку обложки',
            onPressed: load,
            icon: const Icon(Icons.refresh),
          ),
        );
}

// Shared predicates for the direct catalogue UI and regression tests.
bool p22CanInstall(Map item, Set<String> capabilities) {
  if (item['contentId'] is! String) return false;
  if (item['course']?['schemaVersion'] == 2) return capabilities.contains(p22CoursesCapability);
  if (item['capsuleV2'] != null) return capabilities.contains(p22FilesCapability);
  return item['course'] == null;
}
bool p22MatchesFilters(Map item, {String? kind, String query = '', String category = '', String tag = ''}) {
  final card = item['card'] is Map ? item['card'] as Map : item;
  final type = item['type'] ?? card['type'] ?? (item['course'] != null ? 'course' : null);
  final title = '${card['title'] ?? item['title'] ?? ''} ${card['shortAnnotation'] ?? item['shortAnnotation'] ?? ''}';
  bool matches(Object? values, String value) => value.trim().isEmpty || (values is List && values.contains(value.trim()));
  return (kind == null || type == kind) && title.toLowerCase().contains(query.trim().toLowerCase()) && matches(card['categoryIds'] ?? item['categoryIds'], category) && matches(card['tags'] ?? item['tags'], tag);
}

// A completed asynchronous read belongs only to its original identity and request.
bool p22ReadIsCurrent((int, int, String?, int?) started, (int, int, String?, int?) current) => started == current;
