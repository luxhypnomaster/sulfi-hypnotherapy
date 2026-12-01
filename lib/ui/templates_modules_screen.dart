import 'package:flutter/material.dart';

import '../services/preview_player.dart';
import '../services/session_controller.dart';
import 'design.dart';
import 'course22_editor.dart';
import 'modules_screen.dart';
import 'templates_screen.dart';

class TemplatesModulesScreen extends StatelessWidget {
  const TemplatesModulesScreen({
    super.key,
    required this.controller,
    required this.player,
  });
  final SessionController controller;
  final PreviewPlayer player;

  @override
  Widget build(BuildContext context) => DefaultTabController(
    length: 2,
    child: LeatherScaffold(
      title: 'Программы и модули',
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
            TextButton.icon(
              onPressed: () => Navigator.push<void>(
                context,
                MaterialPageRoute(
                  builder: (_) => Course22Drafts(
                    controller: controller,
                    personal: true,
                  ),
                ),
              ),
              icon: const Icon(Icons.playlist_add),
              label: const Text('Личные курсы'),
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
