import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:sulfi_hypnotherapy/models/session_plan.dart';
import 'package:sulfi_hypnotherapy/services/course22_store.dart';

Map<String, dynamic> program(String id, {String revision = 'v1'}) => {
  'contentId': id,
  'revisionId': revision,
  'sha256': List.filled(64, 'a').join(),
};

Map<String, dynamic> definition(
  String revision,
  List<Map<String, dynamic>> programs,
) => {
  'contentId': 'course-x',
  'revisionId': revision,
  'title': 'Course X',
  'programs': programs,
};

SessionRun execution(String id) {
  final now = DateTime.utc(2026, 12, 1);
  return SessionRun(
    id: 'run-$id',
    displayNumber: 1,
    name: id,
    snapshot: CurrentSessionDraft(
      plan: SessionPlan(steps: const []),
      updatedAt: now,
      baseTemplateId: id,
    ),
    startedAt: now,
    status: RunStatus.completed,
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  sqfliteFfiInit();

  late Database db;
  late Course22Store store;
  late String owner;

  setUp(() async {
    db = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath);
    await db.execute(
      'CREATE TABLE app_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
    );
    owner = 'account-a';
    store = Course22Store(db, owner: () => owner);
  });

  tearDown(() async => db.close());

  Future<void> finish(String id) async {
    final run = execution(id);
    await store.bindExecution('course-x', id, run);
    await store.complete('course-x', id, run);
  }

  test('completed 3/3 extends to 3/4 without rewriting history', () async {
    final refs = [program('a'), program('b'), program('c')];
    final first = definition('r1', refs);
    final second = definition('r2', [...refs, program('d')]);
    await store.installDefinition(first);
    for (final id in ['a', 'b', 'c']) {
      await finish(id);
    }
    final before = (await store.load('course-x'))!;
    expect(before['cursor'], 3);
    expect(store.state(before, {}), Rubedo22.green);

    await store.installDefinition(second, allowCompletedAppend: true);

    final after = (await store.load('course-x'))!;
    expect(after['definition'], second);
    expect(after['cursor'], 3);
    expect(after['completed'], before['completed']);
    expect(after['bindings'], before['bindings']);
    expect(await store.loadArchivedRevision('course-x', 'r1'), before);
    expect(store.state(after, {}), Rubedo22.gray);
    final ready = {
      'd': <String, dynamic>{
        'entitled': true,
        'verified': true,
        'revisionId': 'v1',
      },
    };
    expect(store.state(after, ready), Rubedo22.fuchsia);
    expect(store.current(after, ready)?['contentId'], 'd');

    // Idempotent refresh, duplicate completion and re-opening the store.
    await store.installDefinition(second, allowCompletedAppend: true);
    await store.complete('course-x', 'c', execution('c'));
    store = Course22Store(db, owner: () => owner);
    expect(await store.load('course-x'), after);
    await finish('d');
    expect(store.state((await store.load('course-x'))!, {}), Rubedo22.green);
    expect(await store.loadArchivedRevision('course-x', 'r1'), before);

    owner = 'account-b';
    expect(await store.load('course-x'), isNull);
    expect(await store.loadArchivedRevision('course-x', 'r1'), isNull);
  });

  test('rejects unverified, reordered, changed and replayed revisions', () async {
    final first = definition('r1', [program('a'), program('b')]);
    final second = definition('r2', [program('a'), program('b'), program('c')]);
    await store.installDefinition(first);
    await finish('a');
    await expectLater(
      store.installDefinition(second, allowCompletedAppend: true),
      throwsA(isA<FormatException>()),
    );
    await finish('b');
    final before = (await store.load('course-x'))!;
    for (final invalid in [
      definition('r2', [program('b'), program('a'), program('c')]),
      definition('r2', [
        program('a', revision: 'v2'),
        program('b'),
        program('c'),
      ]),
      definition('r1', [program('a'), program('b'), program('c')]),
    ]) {
      await expectLater(
        store.installDefinition(invalid, allowCompletedAppend: true),
        throwsA(isA<FormatException>()),
      );
    }
    await expectLater(
      store.installDefinition(second),
      throwsA(isA<FormatException>()),
    );
    expect(await store.load('course-x'), before);
    expect(await store.loadArchivedRevision('course-x', 'r1'), isNull);

    await store.installDefinition(second, allowCompletedAppend: true);
    await finish('c');
    final current = (await store.load('course-x'))!;
    for (final invalid in [
      first,
      definition('r1', [
        program('a'),
        program('b'),
        program('c'),
        program('d'),
      ]),
    ]) {
      await expectLater(
        store.installDefinition(invalid, allowCompletedAppend: true),
        throwsA(isA<FormatException>()),
      );
    }
    expect(await store.load('course-x'), current);
    expect(await store.loadArchivedRevision('course-x', 'r1'), before);
  });
}
