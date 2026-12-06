import 'dart:async';
import 'dart:convert';
import 'dart:io';
import '../models/diary_entry.dart';

import 'package:flutter/material.dart';
import 'package:sqflite/sqflite.dart';

import '../models/session_plan.dart' show newId;
import '../models/ratings22.dart';
import '../services/session_controller.dart';
import '../services/course22_plan_store.dart';
import '../services/course22_store.dart';
import '../services/cover_lifecycle.dart';
import '../models/content_revision.dart' show contentDigest;
import '../services/p22_capsule_meta.dart';
import 'alchemist_sync_screen.dart';
import 'course22_screen.dart';

class Course22Cover extends StatelessWidget {
  const Course22Cover({super.key, required this.controller, this.cover, this.height = 64});
  final SessionController controller;
  final Object? cover;
  final double height;

  @override
  Widget build(BuildContext context) {
    File? file;
    try {
      final raw = cover;
      if (raw is Map) {
        file = controller.diary?.mediaStore?.file(
          DiaryMedia.fromMap(Map<String, dynamic>.from(raw)),
        );
      }
    } catch (_) {}
    final placeholder = SizedBox(
      width: height, height: height,
      child: const Icon(Icons.image_outlined),
    );
    return file == null ? placeholder : Image.file(
      file, width: height, height: height, fit: BoxFit.cover,
      errorBuilder: (_, _, _) => placeholder,
    );
  }
}

class Course22Drafts extends StatefulWidget {
  const Course22Drafts({
    super.key,
    required this.controller,
    this.personal = false,
    this.initialPlan = false,
    this.onAddCourse,
    this.libraryView = false,
    this.libraryHeader,
  });
  final SessionController controller;
  final bool personal;
  final bool initialPlan;
  final Future<void> Function(BuildContext)? onAddCourse;
  final bool libraryView;
  final Widget? libraryHeader;
  @override
  State<Course22Drafts> createState() => _Course22DraftsState();
}

class _Course22DraftsState extends State<Course22Drafts> {
  List<Map<String, dynamic>> drafts = [];
  List<String> plan = [];
  List<PlanEntry> planEntries = [];
  Map<String, int> progress = {};
  bool showPlan = false, busy = true;
  String? error;
  late final String? owner;
  late final int identityGeneration;
  int get currentGeneration => widget.controller.diary?.api?.identityGeneration ?? 0;
  bool get sameAccount => owner == widget.controller.transferOwner && identityGeneration == currentGeneration;
  late final Course22PlanStore planStore;
  bool get personal => widget.personal || widget.controller.policy.clientEdition;
  String get prefix => personal
      ? Course22PlanStore.personalPrefix(owner)
      : 'course22_draft:${digest22(owner)}:';
  @override
  void initState() {
    super.initState();
    owner = widget.controller.transferOwner;
    identityGeneration = currentGeneration;
    showPlan = personal && widget.initialPlan;
    planStore = Course22PlanStore(
      widget.controller.capsules!.database,
      owner: () => widget.controller.transferOwner,
      epoch: () => currentGeneration,
    );
    widget.controller.addListener(accountChanged);
    load();
  }

  @override
  void dispose() {
    widget.controller.removeListener(accountChanged);
    super.dispose();
  }

  void accountChanged() {
    if (mounted && !sameAccount) {
      setState(() {
        drafts = [];
        plan = [];
        planEntries = [];
        progress = {};
      });
    }
  }

