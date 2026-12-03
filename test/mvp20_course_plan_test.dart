import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:sulfi_hypnotherapy/services/course22_plan_store.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  sqfliteFfiInit();

  late Database db;
  late String owner;
  late Course22PlanStore store;

  setUp(() async {
    db = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath);
    await db.execute(
      'CREATE TABLE app_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)',
    );
    owner = 'account-a';
    store = Course22PlanStore(db, owner: () => owner);
  });

  tearDown(() => db.close());

  Future<void> draft(String id) async {
    await db.insert('app_settings', {
      'name': '${Course22PlanStore.personalPrefix(owner)}$id',
      'value': jsonEncode({
        'contentId': id,
        'origin': 'personal',
        'programRefs': [
          {'contentId': 'shared-program'},
        ],
      }),
    });
  }

  test('ordered course references persist, deduplicate and remove safely',
      () async {
    await draft('x');
    await draft('y');
    await store.addPersonal('x');
    await store.addPersonal('y');
    await store.addPersonal('x');
    expect(await store.load(), ['x', 'y']);
    await store.reorder(['x', 'y'], ['y', 'x']);
    store = Course22PlanStore(db, owner: () => owner);
    expect(await store.load(), ['y', 'x']);
    await store.remove('x');
    expect(await store.load(), ['y']);
    final originals = await db.query(
      'app_settings',
      where: 'substr(name, 1, ?) = ?',
      whereArgs: [
        Course22PlanStore.personalPrefix(owner).length,
        Course22PlanStore.personalPrefix(owner),
      ],
    );
    expect(originals.length, 2);
    owner = 'account-b';
    expect(await store.load(), isEmpty);
    await expectLater(
      store.addPersonal('y'),
      throwsA(isA<FormatException>()),
    );
    owner = 'account-a';
    expect(await store.load(), ['y']);
  });

  test('a stale reorder cannot lose a new reference or duplicate an ID',
      () async {
    for (final id in ['x', 'y', 'z']) {
      await draft(id);
      await store.addPersonal(id);
    }
    await expectLater(
      store.reorder(['x', 'y'], ['y', 'x']),
      throwsA(isA<FormatException>()),
    );
    await expectLater(
      store.reorder(['x', 'y', 'z'], ['x', 'x', 'z']),
      throwsA(isA<FormatException>()),
    );
    await expectLater(
      store.reorder(['x', 'y', 'z'], ['x', 'y', 'foreign']),
      throwsA(isA<FormatException>()),
    );
    expect(await store.load(), ['x', 'y', 'z']);
  });
}
