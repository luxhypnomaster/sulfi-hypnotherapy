import 'package:flutter/material.dart';

import '../services/diary_controller.dart';
import 'diary_screen.dart';
import 'design.dart';
import 'vitrine_settings_screen.dart';
import 'admin22_screen.dart';
import 'session_scope.dart';

enum ManagementSignal {
  healthy(Color(0xFF92E6AB), 'Актуальные данные'),
  unknown(Color(0xFFFFD44D), 'Данные устарели или недоступны'),
  problem(Color(0xFFFF6161), 'Есть подтверждённая проблема');

  const ManagementSignal(this.color, this.label);
  final Color color;
  final String label;

  static ManagementSignal fromOverview(Map? overview, DateTime now, {bool stale = false,
      bool p22Problem = false, bool? p22OverviewFresh}) {
    if (p22Problem) return problem;
    // P22 has its own authorized, persisted success timestamp. Do not mix it
    // with an unrelated experimental/legacy overview or require all providers
    // to return data before showing that the common overview was refreshed.
    if (p22OverviewFresh != null) return p22OverviewFresh ? healthy : unknown;
    final sections = overview?['sections'];
    if (sections is! List) return unknown;
    if (sections.any((section) => section is Map && adminKnownProblem22(section))) {
      return problem;
    }
    if (stale || !adminOverviewFresh22(overview, now) || sections.length != 7) {
      return unknown;
    }
    return admin22Sections.every((item) =>
        adminApprovedState22(item.$1, adminSection22(overview, item.$1), stale: false) == 'healthy')
        ? healthy
        : unknown;
  }
}

/// The tab is attached to the board edge; it occupies no session content row.
class DiaryHomeBoard extends StatelessWidget {
  const DiaryHomeBoard({
    super.key,
    required this.child,
    this.diary,
    this.management,
    this.managementSignal = ManagementSignal.unknown,
  });
  final Widget child;
  final DiaryController? diary;
  final DiaryController? management;
  final ManagementSignal managementSignal;
  @override
  Widget build(BuildContext context) => Stack(
    clipBehavior: Clip.none,
    fit: StackFit.expand,
    children: [
      if (management != null && management!.policy?.clientEdition != true)
        Positioned(
          top: 0,
          right: 20,
          width: 135,
          height: 42,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: const Color(0xFF17152A),
              border: Border.all(color: managementSignal.color),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: Center(
                child: Text(
                  'Управление',
                  style: TextStyle(
                    color: managementSignal.color,
                    fontStyle: FontStyle.italic,
                  ),
                ),
              ),
            ),
          ),
        ),
      if (diary != null)
        Positioned(
          top: 0,
          left: 26,
          child: Container(
            width: 112,
            height: 42,
            padding: const EdgeInsets.only(top: 2, bottom: 16),
            decoration: BoxDecoration(
              color: const Color(0xFF101500),
              border: Border.all(color: neonLime),
              borderRadius: BorderRadius.circular(14),
              boxShadow: [
                BoxShadow(
                  color: neonLime.withValues(alpha: .35),
                  blurRadius: 9,
                ),
              ],
            ),
            child: const FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(
                children: [
                  Icon(Icons.edit_outlined, color: neonLime, size: 17),
                  SizedBox(width: 4),
                  Text(
                    'Дневник',
                    style: TextStyle(
                      color: neonLime,
                      fontStyle: FontStyle.italic,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      Positioned.fill(
        top: 20,
        child: DecoratedBox(
          key: const Key('home-board-frame'),
          decoration: const BoxDecoration(
            image: DecorationImage(
              image: AssetImage('assets/art/leather_board.png'),
              fit: BoxFit.fill,
            ),
          ),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 28, 17, 15),
            child: child,
          ),
        ),
      ),
      if (diary != null)
        Positioned(
          top: 0,
          left: 26,
          width: 112,
          height: 48,
          child: ListenableBuilder(
            listenable: diary!,
            builder: (context, _) {
              return Semantics(
                label: 'Дневник',
                button: true,
                excludeSemantics: true,
                child: GestureDetector(
                  key: const Key('home-diary'),
                  behavior: HitTestBehavior.translucent,
                  onTap: () async {
                    // Evaluate at tap time: the active publication/account may
                    // have changed since the last frame. Do not advance rotation.
                    final current = diary!.authorWorkspace
                        ? null
                        : diary!.relevantHomeEntry;
                    await Navigator.push<void>(
                      context,
                      MaterialPageRoute(
                        builder: (_) => current == null
                            ? DiaryScreen(diary: diary!)
                            : DiaryReader(entry: current, diary: diary!),
                      ),
                    );
                  },
                  child: const SizedBox.expand(),
                ),
              );
            },
          ),
        ),
      if (management != null && management!.policy?.clientEdition != true)
        Positioned(
          top: 0,
          right: 20,
          width: 135,
          height: 48,
          child: Semantics(
            button: true,
            label: 'Управление. ${managementSignal.label}',
            child: GestureDetector(
              key: const Key('home-management'),
              behavior: HitTestBehavior.translucent,
              onTap: () => Navigator.push<void>(
                context,
                MaterialPageRoute(
                  builder: (_) => SessionScope.maybeOf(context) == null
                      ? PublicationsVitrineScreen(diary: management!)
                      : Admin22Screen(
                          controller: SessionScope.maybeOf(context)!.controller,
                        ),
                ),
              ),
              child: const SizedBox.expand(),
            ),
          ),
        ),
    ],
  );
}

class DiaryHomeMessage extends StatelessWidget {
  const DiaryHomeMessage({super.key, required this.diary});
  final DiaryController diary;
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: diary,
    builder: (_, _) {
      final current = diary.currentEntry;
      return current == null
          ? const SizedBox.shrink()
          : Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Text(
                current.message,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, color: neonPink),
              ),
            );
    },
  );
}
