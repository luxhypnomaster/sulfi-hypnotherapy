import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import '../models/content_revision.dart';
import 'alchemist_api.dart';
import 'alchemist_errors.dart';
import 'alchemist_install.dart';
import 'capsule_service.dart';
import 'drive_direct_transfer.dart';
import 'local_content_catalog.dart';
import 'p22_staging_client.dart';

/// Uses the same download file/checkpoint writer as the legacy install path.
/// Drive upload URLs are short-lived and never persisted on Android.
class P22PackageTransfer {
  P22PackageTransfer(this.client, this.capsules, {this.directDrive});
  final P22StagingClient client;
  final CapsuleService capsules;
  final DriveDirectTransfer? directDrive;

  static String scopedCacheOwner(String? owner) => 'p22-v2-${contentDigest(owner)}';

  static Map<String, dynamic> downloadCommand(
    Map<String, dynamic> view,
    Map<String, dynamic> chosen,
  ) {
    Map<String, dynamic> ref(Map item) => {
      'contentId': item['contentId'],
      'revisionId': item['revisionId'],
      'sha256': item['sha256'],
    };
    String key(Map item) => '${item['contentId']}:${item['revisionId']}';
    final snapshotId = view['head']['snapshotId'] as String;
    final snapshot = view['snapshot'] as Map;
    final all = {
      for (final item in (snapshot['items'] as List).cast<Map>())
        key(item): item,
    };
    final root = ref(chosen);
    final pending = <Map>[root], files = <Map<String, dynamic>>[];
    final seen = <String>{};
    while (pending.isNotEmpty) {
      final requested = pending.removeLast(), identity = key(requested);
      final item = all[identity];
      if (item == null || item['sha256'] != requested['sha256']) {
        throw const FormatException('P22_CATALOG_DEPENDENCY');
      }
      if (!seen.add(identity)) continue;
      if (item['mime'] != null) {
        files.add({
          ...ref(item),
          'mime': item['mime'],
          'byteLength': item['byteLength'],
        });
      }
      pending.addAll((item['dependencies'] as List).cast<Map>());
    }
    if (files.isEmpty || files.length > 64) {
      throw const FormatException('P22_PACKAGE_FILES_UNAVAILABLE');
    }
    final manifest = {'schemaVersion': 1, 'root': root, 'files': files};
    final hash = contentDigest(manifest);
    return {
      'operationId': 'p22-${contentDigest([snapshotId, hash])}',
      'direction': 'download',
      'snapshotId': snapshotId,
      'manifestHash': hash,
      'manifest': manifest,
    };
  }

