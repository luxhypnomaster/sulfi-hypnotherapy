import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';

enum P22MetadataCommand {
  single('p22-metadata-command'),
  batch('p22-metadata-batch-command');

  const P22MetadataCommand(this.prefix);
  final String prefix;
}

/// Keeps the existing keys so unresolved commands survive app updates.
/// SQLite arbitrates both command types across independent screen instances.
class P22MetadataJournal {
  P22MetadataJournal(this._db, String host, String owner, this._check)
    : _suffix = contentDigest([host, owner]);

  final Database _db;
  final String _suffix;
  final void Function() _check;

  String _key(P22MetadataCommand command) => '${command.prefix}:$_suffix';

  Future<String?> read(P22MetadataCommand command) async {
    _check();
    final rows = await _db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_key(command)],
    );
    _check();
    return rows.isEmpty ? null : rows.single['value'] as String;
  }

  Future<void> reserve(P22MetadataCommand command, String encoded) async {
    final key = _key(command);
    await _db.transaction((tx) async {
      _check();
      final rows = await tx.query(
        'app_settings',
        where: 'name IN (?, ?)',
        whereArgs: P22MetadataCommand.values.map(_key).toList(),
      );
      if (rows.any((row) => row['name'] != key || row['value'] != encoded)) {
        throw const FormatException('P22_METADATA_PENDING');
      }
      if (rows.isEmpty) {
        await tx.insert('app_settings', {'name': key, 'value': encoded});
      }
      _check();
    });
    _check();
  }

  Future<void> remove(P22MetadataCommand command, String encoded) async {
    await _db.transaction((tx) async {
      _check();
      await tx.delete(
        'app_settings',
        where: 'name=? AND value=?',
        whereArgs: [_key(command), encoded],
      );
      _check();
    });
    _check();
  }
}
