import 'package:flutter/material.dart';

import '../services/preview_player.dart';
import '../services/session_controller.dart';
import 'alchemist_store_screen.dart';
import 'course22_editor.dart';
import 'design.dart';
import 'session_actions.dart';
import 'templates_modules_screen.dart';

/// Official catalogue navigation only. Personal materials stay in "Моё".
/// The existing catalogue/transfer contracts remain authoritative.
class ProductLibraryScreen extends StatelessWidget {
  const ProductLibraryScreen({
    super.key,
    required this.controller,
    required this.player,
    this.initialProgramTab = false,
  });
  final SessionController controller;
  final PreviewPlayer player;
  final bool initialProgramTab;

  Future<void> open(BuildContext context, String kind) async {
    await Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) =>
            AlchemistStoreScreen(controller: controller, productKind: kind),
      ),
    );
    await controller.reload();
  }

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    initialIndex: initialProgramTab ? 1 : 0,
    child: LeatherScaffold(
      title: 'Библиотека',
      child: Column(
        children: [
          const TabBar(tabs: [Tab(text: 'Курсы'), Tab(text: 'Программы')]),
          Expanded(
            child: TabBarView(
              children: [
                ListView(
                  children: [
                    ListTile(
                      key: const Key('product-library-official-courses'),
                      leading: const Icon(Icons.cloud_outlined),
                      title: const Text('Официальные курсы'),
                      subtitle: const Text('Каталог доступных курсов'),
                      onTap: () => open(context, 'course'),
                    ),
                  ],
                ),
                ListView(
                  children: [
                    ListTile(
                      key: const Key('product-library-official-programs'),
                      leading: const Icon(Icons.cloud_outlined),
                      title: const Text('Официальные программы'),
                      onTap: () => open(context, 'template'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}

/// Personal navigation over the existing local stores. No new content type,
/// account state, catalogue entitlement, or installation record is introduced.
class PersonalLibraryScreen extends StatelessWidget {
  const PersonalLibraryScreen({
    super.key,
    required this.controller,
    required this.player,
  });
  final SessionController controller;
  final PreviewPlayer player;

  Future<void> open(BuildContext context, Widget page) async {
    await Navigator.push<void>(context, MaterialPageRoute(builder: (_) => page));
    await controller.reload();
  }

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    child: LeatherScaffold(
      title: 'Моё',
      child: Column(
        children: [
          const TabBar(tabs: [Tab(text: 'Курсы'), Tab(text: 'Программы')]),
          Expanded(
            child: TabBarView(
              children: [
                Course22Drafts(
                  controller: controller,
                  personal: true,
                  initialPlan: true,
                  libraryView: true,
                  onAddCourse: (context) => open(
                    context,
                    ProductLibraryScreen(controller: controller, player: player),
                  ),
                ),
                _Programs(controller: controller),
              ],
            ),
          ),
          TextButton.icon(
            key: const Key('product-library-constructor'),
            onPressed: () => open(
              context,
              TemplatesModulesScreen(
                controller: controller,
                player: player,
                showAudioLibrary: true,
              ),
            ),
            icon: const Icon(Icons.build_outlined),
            label: const Text('Режим конструктора'),
          ),
        ],
      ),
    ),
  );
}

class _Programs extends StatelessWidget {
  const _Programs({required this.controller});
  final SessionController controller;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: controller,
    builder: (context, _) => ListView(
      children: [
        const Padding(
          padding: EdgeInsets.all(8),
          child: Text('Программы на устройстве'),
        ),
        if (controller.templates.isEmpty)
          const ListTile(title: Text('Локальных программ пока нет')),
        for (final template in controller.templates)
          ListTile(
            key: ValueKey('product-program-${template.id}'),
            title: Text(template.name),
            subtitle: Text([
              if (template.description.isNotEmpty) template.description,
              controller.policy.isCatalogOriginal('template', template.id)
                  ? 'Официальная'
                  : template.parentRevision != null
                  ? 'Изменено'
                  : 'Моя',
              'На устройстве · ${template.plan.steps.length} элементов',
            ].join('\n')),
            onTap: () => showActionError(context, () async {
              final accepted = await loadTemplateSafely(context, controller, template);
              if (accepted && context.mounted) Navigator.pop(context);
            }),
          ),
      ],
    ),
  );
}
