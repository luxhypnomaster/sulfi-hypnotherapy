import 'dart:convert';

import '../models/content_revision.dart';

final _id = RegExp(r'^[A-Za-z0-9_-]{1,128}$');
final _sha = RegExp(r'^[a-f0-9]{64}$');
bool _validId(Object? v) => v is String && _id.hasMatch(v);
bool _validSha(Object? v) => v is String && _sha.hasMatch(v);
bool _text(Object? v, int max) => v is String && v.length <= max &&
    v == v.trim() && !RegExp(r'[\x00-\x1f\x7f]').hasMatch(v);

Map<String, dynamic> p22MetadataFields(Map item, {bool defaults = false}) {
  final m = <String, dynamic>{
    'authorDisplayName': defaults && !item.containsKey('authorDisplayName')
        ? '' : item['authorDisplayName'],
    'categoryIds': defaults && !item.containsKey('categoryIds') ? <String>[] : item['categoryIds'],
    'tags': defaults && !item.containsKey('tags') ? <String>[] : item['tags'],
    'language': item['language'],
  };
  if (!defaults && (!item.containsKey('language') || item.length != 4)) {
    throw const FormatException('P22_METADATA_FIELDS');
  }
  bool list(Object? value, bool Function(Object?) valid) =>
      value is List && value.length <= 32 &&
      value.every(valid) && value.toSet().length == value.length;
  final lang = m['language'];
  if (!_text(m['authorDisplayName'], 160) ||
      !list(m['categoryIds'], _validId) ||
      !list(m['tags'], (v) => _text(v, 64) && (v as String).isNotEmpty) ||
      (lang != null && (lang is! String || lang.length > 35 ||
       !RegExp(r'^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$').hasMatch(lang)))) {
    throw const FormatException('P22_METADATA_FIELDS');
  }
  return {
    ...m,
    'categoryIds': List<String>.unmodifiable(m['categoryIds'] as List),
    'tags': List<String>.unmodifiable(m['tags'] as List),
  };
}

class P22MetadataEdit {
  P22MetadataEdit({required this.contentId, required this.revisionId,
    required this.sha256, required this.expectedCatalogRevision,
    required this.expectedMetadataRevisionId, required Map metadata})
      : metadata = Map.unmodifiable(p22MetadataFields(metadata)) {
    if (!_validId(contentId) || !_validId(revisionId) || !_validSha(sha256) ||
        expectedCatalogRevision < 1 ||
        (expectedMetadataRevisionId != null && !_validSha(expectedMetadataRevisionId))) {
      throw const FormatException('P22_METADATA_TARGET');
    }
  }

  final String contentId, revisionId, sha256;
  final int expectedCatalogRevision;
  final String? expectedMetadataRevisionId;
  final Map<String, dynamic> metadata;
  static const scope = 'client:public';

  factory P22MetadataEdit.fromItem(Map item, int catalogRevision, Map metadata) =>
      P22MetadataEdit(contentId: item['contentId'] as String,
        revisionId: item['revisionId'] as String, sha256: item['sha256'] as String,
        expectedCatalogRevision: catalogRevision,
        expectedMetadataRevisionId: item['metadataRevisionId'] as String?,
        metadata: metadata);

  Map<String, dynamic> get body => {
    'scope': scope, 'contentId': contentId, 'revisionId': revisionId,
    'expectedCatalogRevision': expectedCatalogRevision,
    'expectedMetadataRevisionId': expectedMetadataRevisionId,
    'metadata': metadata,
  };
  String get metadataRevisionId => contentDigest({
    'scope': scope, 'contentId': contentId, 'revisionId': revisionId,
    'metadata': metadata,
  });

  String validatePreview(Map raw) {
    final id = raw['previewId'], preview = raw['preview'];
    if (!_validSha(id) || preview is! Map ||
        canonicalContent(preview) != canonicalContent({
          ...body, 'sha256': sha256, 'metadataRevisionId': metadataRevisionId,
        })) {
      throw const FormatException('P22_METADATA_PREVIEW');
    }
    return id as String;
  }
}

class P22MetadataIntent {
  P22MetadataIntent(this.edit, this.previewId, this.requestId) {
    if (!_validSha(previewId) || !_validId(requestId)) {
      throw const FormatException('P22_METADATA_INTENT');
    }
  }
  final P22MetadataEdit edit;
  final String previewId, requestId;
  Map<String, dynamic> get body => {...edit.body, 'previewId': previewId, 'requestId': requestId};

  String encode() => canonicalContent({'body': body, 'sha256': edit.sha256});
  factory P22MetadataIntent.decode(String encoded) {
    final raw = jsonDecode(encoded);
    final b = raw['body'] as Map;
    if (b['scope'] != P22MetadataEdit.scope) {
      throw const FormatException('P22_METADATA_INTENT');
    }
    final result = P22MetadataIntent(P22MetadataEdit(
      contentId: b['contentId'] as String, revisionId: b['revisionId'] as String,
      sha256: raw['sha256'] as String, expectedCatalogRevision: b['expectedCatalogRevision'] as int,
      expectedMetadataRevisionId: b['expectedMetadataRevisionId'] as String?,
      metadata: b['metadata'] as Map), b['previewId'] as String, b['requestId'] as String);
    if (result.encode() != encoded) {
      throw const FormatException('P22_METADATA_INTENT');
    }
    return result;
  }

  Map<String, dynamic> validateReceipt(Map raw) {
    final head = raw['head'];
    if (raw['source'] != 'authoritative-sql' ||
        raw['requestId'] != requestId || raw['contentId'] != edit.contentId ||
        raw['revisionId'] != edit.revisionId ||
        raw['metadataRevisionId'] != edit.metadataRevisionId ||
        head is! Map || head['scope'] != P22MetadataEdit.scope ||
        head['schemaVersion'] != 1 || !_validSha(head['snapshotHash']) ||
        head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
        head['catalogRevision'] is! int ||
        (head['catalogRevision'] as int) < edit.expectedCatalogRevision ||
        (head['catalogRevision'] as int) > edit.expectedCatalogRevision + 1) {
      throw const FormatException('P22_METADATA_RECEIPT');
    }
    return Map<String, dynamic>.from(head);
  }

  bool matchesItem(Map item) =>
      item['contentId'] == edit.contentId && item['revisionId'] == edit.revisionId &&
      item['sha256'] == edit.sha256 && item['metadataRevisionId'] == edit.metadataRevisionId &&
      canonicalContent(p22MetadataFields(item, defaults: true)) == canonicalContent(edit.metadata);
}
