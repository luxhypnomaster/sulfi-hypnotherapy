import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/feedback22_store.dart';
import 'package:sulfi_hypnotherapy/ui/program_rating_screen.dart';

import 'support/task15_fixture.dart';
import 'support/task15_harness.dart';

Future<SessionRun> completed(Fixture15 f) async {
  final run = await f.c.repository.startRun(f.c.draft);
  final done = run.checkpoint(status: RunStatus.completed, endedAt: DateTime.now());
  await f.c.repository.checkpoint(done, event: 'completed');
  return done;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('public rating distinguishes unknown, zero, N1-2 and N3', () {
    expect(publicOverallLabel22(null), 'Нет данных');
    expect(publicOverallLabel22({'n': 0, 'mean': null}), 'Нет оценок');
    for (var n = 1; n < 3; n++) {
      expect(publicOverallLabel22({'n': n, 'mean': 5}), 'Недостаточно оценок');
    }
    expect(publicOverallLabel22({'n': 3, 'mean': 4.2}), '4,2 · N=3');
    expect(publicOverallLabel22({'n': 5, 'mean': 4.2}), '4,2 · N=5');
    expect(publicOverallLabel22({'n': 5, 'mean': null}), 'Нет данных');
  });

  test('four independent answers persist on completed run; skip is null, retry idempotent and owner scoped', () async {
    final f = await Fixture15.open(client: true);
    String? owner = 'account-a';
    var epoch = 0;
    final store = Feedback22Store(f.db, owner: () => owner, epoch: () => epoch);
    try {
      final run = await completed(f);
      await store.saveProgramAssessment(run, {});
      expect(await store.loadProgramAssessment(run.id), isNull);
      await expectLater(store.saveProgramAssessment(
        run.checkpoint(status: RunStatus.interrupted), {'overall': 5}),
        throwsFormatException);
      await expectLater(store.saveProgramAssessment(run, {'overall': 0}), throwsFormatException);
      await store.saveProgramAssessment(run, {'immersion': 4, 'comfort': 5});
      final value = (await store.loadProgramAssessment(run.id))!;
      expect(value['answers'], {'immersion': 4, 'comfort': 5, 'result': null, 'overall': null});
      expect(value['state'], 'localOnly');
      expect(value['target'], isNull);
      expect(value.keys.toSet(), {'eventId', 'runId', 'createdAt', 'target', 'answers', 'manifestHash', 'state'});
      await store.saveProgramAssessment(run, {'immersion': 4, 'comfort': 5});
      expect((await store.loadProgramAssessment(run.id))!['eventId'], value['eventId']);
      await expectLater(store.saveProgramAssessment(run, {'overall': 5}), throwsFormatException);
      owner = 'account-b';
      epoch++;
      expect(await store.loadProgramAssessment(run.id), isNull);
      owner = 'account-a';
      epoch++;
      expect((await store.loadProgramAssessment(run.id))!['answers'], value['answers']);
      expect((await f.c.repository.history()).single.status, RunStatus.completed);
      final raw = jsonEncode(value);
      expect(raw.contains('notes'), false);
      expect(raw.contains('audioAssetId'), false);
    } finally {
      await f.close();
    }
  });

  testWidgets('MVP assessment form has independent optional scales and no per-rating consent', (t) async {
    final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
    try {
      final run = (await t.runAsync(() => completed(f)))!;
      final store = Feedback22Store(f.db, owner: () => null);
      await show15(t, f, Builder(builder: (ctx) => Scaffold(
        body: TextButton(
          onPressed: () => Navigator.push<void>(ctx, MaterialPageRoute(
            builder: (_) => ProgramRatingScreen(store: store, run: run))),
          child: const Text('Открыть оценку'),
        ),
      )));
      await t.tap(find.text('Открыть оценку'));
      await io15(t);
      expect(find.byType(CheckboxListTile), findsNothing);
      final immersion = find.byKey(const Key('program-rating-immersion-4'));
      await t.tap(immersion);
      await t.pump();
      expect(t.widget<ChoiceChip>(immersion).selected, true);
      final comfort = find.byKey(const Key('program-rating-comfort-5'));
      await t.ensureVisible(comfort);
      await t.tap(comfort);
      await t.pump();
      final skip = find.byKey(const Key('program-rating-comfort-skip'));
      await t.ensureVisible(skip);
      await t.tap(skip);
      await t.pump();
      expect(t.widget<ChoiceChip>(comfort).selected, false);
      final save = find.byKey(const Key('program-rating-save'));
      await t.scrollUntilVisible(save, 180, scrollable: find.byType(Scrollable).first);
      await t.ensureVisible(save);
      await t.tap(save);
      await io15(t);
      expect(find.text('Открыть оценку'), findsOneWidget);
      final data = (await t.runAsync(() => store.loadProgramAssessment(run.id)))!;
      expect(data['answers'], {'immersion': 4, 'comfort': null, 'result': null, 'overall': null});
      expect(t.takeException(), isNull);
    } finally {
      await t.pumpWidget(const SizedBox());
      await t.runAsync(f.close);
    }
  });
}
