import 'dart:convert';

import 'package:sqflite/sqflite.dart';

import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'p22_catalog_metadata.dart';
import 'p22_staging_client.dart';

typedef P22BatchRpc = Future<Map<String, dynamic>> Function(Map<String, dynamic>);
typedef P22BatchCompletion = ({P22MetadataCatalog catalog, bool matchesReadback});
const p22BatchFields = {'authorDisplayName', 'categoryIds', 'tags', 'language'};
final _sha = RegExp(r'^[a-f0-9]{64}$');
final _id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
bool _validSha(Object? value) => value is String && _sha.hasMatch(value);
bool _same(Object? a, Object? b) => canonicalContent(a) == canonicalContent(b);

class P22MetadataBatch {
  P22MetadataBatch(this.snapshotId, Iterable<P22MetadataEdit> edits)
      : edits = List.unmodifiable(edits.toList()..sort((a,b) => a.contentId.compareTo(b.contentId))) {
    if (!RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(snapshotId) ||
        this.edits.isEmpty || this.edits.length > 20 ||
        this.edits.map((e) => e.contentId).toSet().length != this.edits.length ||
        this.edits.any((e) => e.expectedCatalogRevision != revision)) {
      throw const FormatException('P22_METADATA_BATCH');
    }
  }

  factory P22MetadataBatch.fromSelection(P22MetadataCatalog catalog,
      Set<String> selected, Map<String, dynamic> patch) {
    if (patch.isEmpty || patch.keys.any((key) => !p22BatchFields.contains(key)) ||
        selected.isEmpty || selected.length > 20) {
      throw const FormatException('P22_METADATA_BATCH_SELECTION');
    }
    final items = catalog.items.where((item) => selected.contains(item['contentId'])).toList();
    if (items.length != selected.length) throw const FormatException('P22_METADATA_BATCH_SELECTION');
    return P22MetadataBatch(catalog.head['snapshotId'] as String,
      items.map((item) => P22MetadataEdit.fromItem(item,
        catalog.head['catalogRevision'] as int,
        {...p22MetadataFields(item, defaults: true), ...patch})));
  }

  final String snapshotId;
  final List<P22MetadataEdit> edits;
  int get revision => edits.first.expectedCatalogRevision;

  Map<String, dynamic> _target(P22MetadataEdit e) => {
    'contentId': e.contentId, 'revisionId': e.revisionId,
    'expectedMetadataRevisionId': e.expectedMetadataRevisionId,
    'metadata': e.metadata,
  };
  List<Map<String, dynamic>> get projected => [
    for (final e in edits) {..._target(e), 'sha256': e.sha256,
      'metadataRevisionId': e.metadataRevisionId,
      'changed': e.expectedMetadataRevisionId != e.metadataRevisionId},
  ];
  bool get changed => edits.any((e) => e.expectedMetadataRevisionId != e.metadataRevisionId);
  Map<String, dynamic> get body => {
    'scope': P22MetadataEdit.scope, 'expectedCatalogRevision': revision,
    'targets': edits.map(_target).toList(),
  };
  String validatePreview(Map raw) {
    final id = raw['previewId'];
    if (raw['source'] != 'authoritative-sql' || !_validSha(id) ||
        !_same(raw['preview'], {...body, 'snapshotId': snapshotId, 'targets': projected})) {
      throw const FormatException('P22_METADATA_BATCH_PREVIEW');
    }
    return id as String;
  }
}

class P22MetadataBatchIntent {
  P22MetadataBatchIntent(this.batch, this.previewId, this.requestId) {
    if (!_validSha(previewId) || !_id.hasMatch(requestId)) {
      throw const FormatException('P22_METADATA_BATCH_INTENT');
    }
  }
  final P22MetadataBatch batch;
  final String previewId, requestId;
  Map<String, dynamic> get body => {...batch.body, 'previewId': previewId, 'requestId': requestId};
  String encode() => canonicalContent({'body': body, 'snapshotId': batch.snapshotId,
    'sha256': batch.edits.map((e) => e.sha256).toList()});
  factory P22MetadataBatchIntent.decode(String encoded) {
    final raw = jsonDecode(encoded) as Map;
    final b = raw['body'] as Map;
    final targets = b['targets'] as List;
    final hashes = raw['sha256'] as List;
    if (b['scope'] != P22MetadataEdit.scope || hashes.length != targets.length) {
      throw const FormatException('P22_METADATA_BATCH_INTENT');
    }
    final edits = <P22MetadataEdit>[
      for (var i = 0; i < targets.length; i++) P22MetadataEdit(
        contentId: targets[i]['contentId'] as String,
        revisionId: targets[i]['revisionId'] as String,
        sha256: hashes[i] as String,
        expectedCatalogRevision: b['expectedCatalogRevision'] as int,
        expectedMetadataRevisionId: targets[i]['expectedMetadataRevisionId'] as String?,
        metadata: targets[i]['metadata'] as Map),
    ];
    final intent = P22MetadataBatchIntent(P22MetadataBatch(raw['snapshotId'] as String, edits),
      b['previewId'] as String, b['requestId'] as String);
    if (intent.encode() != encoded) throw const FormatException('P22_METADATA_BATCH_INTENT');
    return intent;
  }
  Map<String, dynamic> validateReceipt(Map raw) {
    final head = raw['head'], receipt = raw['receiptId'];
    if (raw['source'] != 'authoritative-sql' || raw['requestId'] != requestId ||
        receipt is! String || !RegExp(r'^catalog-metadata-batch:[a-f0-9]{64}$').hasMatch(receipt) ||
        !_same(raw['targets'], batch.projected) ||
        head is! Map || head['schemaVersion'] != 1 || head['scope'] != P22MetadataEdit.scope ||
        !_validSha(head['snapshotHash']) || head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
        head['catalogRevision'] != batch.revision + (batch.changed ? 1 : 0) ||
        (!batch.changed && head['snapshotId'] != batch.snapshotId)) {
      throw const FormatException('P22_METADATA_BATCH_RECEIPT');
    }
    return Map<String, dynamic>.from(head);
  }