  Future<({Map<String, dynamic> receipt, Map<String, String> downloaded})>
  execute(
    Map<String, dynamic> command, {
    required Map<String, String> localFiles,
    required bool Function() interrupted,
    required void Function(int, int) progress,
    bool serverAdmitted = false,
    Future<void> Function(String hash, String path)? onDownloaded,
  }) async {
    final account = client.owner(), generation = client.epoch();
    void check() {
      if (account == null ||
          account == 'public' ||
          account != client.owner() ||
          generation != client.epoch()) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      if (interrupted()) throw const FormatException('Передача приостановлена');
    }

    check();
    final operationId = command['operationId'],
        manifestHash = command['manifestHash'],
        direction = command['direction'];
    final manifest = command['manifest'];
    if (operationId is! String ||
        !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(operationId) ||
        manifestHash is! String ||
        manifest is! Map ||
        contentDigest(manifest) != manifestHash ||
        !const ['upload', 'download'].contains(direction) ||
        manifest['files'] is! List ||
        (manifest['files'] as List).isEmpty ||
        (manifest['files'] as List).length > 64) {
      throw const FormatException('P22_PACKAGE_MANIFEST');
    }
    final request = {'operationId': operationId, 'manifestHash': manifestHash};
    final refs = <String, Map<String, dynamic>>{};
    for (final value in manifest['files'] as List) {
      final item = Map<String, dynamic>.from(value as Map);
      final hash = item['sha256'], length = item['byteLength'];
      if (hash is! String ||
          !RegExp(r'^[a-f0-9]{64}$').hasMatch(hash) ||
          length is! int ||
          length <= 0) {
        throw const FormatException('P22_PACKAGE_FILE');
      }
      refs.putIfAbsent(hash, () => item);
    }
    final size = refs.values.fold<int>(
      0,
      (sum, f) => sum + (f['byteLength'] as int),
    );
    if (!serverAdmitted) {
      var admitted = await client.transfer(P22TransferAction.admit, command);
      check();
      if (admitted['state'] == 'expired' &&
          (!P22StagingClient.r1Enabled || direction == 'upload')) {
        admitted = await client.transfer(P22TransferAction.admit, {
          ...command,
          'renew': true,
        });
        check();
      }
      if (admitted['state'] != 'admitted' ||
          admitted['direction'] != direction ||
          (P22StagingClient.r1Enabled && direction == 'download' &&
              admitted['durable'] != true) ||
          admitted['operationId'] != operationId ||
          admitted['manifestHash'] != manifestHash ||
          admitted['bytes'] != size) {
        throw AlchemistFailure.server(409, 'PACKAGE_NOT_ACTIVE');
      }
    } else if (!operationId.startsWith('p22-v2-')) {
      throw const FormatException('V2_TRANSFER_OPERATION');
    }
    var completed = 0;
    final downloaded = <String, String>{};
    for (final entry in refs.entries) {
      check();
      final file = entry.value, length = file['byteLength'] as int;
      final ref = {
        ...request,
        'contentId': file['contentId'],
        'revisionId': file['revisionId'],
      };
      void fileProgress(int value, int _) => progress(completed + value, size);
      if (direction == 'upload') {
        final localPath = localFiles[entry.key];
        if (localPath == null) {
          throw const FormatException('P22_SOURCE_MISSING');
        }
        await _upload(File(localPath), file, ref, check, fileProgress);
      } else {
        final adapter = _P22ProtectedDownload(client, ref, length, entry.key, v2: serverAdmitted);
        final local =
            await AlchemistInstall(
              capsules,
              adapter,
              directDrive: null,
              reuseLibrary: false,
              revisionBoundCache: serverAdmitted,
            ).downloadAsset(
              {
                'assetRevisionId': adapter.assetId,
                'sha256': entry.key,
                'byteLength': length,
              },
              interrupted: interrupted,
              progress: fileProgress,
            );
        check();
        downloaded[entry.key] = local.path;
        await onDownloaded?.call(entry.key, local.path);
      }
      completed += length;
    }

    final receipt = await client.finishPackage(
      request,
      direction as String,
    );
    check();
    if (receipt['verified'] != true ||
        receipt['receiptId'] is! String ||
        receipt['operationId'] != operationId ||
        receipt['manifestHash'] != manifestHash ||
        receipt['direction'] != direction ||
        receipt['files'] != (manifest['files'] as List).length) {
      throw const FormatException('P22_PACKAGE_RECEIPT');
    }
    return (receipt: receipt, downloaded: downloaded);
  }

