import 'dart:convert';

import '../models/content_revision.dart';
import 'capsule_service.dart';
import 'local_content_catalog.dart';
import 'p22_staging_client.dart';

const p22FilesCapability = 'p22.files.v2';
const p22CoursesCapability = 'p22.courses.v2';
const p22AudioMimes = {
  'mp3': 'audio/mpeg',
  'm4a': 'audio/mp4',
  'aac': 'audio/aac',
  'wav': 'audio/wav',
  'ogg': 'audio/ogg',
};

bool p22Sha(Object? value) =>
    value is String && RegExp(r'^[a-f0-9]{64}$').hasMatch(value);
bool p22Id(Object? value) =>
    value is String && RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(value);
Map<String, dynamic> p22Map(Object? value) {
  if (value is! Map<String, dynamic>) throw const FormatException('V2_OBJECT');
  return value;
}

List<dynamic> p22List(Object? value) {
  if (value is! List) throw const FormatException('V2_LIST');
  return value;
}

bool p22Equal(Object? a, Object? b) =>
    canonicalContent(a) == canonicalContent(b);

Map<String, dynamic> p22Pin(Map item) {
  final capsule = p22Map(item['capsuleV2']);
  final root = p22Map(p22List(capsule['roots']).single);
  final pin = <String, dynamic>{
    'contentId': item['contentId'],
    'revisionId': item['revisionId'],
    'sha256': item['sha256'],
    'closureHash': capsule['closureHash'],
  };
  if (!p22Id(pin['contentId']) ||
      !p22Sha(pin['revisionId']) ||
      !p22Sha(pin['sha256']) ||
      !p22Sha(pin['closureHash']) ||
      root['revision'] != pin['revisionId'] ||
      root['digest'] != pin['revisionId'] ||
      !p22Id(root['logicalId'])) {
    throw const FormatException('V2_PIN');
  }
  return pin;
}

/// The exact closure is derived from the same Dart objects used by ZIP import.
class P22CapsuleMeta {
  factory P22CapsuleMeta(Map<String, dynamic> manifest) {
    if (manifest['format'] != 'sulfi-capsule' ||
        manifest['schema'] != 1 ||
        !const [6, 7, 8, 9].contains(manifest['databaseSchema']) ||
        contentDigest({...manifest}..remove('id')) != manifest['id']) {
      throw const FormatException('V2_MANIFEST');
    }
    final records = p22Map(manifest['records']);
    if (records.keys.any((key) => !CapsuleService.tables.contains(key))) {
      throw const FormatException('V2_MANIFEST');
    }
    for (final table in CapsuleService.tables.where(
      (key) => !const {
        'audio_assets',
        'module_definitions',
        'session_templates',
        'content_revisions',
      }.contains(key),
    )) {
      final legacyMissing =
          table == 'history_attachments' &&
          (manifest['databaseSchema'] as int) < 8;
      if (!(legacyMissing && !records.containsKey(table)) &&
          p22List(records[table]).isNotEmpty) {
        throw const FormatException('V2_PRIVATE_RECORDS');
      }
    }
    if (!p22Equal(
      manifest['dependencies'],
      CapsuleService.portableDependencies(records),
    )) {
      throw const FormatException('V2_DEPENDENCIES');
    }
    final mime = <String, String>{};
    final sizes = <String, int>{};
    final audio = p22List(records['audio_assets']).map((raw) {
      final row = {...p22Map(raw)};
      if (manifest['databaseSchema'] == 6) {
        row['authorManaged'] =
            row['origin'] == 'supplied' || row['section'] != 'personal' ? 1 : 0;
      }
      final hash = row['contentHash'], format = p22AudioMimes[row['format']];
      final bytes = row['fileSizeBytes'];
      if (!p22Sha(hash) ||
          format == null ||
          bytes is! int ||
          bytes < 1 ||
          row['filePath'] != 'capsule://$hash' ||
          (mime.containsKey(hash) &&
              (mime[hash] != format || sizes[hash] != bytes))) {
        throw const FormatException('V2_FILE_DESCRIPTOR');
      }
      mime[hash as String] = format;
      sizes[hash] = bytes;
      return row;
    }).toList();
    final revisions = LocalCatalogSource.indexRecords({
      ...records,
      'audio_assets': audio,
    });
    final referenced = revisions
        .expand((revision) => revision.dependencies)
        .map((key) => key.digest)
        .toSet();
    final roots = revisions
        .where((revision) => !referenced.contains(revision.key.digest))
        .toList();
    if (roots.length != 1 ||
        !p22Id(roots.single.key.content.id) ||
        resolveContent(roots.single.key, revisions).revisions.length !=
            revisions.length) {
      throw const FormatException('V2_ROOT_REQUIRED');
    }
    final files = <Map<String, dynamic>>[];
    final seen = <String>{};
    var bytes = 0;
    for (final raw in p22List(manifest['files'])) {
      final file = p22Map(raw), hash = file['sha256'];
      if (!p22Sha(hash) ||
          file.length != 3 ||
          file['path'] != 'blobs/$hash' ||
          !seen.add(hash as String) ||
          !mime.containsKey(hash) ||
          file['bytes'] != sizes[hash]) {
        throw const FormatException('V2_FILE_DESCRIPTOR');
      }
      final length = sizes[hash]!;
      bytes += length;
      files.add({'sha256': hash, 'byteLength': length, 'mime': mime[hash]});
    }
    if (files.length > 64 ||
        files.length != mime.length ||
        bytes > 512 * 1024 * 1024) {
      throw const FormatException('V2_FILE_LIMIT');
    }
    files.sort((a, b) => (a['sha256'] as String).compareTo(b['sha256']));
    final nodes = revisions.toList()
      ..sort((a, b) => a.key.digest.compareTo(b.key.digest));
    final graph = {
      'nodes': [
        for (final r in nodes)
          {
            'key': r.key.toMap(),
            'dependencies': r.dependencies.map((d) => d.toMap()).toList(),
          },
      ],
      'blobs': [
        for (final f in files)
          {'sha256': f['sha256'], 'byteLength': f['byteLength']},
      ],
    };
    return P22CapsuleMeta._(
      manifest,
      files,
      roots.single,
      revisions,
      contentDigest(graph),
    );
  }
  P22CapsuleMeta._(
    this.manifest,
    this.files,
    this.root,
    this.revisions,
    this.closureHash,
  );
  final Map<String, dynamic> manifest;
  final List<Map<String, dynamic>> files;
  final ContentRevision root;
  final List<ContentRevision> revisions;
  final String closureHash;

