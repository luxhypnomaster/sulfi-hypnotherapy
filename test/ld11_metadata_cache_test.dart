import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:sulfi_hypnotherapy/models/content_revision.dart';
import 'package:sulfi_hypnotherapy/models/vitrine_config.dart';
import 'package:sulfi_hypnotherapy/services/metadata_gateway.dart';
import 'package:sulfi_hypnotherapy/services/metadata_runtime.dart';

class NoRpc implements MetadataRpc {
  @override
  Future<Map<String, dynamic>> call(String operation, Map<String, dynamic> parameters) async =>
      throw StateError('Unexpected network');
}

void main() {
  sqfliteFfiInit();
  test('invalid derived cache is preserved and never applied; valid cache restores', () async {
    final db = await databaseFactoryFfi.openDatabase(inMemoryDatabasePath);
    await db.execute('CREATE TABLE app_settings(name TEXT PRIMARY KEY, value TEXT)');
    final applied = <VitrineConfig>[];
    final gateway = MetadataGateway(rpc: NoRpc(), owner: () => 'fixture', epoch: () => 1, scope: 'fixture-scope');
    final runtime = MetadataRuntime(db: db, gateway: gateway, owner: () => 'fixture', canEdit: () => false, applyConfig: applied.add);
    addTearDown(() async { runtime.dispose(); await db.close(); });
    final key = 'vitrine21_current:${contentDigest(['fixture', gateway.scope])}';
    Map<String, dynamic> view(Map<String, dynamic> config) {
      final snapshot = {'schemaVersion': 1, 'scope': 'vitrine:public', 'configRevision': 1, 'config': config};
      final hash = contentDigest(snapshot);
      return {'snapshot': snapshot, 'head': {'schemaVersion': 1, 'scope': 'vitrine:public', 'configRevision': 1, 'snapshotHash': hash, 'snapshotId': 'sha256-$hash'}};
    }
    for (final value in ['{broken', '{}', '[]', jsonEncode(view({...const VitrineConfig().toMap(), 'splashMode': 'futureMode'})), jsonEncode(view({...const VitrineConfig().toMap(), 'entrySeconds': 0}))]) {
      await db.delete('app_settings', where: 'name=?', whereArgs: [key]);
      await db.insert('app_settings', {'name': key, 'value': value});
      await runtime.restoreConfig();
      expect(applied, isEmpty);
      expect((await db.query('app_settings')).single['value'], value);
    }
    await db.update('app_settings', {'value': jsonEncode(view(const VitrineConfig().toMap()))}, where: 'name=?', whereArgs: [key]);
    await runtime.restoreConfig();
    expect(applied.single.entrySeconds, 7);
  });
}