  /// Publish an explicitly selected catalog ZIP only after the package receipt
  /// has been checked. Merge against current HEAD without removing other items.
  Future<Map<String, dynamic>> publishCapsule(
    Map<String, dynamic> item,
    Map<String, dynamic> receipt, {
    required bool Function() interrupted,
  }) async {
    final account = client.owner(), generation = client.epoch();
    void check() {
      if (interrupted() ||
          account == null ||
          account != client.owner() ||
          generation != client.epoch()) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
    }

    check();
    final command = capsuleUpload(item);
    if (receipt['verified'] != true ||
        receipt['direction'] != 'upload' ||
        receipt['operationId'] != command['operationId'] ||
        receipt['manifestHash'] != command['manifestHash']) {
      throw const FormatException('P22_PACKAGE_RECEIPT');
    }
    Map<String, dynamic>? head;
    try {
      head = await client.head(P22StagingClient.scope);
    } on AlchemistFailure catch (failure) {
      if (failure.code != 'HEAD_UNAVAILABLE') rethrow;
    }
    final items = <Map<String, dynamic>>[];
    if (head != null) {
      final current = await client.snapshot(
        P22StagingClient.scope,
        head['snapshotId'] as String,
      );
      if (contentDigest(current) != head['snapshotHash']) {
        throw const FormatException('P22_SNAPSHOT');
      }
      items.addAll((current['items'] as List).cast<Map<String, dynamic>>());
    }
    check();
    final previous = items
        .where((entry) => entry['contentId'] == item['contentId'])
        .firstOrNull;
    if (previous != null) {
      const editorialFields = {
        'authorDisplayName',
        'categoryIds',
        'tags',
        'language',
        'metadataRevisionId',
      };
      Map<String, dynamic> publicationFields(Map<String, dynamic> card) => {
        for (final entry in card.entries)
          if (!editorialFields.contains(entry.key)) entry.key: entry.value,
      };
      if (contentDigest(publicationFields(previous)) !=
          contentDigest(publicationFields(item))) {
        throw AlchemistFailure.server(409, 'P22_CAPSULE_ALREADY_PUBLISHED');
      }
      return head!;
    }
    if (P22StagingClient.filesV2Enabled &&
        (await client.contentCapabilities()).contains('p22.files.v2')) {
      final requestId = 'c6-proof-${contentDigest([command['operationId'], item])}';
      final request = {'requestId':requestId};
      final submitted = await client.capsuleProof(P22ProofAction.submit, {
        ...request, 'scope':P22StagingClient.scope, 'operationId':command['operationId'], 'item':item,
      });
      check();
      var state = submitted['state'];
      var proof = submitted['proof'];
      try {
        if (state == 'pending' || state == 'retry') {
          final result = await client.capsuleProof(P22ProofAction.run, request);
          state = result['state'];
          proof = result['proof'];
        } else if (state == 'running') {
          final result = await client.capsuleProof(P22ProofAction.status, request);
          state = result['state'];
          proof = result['proof'];
        }
      } on AlchemistFailure catch (failure) {
        if (const ['CAPSULE_WORKER_BUSY','CAPSULE_JOB_CONCURRENT','CAPSULE_JOB_LEASE_LOST'].contains(failure.code)) {
          throw AlchemistFailure.server(503,'CAPSULE_PROOF_PENDING');
        }
        rethrow;
      }
      check();
      if (state == 'rejected') throw const FormatException('CAPSULE_PROOF_REJECTED');
      if (state != 'verified') throw AlchemistFailure.server(503,'CAPSULE_PROOF_PENDING');
      if (proof is! Map || proof['catalogItemId'] != item['contentId'] ||
          proof['zipSha256'] != item['sha256'] || proof['byteLength'] != item['byteLength'] ||
          proof['transferReceiptId'] != receipt['receiptId'] ||
          contentDigest(proof['roots']) != contentDigest(item['capsuleRoots'])) {
        throw const FormatException('CAPSULE_PROOF_INTEGRITY');
      }
    }
    final expected = (head?['catalogRevision'] as int?) ?? 0;
    final snapshot = {
      'schemaVersion': 1,
      'scope': P22StagingClient.scope,
      'catalogRevision': expected + 1,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'items': [...items, item],
    };
    final confirmed = await client.publishCommitted(
      snapshot,
      requestId: 'capsule-${contentDigest(snapshot)}',
      expectedRevision: expected,
    );
    check();
    if (contentDigest(snapshot) != confirmed['snapshotHash']) {
      throw const FormatException('P22_PUBLICATION_RECEIPT');
    }
    return confirmed;
  }

  static Map<String, dynamic> capsuleUpload(Map<String, dynamic> item) {
    final manifest = {
      'schemaVersion': 1,
      'files': [
        {
          for (final key in [
            'contentId',
            'revisionId',
            'sha256',
            'mime',
            'byteLength',
          ])
            key: item[key],
        },
      ],
    };
    final hash = contentDigest(manifest);
    return {
      'operationId': 'p22-$hash',
      'direction': 'upload',
      'manifestHash': hash,
      'manifest': manifest,
    };
  }

