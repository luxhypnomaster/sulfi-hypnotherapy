import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';
import 'package:sulfi_hypnotherapy/services/feedback22_store.dart';

import 'support/task15_fixture.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('MVP20 guest and A-B-A course and feedback namespaces remain distinct', () async {
    final f = await Fixture15.open(client: true);
    String? owner = 'account-a';
    var epoch = 0;
    final plan = Course22PlanStore(f.db, owner: () => owner, epoch: () => epoch);
    final course = Course22Store(f.db, owner: () => owner, epoch: () => epoch);
    final feedback = Feedback22Store(f.db, owner: () => owner, epoch: () => epoch);
    final now = DateTime.utc(2026, 12, 1);
    final run = SessionRun(
      id: 'synthetic-run', displayNumber: 1, name: 'Synthetic',
      startedAt: now, status: RunStatus.completed,
      snapshot: CurrentSessionDraft(
        updatedAt: now, plan: SessionPlan(steps: const []),
      ),
    );
    final definition = {
      'contentId': 'course', 'revisionId': 'r1',
      'programs': [{'contentId': 'program', 'revisionId': 'r1', 'sha256': 'a' * 64}],
    };
    void switchTo(String? next) {
      owner = next;
      epoch++;
    }
    Future<void> seed(String id) async {
      await f.db.insert('app_settings', {
        'name': '${Course22PlanStore.personalPrefix(owner)}$id',
        'value': jsonEncode({
          'contentId': id, 'origin': 'personal',
          'programRefs': [{'contentId': 'program'}],
        }),
      });
      await plan.addPersonal(id);
    }
    try {
      await seed('a-course');
      await course.installDefinition(definition);
      await course.markDeleted('program');
      await feedback.save(run, 5);
      switchTo(null);
      expect(await plan.load(), isEmpty);
      expect(await course.load('course'), isNull);
      expect(await feedback.load(run.id), isNull);
      expect(await course.mayAutoInstall('program', userCreated: false), true);
      await seed('guest-course');
      await feedback.save(run, 2, exactTarget: {
        'type': 'PROGRAM', 'contentId': 'program',
        'revisionId': 'r1', 'ratingEpochId': 'epoch1',
      });
      expect((await feedback.load(run.id))!['shareReady'], false);
      await expectLater(feedback.consent(run.id, true), throwsFormatException);
      switchTo('account-b');
      expect(await plan.load(), isEmpty);
      expect(await course.load('course'), isNull);
      expect(await feedback.load(run.id), isNull);
      await seed('b-course');
      switchTo('account-a');
      expect(await plan.load(), ['a-course']);
      expect((await course.load('course'))!['definition']['revisionId'], 'r1');
      expect((await feedback.load(run.id))!['feedback']['rating'], 5);
      expect(await course.mayAutoInstall('program', userCreated: false), false);
      switchTo(null);
      expect(await plan.load(), ['guest-course']);
      expect((await feedback.load(run.id))!['feedback']['rating'], 2);
    } finally {
      await f.close();
    }
  });

  test('MVP20 stale transaction after A-guest-A does not mutate plan', () async {
    final f = await Fixture15.open(client: true);
    String? owner = 'account-a';
    var epoch = 0;
    final plan = Course22PlanStore(f.db, owner: () => owner, epoch: () => epoch);
    try {
      await f.db.insert('app_settings', {
        'name': '${Course22PlanStore.personalPrefix(owner)}course',
        'value': jsonEncode({
          'contentId': 'course', 'origin': 'personal',
          'programRefs': [{'contentId': 'program'}],
        }),
      });
      final entered = Completer<void>();
      final release = Completer<void>();
      final blocker = f.db.transaction((tx) async {
        entered.complete();
        await release.future;
      });
      await entered.future;
      final stale = plan.addPersonal('course');
      final rejected = expectLater(stale, throwsFormatException);
      owner = null;
      epoch++;
      owner = 'account-a';
      epoch++;
      release.complete();
      await blocker;
      await rejected;
      expect(await plan.load(), isEmpty);
      await plan.addPersonal('course');
      expect(await plan.load(), ['course']);
    } finally {
      await f.close();
    }
  });
}