  bool matchesReadback(P22MetadataCatalog catalog) => batch.edits.every((e) =>
    catalog.items.any((item) => item['contentId'] == e.contentId &&
      item['revisionId'] == e.revisionId && item['sha256'] == e.sha256 &&
      item['metadataRevisionId'] == e.metadataRevisionId &&
      _same(p22MetadataFields(item, defaults: true), e.metadata)));
}

/// Uses the existing P22 client's database, identity and authorized RPC.
/// Callback binding is deliberately reserved for the combined K4 checkpoint.
/// A durable per-account journal excludes single edits; UI serializes both modes.
class P22MetadataBatchService {
  P22MetadataBatchService(this.client, {required this.previewRpc, required this.applyRpc,
    required this.allowed});
  final P22StagingClient client;
  final P22BatchRpc previewRpc, applyRpc;
  final bool Function() allowed;
  bool _busy = false;

  (String, int) _binding() {
    final owner = client.owner();
    if (!allowed() || owner == null || owner == 'public') {
      throw AlchemistFailure.server(403, 'PUBLISH_DENIED');
    }
    return (owner, client.epoch());
  }
  void _check((String, int) binding) {
    if (!allowed() || (client.owner(), client.epoch()) != binding) {
      throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }
  }
  String _key((String, int) binding) =>
      'p22-metadata-batch-command:${contentDigest([P22StagingClient.host, binding.$1])}';
  String _singleKey((String, int) binding) =>
      'p22-metadata-command:${contentDigest([P22StagingClient.host, binding.$1])}';

  Future<P22MetadataBatchIntent?> pending() async {
    final binding = _binding();
    final rows = await client.db.query('app_settings', where: 'name=?', whereArgs: [_key(binding)]);
    _check(binding);
    return rows.isEmpty ? null : P22MetadataBatchIntent.decode(rows.single['value'] as String);
  }

  Future<String> preview(P22MetadataBatch batch) async {
    final binding = _binding();
    if (await pending() != null || await client.pendingMetadataEdit() != null) {
      throw const FormatException('P22_METADATA_PENDING');
    }
    _check(binding);
    final raw = await previewRpc(batch.body);
    _check(binding);
    return batch.validatePreview(raw);
  }

  Future<void> _remove((String, int) binding, String encoded) async {
    await client.db.transaction((tx) async {
      _check(binding);
      final count = await tx.delete('app_settings', where: 'name=? AND value=?',
        whereArgs: [_key(binding), encoded]);
      if (count != 1) throw const FormatException('P22_METADATA_BATCH_PENDING');
      _check(binding);
    });
    _check(binding);
  }

  Future<P22BatchCompletion> apply(P22MetadataBatchIntent intent) async {
    if (_busy) throw const FormatException('P22_METADATA_BATCH_BUSY');
    final binding = _binding(), encoded = intent.encode();
    _busy = true;
    try {
      await client.db.transaction((tx) async {
        _check(binding);
        if ((await tx.query('app_settings', where: 'name=?',
          whereArgs: [_singleKey(binding)])).isNotEmpty) {
          throw const FormatException('P22_METADATA_PENDING');
        }
        final rows = await tx.query('app_settings', where: 'name=?', whereArgs: [_key(binding)]);
        if (rows.isEmpty) {
          await tx.insert('app_settings', {'name': _key(binding), 'value': encoded});
        } else if (rows.single['value'] != encoded) {
          throw const FormatException('P22_METADATA_BATCH_PENDING');
        }
        _check(binding);
      });
      _check(binding);
      final Map<String, dynamic> raw;
      try {
        raw = await applyRpc(intent.body);
      } on AlchemistFailure catch (failure) {
        if (failure.status == 409 && const {
          'REVISION_CONFLICT', 'CATALOG_REVISION_NOT_CURRENT',
          'METADATA_REVISION_CONFLICT', 'METADATA_PREVIEW_CHANGED',
        }.contains(failure.code)) {
          await _remove(binding, encoded);
        }
        rethrow;
      }
      _check(binding);
      final committed = intent.validateReceipt(raw);
      final current = await client.metadataCatalog();
      _check(binding);
      final at = current.head['catalogRevision'] as int;
      final committedAt = committed['catalogRevision'] as int;
      if (at < committedAt || (at == committedAt &&
          current.head['snapshotId'] != committed['snapshotId'])) {
        throw const FormatException('P22_METADATA_BATCH_READBACK');
      }
      final matches = intent.matchesReadback(current);
      if (at == committedAt && !matches) throw const FormatException('P22_METADATA_BATCH_READBACK');
      await _remove(binding, encoded);
      return (catalog: current, matchesReadback: matches);
    } finally {
      _busy = false;
    }
  }
}
