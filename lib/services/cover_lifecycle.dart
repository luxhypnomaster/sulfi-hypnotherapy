import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import '../models/diary_entry.dart';
import 'diary_media_store.dart';

/// Cover bytes belong to the application, not to the source file selected by
/// the author. Only release the exact imported asset after its owner record
/// has committed a replacement/removal. Never sweep the media directory.
String? localCoverId(Object? value) =>
    value is Map && value['assetId'] is String
        ? value['assetId'] as String
        : null;

bool sameLocalCover(Object? a, Object? b) =>
    localCoverId(a) == localCoverId(b);

/// Conservative reference check across the existing local database, including
/// other accounts, immutable legacy records, diary and pending transfer data.
/// No remote mutation. A missing proof or I/O error leaves the file intact.
Future<bool> releaseUnreferencedCover(
  Database db,
  DiaryMediaStore? store,
  Object? value,
) async {
  if (store == null || value is! Map) return false;
  try {
    final media = DiaryMedia.fromMap(Map<String, dynamic>.from(value));
    final ext = const {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
    }[media.mime];
    if (ext == null ||
        !RegExp(r'^[a-f0-9]{32}$').hasMatch(media.assetId) ||
        media.hash == null ||
        !RegExp(r'^[a-f0-9]{64}$').hasMatch(media.hash!) ||
        media.localPath == null) {
      return false;
    }
    final file = store.file(media);
    if (file == null ||
        p.normalize(p.absolute(file.path)) !=
            p.normalize(p.absolute(p.join(
              store.directory.path, '${media.assetId}.$ext',
            )))) {
      return false;
    }

    return await db.transaction((tx) async {
      // The imported filename contains the unique asset ID. A substring
      // match is intentionally conservative, including nested JSON strings.
      for (final (table, field) in const [
        ('app_settings', 'value'),
        ('app_settings', 'name'),
        ('diary_author', 'payload'),
        ('diary_public', 'payload'),
        ('history_attachments', 'payload'),
        ('content_revisions', 'payload'),
        ('session_templates', 'payload'),
        ('module_definitions', 'payload'),
        ('current_draft', 'payload'),
        ('session_runs', 'payload'),
        ('run_events', 'payload'),
        ('legacy_v2_documents', 'payload'),
        ('audio_assets', 'filePath'),
      ]) {
        final refs = await tx.query(
          table,
          columns: [field],
          where: 'instr($field, ?) > 0',
          whereArgs: [media.assetId],
          limit: 1,
        );
        if (refs.isNotEmpty) return false;
      }
      if (await FileSystemEntity.type(file.path, followLinks: false) !=
              FileSystemEntityType.file ||
          p.dirname(await file.resolveSymbolicLinks()) !=
              await store.directory.resolveSymbolicLinks() ||
          await file.length() != media.bytes ||
          (await sha256.bind(file.openRead()).first).toString() != media.hash) {
        return false;
      }
      await file.delete();
      return true;
    });
  } catch (_) {
    // Cleanup is optional and fail-closed; a saved cover change remains saved.
    return false;
  }
}
