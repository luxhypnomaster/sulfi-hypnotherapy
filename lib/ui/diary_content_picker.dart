import 'package:flutter/material.dart';

import '../data/content_revision_store.dart';
import '../models/content_link.dart';
import '../models/content_revision.dart';
import 'session_scope.dart';
import '../services/local_content_catalog.dart';

/// Selects a real immutable registry key, never a title/latest alias or URL.
Future<ContentLink?> pickDiaryContent(BuildContext context, {
  void Function(ContentLink, String)? onLabel,
}) async {
  if (SessionScope.maybeOf(context)
          ?.controller
          .diary
          ?.api
          ?.supportsServerIdentity ??
      false) {
    return pickPublishedDiaryContent(context, onLabel: onLabel);
  }
  final controller = SessionScope.maybeOf(context)?.controller;
  final service = controller?.capsules;
  if (controller == null || service == null) return null;
  final owner = controller.transferOwner;
  final generation = controller.diary?.api?.identityGeneration ?? 0;
  bool current() => owner == controller.transferOwner &&
      generation == (controller.diary?.api?.identityGeneration ?? 0);
  final revisions = await LocalCatalogSource.currentIndex(service);
  if (!current()) throw const FormatException('ACCOUNT_CHANGED');
  // Retain exact keys and their dependencies; no current object or file mutation.
  for (final r in revisions) {
    if (!current()) throw const FormatException('ACCOUNT_CHANGED');
    await ContentRevisionStore(service.database).put(r);
  }
  if (!current()) throw const FormatException('ACCOUNT_CHANGED');
  if (!context.mounted) return null;
  final selected = await showDialog<ContentLink>(
    context: context,
    builder: (context) => SimpleDialog(
      title: const Text('Материал из библиотеки'),
      children: [
        if (revisions.isEmpty)
          const Padding(
            padding: EdgeInsets.all(16),
            child: Text('Сначала добавьте материал в библиотеку.'),
          ),
        for (final r in revisions)
          SimpleDialogOption(
            key: ValueKey('link-${r.key.token}'),
            onPressed: () => Navigator.pop(
              context,
              ContentLink(r.key, ContentLinkAction.install),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '${r.payload['title'] ?? r.payload['name'] ?? r.key.content.id} · ${r.key.content.type.name}',
                ),
                Text(
                  '${r.key.revision} · ${r.key.digest.substring(0, 12)}',
                  style: const TextStyle(fontSize: 11),
                ),
              ],
            ),
          ),
      ],
    ),
  );
  if (!current()) throw const FormatException('ACCOUNT_CHANGED');
  if (selected != null) {
    final r = revisions.singleWhere((r) => r.key.token == selected.key.token && r.key.digest == selected.key.digest);
    onLabel?.call(selected, (r.payload['title'] ?? r.payload['name'] ?? r.key.content.id).toString());
  }
  return selected;
}

/// The resolver must return the very revision the user selected, never latest.
bool matchesDiaryCatalogReference(ContentLink link, Map card) =>
    card['logicalContentId'] == link.key.content.id &&
    card['immutableRevisionId'] == link.key.revision &&
    card['type'] == link.key.content.type.name &&
    link.key.digest == link.key.revision;

