import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:sqflite/sqflite.dart';

import '../models/session_plan.dart' show newId;
import '../models/ratings22.dart';
import '../services/session_controller.dart';

class Course22Drafts extends StatefulWidget {
  const Course22Drafts({
    super.key,
    required this.controller,
    this.personal = false,
  });
  final SessionController controller;
  final bool personal;
  @override
  State<Course22Drafts> createState() => _Course22DraftsState();
}

class _Course22DraftsState extends State<Course22Drafts> {
  List<Map<String, dynamic>> drafts = [];
  late final String? owner;
  bool get personal => widget.personal || widget.controller.policy.clientEdition;
  String get prefix =>
      '${personal ? 'course22_personal_draft' : 'course22_draft'}:${digest22(owner)}:';
  @override
  void initState() {
    super.initState();
    owner = widget.controller.transferOwner;
    widget.controller.addListener(accountChanged);
    load();
  }

  @override
  void dispose() {
    widget.controller.removeListener(accountChanged);
    super.dispose();
  }

  void accountChanged() {
    if (mounted && owner != widget.controller.transferOwner) {
      setState(() => drafts = []);
    }
  }

  Future<void> load() async {
    final p = prefix,
        rows = await widget.controller.capsules!.database.query(
          'app_settings',
          where: 'substr(name, 1, ?) = ?',
          whereArgs: [p.length, p],
        );
    if (mounted && owner == widget.controller.transferOwner && p == prefix) {
      setState(
        () => drafts = rows
            .map(
              (r) =>
                  Map<String, dynamic>.from(jsonDecode(r['value'] as String)),
            )
            .toList(),
      );
    }
  }

  Future<void> open([String? id]) async {
    if (owner != widget.controller.transferOwner) return;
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
    await load();
  }

  @override
  Widget build(BuildContext context) => owner != widget.controller.transferOwner
      ? const Scaffold(body: Center(child: Text('Аккаунт изменён')))
      : Scaffold(
    appBar: AppBar(title: Text(personal ? 'Личные курсы' : 'Курсы')),
    body: ListView(
      children: [
        FilledButton(
          onPressed: () => open(),
          child: Text(personal ? 'Создать свой курс' : 'Создать курс'),
        ),
        for (final d in drafts)
          ListTile(
            title: Text(d['title']),
            subtitle: Text('${(d['programRefs'] as List).length} программ'),
            onTap: () => open(d['contentId']),
          ),
      ],
    ),
  );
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
      questions = TextEditingController();
  late final id = widget.contentId ?? newId();
  late final String? owner;
  String? expectedRevision, requestId, confirmedDigest, pendingDigest;
  List<Map<String, dynamic>> refs = [], programs = [];
  String status = 'Черновик хранится отдельно от опубликованного курса.';
  bool busy = true;
  bool get personal => widget.personal || widget.controller.policy.clientEdition;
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
    if (personal) ...{
      'origin': 'personal',
      'annotation': annotation.text.trim(),
      'categories': entries(categories),
      'lifeSpheres': entries(lifeSpheres),
      'goals': entries(goals),
      'questions': entries(questions),
    },
  };
  @override
  void initState() {
    super.initState();
    owner = widget.controller.transferOwner;
    widget.controller.addListener(accountChanged);
    if (personal) {
      status = 'Личный курс хранится на этом устройстве.';
    }
    load();
  }

  void accountChanged() {
    if (mounted && owner != widget.controller.transferOwner) setState(() {});
  }

  @override
  void dispose() {
    widget.controller.removeListener(accountChanged);
    title.dispose();
    description.dispose();
    annotation.dispose();
    categories.dispose();
    lifeSpheres.dispose();
    goals.dispose();
    questions.dispose();
    super.dispose();
  }

  Future<void> load() async {
    try {
      final rows = await widget.controller.capsules!.database.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      if (!mounted || owner != widget.controller.transferOwner) return;
      if (rows.isNotEmpty) {
        final d = jsonDecode(rows.single['value'] as String);
        title.text = d['title'];
        description.text = d['description'];
        refs = List<Map<String, dynamic>>.from(d['programRefs']);
        expectedRevision = d['expectedRevision'];
        requestId = d['requestId'];
        pendingDigest = d['pendingDigest'];
        confirmedDigest = d['confirmedDigest'];
        if (personal) {
          annotation.text = d['annotation'] as String? ?? '';
          categories.text = (d['categories'] as List? ?? []).join('\n');
          lifeSpheres.text = (d['lifeSpheres'] as List? ?? []).join('\n');
          goals.text = (d['goals'] as List? ?? []).join('\n');
          questions.text = (d['questions'] as List? ?? []).join('\n');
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
      final r = await widget.controller.project22!.call(
        'project.catalogList',
        {},
      );
      programs = (r['records'] as List)
          .cast<Map<String, dynamic>>()
          .where(
            (p) =>
                p['type'] == 'template' &&
                p['state'] == 'published' &&
                p['public'] == true,
          )
          .toList();
      if (mounted && owner == widget.controller.transferOwner) setState(() {});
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

  Future<void> savePersonal() async {
    if (busy || owner != widget.controller.transferOwner) return;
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
    if (owner != widget.controller.transferOwner) {
      throw const FormatException('ACCOUNT_CHANGED');
    }
    await widget.controller.capsules!.database.insert('app_settings', {
      'name': key,
      'value': jsonEncode({
        ...value(),
        'expectedRevision': expectedRevision,
        'requestId': requestId,
        'pendingDigest': pendingDigest,
        'confirmedDigest': confirmedDigest,
      }),
    }, conflictAlgorithm: ConflictAlgorithm.replace);
    if (mounted) {
      setState(() => status = personal ? 'Личный курс сохранён' : 'Черновик сохранён');
    }
  }

  Future<void> publish() async {
    if (busy || personal || owner != widget.controller.transferOwner) return;
    setState(() => busy = true);
    try {
      if (title.text.trim().isEmpty || refs.isEmpty) {
        throw const FormatException('COURSE_INCOMPLETE');
      }
      final d = digest22(value());
      if (d == confirmedDigest) {
        setState(() => status = 'Эта редакция уже подтверждена сервером');
        return;
      }
      if (pendingDigest != d) {
        requestId = newId();
        pendingDigest = d;
      }
      await save();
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
      final done = await r.call('project.runOperation', {
        'operationId': job['operationId'],
      });
      if (done['state'] != 'SUCCEEDED' ||
          done['receipt']?['outcome'] != 'COMMITTED') {
        throw const FormatException('NOT_COMMITTED');
      }
      final receipt = await r.call('project.operationResult', {
        'operationId': job['operationId'],
      });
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
              'Опубликовано: подтверждены редакция и квитанция сервера',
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
    if (owner != widget.controller.transferOwner) {
      return const Scaffold(body: Center(child: Text('Аккаунт изменён')));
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
          if (personal) ...[
            TextField(
              controller: annotation,
              decoration: const InputDecoration(labelText: 'Аннотация'),
            ),
            for (final field in [
              (categories, 'Категории'),
              (lifeSpheres, 'Сферы жизни'),
              (goals, 'Цели'),
              (questions, 'Вопросы'),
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
                (p) => !refs.any((r) => r['contentId'] == p['contentId']),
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
            onPressed: busy ? null : (personal ? savePersonal : save),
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
