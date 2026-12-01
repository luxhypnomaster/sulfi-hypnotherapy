import 'package:flutter/material.dart';

import '../services/preview_player.dart';
import '../services/session_controller.dart';
import 'design.dart';
import 'course22_editor.dart';
import 'modules_screen.dart';
import 'library_screen.dart';
import 'templates_screen.dart';

class TemplatesModulesScreen extends StatelessWidget {
  const TemplatesModulesScreen({
    super.key,
    required this.controller,
    required this.player,
    this.showAudioLibrary = false,
  });
  final SessionController controller;
  final PreviewPlayer player;
  final bool showAudioLibrary;

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    child: LeatherScaffold(
      title: showAudioLibrary ? 'Конструктор программ' : 'Программы и модули',
      child: Column(
        children: [
          const TabBar(
            indicatorColor: neonLime,
            labelColor: neonLime,
            tabs: [
              Tab(text: 'Программы'),
              Tab(text: 'Модули'),
            ],
          ),
          if (controller.capsules != null)
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Flexible(
                  child: TextButton.icon(
                    onPressed: () => Navigator.push<void>(
                      context,
                      MaterialPageRoute(
                        builder: (_) => Course22Drafts(
                          controller: controller,
                        ),
                      ),
                    ),
                    icon: const Icon(Icons.playlist_add),
                    label: Text(controller.policy.clientEdition
                        ? 'Личные курсы'
                        : 'Конструктор курсов'),
                  ),
                ),
                if (controller.policy.clientEdition)
                  Flexible(
                    child: TextButton(
                      onPressed: () => Navigator.push<void>(
                        context,
                        MaterialPageRoute(
                          builder: (_) => Course22Drafts(
                            controller: controller,
                            initialPlan: true,
                          ),
                        ),
                      ),
                      child: const Text('Мои курсы'),
                    ),
                  ),
              ],
            ),
          if (showAudioLibrary)
            TextButton.icon(
              icon: const Icon(Icons.headphones),
              label: const Text('Треки и аудио'),
              onPressed: () async {
                await Navigator.push<void>(context, MaterialPageRoute(
                  builder: (_) => LibraryScreen(
                    library: controller.library,
                    controller: controller,
                    player: player,
                    onReset: () async {
                      await controller.library.reset();
                      await controller.reload();
                    },
                  ),
                ));
                await controller.reload();
              },
            ),
          const SizedBox(height: 8),
          Expanded(
            child: TabBarView(
              children: [
                TemplatesScreen(
                  controller: controller,
                  player: player,
                  embedded: true,
                ),
                ModulesScreen(
                  controller: controller,
                  player: player,
                  embedded: true,
                ),
              ],
            ),
          ),
        ],
      ),
    ),
  );
}