  Future<void> load() async {
    if (!mounted || !sameAccount) return;
    try {
      final p = prefix;
      final rows = await widget.controller.capsules!.database.query(
        'app_settings',
        where: 'substr(name, 1, ?) = ?',
        whereArgs: [p.length, p],
      );
      final entries=personal?await planStore.loadEntries():<PlanEntry>[];
      final nextPlan=[for(final entry in entries)if(entry.kind=='personal')entry.courseId];
      final nextProgress = <String, int>{};
      if (personal) {
        final store = Course22Store(
          widget.controller.capsules!.database,
          owner: () => widget.controller.transferOwner,
      epoch: () => currentGeneration,
          personal: true,
        );
        for (final id in nextPlan) {
          if (!sameAccount) return;
          final saved = await store.load(id);
          nextProgress[id] = saved?['cursor'] as int? ?? 0;
        }
      }
      if (mounted && sameAccount && p == prefix) {
        setState(() {
          drafts = rows
              .map((r) => Map<String, dynamic>.from(
                    jsonDecode(r['value'] as String),
                  ))
              .toList();
          plan = nextPlan;
          planEntries = entries;
          progress = nextProgress;
          error = null;
        });
      }
    } catch (_) {
      if (mounted) setState(() => error = 'Не удалось прочитать список курсов.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> open([String? id]) async {
    // CLIENT may keep existing personal courses, but cannot create new ones
    // through this navigation. MASTER's course editor remains unchanged.
    if (busy || !sameAccount || (personal && id == null)) return;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => Course22Editor(
          controller: widget.controller,
          contentId: id,
          personal: personal,
        ),
      ),
    );
    if (!mounted) return;
    setState(() => busy = true);
    await load();
  }