  Map<String, dynamic> requestMeta(String title) => {
    'title': title,
    'manifest': manifest,
    'files': files,
  };
  Map<String, dynamic> payload(String id, String title) => {
    'schemaVersion': 2,
    'scope': P22StagingClient.scope,
    'contentId': id,
    ...requestMeta(title),
    'roots': [root.key.toMap()],
    'closureHash': closureHash,
  };
  Map<String, dynamic> pin(String id, String title) => {
    'contentId': id,
    'revisionId': root.key.revision,
    'sha256': contentDigest(payload(id, title)),
    'closureHash': closureHash,
  };

  Map<String, dynamic> importManifest(String id) {
    final selected = {
      ...manifest,
      'records': {
        ...p22Map(manifest['records']),
        'content_revisions': [
          ...p22List(p22Map(manifest['records'])['content_revisions'] ?? [])
              .where(
                (row) =>
                    !revisions.any((value) => value.key.token == row['id']),
              ),
          for (final r in revisions)
            {'id': r.key.token, 'payload': jsonEncode(r.toMap())},
        ],
      },
      'catalogOrigins': [
        for (final r in revisions)
          {
            'key': r.key.toMap(),
            'catalogItemId': id,
            'origin': 'official',
            'sourceEndpoint': 'https://${P22StagingClient.host}/_staging',
          },
      ],
    }..remove('id');
    return selected..['id'] = contentDigest(selected);
  }
}

class P22VerifiedPlan {
  P22VerifiedPlan(
    this.raw, {
    required String direction,
    required Object? head,
    Map<String, dynamic>? expectedPin,
    Map<String, dynamic>? uploadMeta,
    Map<String, dynamic>? course,
    required Set<String> offered,
  }) {
    final payload = p22Map(raw['meta']);
    final title = payload['title'], id = payload['contentId'];
    meta = P22CapsuleMeta(p22Map(payload['manifest']));
    if (title is! String ||
        !p22Id(id) ||
        raw['capability'] != p22FilesCapability ||
        raw['scope'] != P22StagingClient.scope ||
        raw['snapshotId'] != head ||
        raw['direction'] != direction ||
        raw['expiresAt'] is! int ||
        (P22StagingClient.r1Enabled && direction == 'download' && raw['durable'] != true) ||
        !p22Sha(raw['planHash']) ||
        !p22Id(raw['operationId']) ||
        !(raw['operationId'] as String).startsWith('p22-v2-') ||
        !p22Equal(payload, meta.payload(id as String, title)) ||
        !p22Equal(pin, meta.pin(id, title)) ||
        (expectedPin != null && !p22Equal(expectedPin, pin)) ||
        (uploadMeta != null &&
            !p22Equal(uploadMeta, meta.requestMeta(title))) ||
        !p22Equal(raw['course'], course)) {
      throw const FormatException('V2_PLAN_INTEGRITY');
    }
    final missing = p22List(raw['missing']), reused = p22List(raw['reused']);
    final remaining = {for (final f in meta.files) f['sha256']: f};
    for (final f in [...missing, ...reused].map(p22Map)) {
      if (!p22Equal(remaining.remove(f['sha256']), f)) {
        throw const FormatException('V2_PLAN_PARTITION');
      }
    }
    if (remaining.isNotEmpty ||
        (direction == 'download' &&
            reused.any((f) => !offered.contains(f['sha256'])))) {
      throw const FormatException('V2_PLAN_PARTITION');
    }
    if (missing.isEmpty) {
      if (raw['transfer'] != null) {
        throw const FormatException('V2_TRANSFER_UNEXPECTED');
      }
    } else {
      final manifest = {
        'schemaVersion': 1,
        if (direction == 'download') 'root': {...pin}..remove('closureHash'),
        'files': [
          for (final f in missing.map(p22Map))
            {
              ...f,
              'contentId': 'p22-v2-blob-${f['sha256']}',
              'revisionId': f['sha256'],
            },
        ],
      };
      if (!p22Equal(raw['transfer'], {
        'operationId': operationId,
        'direction': direction,
        if (direction == 'download') 'snapshotId': head,
        'manifest': manifest,
        'manifestHash': contentDigest(manifest),
      })) {
        throw const FormatException('V2_TRANSFER_INTEGRITY');
      }
    }
  }
  final Map<String, dynamic> raw;
  late final P22CapsuleMeta meta;
  Map<String, dynamic> get pin => p22Map(raw['pin']);
  String get operationId => raw['operationId'];
  Map<String, dynamic>? get transfer =>
      raw['transfer'] as Map<String, dynamic>?;
  Map<String, dynamic> finalize(Object? id) => {
    'operationId': operationId,
    'planHash': raw['planHash'],
    'transferReceiptId': id,
  };
}
