import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/models/content_link.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/services/feedback22_store.dart';
import 'package:sulfi_hypnotherapy/ui/admin22_screen.dart';
import 'package:sulfi_hypnotherapy/ui/course22_editor.dart';
import 'package:sulfi_hypnotherapy/ui/catalog22_batch_screen.dart';
import 'package:sulfi_hypnotherapy/ui/feedback22_screen.dart';
import 'package:sulfi_hypnotherapy/ui/diary_content_link.dart';
import 'package:sulfi_hypnotherapy/ui/session_scope.dart';

import 'support/task21_server.dart';
import 'support/task15_harness.dart';
import 'support/task15_fixture.dart';
import 'task22_runtime_test.dart' show script22, run22;

void main() {
  testWidgets(
    '22 seven real admin rows at9:16; quotas unknown, semantic errors, statistics single panel, CLIENT denied',
    (t) async {
      final s = (await t.runAsync(() => Server21.open(script: script22)))!,
          app = (await t.runAsync(() => App21.open(s, projectEnabled: true)))!;
      try {
        await t.runAsync(() async {
          await s.call('control.seed', {'version': 1});
          await app.c.project22!.refresh(app.c.cloudQueue);
          await app.drain();
        });
        final before = (await t.runAsync(() => s.call('control.state', {})))!;
        await show15(
          t,
          app.f,
          Admin22Screen(controller: app.c),
          size: const Size(360, 640),
        );
        await io15(t);
        // The approved overview no longer relabels the legacy count of all
        // published items as a program count. All seven cards are scrollable.
        for (final section in admin22Sections) {
          final row = find.byKey(Key('admin22-${section.$1}'));
          await t.scrollUntilVisible(row, 180,
              scrollable: find.byType(Scrollable).first);
          expect(row, findsOneWidget);
          if (section.$1 == 'catalog') {
            expect(find.text('Программы: Нет данных'), findsOneWidget);
            expect(find.text('Опубликовано: 1'), findsNothing);
          }
          if (section.$1 == 'server') {
            expect(find.text('KV: Нет данных'), findsOneWidget);
            expect(find.text('Storage: Нет данных'), findsOneWidget);
          }
        }
        final after = (await t.runAsync(() => s.call('control.state', {})))!;
        expect(after['counts']['project.overview'], before['counts']['project.overview']);
        expect(find.byType(TabBar), findsNothing);
        expect(
          adminState22({
            'metrics': {
              'x': {'state': 'problem'},
              'y': {'state': 'unknown'},
            },
          }, stale: true),
          'problem',
        );
        expect(t.takeException(), null);
        await capture15(t, 'task22-admin-seven-sections');
        await t.scrollUntilVisible(find.byKey(const Key('admin22-statistics')), -180,
          scrollable: find.byType(Scrollable).first);
        final statistics = find.byKey(const Key('admin22-statistics'));
        await Scrollable.ensureVisible(t.element(statistics), alignment: .5);
        await t.pumpAndSettle();
        expect(statistics.hitTestable(), findsOneWidget);
        await t.tap(statistics.hitTestable());
        await t.pumpAndSettle();
        expect(find.byType(TabBar), findsNothing);
        await t.scrollUntilVisible(find.text('Модель рейтинга'), 180,
          scrollable: find.byType(Scrollable).first);
        expect(find.text('Модель рейтинга'), findsOneWidget);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(() async {
          await app.close();
          await s.close();
        });
      }
      final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
      try {
        await show15(t, f, Admin22Screen(controller: f.c));
        expect(find.text('Доступ недоступен'), findsOneWidget);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(f.close);
      }
    },
  );
  testWidgets(
    '22 optional feedback saves locally with no default consent, skip preserves completed history',
    (t) async {
      final f = (await t.runAsync(() => Fixture15.open(client: true)))!;
      var run = run22('local-complete');
      await t.runAsync(() async {
        run = (await f.c.repository.startRun(run.snapshot))
            .checkpoint(status: RunStatus.completed, endedAt: DateTime.now());
        await f.c.repository.checkpoint(run, event: 'completed');
      });
      final store = Feedback22Store(f.db, owner: () => null);
      try {
        await show15(t, f, Feedback22Screen(store: store, run: run));
        expect(
          t.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value,
          false,
        );
        await t.tap(find.byKey(const Key('rating22-5')));
        await t.pump();
        await t.tap(find.text('Оставить у себя'));
        await io15(t);
        expect(find.text('Сохранено только на этом телефоне'), findsOneWidget);
        final saved = (await t.runAsync(() => store.load(run.id)))!;
        expect(saved['localOnly'], true);
        expect(saved['feedback']['consent']['share'], false);
        expect(saved['feedback'].containsKey('notes'), false);
        expect(
          (await t.runAsync(f.c.repository.history))!.single.status,
          RunStatus.completed,
        );
        expect(find.byKey(const Key('feedback22-skip')), findsOneWidget);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(f.close);
      }
    },
  );
  testWidgets(
    '22 actual course editor local draft and one exact server receipt on repeated publish',
    (t) async {
      final s = (await t.runAsync(() => Server21.open(script: script22)))!,
          app = (await t.runAsync(() => App21.open(s, projectEnabled: true)))!;
      try {
        await t.runAsync(
          () => s.call('control.seed', {'version': 1, 'type': 'template'}),
        );
        await t.runAsync(
          () => s.call('control.mode', {'mode': 'slowCourseReceipt'}),
        );
        await show15(t, app.f, Course22Editor(controller: app.c));
        await io15(t);
        await t.enterText(
          find.byKey(const Key('course22-title')),
          'Синтетический курс',
        );
        await t.scrollUntilVisible(
          find.byType(DropdownButton<String>),
          180,
          scrollable: find.byType(Scrollable).first,
        );
        final picker = find.byType(DropdownButton<String>);
        bool programLoaded() => t.widget<DropdownButton<String>>(picker)
            .items!.any((item) => item.child is Text &&
                (item.child as Text).data == 'Синтетический материал');
        final loadTime = Stopwatch()..start();
        while (!programLoaded() && loadTime.elapsed < const Duration(seconds: 10)) {
          await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 12)));
          await t.pump();
        }
        expect(programLoaded(), isTrue, reason: 'The exact program must load before opening the picker');
        await t.tap(picker);
        await t.pumpAndSettle();
        await t.tap(find.text('Синтетический материал').last);
        await t.pumpAndSettle();
        final publish = find.widgetWithText(FilledButton, 'Опубликовать курс');
        await t.scrollUntilVisible(
          publish,
          180,
          scrollable: find.byType(Scrollable).first,
        );
        Future<void> publishAndWait() async {
          await t.tap(publish);
          await t.pump();
          final elapsed = Stopwatch()..start();
          while (t.widget<FilledButton>(publish).onPressed == null &&
              elapsed.elapsed < const Duration(seconds: 10)) {
            await t.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 12)),
            );
            await t.pump();
          }
          expect(
            t.widget<FilledButton>(publish).onPressed,
            isNotNull,
            reason: 'Publication must finish before checking its exact receipt and status',
          );
        }

        await publishAndWait();
        expect(
          find.textContaining('Опубликовано: подтверждены'),
          findsOneWidget,
        );
        await publishAndWait();
        expect(
          find.text('Эта редакция уже подтверждена сервером'),
          findsOneWidget,
        );
        final state = (await t.runAsync(() => s.call('control.state', {})))!;
        expect(state['counts']['project.catalogBatch'], 1);
        final list = (await t.runAsync(
          () => s.call('project.catalogList', {}),
        ))!;
        expect(
          (list['records'] as List)
              .where((r) => r['type'] == 'course')
              .single['title'],
          'Синтетический курс',
        );
        expect(t.takeException(), null);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(() async {
          await app.close();
          await s.close();
        });
      }
    },
  );
  testWidgets(
    '22 missing exact ContentLink source exposes no dead install CTA',
    (t) async {
      final s = (await t.runAsync(() => Server21.open(script: script22)))!,
          app = (await t.runAsync(
            () => App21.open(s, client: true, projectEnabled: true),
          ))!;
      try {
        await show15(
          t,
          app.f,
          SessionScope(
            controller: app.c,
            player: app.f.player,
            child: Scaffold(
              body: DiaryContentLink(
                link: ContentLink(
                  RevisionKey(
                    const ContentKey(ContentType.module, 'missing'),
                    'a' * 64,
                    'a' * 64,
                  ),
                  ContentLinkAction.install,
                ),
              ),
            ),
          ),
        );
        await io15(t);
        expect(find.text('Посмотреть / установить'), findsNothing);
        expect(
          find.textContaining('право установки пока не подтверждены'),
          findsOneWidget,
        );
        expect(t.takeException(), null);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(() async {
          await app.close();
          await s.close();
        });
      }
    },
  );
  testWidgets(
    '22 actual metadata batch UI persists intent and confirms one server receipt without changing audio revision',
    (t) async {
      final s = (await t.runAsync(() => Server21.open(script: script22)))!,
          app = (await t.runAsync(() => App21.open(s, projectEnabled: true)))!;
      try {
        await t.runAsync(() => s.call('control.seed', {'version': 1}));
        await show15(t, app.f, Catalog22BatchScreen(controller: app.c));
        await io15(t);
        await t.tap(find.text('Выбрать видимые'));
        await t.pump();
        expect(find.text('Выбрано: 1 из 50 · Вне фильтра: 0'), findsOneWidget);
        await t.enterText(find.byKey(const Key('catalog22-search')), 'нет совпадений');
        await t.pump();
        expect(find.text('Выбрано: 1 из 50 · Вне фильтра: 1'), findsOneWidget);
        expect(find.byKey(const ValueKey('batch22-module-one')), findsNothing);
        await t.enterText(find.byKey(const Key('catalog22-search')), '');
        await t.pump();
        expect(t.widget<CheckboxListTile>(find.byKey(const ValueKey('batch22-module-one'))).value, true);
        final author = find.widgetWithText(TextField, 'Автор (пусто — сохранить прежнего)');
        await t.scrollUntilVisible(author, 180, scrollable: find.byType(Scrollable).first);
        await t.ensureVisible(author);
        await t.enterText(author, 'Тестовый автор');
        final submit = find.text('Предпросмотр и применение');
        await t.scrollUntilVisible(submit, 180, scrollable: find.byType(Scrollable).first);
        await t.ensureVisible(submit);
        await t.pumpAndSettle();
        await t.tap(submit);
        // A pending confirmation intentionally displays an animated indicator.
        await t.pump();
        await t.pump(const Duration(milliseconds: 350));
        expect(find.text('Синтетический материал · version-1'), findsOneWidget);
        expect(find.text('Автор: Тестовый автор'), findsOneWidget);
        await t.tap(find.text('Отмена'));
        await t.pumpAndSettle();
        final before = (await t.runAsync(() => s.call('control.state', {})))!;
        expect(before['counts']['project.catalogBatch'] ?? 0, 0);
        await t.tap(submit);
        // A pending confirmation intentionally displays an animated indicator.
        await t.pump();
        await t.pump(const Duration(milliseconds: 350));
        await t.tap(find.text('Подтвердить правку'));
        await io15(t);
        await t.drag(find.byType(ListView), const Offset(0, 1500));
        await t.pumpAndSettle();
        expect(
          find.text('Пакетная правка подтверждена серверной квитанцией'),
          findsOneWidget,
        );
        final state = (await t.runAsync(() => s.call('control.state', {})))!;
        expect(state['counts']['project.catalogBatch'], 1);
        final list = (await t.runAsync(
          () => s.call('project.catalogList', {}),
        ))!;
        expect((list['records'] as List).single['revisionId'], 'version-1');
        expect((list['records'] as List).single['authorDisplayName'], 'Тестовый автор');
        expect((list['records'] as List).single['metadataRevisionId'], startsWith('meta-'));
        expect(t.takeException(), null);
      } finally {
        await t.pumpWidget(const SizedBox());
        await t.runAsync(() async {
          await app.close();
          await s.close();
        });
      }
    },
  );
}