Future<ContentLink?> pickPublishedDiaryContent(BuildContext context, {
  void Function(ContentLink, String)? onLabel,
}) async {
  final controller = SessionScope.maybeOf(context)?.controller;
  if (controller == null) return null;
  final owner = controller.transferOwner;
  final generation = controller.diary?.api?.identityGeneration ?? 0;
  void check() {
    if (owner != controller.transferOwner || generation != (controller.diary?.api?.identityGeneration ?? 0)) {
      throw const FormatException('ACCOUNT_CHANGED');
    }
  }
  final api = controller.alchemistApi(authenticated: false);
  final items = <Map<String, dynamic>>[], seen = <String>{};
  String? cursor;
  do {
    final page = await api.call('catalog.list', {
      'readerView': true,
      'limit': 50,
      'cursor': ?cursor,
    });
    check();
    for (final value in page['items'] as List) {
      final card = Map<String, dynamic>.from(value);
      if (['track', 'module', 'template'].contains(card['type']) &&
          card['logicalContentId'] is String &&
          card['immutableRevisionId'] is String &&
          RegExp(r'^[a-f0-9]{64}
        items.add(card);
      }
    }
    cursor = page['nextPage'] as String?;
    if (cursor != null && (!seen.add(cursor) || seen.length > 100)) {
      throw const FormatException('Ошибка страниц каталога');
    }
  } while (cursor != null);
  if (!context.mounted) return null;
  final selected = await showDialog<Map<String, dynamic>>(
    context: context,
    builder: (context) => SimpleDialog(
      title: const Text('Материал из опубликованного каталога'),
      children: [
        if (items.isEmpty)
          const Padding(
            padding: EdgeInsets.all(16),
            child: Text(
              'Сначала опубликуйте трек, модуль или программу в каталоге.',
            ),
          ),
        for (final card in items)
          SimpleDialogOption(
            onPressed: () => Navigator.pop(context, card),
            child: Text('${card['card']['title']} · ${card['type']}'),
          ),
      ],
    ),
  );
  check();
  if (selected == null) return null;
  final revision = selected['immutableRevisionId'] as String;
  if (!RegExp(r'^[a-f0-9]{64}$').hasMatch(revision)) {
    throw const FormatException('Некорректная ревизия каталога');
  }
  final resolved = await api.call('catalog.resolveReference', {
    'logicalId': selected['logicalContentId'],
    'revisionId': revision,
    'digest': revision,
  });
  final type = ContentType.values.singleWhere(
    (t) => t.name == selected['type'],
  );
  final link = ContentLink(
    RevisionKey(
      ContentKey(type, selected['logicalContentId']),
      revision,
      revision,
    ),
    ContentLinkAction.install,
  );
  check();
  if (!matchesDiaryCatalogReference(link, resolved)) {
    throw const FormatException('CATALOG_REFERENCE_MISMATCH');
  }
  onLabel?.call(link, selected['card']['title'] as String);
  return link;
}
).hasMatch(card['immutableRevisionId']) &&
          card['card'] is Map && card['card']['title'] is String) {
        items.add(card);
      }
    }
    cursor = page['nextPage'] as String?;
    if (cursor != null && (!seen.add(cursor) || seen.length > 100)) {
      throw const FormatException('Ошибка страниц каталога');
    }
  } while (cursor != null);
  if (!context.mounted) return null;
  final selected = await showDialog<Map<String, dynamic>>(
    context: context,
    builder: (context) => SimpleDialog(
      title: const Text('Материал из опубликованного каталога'),
      children: [
        if (items.isEmpty)
          const Padding(
            padding: EdgeInsets.all(16),
            child: Text(
              'Сначала опубликуйте трек, модуль или программу в каталоге.',
            ),
          ),
        for (final card in items)
          SimpleDialogOption(
            onPressed: () => Navigator.pop(context, card),
            child: Text('${card['card']['title']} · ${card['type']}'),
          ),
      ],
    ),
  );
  if (selected == null) return null;
  final revision = selected['immutableRevisionId'] as String;
  if (!RegExp(r'^[a-f0-9]{64}$').hasMatch(revision)) {
    throw const FormatException('Некорректная ревизия каталога');
  }
  await api.call('catalog.resolveReference', {
    'logicalId': selected['logicalContentId'],
    'revisionId': revision,
    'digest': revision,
  });
  final type = ContentType.values.singleWhere(
    (t) => t.name == selected['type'],
  );
  return ContentLink(
    RevisionKey(
      ContentKey(type, selected['logicalContentId']),
      revision,
      revision,
    ),
    ContentLinkAction.install,
  );
}