  /// Install exact selected roots from the protected ZIP. Check current HEAD
  /// before any SQLite commit and use the same capsule transaction as local import.
  Future<void> installCapsule(
    Map<String, dynamic> command,
    List<RevisionKey> selected,
    Map<String, String> downloaded, {
    required bool Function() interrupted,
  }) async {
    final account = client.owner(), generation = client.epoch();
    bool stopped() =>
        interrupted() ||
        account == null ||
        account != client.owner() ||
        generation != client.epoch();
    Future<List<RevisionKey>> authorizedRoots() async {
      if (stopped()) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      final id = command['snapshotId'] as String;
      final root = (command['manifest'] as Map)['root'] as Map;
      final snapshot = await client.snapshot(P22StagingClient.scope, id);
      if ('sha256-${contentDigest(snapshot)}' != id || stopped()) {
        throw const FormatException('P22_SNAPSHOT');
      }
      final item = (snapshot['items'] as List).cast<Map>().singleWhere(
        (value) =>
            value['contentId'] == root['contentId'] &&
            value['revisionId'] == root['revisionId'] &&
            value['sha256'] == root['sha256'],
      );
      if (item['mime'] != 'application/zip' ||
          item['capsuleRoots'] is! List ||
          contentDigest(
                downloadCommand({
                  'head': {'snapshotId': id},
                  'snapshot': snapshot,
                }, Map<String, dynamic>.from(item)),
              ) !=
              contentDigest(command)) {
        throw const FormatException('P22_CAPSULE_NOT_AVAILABLE');
      }
      final allowed = (item['capsuleRoots'] as List)
          .map((raw) => RevisionKey.fromMap(Map<String, dynamic>.from(raw)))
          .map((key) => contentDigest(key.toMap()))
          .toSet();
      if (selected.isEmpty ||
          selected.any(
            (key) => !allowed.contains(contentDigest(key.toMap())),
          )) {
        throw const FormatException('P22_CAPSULE_SELECTION');
      }
      return selected;
    }

    final roots = await authorizedRoots();
    final root = (command['manifest'] as Map)['root'] as Map;
    final hash = root['sha256'] as String;
    final path = downloaded[hash];
    if (path == null) throw const FormatException('P22_SOURCE_MISSING');
    final file = File(path);
    if ((await sha256.bind(file.openRead()).first).toString() != hash) {
      throw const FormatException('P22_SOURCE_CHANGED');
    }
    final local = await LocalCatalogSource.open(capsules, file);
    try {
      final plan = await local.planRoots(roots);
      await local.install(
        plan,
        cancelled: stopped,
        beforeRestore: () async {
          await authorizedRoots();
        },
        catalogOrigins: [
          for (final revision in plan.closure.revisions)
            {
              'key': revision.key.toMap(),
              'catalogItemId': root['contentId'],
              'sourceEndpoint': 'https://${P22StagingClient.host}/_staging',
              'origin': 'official',
            },
        ],
      );
    } finally {
      await local.close();
    }
  }