  Future<void> runCourse(String id) async {
    if (busy || !sameAccount) return;
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => Course22Screen(
          controller: widget.controller,
          contentId: id,
          personal: true,
        ),
      ),
    );
    if (!mounted) return;
    setState(() => busy = true);
    await load();
  }

  Future<void> changePlan(Future<void> Function() action) async {
    if (busy || !sameAccount) return;
    setState(() => busy = true);
    try {
      await action();
      await load();
    } catch (_) {
      await load();
      if (mounted) setState(() => error = 'План изменился. Повторите действие.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void reorder(int a, int b) {

    final previous=List<PlanEntry>.of(planEntries),next=List<PlanEntry>.of(planEntries);
    next.insert(b,next.removeAt(a));
    changePlan(()=>planStore.reorderEntries(previous,next));
  }

  Map<String, dynamic>? draftFor(String id) =>
      drafts.where((d) => d['contentId'] == id).firstOrNull;

  @override
  Widget build(BuildContext context) {
    if (!sameAccount) {
      return const Scaffold(body: Center(child: Text('Аккаунт изменён')));
    }
    final content = Column(
        children: [
          if (error != null) Text(error!),
          if (busy) const LinearProgressIndicator(),
          if (showPlan) ...[
            FilledButton(
              onPressed: busy ? null : () async {
                final openLibrary = widget.onAddCourse;
                if (openLibrary == null) {
                  setState(() => showPlan = false);
                  return;
                }
                await openLibrary(context);
                if (!mounted || !sameAccount) return;
                setState(() => busy = true);
                await load();
              },
              child: const Text('Добавить курс'),
            ),
            if (personal && drafts.isNotEmpty && widget.onAddCourse != null)
              TextButton(
                onPressed: busy ? null : () => setState(() => showPlan = false),
                child: const Text('Личные курсы'),
              ),
            Expanded(
              child: planEntries.isEmpty
                  ? const Center(child: Text('В плане пока нет курсов.'))
                  : ReorderableListView.builder(
                      buildDefaultDragHandles: false,
                      itemCount: planEntries.length,
                      onReorderItem: reorder,
                      itemBuilder: (_, i) {

                        final entry=planEntries[i],id=entry.courseId;
                        final official=entry.kind=='official';
                        final d=official?null:draftFor(id);
                        return ListTile(
                          key: ValueKey(official?'course22-plan-official-$id':'course22-plan-$id'),
                          leading: Row(mainAxisSize: MainAxisSize.min, children: [
                            Text('${i + 1}'),
                            Course22Cover(controller: widget.controller, cover: d?['localCover'], height: 40),
                          ]),
                          title: Text(official?'Официальный курс · $id':d?['title'] ?? 'Курс недоступен'),
                          subtitle: official?const Text('Ссылка сохранена. Готовность не подтверждена.'):d == null
                              ? null
                              : Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    if ((d['annotation'] as String? ?? '').isNotEmpty)
                                      Text(d['annotation'] as String),
                                    Text('${progress[id] ?? 0} из ${(d['programRefs'] as List).length} завершено'),
                                  ],
                                ),
                          onTap: busy || d == null ? null : () => runCourse(id),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              IconButton(
                                tooltip: 'Убрать из плана',
                                onPressed: busy
                                    ? null
                                    : () => changePlan(() => planStore.removeEntry(entry)),
                                icon: const Icon(Icons.remove_circle_outline),
                              ),
                              ReorderableDragStartListener(
                                index: i,
                                enabled: !busy,
                                child: const Icon(Icons.drag_handle),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
            ),
          ] else
            Expanded(
              child: ListView(
                children: [
                  if (widget.libraryHeader != null) widget.libraryHeader!,
                  if (personal && widget.libraryView)
                    TextButton(
                      onPressed: busy ? null : () => setState(() => showPlan = true),
                      child: const Text('Мои курсы'),
                    ),
                  if (!widget.libraryView && !personal)
                    FilledButton(
                      onPressed: busy ? null : () => open(),
                      child: const Text('Создать курс'),
                    ),
                  if (widget.libraryView && drafts.isEmpty && !busy)
                    const ListTile(title: Text('Личных курсов пока нет')),
                  for (final d in drafts)
                    ListTile(
                      leading: Course22Cover(controller: widget.controller, cover: d['localCover'], height: 48),
                      title: Text(d['title']),
                      subtitle: Text([if ((d['annotation'] as String? ?? '').isNotEmpty) d['annotation'], '${(d['programRefs'] as List).length} программ'].join('\n')),
                      onTap: busy ? null : () => widget.libraryView
                          ? runCourse(d['contentId'])
                          : open(d['contentId']),
                      trailing: personal
                          ? IconButton(
                              tooltip: plan.contains(d['contentId'])
                                  ? 'В плане'
                                  : 'Добавить в мои курсы',
                              onPressed: busy || plan.contains(d['contentId'])
                                  ? null
                                  : () => changePlan(
                                      () => planStore.addPersonal(d['contentId']),
                                    ),
                              icon: Icon(plan.contains(d['contentId'])
                                  ? Icons.check
                                  : Icons.add_circle_outline),
                            )
                          : null,
                    ),
                ],
              ),
            ),
        ],
    );
    if (widget.libraryView) return content;
    return Scaffold(
      appBar: AppBar(
        title: Text(showPlan ? 'Мои курсы' : personal ? 'Личные курсы' : 'Курсы'),
        actions: [
          if (personal && !showPlan)
            TextButton(
              onPressed: busy ? null : () => setState(() => showPlan = true),
              child: const Text('Мои курсы'),
            ),
        ],
      ),
      body: content,
    );
  }
}

class Course22Editor extends StatefulWidget {
  const Course22Editor({
    super.key,
    required this.controller,
    this.contentId,
    this.personal = false,
  });
  final SessionController controller;
  final String? contentId;
  final bool personal;
  @override
  State<Course22Editor> createState() => _Course22EditorState();
}

class _Course22EditorState extends State<Course22Editor> {
  final title = TextEditingController(), description = TextEditingController();
  final annotation = TextEditingController(),
      categories = TextEditingController(),
      lifeSpheres = TextEditingController(),
      goals = TextEditingController(),
      questions = TextEditingController(), tags = TextEditingController();
  Map<String, dynamic>? localCover, persistedCover;
  bool missingDraft = false;
  late final int identityGeneration;
  late final id = widget.contentId ?? newId();
  late final String? owner;
  int get currentGeneration => widget.controller.diary?.api?.identityGeneration ?? 0;
  bool get sameAccount => owner == widget.controller.transferOwner && identityGeneration == currentGeneration;
  String? expectedRevision, requestId, confirmedDigest, pendingDigest;
  List<Map<String, dynamic>> refs = [], programs = [];
  bool useP22V2 = false;
  Map<String, dynamic>? p22Pending;
  String status = 'Черновик хранится отдельно от опубликованного курса.';
  bool busy = true;
  bool get personal => widget.personal || widget.controller.policy.clientEdition;
  bool get canEdit =>
      !missingDraft && sameAccount &&
      (personal || widget.controller.policy.isAuthor);
  String get key =>
      '${personal ? 'course22_personal_draft' : 'course22_draft'}:${digest22(owner)}:$id';
  List<String> entries(TextEditingController field) => field.text
      .split('\n')
      .map((v) => v.trim())
      .where((v) => v.isNotEmpty)
      .toSet()
      .toList();
  Map<String, dynamic> value() => {
    'contentId': id,
    'title': title.text.trim(),
    'description': description.text.trim(),
    'programRefs': refs,
    if (personal) 'origin': 'personal',
    ...{
      'annotation': annotation.text.trim(),
      'categories': entries(categories),
      'lifeSpheres': entries(lifeSpheres),
      'goals': entries(goals),
      'questions': entries(questions),
      'tags': entries(tags),
      if (localCover != null) 'localCover': localCover,
    },
  };
  @override
  void initState() {
    super.initState();
    owner = widget.controller.transferOwner;
    identityGeneration = currentGeneration;
    widget.controller.addListener(accountChanged);
    if (personal) {
      status = 'Личный курс хранится на этом устройстве.';
    }
    load();
  }

  void accountChanged() {
    if (mounted && !canEdit) setState(() {});
  }

  @override
  void dispose() {
    widget.controller.removeListener(accountChanged);
    if (!busy && !sameLocalCover(localCover, persistedCover)) {
      unawaited(releaseUnreferencedCover(
        widget.controller.capsules!.database,
        widget.controller.diary?.mediaStore,
        localCover,
      ));
    }
    title.dispose();
    description.dispose();
    annotation.dispose();
    categories.dispose();
    lifeSpheres.dispose();
    goals.dispose();
    questions.dispose();
    tags.dispose();
    super.dispose();
  }

  Future<void> load() async {
    try {
      if (!canEdit) return;
      final rows = await widget.controller.capsules!.database.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      if (!mounted || !canEdit) return;
      if (rows.isEmpty && widget.contentId != null) {
        setState(() => missingDraft = true);
        return;
      }
      if (rows.isNotEmpty) {
        final d = jsonDecode(rows.single['value'] as String);
        if (d['contentId'] != id || (personal && d['origin'] != 'personal')) {
          setState(() => missingDraft = true);
          return;
        }
        title.text = d['title'];
        description.text = d['description'];
        refs = List<Map<String, dynamic>>.from(d['programRefs']);
        expectedRevision = d['expectedRevision'];
        requestId = d['requestId'];
        pendingDigest = d['pendingDigest'];
        confirmedDigest = d['confirmedDigest'];
        p22Pending = d['p22Pending'] as Map<String,dynamic>?;
        {
          annotation.text = d['annotation'] as String? ?? '';
          categories.text = (d['categories'] as List? ?? []).join('\n');
          lifeSpheres.text = (d['lifeSpheres'] as List? ?? []).join('\n');
          goals.text = (d['goals'] as List? ?? []).join('\n');
          questions.text = (d['questions'] as List? ?? []).join('\n');
          tags.text = (d['tags'] as List? ?? []).join('\n');
          localCover = d['localCover'] is Map ? Map<String, dynamic>.from(d['localCover']) : null;
          persistedCover = localCover;
        }
      }
      if (personal) {
        // Use the existing local program library. No catalog RPC, file copies,
        // new program records or publication privileges are created here.
        programs = [
          for (final t in widget.controller.templates)
            {
              'contentId': t.id,
              'title': t.name,
              'revisionId': 'local:${t.version}',
              'sha256': digest22(t.plan.toMap()),
            },
        ];
        setState(() {});
        return;
      }
      final v2 = widget.controller.p22CoursesV2;
      if (v2 != null && (await v2.files.client.contentCapabilities()).contains(p22CoursesCapability)) {
        final catalogue = await v2.catalogue();
        if (!mounted || !canEdit) return;
        useP22V2 = true;
        programs = [for (final item in catalogue.items)
          if (item['capsuleV2']?['roots'] is List && item['capsuleV2']['roots'].length == 1 &&
              item['capsuleV2']['roots'].single['type'] == 'template') {
            'contentId':item['contentId'], 'programId':item['capsuleV2']['roots'].single['logicalId'],
            'revisionId':item['revisionId'],'sha256':item['sha256'],'title':item['title'],'pin':p22Pin(item),
          },
        ];
        return;
      }
      final r = await widget.controller.project22!.call(
        'project.catalogList',
        {},
      );
      if (!mounted || !sameAccount) return;
      programs = (r['records'] as List)
          .cast<Map<String, dynamic>>()
          .where(
            (p) =>
                p['type'] == 'template' &&
                p['state'] == 'published' &&
                p['public'] == true,
          )
          .toList();
      if (mounted && sameAccount) setState(() {});
    } catch (_) {
      if (mounted) {
        setState(
          () => status =
              'Список программ не обновлён. Локальный черновик сохранён.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> chooseCover() async {
    if (busy || !canEdit) return;
    final db = widget.controller.capsules!.database;
    final store = widget.controller.diary?.mediaStore;
    setState(() => busy = true);
    try {
      if (store == null) throw const FormatException('COVER_UNAVAILABLE');
      final block = await store.import(DiaryBlockType.image);
      if (block == null) return;
      final next = block.media!.toMap();
      if (!mounted || !canEdit) {
        await releaseUnreferencedCover(db, store, next);
        return;
      }
      final previous = localCover;
      setState(() => localCover = next);
      if (!sameLocalCover(previous, persistedCover) &&
          !sameLocalCover(previous, next)) {
        await releaseUnreferencedCover(db, store, previous);
      }
    } catch (_) {
      if (mounted) setState(() => status = 'Не удалось импортировать обложку.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> removePersonalCover() async {
    if (busy || !personal || !canEdit) return;
    final previous = localCover;
    setState(() {
      localCover = null;
      busy = true;
    });
    try {
      if (!sameLocalCover(previous, persistedCover)) {
        await releaseUnreferencedCover(
          widget.controller.capsules!.database,
          widget.controller.diary?.mediaStore,
          previous,
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> saveDraft() async {
    if (busy || personal || !canEdit) return;
    setState(() => busy = true);
    try {
      await save();
    } catch (_) {
      if (mounted) setState(() => status = 'Не удалось сохранить черновик.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> savePersonal() async {
    if (busy || !personal || !canEdit) return;
    if (title.text.trim().isEmpty || refs.isEmpty || refs.length > 200) {
      setState(() => status = 'Укажите название и добавьте от 1 до 200 программ.');
      return;
    }
    setState(() => busy = true);
    try {
      await save();
    } catch (_) {
      if (mounted) setState(() => status = 'Не удалось сохранить личный курс.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save() async {
    if (!canEdit) throw const FormatException('COURSE_EDIT_FORBIDDEN');
    final db = widget.controller.capsules!.database;
    final store = widget.controller.diary?.mediaStore;
    final next = localCover;
    final payload = jsonEncode({
      ...value(),
      'expectedRevision': expectedRevision,
      'requestId': requestId,
      'pendingDigest': pendingDigest,
      'confirmedDigest': confirmedDigest,
      'p22Pending': ?p22Pending,
    });
    final previous = await db.transaction((tx) async {
      final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [key]);
      if (!canEdit) throw const FormatException('COURSE_EDIT_FORBIDDEN');
      final old = rows.isEmpty ? null : jsonDecode(rows.single['value'] as String) as Map;
      if ((old == null && widget.contentId != null) ||
          (old != null &&
              (old['contentId'] != id || (personal && old['origin'] != 'personal')))) {
        throw const FormatException('COURSE_EDIT_FORBIDDEN');
      }
      final oldCover = old?['localCover'];
      if (!personal && oldCover != null && next == null) {
        throw const FormatException('MASTER_COVER_REPLACEMENT_REQUIRED');
      }
      await tx.insert('app_settings', {
        'name': key,
        'value': payload,
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      if (!canEdit) throw const FormatException('COURSE_EDIT_FORBIDDEN');
      return oldCover;
    });
    persistedCover = next;
    if (!sameLocalCover(previous, next)) {
      await releaseUnreferencedCover(db, store, previous);
    }
    if (mounted) {
      setState(() => status = personal ? 'Личный курс сохранён' : 'Черновик сохранён');
    }
  }

  Future<void> publishP22Course() async {
    final controller = widget.controller, v2 = widget.controller.p22CoursesV2;
    if (v2 == null || refs.any((ref) => ref['pin'] == null)) throw const FormatException('V2_COURSE_MIXED_FORMAT');
    final definition = {'title':title.text.trim(),'annotation':annotation.text.trim(),
      'description':description.text.trim(),'programs': [for (final ref in refs) {
        'stepId':'step-${contentDigest([id,ref['programId']])}',
        'programId':ref['programId'],'pin':ref['pin'],
      }]};
    var pending = p22Pending;
    if (!p22Equal(pending?['definition'],definition)) {
      final catalogue = await v2.catalogue();
      if (!canEdit) throw const FormatException('ACCOUNT_CHANGED');
      final previous = catalogue.items.where((item) => item['contentId'] == id).firstOrNull;
      if (previous != null && previous['course']?['schemaVersion'] != 2) throw const FormatException('V2_COURSE_MIXED_FORMAT');
      final body = {'courseId':id,'expectedCatalogRevision':catalogue.head['catalogRevision'],
        'expectedCourseRevisionId':previous?['revisionId'],'definition':definition};
      pending = {...body,'requestId':'course-${contentDigest(body)}'};
    }
    p22Pending = pending;
    await save();
    if (!canEdit) throw const FormatException('ACCOUNT_CHANGED');
    final name = await controller.queueP22CoursePublication(pending!, title.text.trim());
    if (!mounted || !canEdit) return;
    final navigation = Navigator.of(context);
    await navigation.push<void>(MaterialPageRoute(builder: (_) => AlchemistSyncScreen(controller:controller,focusName:name)));
    await controller.cloudQueue.refresh();
    if (!mounted || !canEdit) return;
    final job = controller.cloudQueue.rows.where((row) => row['_name'] == name).firstOrNull?['_work'];
    if (job?['receipt']?['requestId'] == pending['requestId'] && job?['phase'] == 'complete') {
      setState(() => status = 'Опубликовано: подтверждены редакция и квитанция сервера.');
    } else if (const ['REVISION_CONFLICT','COURSE_REVISION_CHANGED','COURSE_PROGRAM_NOT_CURRENT'].contains(job?['code'])) {
      p22Pending = null;
      await save();
      if (mounted) setState(() => status = 'Каталог изменился. Проверьте редакции программ перед повтором.');
    } else {
      setState(() => status = 'Запрос публикации сохранён в очереди.');
    }
  }

  Future<void> publish() async {
    if (busy || personal || !canEdit) return;
    setState(() => busy = true);
    try {
      if (title.text.trim().isEmpty || refs.isEmpty) {
        throw const FormatException('COURSE_INCOMPLETE');
      }
      if (useP22V2 || p22Pending != null || refs.any((ref) => ref['pin'] != null)) {
        await publishP22Course();
        return;
      }
      // Legacy wire confirms only these fields. Rich metadata remains local
      // until the agreed P22 contract is integrated.
      final d = digest22({'contentId': id, 'title': title.text.trim(), 'description': description.text.trim(), 'programRefs': refs});
      if (d == confirmedDigest) {
        await save();
        if (mounted) {
          setState(() => status = 'Эта редакция уже подтверждена сервером');
        }
        return;
      }
      if (pendingDigest != d) {
        requestId = newId();
        pendingDigest = d;
      }
      await save();
      if (!sameAccount || !widget.controller.policy.isAuthor) throw const FormatException('ACCOUNT_CHANGED');
      final r = widget.controller.project22!,
          job = await r.call('project.catalogBatch', {
            'requestId': requestId,
            'changes': [
              {
                'contentId': id,
                'type': 'course',
                'action': 'publish',
                'expectedRevisionId': expectedRevision,
                'patch': {
                  'title': title.text.trim(),
                  'description': description.text.trim(),
                },
                'programRefs': refs,
              },
            ],
          });
      if (!sameAccount) throw const FormatException('ACCOUNT_CHANGED');
      final done = await r.call('project.runOperation', {
        'operationId': job['operationId'],
      });
      if (done['state'] != 'SUCCEEDED' ||
          done['receipt']?['outcome'] != 'COMMITTED') {
        throw const FormatException('NOT_COMMITTED');
      }
      if (!sameAccount) throw const FormatException('ACCOUNT_CHANGED');
      final receipt = await r.call('project.operationResult', {
        'operationId': job['operationId'],
      });
      if (!sameAccount) throw const FormatException('ACCOUNT_CHANGED');
      if (digest22(receipt) != done['receipt']['preparedHash'] ||
          receipt['requestId'] != requestId) {
        throw const FormatException('RECEIPT_HASH');
      }
      expectedRevision = (receipt['changed'] as List).singleWhere(
        (r) => r['contentId'] == id,
      )['revisionId'];
      confirmedDigest = d;
      await save();
      if (mounted) {
        setState(
          () => status =
              'Опубликовано: подтверждены редакция и квитанция сервера. Расширенные метаданные сохранены локально.',
        );
      }
    } catch (_) {
      if (mounted) {
        setState(
          () => status = 'Публикация не подтверждена. Черновик и запрос сохранены для повтора.',
        );
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!sameAccount) {
      return const Scaffold(body: Center(child: Text('Аккаунт изменён')));
    }
    if (!canEdit) {
      return const Scaffold(body: Center(child: Text('Редактирование курса недоступно')));
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Редактор курса')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          TextField(
            key: const Key('course22-title'),
            controller: title,
            decoration: const InputDecoration(labelText: 'Название курса'),
          ),
          TextField(
            controller: description,
            decoration: const InputDecoration(labelText: 'Описание'),
          ),
          ...[
            if (localCover != null) Course22Cover(controller: widget.controller, cover: localCover, height: 128),
            OutlinedButton(
              onPressed: busy ? null : chooseCover,
              child: Text(localCover == null ? 'Добавить обложку' : 'Заменить обложку'),
            ),
            if (personal && localCover != null)
              TextButton(onPressed: busy ? null : removePersonalCover, child: const Text('Убрать обложку')),
            TextField(
              controller: annotation,
              decoration: const InputDecoration(labelText: 'Аннотация'),
            ),
            for (final field in [
              (categories, 'Категории'),
              (lifeSpheres, 'Сферы жизни'),
              (goals, 'Цели'),
              (questions, 'Вопросы'),
              (tags, 'Тематические признаки'),
            ])
              TextField(
                controller: field.$1,
                maxLines: 2,
                decoration: InputDecoration(
                  labelText: field.$2,
                  helperText: 'Каждое значение с новой строки',
                ),
              ),
          ],
          DropdownButton<String>(
            hint: const Text('Добавить программу'),
            isExpanded: true,
            items: [
              for (final p in programs.where(
                (p) => !refs.any((r) => (r['programId'] ?? r['contentId']) == (p['programId'] ?? p['contentId'])),
              ))
                DropdownMenuItem(
                  value: p['contentId'],
                  child: Text(p['title']),
                ),
            ],
            onChanged: busy
                ? null
                : (id) {
                    final p = programs.singleWhere((p) => p['contentId'] == id);
                    setState(
                      () => refs.add({
                        'contentId': p['contentId'],
                        'revisionId': p['revisionId'],
                        'sha256': p['sha256'],
                        if (p['pin'] != null) ...{'pin':p['pin'],'programId':p['programId']},
                      }),
                    );
                  },
          ),
          ReorderableListView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: refs.length,
            onReorderItem: (a, b) {
              if (busy) return;
              setState(() {
                final p = refs.removeAt(a);
                refs.insert(b, p);
              });
            },
            itemBuilder: (_, i) => ListTile(
              key: ValueKey(refs[i]['contentId']),
              title: Text(
                programs
                        .where((p) => p['contentId'] == refs[i]['contentId'])
                        .firstOrNull?['title'] ??
                    refs[i]['contentId'],
              ),
              trailing: IconButton(
                icon: const Icon(Icons.close),
                onPressed: busy ? null : () => setState(() => refs.removeAt(i)),
              ),
            ),
          ),
          Text(status, key: const Key('course22-status')),
          OutlinedButton(
            onPressed: busy ? null : (personal ? savePersonal : saveDraft),
            child: Text(personal ? 'Сохранить личный курс' : 'Сохранить черновик'),
          ),
          if (!personal)
            FilledButton(
              onPressed: busy ? null : publish,
              child: const Text('Опубликовать курс'),
            ),
        ],
      ),
    );
  }
}
