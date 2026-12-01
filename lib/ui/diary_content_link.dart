import '../services/alchemist_install.dart';

import 'package:flutter/material.dart';

import '../data/content_revision_store.dart';
import '../models/content_link.dart';
import '../models/content_revision.dart';
import '../services/local_content_catalog.dart';
import 'content_catalog_screen.dart';
import 'session_scope.dart';
import 'session_actions.dart';
import 'diary_content_picker.dart' show matchesDiaryCatalogReference;
import 'modules_screen.dart';
import 'templates_screen.dart';

class DiaryContentLink extends StatefulWidget {
  const DiaryContentLink({super.key, required this.link});
  final ContentLink link;
  @override
  State<DiaryContentLink> createState() => _DiaryContentLinkState();
}

class _DiaryContentLinkState extends State<DiaryContentLink> {
  ContentRevision? installed;
  bool checked = false, busy = false, remoteVerified = false;
  bool get strictAvailability =>
      SessionScope.maybeOf(context)?.controller.project22Enabled == true;
  String? problem;
  int refreshEpoch = 0;
  String? resolvedOwner;
  int? resolvedGeneration;
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!checked) {
      checked = true;
      refresh();
    }
  }

  @override
  void didUpdateWidget(covariant DiaryContentLink oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.link.key.token != widget.link.key.token ||
        oldWidget.link.key.digest != widget.link.key.digest) {
      installed = null;
      remoteVerified = false;
      refresh();
    }
  }

  Future<void> refresh() async {
    final scope = SessionScope.maybeOf(context);
    final service = scope?.controller.capsules;
    ContentRevision? result;
    final key = widget.link.key;
    String? error;
    var available = false;
    final account = scope?.controller.transferOwner;
    final generation = scope?.controller.diary?.api?.identityGeneration ?? 0;
    final request = ++refreshEpoch;
    final strict = scope?.controller.project22Enabled == true;
    try {
      if (service != null) {
        final r = await ContentRevisionStore(service.database).get(key);
        if (r != null &&
            await LocalCatalogSource.installedRevision(service, r)) {
          result = r;
        }
      }
      if (strict &&
          result == null &&
          const String.fromEnvironment('SULFI_ALCHEMIST_API').isNotEmpty) {
        final card = await scope!.controller.alchemistApi().call(
          'catalog.resolveReference',
          {
            'logicalId': key.content.id,
            'revisionId': key.revision,
            'digest': key.digest,
          },
        );
        available = matchesDiaryCatalogReference(widget.link, card);
      }
    } catch (_) {
      error = 'Точная ссылка недоступна или повреждена.';
    }
    if (mounted && request == refreshEpoch &&
        account == scope?.controller.transferOwner &&
        generation == (scope?.controller.diary?.api?.identityGeneration ?? 0) &&
        widget.link.key.token == key.token &&
        widget.link.key.digest == key.digest) {
      setState(() {
        installed = result;
        remoteVerified = available;
        resolvedOwner = account;
        resolvedGeneration = generation;
        problem =
            error ??
            (strict && result == null && !available
                ? 'Материал или право установки пока не подтверждены.'
                : null);
      });
    }
  }

  Future<void> openContent() async {
    final scope = SessionScope.maybeOf(context);
    if (scope == null || scope.controller.capsules == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Локальный каталог недоступен. Материал не установлен.',
          ),
        ),
      );
      return;
    }
    final controller = scope.controller;
    final owner = controller.transferOwner;
    final generation = controller.diary?.api?.identityGeneration ?? 0;
    final link = widget.link;
    bool sameIdentity() => mounted &&
        owner == controller.transferOwner &&
        generation == (controller.diary?.api?.identityGeneration ?? 0) &&
        link.key.token == widget.link.key.token &&
        link.key.digest == widget.link.key.digest;
    void check() {
      if (!sameIdentity()) throw const FormatException('ACCOUNT_CHANGED');
    }
    setState(() => busy = true);
    await showActionError(context, () async {
      if (resolvedOwner != owner || resolvedGeneration != generation) {
        await refresh();
      }
      check();
      if (resolvedOwner != owner || resolvedGeneration != generation) {
        throw const FormatException('ACCOUNT_CHANGED');
      }
      if (strictAvailability && installed == null && !remoteVerified) {
        throw const FormatException('Право установки не подтверждено');
      }
      final r = installed;
      if (r != null &&
          !await LocalCatalogSource.installedRevision(controller.capsules!, r)) {
        await refresh();
        throw const FormatException('Редакция изменилась. Выберите материал заново.');
      }
      check();
      if (r != null && r.key.content.type == ContentType.track) {
        final asset = scope.controller.asset(r.key.content.id);
        if (asset != null) {
          await scope.player.toggle(
            asset,
            scope.controller.library.fileFor(asset),
          );
        }
        return;
      }
      if (r != null) {
        if (!mounted) return;
        await Navigator.push<void>(
          context,
          MaterialPageRoute(
            builder: (_) => r.key.content.type == ContentType.module
                ? ModulesScreen(
                    controller: scope.controller,
                    player: scope.player,
                  )
                : TemplatesScreen(
                    controller: controller,
                    player: scope.player,
                  ),
          ),
        );
        return;
      }
      if (const String.fromEnvironment('SULFI_ALCHEMIST_API').isNotEmpty) {
        final c = scope.controller,
            api = c.alchemistApi(authenticated: strictAvailability),
            key = widget.link.key;
        final card = await api.call('catalog.resolveReference', {
          'logicalId': key.content.id,
          'revisionId': key.revision,
          'digest': key.digest,
        });
        check();
        if (!matchesDiaryCatalogReference(link, card)) {
          throw const FormatException('CATALOG_REFERENCE_MISMATCH');
        }
        if (!mounted) return;
        final accepted = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: Text(card['card']['title']),
            content: Text(
              'Установить точную ревизию ${key.revision.substring(0, 8)}? Недостающие файлы будут скачаны после подтверждения.',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Отмена'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Установить'),
              ),
            ],
          ),
        );
        if (accepted == true) {
          check();
          await AlchemistInstall(c.capsules!, api).install(card, interrupted: () => !sameIdentity());
          check();
          await c.reload();
          if (mounted) await refresh();
        }
        return;
      }
      // Opening the local selector is not installing anything. It will require
      // the exact requested key and report a missing source explicitly.
      if (!mounted) return;
      await Navigator.push<void>(
        context,
        MaterialPageRoute(
          builder: (_) => ContentCatalogScreen(
            controller: controller,
            player: scope.player,
            requested: widget.link.key,
          ),
        ),
      );
      if (mounted) await refresh();
    });
    if (mounted) setState(() => busy = false);
  }

  @override
  Widget build(BuildContext context) => ListTile(
    key: ValueKey('diary-content-${widget.link.key.token}'),
    leading: const Icon(Icons.inventory_2_outlined),
    title: Text(
      installed?.payload['title'] ??
          installed?.payload['name'] ??
          'Материал: ${widget.link.key.content.id}',
    ),
    subtitle: Text(
      problem ??
          (installed == null
              ? (const String.fromEnvironment('SULFI_ALCHEMIST_API').isEmpty
                    ? 'Точная ревизия. Для установки нужен локальный пакет.'
                    : 'Точная ревизия. Доступна выборочная установка с сервера.')
              : 'Установлено · точная ревизия'),
    ),
    trailing: strictAvailability && installed == null && !remoteVerified
        ? null
        : TextButton(
            onPressed: busy ? null : openContent,
            child: Text(
              installed == null ? 'Посмотреть / установить' : 'Открыть',
            ),
          ),
  );
}