  Future<void> _upload(
    File source,
    Map<String, dynamic> file,
    Map<String, dynamic> ref,
    void Function() check,
    void Function(int, int) progress,
  ) async {
    final length = file['byteLength'] as int;
    if (await source.length() != length ||
        (await sha256.bind(source.openRead()).first).toString() !=
            file['sha256']) {
      throw const FormatException('P22_SOURCE_CHANGED');
    }
    check();
    final grant = await client.transfer(P22TransferAction.openUpload, ref);
    check();
    if (grant['verified'] == true) {
      _assertFileReceipt(grant, file);
      progress(length, length);
      return;
    }
    Map? checkedOffer(Object? raw) {
      if (directDrive == null || raw == null) return null;
      if (raw is! Map ||
          raw['sessionId'] != ref['operationId'] ||
          raw['sha256'] != file['sha256'] ||
          raw['byteLength'] != length) {
        throw const FormatException('P22_UPLOAD_GRANT');
      }
      return raw;
    }

    var offer = checkedOffer(grant['directUpload']);
    Future<int> offset() async {
      final ack = await client.transfer(P22TransferAction.uploadOffset, ref);
      check();
      final next = ack['offset'];
      if (next is! int || next < 0 || next > length) {
        throw const FormatException('P22_UPLOAD_OFFSET');
      }
      if (ack.containsKey('directUpload')) {
        offer = checkedOffer(ack['directUpload']);
      }
      return next;
    }

    var current = await offset();
    progress(current, length);
    final stream = await source.open();
    try {
      while (current < length) {
        check();
        final remaining = length - current;
        await stream.setPosition(current);
        final chunk = await stream.read(
          remaining > DriveDirectTransfer.chunkBytes
              ? DriveDirectTransfer.chunkBytes
              : remaining,
        );
        if (chunk.isEmpty) throw const FormatException('P22_SOURCE_CHANGED');
        final int next;
        final direct = offer;
        if (direct != null) {
          // Local shared hint only: never wake P22 for each Drive chunk.
          await client.checkMaintenance();
          check();
          try {
            next = await directDrive!.upload(
              direct,
              mime: file['mime'] as String,
              size: length,
              offset: current,
              bytes: chunk,
              check: check,
              requireNetworkLease: client.requireNetworkLease,
            );
          } on AlchemistFailure catch (error) {
            if (error.code != 'DIRECT_DRIVE_UNAVAILABLE') rethrow;
            offer = null;
            current = await offset();
            progress(current, length);
            continue;
          }
        } else {
          final reply = await client.transfer(P22TransferAction.uploadChunk, {
            ...ref,
            'offset': current,
            'bytes': base64Encode(chunk),
          });
          final confirmed = reply['offset'];
          if (confirmed is! int) {
            throw const FormatException('P22_UPLOAD_OFFSET');
          }
          next = confirmed;
        }
        check();
        if (next <= current || next > current + chunk.length) {
          throw const FormatException('P22_UPLOAD_OFFSET');
        }
        current = next;
        progress(current, length);
      }
    } finally {
      await stream.close();
    }
    final receipt = await client.transfer(P22TransferAction.commitUpload, ref);
    check();
    _assertFileReceipt(receipt, file);
  }

  void _assertFileReceipt(Map receipt, Map file) {
    if (receipt['verified'] != true ||
        receipt['sha256'] != file['sha256'] ||
        receipt['byteLength'] != file['byteLength']) {
      throw const FormatException('P22_FILE_RECEIPT');
    }
  }
}

class _P22ProtectedDownload implements AlchemistReadApi {
  _P22ProtectedDownload(this.client, this.ref, this.size, this.hash, {required this.v2});
  final bool v2;
  final P22StagingClient client;
  final Map<String, dynamic> ref;
  final int size;
  final String hash;
  String get assetId =>
      contentDigest([ref['operationId'], ref['manifestHash'], hash]);
  @override
  Uri get endpoint => Uri.https(P22StagingClient.host, '/_staging');
  @override
  String? get currentIdentityScope => client.owner();
  @override
  String? get ownerBinding => v2 ? P22PackageTransfer.scopedCacheOwner(client.owner()) : 'p22-${contentDigest([client.owner(), assetId])}';
  @override
  int Function() get identityEpoch => client.epoch;

  @override
  Future<Map<String, dynamic>> call(
    String operation,
    Map<String, dynamic> parameters,
  ) async {
    if (parameters['assetRevisionId'] != assetId) {
      throw const FormatException('P22_ASSET_MISMATCH');
    }
    if (operation == 'media.downloadChunk') {
      final offset = parameters['offset'] as int,
          requested = parameters['length'] as int;
      final length = size - offset < requested ? size - offset : requested;
      final data = await client.transfer(P22TransferAction.readChunk, {
        ...ref,
        'offset': offset,
        'length': length,
      });
      if (data['offset'] != offset || data['length'] != length) {
        throw const FormatException('P22_DOWNLOAD_RANGE');
      }
      return {
        'offset': offset,
        'byteLength': size,
        'sha256': hash,
        'base64': data['bytes'],
        'chunkSha256': data['sha256'],
      };
    }
    if (operation == 'media.finalizeDownload') {
      final receipt = await client.transfer(
        P22TransferAction.finishDownload,
        ref,
      );
      if (receipt['verified'] != true ||
          receipt['sha256'] != hash ||
          receipt['byteLength'] != size) {
        throw const FormatException('P22_FILE_RECEIPT');
      }
      return {...receipt, 'assetRevisionId': assetId};
    }
    throw const FormatException('P22_PROTECTED_DOWNLOAD_ONLY');
  }
}
