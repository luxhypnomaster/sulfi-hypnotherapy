import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite/sqflite.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/course22_queue_view.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';
import 'package:sulfi_hypnotherapy/ui/course22_screen.dart';

import 'support/task15_harness.dart';
import 'support/task21_server.dart';
import 'task22_runtime_test.dart' show script22;

Map<String, dynamic> row(
  String id,
  String revision, {
  String phase = 'running',
  String owner = 'a',
  int bytes = 0,
  int attempt = 1,
}) => {
  '_name': 'alchemist_download:$owner:install:$id:$revision',
  'ownerBinding': owner,
  'download': {
    'kind': 'install',
    'card': {
      'logicalContentId': id,
      'immutableRevisionId': revision,
    },
  },
  '_work': {'phase': phase, 'bytes': bytes, 'revision': attempt},
};

void main() {
  test('queue projection ignores bytes, other owners, other revisions and unrelated jobs', () {
    Course22QueueView view(List<Map<String, dynamic>> rows) =>
        Course22QueueView(
          programs: const [
            {'contentId': 'a', 'revisionId': 'r1'},
          ],
          rows: rows,
          owner: 'a',
        );
    final active = view([row('a', 'r1')]);
    expect(active.downloading, {'a'});
    expect(
      view([
        row('a', 'r1', bytes: 12345),
        row('a', 'r2', phase: 'complete'),
        row('a', 'r1', owner: 'b', phase: 'complete'),
        row('other', 'r1', phase: 'complete'),
      ]).fingerprint,
      active.fingerprint,
    );
    final complete = view([row('a', 'r1', phase: 'complete')]);
    expect(complete.fingerprint, isNot(active.fingerprint));
    expect(complete.downloading, isEmpty);
    expect(
      view([row('a', 'r1', attempt: 2)]).fingerprint,
      isNot(active.fingerprint),
    );
  });

  test('P22 selection is a local notification for exact template, not upload or raw download', () {
    final work = <String, dynamic>{
      '_name': 'package',
      'ownerBinding': 'a',
      '_work': {'phase': 'running'},
      'download': {
        'kind': 'p22Package',
        'command': {'direction': 'download'},
        'capsuleSelection': [
          {'type': 'template', 'logicalId': 'a', 'revision': 'r1'},
        ],
      },
    };
    Course22QueueView view() => Course22QueueView(
      programs: const [{'contentId': 'a', 'revisionId': 'r1'}],
      rows: [work],
      owner: 'a',
    );
    final before = view();
    expect(before.downloading, {'a'});
    work['_work']['phase'] = 'complete';
    expect(view().fingerprint, isNot(before.fingerprint));
    work['download']['command']['direction'] = 'upload';
    expect(view().fingerprint, Course22QueueView(
      programs: const [], rows: const [], owner: 'a',
    ).fingerprint);
  });

  testWidgets('course observes durable local install without new course RPC or skipping an unavailable step', (t) async {
    final server = (await t.runAsync(() => Server21.open(script: script22)))!;
    final app = (await t.runAsync(
      () => App21.open(server, client: true, projectEnabled: true),
    ))!;
    try {
      final owner = app.c.transferOwner!;
      final now = DateTime.utc(2026, 12, 1);
      SessionTemplate program(String id) => SessionTemplate(
        id: id,
        name: 'Program $id',
        createdAt: now,
        updatedAt: now,
        plan: SessionPlan(steps: [
          SessionStep(
            id: 'step-$id',
            kind: StepKind.silence,
            title: 'Pause',
            durationMs: 1000,
          ),
        ]),
      );
      final a = program('a'), b = program('b');
      ContentRevision root(SessionTemplate template) => ContentRevision.create(
        ContentKey(ContentType.template, template.id),
        template.toMap(),
        declaredVersion: template.version,
      );
      final ra = root(a), rb = root(b);
      Map<String, dynamic> card(ContentRevision r) => {
        'catalogItemId': 'card-${r.key.content.id}',
        'logicalContentId': r.key.content.id,
        'immutableRevisionId': r.key.revision,
        'card': {'title': r.key.content.id},
      };
      final ca = card(ra), cb = card(rb);
      final db = app.f.db;
      Future<void> put(String key, Object value) async {
        await db.insert('app_settings', {
          'name': key, 'value': jsonEncode(value),
        }, conflictAlgorithm: ConflictAlgorithm.replace);
      }
      Future<void> queue(String phase, {int attempt = 1}) async {
        final task = row('a', ra.key.revision,
            phase: phase, owner: owner, attempt: attempt);
        final name = task.remove('_name') as String;
        task['download']['card'] = ca;
        await put(name, task);
        await app.c.cloudQueue.refresh();
      }
      await t.runAsync(() async {
        await server.call('control.mode', {'mode': 'offline'});
        await Course22Store(db, owner: () => owner).installDefinition({
          'contentId': 'course-x',
          'revisionId': 'course-r1',
          'title': 'Course X',
          'programs': [
            for (final r in [ra, rb])
              {
                'contentId': r.key.content.id,
                'revisionId': r.key.revision,
                'sha256': r.key.digest,
              },
          ],
        });
        await put('course22_access:${digest22([owner, 'course-x'])}', {
          'a': {'entitled': true, 'card': ca},
          'b': {'entitled': true, 'card': cb},
        });
        await app.c.repository.saveTemplate(b);
        await put('alchemist_installed:card-b', cb);
        await queue('running');
      });
      await show15(t, app.f, Course22Screen(
        controller: app.c, contentId: 'course-x',
      ));
      expect(find.text('Следующая программа передаётся или проверяется'), findsOneWidget);
      final initial = (await t.runAsync(
        () => server.call('control.state', {}),
      ))!['counts']['project.course'];

      // Transfer completion alone is not installation.
      await t.runAsync(() => queue('complete'));
      await io15(t);
      expect(find.text('Следующая программа не готова'), findsOneWidget);
      expect(t.widget<FilledButton>(
        find.widgetWithText(FilledButton, 'Начать программу'),
      ).onPressed, isNull);

      await t.runAsync(() async {
        await queue('running', attempt: 2);
        await app.c.repository.saveTemplate(a);
        await put('alchemist_installed:card-a', ca);
        await queue('complete', attempt: 2);
      });
      await io15(t);
      expect(find.text('Следующая программа готова'), findsOneWidget);
      expect(t.widget<FilledButton>(
        find.widgetWithText(FilledButton, 'Начать программу'),
      ).onPressed, isNotNull);
      final after = (await t.runAsync(
        () => server.call('control.state', {}),
      ))!['counts']['project.course'];
      expect(after, initial);
      expect(find.text('0 из 2 завершено'), findsOneWidget);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(() async {
        await app.close();
        await server.close();
      });
    }
  });
}
