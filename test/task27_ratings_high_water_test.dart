import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/models/ratings22.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';
import 'package:sulfi_hypnotherapy/services/metadata_gateway.dart';
import 'package:sulfi_hypnotherapy/services/project22_runtime.dart';

import 'support/task15_fixture.dart';

class _Rpc implements MetadataRpc {
  _Rpc(this.revision, this.marker);
  final int revision;
  final String marker;
  final snapshotStarted = Completer<void>();
  Completer<void>? pause;
  final headStarted = Completer<void>();
  Completer<void>? headPause;
  Map<String, dynamic> get snapshot => {
    'schemaVersion': 22,
    'scope': 'ratings:public',
    'ratingsRevision': revision,
    'policyHash': 'policy-fixture',
    'marker': marker,
    'items': [],
  };

  @override
  Future<Map<String, dynamic>> call(
    String op,
    Map<String, dynamic> parameters,
  ) async {
    switch (op) {
      case 'project.capabilities':
        return {
          'contract': 'alchemic.project22/1',
          'schemaVersion': 22,
          'canonical': 'sorted-json-milli-v1',
          'nonce': parameters['nonce'],
          'principalBinding': 'owner-fixture',
          'scope': 'client:public',
          'expiresAt': DateTime.now()
              .add(const Duration(minutes: 1))
              .millisecondsSinceEpoch,
        };
      case 'ratings.head':
        final pending = headPause;
        if (pending != null) {
          headPause = null;
          headStarted.complete();
          await pending.future;
        }
        final head = Map<String, dynamic>.of(snapshot)..remove('items');
        return {
          'head': {...head, 'ratingsSnapshotHash': digest22(snapshot)},
        };
      case 'ratings.snapshot':
        snapshotStarted.complete();
        await pause?.future;
        return snapshot;
      default:
        throw StateError(op);
    }
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('27 concurrent ratings cannot lower durable revision or accept reused revision with other hashes', () async {
    final f = await Fixture15.open();
    final runtimes = <Project22Runtime>[];
    Project22Runtime runtime(_Rpc rpc) {
      final p = Project22Runtime(
        db: f.db,
        rpc: rpc,
        owner: () => 'owner-fixture',
        epoch: () => 1,
        scope: 'client:public',
      );
      runtimes.add(p);
      return p;
    }

    final row = {
      'ownerBinding': 'owner-fixture',
      'download': {'scope': 'client:public'},
    };
    Future<void> apply(Project22Runtime p) => p.execute(row, () => false);
    try {
      final first = _Rpc(1, 'old')..pause = Completer<void>();
      final oldReader = runtime(first);
      final delayed = apply(oldReader);
      await first.snapshotStarted.future;
      await apply(runtime(_Rpc(2, 'new')));
      first.pause!.complete();
      await delayed;
      expect(oldReader.ratings!['head']['ratingsRevision'], 2);
      await expectLater(
        apply(runtime(_Rpc(2, 'conflict'))),
        throwsA(
          isA<FormatException>().having(
            (e) => e.message,
            'code',
            'RATINGS_REVISION_CONFLICT',
          ),
        ),
      );
      final restored = runtime(_Rpc(2, 'new'));
      await restored.restore();
      expect(restored.ratings!['snapshot']['marker'], 'new');
    } finally {
      for (final p in runtimes) {
        p.dispose();
      }
      await f.close();
    }
  });

  test('late denial from an expired identity generation cannot invalidate the current session', () async {
    final f = await Fixture15.open();
    var generation = 1;
    final rpc = _Rpc(1, 'current');
    final p = Project22Runtime(
      db: f.db,
      rpc: rpc,
      owner: () => 'owner-fixture',
      epoch: () => generation,
      scope: 'client:public',
    );
    try {
      final blocker = Completer<void>();
      rpc.headPause = blocker;
      final old = p.execute({
        'ownerBinding': 'owner-fixture',
        'download': {'scope': 'client:public'},
      }, () => false);
      final denied = expectLater(old, throwsA(isA<AlchemistFailure>()));
      await rpc.headStarted.future;
      generation++;
      p.identityChanged();
      expect(await p.negotiate(), isTrue);
      final currentStatus = p.status;
      blocker.completeError(AlchemistFailure.server(403, 'SESSION_REVOKED'));
      await denied;
      expect(p.ready, isTrue);
      expect(p.accessDenied, isFalse);
      expect(p.status, currentStatus);
    } finally {
      p.dispose();
      await f.close();
    }
  });
}
