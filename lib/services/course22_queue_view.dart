import '../models/ratings22.dart';

/// Local queue projection, not an entitlement or installation receipt.
/// Byte progress and unrelated work cannot trigger an expensive file scan.
class Course22QueueView {
  Course22QueueView({
    required Iterable<dynamic> programs,
    required Iterable<Map<String, dynamic>> rows,
    required String? owner,
  }) {
    if (owner == null) return;
    for (final raw in programs) {
      if (raw is! Map) continue;
      final id = raw['contentId'], revision = raw['revisionId'];
      if (id is! String || revision is! String) continue;
      for (final row in rows) {
        if (row['ownerBinding'] != owner) continue;
        final download = row['download'], work = row['_work'];
        if (download is! Map || work is! Map) continue;
        final card = download['card'];
        // P22 package selection is a wake-up signal only. Its receipt and
        // entitlement must be verified by the actual install/access path.
        final selected = download['capsuleSelection'];
        final course = download['course'];
        final matches = download['kind'] == 'p22FilesV2' && course is Map &&
            course['pin']?['revisionId'] == revision && course['pin']?['sha256'] == raw['sha256'] ||
            download['kind'] == 'install' &&
                card is Map &&
                card['logicalContentId'] == id &&
                card['immutableRevisionId'] == revision ||
            download['kind'] == 'p22Package' &&
                download['command'] is Map &&
                download['command']['direction'] == 'download' &&
                selected is List &&
                selected.any((key) =>
                    key is Map &&
                    key['type'] == 'template' &&
                    key['logicalId'] == id &&
                    key['revision'] == revision);
        if (!matches) continue;
        final phase = work['phase'];
        final active = const ['queued', 'running', 'preparing', 'pausing']
            .contains(phase);
        if (active) downloading.add(id);
        final installed = phase == 'complete' || work['stage'] == 'installed';
        // Installation may be committed before the final queue phase.
        final state = installed ? 'installed' : active ? 'active' : 'idle';
        final key = digest22([id, revision, row['_name'], work['revision']]);
        _states[key] = state;
      }
    }
  }

  final Set<String> downloading = {};
  final Map<String, String> _states = {};
  String get fingerprint => digest22(_states);
}
