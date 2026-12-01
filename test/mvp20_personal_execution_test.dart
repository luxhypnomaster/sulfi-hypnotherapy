import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite/sqflite.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';
import 'package:sulfi_hypnotherapy/services/session_engine.dart';
import 'package:sulfi_hypnotherapy/ui/course22_screen.dart';

import 'support/session_transport_fake.dart';
import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

SessionPlan pausePlan(String id, {int duration = 1000}) => SessionPlan(
  steps: [
    SessionStep(
      id: 'pause-$id',
      kind: StepKind.silence,
      title: 'Пауза',
      durationMs: duration,
    ),
  ],
);

Future<void> saveCourse(Fixture15 f, List<SessionTemplate> templates) async {
  await f.db.insert(
    'app_settings',
    {
      'name': '${Course22PlanStore.personalPrefix(f.c.transferOwner)}course-x',
      'value': jsonEncode({
        'contentId': 'course-x',
        'origin': 'personal',
        'title': 'Личный курс',
        'description': '',
        'programRefs': [
          for (final t in templates)
            {
              'contentId': t.id,
              'revisionId': 'local:${t.version}',
              'sha256': digest22(t.plan.toMap()),
            },
        ],
      }),
    },
    conflictAlgorithm: ConflictAlgorithm.replace,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('personal execution recovers durable completion but never skips or counts interruption',
      () async {
    final f = await Fixture15.open(client: true);
    var now = 0;
    final engine = SessionEngine(
      controller: f.c,
      transport: TestTransport(),
      nowMs: () => now,
    );
    try {
      final a = await f.c.saveAsTemplate('A', '', plan: pausePlan('a'));
      final b = await f.c.saveAsTemplate('B', '', plan: pausePlan('b'));
      final c = await f.c.saveAsTemplate('C', '', plan: pausePlan('c'));
      await saveCourse(f, [a, b]);
      Course22Store newStore() => Course22Store(
        f.db,
        owner: () => f.c.transferOwner,
        personal: true,
      );
      var store = newStore();
      Future<void> sync() async {
        await f.c.reload();
        await store.syncPersonalDraft('course-x', f.c.templates, f.c.runs);
      }

      Future<void> start(SessionTemplate template) async {
        await f.c.loadTemplate(template);
        await engine.start(beforePlayback: (run) async {
          await store.bindExecution('course-x', template.id, run);
        });
      }

      await sync();
      expect((await store.load('course-x'))!['cursor'], 0);
      await start(a);
      engine.tick();
      await engine.flush();
      now = 1000;
      engine.tick();
      await engine.flush();
      expect(engine.run!.status, RunStatus.completed);
      final frozen = engine.run!.snapshot.plan.toMap();
      final firstRun = engine.run!.id;

      // No screen callback: the existing history is the durable source.
      store = newStore();
      await sync();
      final one = (await store.load('course-x'))!;
      expect(one['cursor'], 1);
      expect(one['completed'], [firstRun]);
      await sync();
      expect((await store.load('course-x'))!['cursor'], 1);

      await start(b);
      await engine.interrupt();
      await sync();
      expect((await store.load('course-x'))!['cursor'], 1);

      await saveCourse(f, [a, c, b]);
      await sync();
      final revised = (await store.load('course-x'))!;
      expect(revised['cursor'], 1);
      expect(revised['definition']['programs'][1]['contentId'], c.id);
      expect(
        (await store.loadArchivedRevision(
          'course-x',
          one['definition']['revisionId'],
        ))!['completed'],
        [firstRun],
      );
      await saveCourse(f, [b, a, c]);
      await expectLater(sync(), throwsA(isA<FormatException>()));
      expect((await store.load('course-x'))!['cursor'], 1);
      expect(
        (await f.c.repository.history())
            .singleWhere((r) => r.id == firstRun)
            .snapshot.plan.toMap(),
        frozen,
      );

      final official = Course22Store(f.db, owner: () => f.c.transferOwner);
      expect(await official.load('course-x'), isNull);
    } finally {
      await engine.close();
      await f.close();
    }
  });

  test('binding rejection stops execution before any playback', () async {
    final f = await Fixture15.open(client: true);
    final transport = TestTransport();
    final engine = SessionEngine(controller: f.c, transport: transport);
    try {
      final a = await f.c.saveAsTemplate('A', '', plan: pausePlan('a'));
      await f.c.loadTemplate(a);
      await expectLater(
        engine.start(beforePlayback: (_) async {
          throw const FormatException('COURSE_CURSOR_CONFLICT');
        }),
        throwsA(isA<FormatException>()),
      );
      expect(engine.active, isFalse);
      expect(transport.plays, 0);
      expect((await f.c.repository.history()).single.status, RunStatus.interrupted);
    } finally {
      await engine.close();
      await f.close();
    }
  });

  testWidgets('personal course screen uses local readiness without a catalog RPC',
      (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      await t.runAsync(() async {
        final a = await f.c.saveAsTemplate('A', '', plan: pausePlan('a'));
        final b = await f.c.saveAsTemplate('B', '');
        await saveCourse(f, [a, b]);
      });
      expect(f.c.project22, isNull);
      await show15(
        t,
        f,
        Course22Screen(
          controller: f.c,
          contentId: 'course-x',
          personal: true,
          transportFactory: TestTransport.new,
        ),
      );
      expect(find.text('0 из 2 завершено'), findsOneWidget);
      expect(find.text('Следующая программа готова'), findsOneWidget);
      expect(
        t.widget<FilledButton>(find.widgetWithText(FilledButton, 'Начать программу'))
            .onPressed,
        isNotNull,
      );
      expect(find.text('Установить следующую программу'), findsNothing);
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
}
