import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import '../data/content_revision_store.dart';
import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'capsule_service.dart';
import 'local_content_catalog.dart';
import 'p22_capsule_meta.dart';
import 'p22_package_transfer.dart';
import 'p22_staging_client.dart';

typedef P22Checkpoint = Future<void> Function(Map<String, dynamic> state);

class P22V2Transfer {
  P22V2Transfer(this.client, this.capsules, this.transfer);
  final P22StagingClient client;
  final CapsuleService capsules;
  final P22PackageTransfer transfer;
  Database get _db => capsules.database;

  static String installedKey(String owner, Map pin) =>
      'p22-v2-installed:${contentDigest([owner, pin])}';
  static String get completionDeployment =>
      'https://' + P22StagingClient.host + '/_staging';
  static String courseEvidenceKey(String owner, Map step) =>
      'p22-v2-course-evidence:' + contentDigest([completionDeployment, owner,
        step['courseId'],step['courseRevisionId'],step['stepId'],step['pin']]);

  static Future<Map<String,dynamic>?> readCourseEvidence(
      DatabaseExecutor db, String owner, Map step) async {
    final key = courseEvidenceKey(owner, step);
    final rows = await db.query('app_settings',where:'name=?',whereArgs:[key]);
    if (rows.isEmpty) return null;
    final value = p22Map(jsonDecode(rows.single['value'] as String));
    final receipt = p22Map(value['receipt']), root = p22Map(value['root']);
    final snapshot = value['baseSnapshotId'], id = receipt['receiptId'];
    if (value['ownerBinding'] != owner || value['deployment'] != completionDeployment ||
        !p22Equal(value['courseStep'],step) || !p22Equal(value['pin'],step['pin']) ||
        snapshot is! String || !RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(snapshot) ||
        receipt['source'] != 'authoritative-sql' || receipt['status'] != 'INSTALLED' ||
        receipt['localEvidence'] != 'client-reported-atomic-commit' ||
        !p22Equal(receipt['pin'],step['pin']) || !p22Sha(receipt['planHash']) ||
        !p22Id(receipt['operationId']) || id is! String ||
        !RegExp(r'^v2-install:[a-f0-9]{64}$').hasMatch(id)) {
      throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
    }
    final history = await db.query('app_settings',where:'name=?',
      whereArgs:[key+':'+contentDigest(id)]);
    if (history.length != 1 ||
        !p22Equal(p22Map(jsonDecode(history.single['value'] as String)),value)) {
      throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
    }
    RevisionKey.fromMap(root);
    return value;
  }

  Future<Map<String,dynamic>?> completionEvidence(Map step, RevisionKey root) async {
    final a = client.owner(), generation = client.epoch();
    if (a == null || a == 'public' || !P22StagingClient.r1Enabled) return null;
    final evidence = await readCourseEvidence(_db,a,step);
    if (evidence == null) return null;
    if (!p22Equal(evidence['root'],root.toMap())) {
      throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
    }
    final revision = await ContentRevisionStore(_db).get(root);
    if (revision == null || !await LocalCatalogSource.installedRevision(
        capsules,revision,allowRetainedModels:true)) {
      throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
    }
    if (a != client.owner() || generation != client.epoch()) {
      throw const FormatException('ACCOUNT_CHANGED');
    }
    return evidence;
  }

  static Directory publicationDirectory(
    CapsuleService capsules,
    String owner,
    String draftId,
  ) => Directory(
    p.join(
      capsules.library.directory.parent.path,
      'alchemist_packages',
      'v2',
      contentDigest(owner),
      draftId,
    ),
  );

  Future<bool> installed(
    Map<String, dynamic> pin,
    RevisionKey root, {
    Map<String, dynamic>? course,
  }) async {
    final owner = client.owner(), generation = client.epoch();
    if (owner == null || owner == 'public') return false;
    final rows = await _db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [installedKey(owner, pin)],
    );
    if (rows.isEmpty) return false;
    final evidence = p22Map(jsonDecode(rows.single['value'] as String));
    if (!p22Equal(evidence['pin'], pin) ||
        !p22Equal(evidence['root'], root.toMap()) ||
        evidence['receipt']?['status'] != 'INSTALLED' ||
        (course != null &&
            !p22List(evidence['courseSteps'])
                .any((item) => p22Equal(item, course)))) {
      return false;
    }
    final revision = await ContentRevisionStore(_db).get(root);
    return revision != null &&
        await LocalCatalogSource.installedRevision(
          capsules,
          revision,
          allowRetainedModels: true,
        ) &&
        owner == client.owner() &&
        generation == client.epoch();
  }

  Future<Map<String, String>> _remainingFiles(
    String owner,
    List<Map<String, dynamic>> descriptors,
    Map candidates,
  ) async {
    final result = <String, String>{};
    final library = capsules.library.directory;
    final transferFolder = Directory(
      p.join(
        library.parent.path,
        'alchemist_transfers',
        P22PackageTransfer.scopedCacheOwner(owner),
      ),
    );
    final roots = <String>[];
    for (final folder in [library, transferFolder]) {
      if (await folder.exists()) roots.add(await folder.resolveSymbolicLinks());
    }
    for (final file in descriptors) {
      final hash = file['sha256'];
      final candidate = candidates[hash];
      final paths = candidate is Iterable
          ? candidate.whereType<String>()
          : candidate is String
          ? [candidate]
          : const <String>[];
      for (final path in paths) {
        try {
          final resolved = await File(path).resolveSymbolicLinks();
          if (!roots.any((dir) => p.isWithin(dir, resolved))) continue;
          final source = File(resolved);
          if (await source.length() == file['byteLength'] &&
              (await sha256.bind(source.openRead()).first).toString() == hash) {
            result[hash] = resolved;
            break;
          }
        } on FileSystemException {
          // Another same-owner copy can still supply this hash.
        }
      }
    }
    return result;
  }

  Future<List<Map<String, dynamic>>> _authorizedLocal(String owner) async {
    final rows = await _db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: ['p22-v2-local-files:${contentDigest(owner)}'],
    );
    return rows.isEmpty
        ? []
        : p22List(jsonDecode(rows.single['value'] as String))
              .map(p22Map)
              .toList();
  }

  /// Read-only estimate of reuse in the existing owner's authorized file index.
  /// No index (or unqualified descriptor) means unknown, not zero.
  Future<List<Map<String,dynamic>>?> verifiedLocalAudioIndex(
      List<Map<String,dynamic>> requested) async {
    final account=client.owner(),generation=client.epoch();
    if(account==null||account=='public')return null;
    bool current()=>account==client.owner()&&generation==client.epoch();
    try{
      final rows=await _db.query('app_settings',where:'name=?',
        whereArgs:['p22-v2-local-files:'+contentDigest(account)]);
      if(rows.length!=1||!current())return null;
      final indexed=p22List(jsonDecode(rows.single['value'] as String)).map(p22Map).toList();
      final byHash=<String,Map<String,dynamic>>{};
      for(final f in indexed){
        if(!p22Sha(f['sha256'])||f['byteLength'] is! int||
          (f['byteLength'] as int)<=0||!p22AudioMimes.containsValue(f['mime']))return null;
        final key=f['sha256'] as String;
        if(byHash.containsKey(key)&&!p22Equal(byHash[key],f))return null;
        byHash[key]=f;
      }
      final candidates=<Map<String,dynamic>>[];
      final seen=<String>{};
      for(final f in requested){
        final hash=f['sha256'];
        if(!p22Sha(hash)||!p22AudioMimes.containsValue(f['mime'])||
          f['byteLength'] is! int||(f['byteLength'] as int)<=0)return null;
        if(!seen.add(hash as String))return null;
        if(byHash.containsKey(hash)){
          if(!p22Equal(byHash[hash],f))return null;
          candidates.add(f);
        }
      }
      final available=await _remainingFiles(account,candidates,await _candidates(candidates,{}));
      if(!current())return null;
      return [for(final f in candidates)if(available.containsKey(f['sha256']))f];
    }catch(_){return null;}
  }

  String _modelKey(String owner) =>
      'p22-v2-local-models:${contentDigest(owner)}';

  Future<Map<String, String>> _previousCatalogModels(String owner) async {
    final rows = await _db.query(
      'app_settings',
      where: 'name=?',
      whereArgs: [_modelKey(owner)],
    );
    if (rows.isEmpty) return {};
    return Map<String, String>.from(
      p22Map(jsonDecode(rows.single['value'] as String)),
    );
  }

  Future<Map<String, List<String>>> _candidates(
    List<Map<String, dynamic>> descriptors,
    Map saved,
  ) async {
    final paths = <String, List<String>>{};
    final hashes = descriptors.map((f) => f['sha256']).toSet();
    for (final asset in await capsules.library.repository.list()) {
      if (hashes.contains(asset.contentHash)) {
        paths
            .putIfAbsent(asset.contentHash!, () => [])
            .add(capsules.library.fileFor(asset).path);
      }
    }
    for (final hash in hashes.whereType<String>()) {
      final path = saved[hash];
      if (path is String) paths.putIfAbsent(hash, () => []).add(path);
    }
    return paths;
  }

  Future<Map<String, dynamic>> execute(
    Map<String, dynamic> intent,
    Map<String, dynamic> state, {
    required P22Checkpoint checkpoint,
    required bool Function() interrupted,
    required void Function(String) stage,
    required void Function(int, int) progress,
  }) async {
    final owner = client.owner(), generation = client.epoch();
    bool stopped() =>
        interrupted() ||
        owner == null ||
        owner == 'public' ||
        client.owner() != owner ||
        client.epoch() != generation;
    void check() {
      if (stopped()) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
    }

    Future<void> save() async {
      check();
      await checkpoint({...state});
      check();
    }

    check();
    final capabilities = await client.contentCapabilities();
    check();
    if(intent.containsKey('child')){
      if(!P22StagingClient.r1Enabled || !capabilities.contains(p22ChildCapability)) {
        throw AlchemistFailure.server(409,'V2_CHILD_EFFECT_HOLD');
      }
      return _executeChild(intent,state,owner!,check:check,stopped:stopped,
        save:save,stage:stage,progress:progress);
    }
    final upload = intent['direction'] == 'upload';
    final course = intent['course'] as Map<String, dynamic>?;
    if (!capabilities.contains(p22FilesCapability) ||
        (course != null && !capabilities.contains(p22CoursesCapability))) {
      throw AlchemistFailure.server(409, 'V2_CAPABILITY_REQUIRED');
    }
    if (upload && !capsules.library.policy.isAuthor) {
      throw AlchemistFailure.server(403, 'PUBLISH_DENIED');
    }
    final pin = p22Map(intent['pin']);
    final uploadMeta = intent['meta'] as Map<String, dynamic>?;
    final editorial=intent['projectionEditorial'];
    if(editorial!=null){
      client.requireProjectionEffects();
      if(!upload||editorial is! Map||editorial.length!=3||
          !editorial.containsKey('expectedSnapshotId')||
          !editorial.containsKey('expectedProjectionId')||
          editorial['editorial'] is! Map)throw const FormatException('PROJECTION_EDITORIAL_INTENT');
    }
    final savedFiles = (state['verifiedFiles'] ??= <String, dynamic>{}) as Map;
    final authorized = upload
        ? <Map<String, dynamic>>[]
        : await _authorizedLocal(owner!);
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final round = state['round'] as int? ?? 0;
        final requestId = 'c6-${contentDigest([intent['requestId'], round])}';
        var headId = state['snapshotId'];
        if (state['plan'] == null) {
          stage('catalog_checking');
          Map<String, dynamic>? head;
          try {
            head = await client.head(P22StagingClient.scope);
          } on AlchemistFailure catch (failure) {
            if (!upload || failure.code != 'HEAD_UNAVAILABLE') rethrow;
          }
          check();
          headId = head?['snapshotId'];
          if(editorial!=null&&headId!=editorial['expectedSnapshotId']){
            throw const FormatException('PROJECTION_BASE_CHANGED');
          }
          final discovered = state['descriptors'];
          final allowed = {
            ...authorized.map((file) => file['sha256']),
            ...savedFiles.keys,
          };
          final candidates = discovered == null
              ? authorized.take(64).toList()
              : p22List(discovered)
                    .map(p22Map)
                    .where((file) => allowed.contains(file['sha256']))
                    .toList();
          final presentPaths = upload
              ? <String, String>{}
              : await _remainingFiles(
                  owner!,
                  candidates,
                  await _candidates(candidates, savedFiles),
                );
          final present = [
            for (final f in candidates)
              if (presentPaths.containsKey(f['sha256'])) f,
          ];
          final body = <String, dynamic>{
            'requestId': requestId,
            'snapshotId': headId,
            if (upload) ...{
              'contentId': pin['contentId'],
              'meta': uploadMeta,
              if(editorial!=null)...{
                'schemaVersion':2,'expectedProjectionId':editorial['expectedProjectionId'],
                'editorial':editorial['editorial'],
              },
            } else ...{
              'present': present,
              if (course == null)
                'pin': pin
              else
                for (final key in ['courseId', 'courseRevisionId', 'stepId'])
                  key: course[key],
            },
          };
          // Freeze the request first. A response lost before storing its plan must be replayed byte-for-byte.
          if (state['request'] == null) {
            state['request'] = body;
            state['snapshotId'] = headId;
            state['expectedRevision'] = head?['catalogRevision'] ?? 0;
            await save();
          }
          final exact = p22Map(state['request']);
          headId = exact['snapshotId'];
          final received = await client.contentV2(
            upload
                ? P22ContentAction.uploadPlan
                : course == null
                ? P22ContentAction.downloadPlan
                : P22ContentAction.courseAdmit,
            exact,
          );
          check();
          state['plan'] = received;
          await save();
        }
        final offered = upload
            ? <String>{}
            : p22List(p22Map(state['request'])['present'])
                  .map((f) => f['sha256'] as String)
                  .toSet();
        final plan = P22VerifiedPlan(
          p22Map(state['plan']),
          direction: upload ? 'upload' : 'download',
          head: headId,
          expectedPin: pin,
          uploadMeta: uploadMeta,
          course: course,
          offered: offered,
        );
        if(editorial!=null&&!p22Equal(plan.raw['projectionEditorial'],{
          'expectedProjectionId':editorial['expectedProjectionId'],'editorial':editorial['editorial']})){
          throw const FormatException('PROJECTION_EDITORIAL_PLAN');
        }
        stage(upload ? 'publishing' : 'installing');
        final pending = state['pending'] as Map<String, dynamic>?;
        if (pending != null) {
          if (!upload &&
              !await LocalCatalogSource.installedRevision(
                capsules,
                plan.meta.root,
                allowRetainedModels: true,
              )) {
            throw AlchemistFailure.server(409, 'V2_REPLAN_LOCAL');
          }
          // Reconcile an unknown outcome before replanning against a newer HEAD.
          final receipt = await client.contentV2(
            upload ? P22ContentAction.publish : P22ContentAction.install,
            pending,
          );
          _validateReceipt(
            receipt,
            plan,
            pending,
            upload ? 'PUBLISHED' : 'INSTALLED',
          );
          check();
          if (!upload) {
            await _recordInstall(owner!, plan, course, receipt, check);
          }
          return receipt;
        }
        final candidateHashes = {
          ...authorized.map((f) => f['sha256']),
          ...savedFiles.keys,
        };
        final local = upload
            ? <String, String>{}
            : await _remainingFiles(
                owner!,
                plan.meta.files,
                await _candidates(
                  plan.meta.files
                      .where((f) => candidateHashes.contains(f['sha256']))
                      .toList(),
                  savedFiles,
                ),
              );
        final reused = p22List(plan.raw['reused']);
        if (!upload &&
            (reused.any((f) => !local.containsKey(f['sha256'])) ||
                (state['transferReceipt'] == null &&
                    p22List(plan.raw['missing']).any(
                      (f) =>
                          local.containsKey(f['sha256']) &&
                          !savedFiles.containsKey(f['sha256']),
                    )))) {
          throw AlchemistFailure.server(409, 'V2_REPLAN_LOCAL');
        }
        final command = plan.transfer;
        Object? transferId = state['transferReceipt'];
        if (command != null && transferId == null) {
          stage('transferring');
          final result = await transfer.execute(
            command,
            serverAdmitted: true,
            localFiles: upload
                ? await _uploadPaths(owner!, intent, plan.meta.files)
                : const {},
            interrupted: stopped,
            progress: progress,
            onDownloaded: (hash, path) async {
              savedFiles[hash] = path;
              await save();
            },
          );
          transferId = result.receipt['receiptId'];
          local.addAll(result.downloaded);
          state['transferReceipt'] = transferId;
          await save();
        }
        check();
        final body = plan.finalize(transferId);
        if (upload) {
          stage('publishing');
          final ready = await client.contentV2(P22ContentAction.prepare, body);
          _validateReceipt(ready, plan, body, 'VERIFIED');
          if(editorial!=null&&intent['cascade']==true){
            final preview=await client.contentV2(P22ContentAction.cascadePreview,{
              'operationId':plan.operationId,'planHash':plan.raw['planHash'],
              'expectedSnapshotId':headId,'expectedRevision':state['expectedRevision']});
            check();
            if(preview['source']!='authoritative-sql'||!p22Sha(preview['cascadeHash'])||
                preview['baseHead']?['snapshotId']!=headId||!p22Equal(preview['replacementPin'],pin)||
                preview['affected'] is! List)throw const FormatException('PROJECTION_CASCADE_PREVIEW');

            if(!p22Equal(state['cascadePreview'],preview)){
              state.remove('confirmedCascade');
              state['cascadePreview']=preview;
            }
            await save();
            // Confirmation is mutable only in the checkpoint, never in the
            // immutable queue intent/fingerprint. A changed preview needs a new consent.
            if(!p22Equal(state['confirmedCascade'],preview)){
              throw AlchemistFailure.server(409,'V2_CASCADE_CONFIRM_REQUIRED');
            }
          }
          state['pending'] = {
            ...body,
            if(editorial!=null&&intent['cascade']==true)...{
              'schemaVersion':2,'expectedSnapshotId':headId,
              'cascadeHash':state['cascadePreview']['cascadeHash'],
            },
            'requestId': requestId,
            'expectedRevision': state['expectedRevision'],
          };
        } else {
          stage('installing');
          final verified = await _remainingFiles(
            owner!,
            plan.meta.files,
            local,
          );
          if (verified.length != plan.meta.files.length) {
            throw AlchemistFailure.server(409, 'V2_REPLAN_LOCAL');
          }
          final current = await client.head(P22StagingClient.scope);
          if (current['snapshotId'] != headId) {
            throw AlchemistFailure.server(409, 'V2_HEAD_CHANGED');
          }
          check();
          final previousModels = await _previousCatalogModels(owner);
          check();
          final preview = await capsules.inspectDetached(
            plan.meta.importManifest(pin['contentId']),
            verified,
            cancelled: stopped,
            repairExactAudio: true,
            replaceCatalogModels: previousModels,
          );
          try {
            await capsules.restore(
              preview,
              cancelled: stopped,
              repairExactAudio: true,
              replaceCatalogModels: previousModels,
            );
          } finally {
            await preview.close();
          }
          check();
          if (!await LocalCatalogSource.installedRevision(
            capsules,
            plan.meta.root,
            allowRetainedModels: true,
          )) {
            throw const FormatException('V2_LOCAL_INSTALL_NOT_READY');
          }
          state['pending'] = {
            ...body,
            'localCommit': {
              'pin': pin,
              'files': plan.meta.files,
              'atomicCommit': true,
            },
          };
        }
        await save();
        final finalBody = p22Map(state['pending']);
        final receipt = await client.contentV2(
          upload ? P22ContentAction.publish : P22ContentAction.install,
          finalBody,
        );
        _validateReceipt(
          receipt,
          plan,
          finalBody,
          upload ? 'PUBLISHED' : 'INSTALLED',
        );
        check();
        if (!upload) await _recordInstall(owner!, plan, course, receipt, check);
        return receipt;
      } on AlchemistFailure catch (failure) {
        if (!const {
          'V2_HEAD_CHANGED',
          'PACKAGE_SNAPSHOT_CHANGED',
          'V2_PLAN_EXPIRED',
          'PACKAGE_NOT_ACTIVE',
          'V2_STORAGE_VERSION_CHANGED', // Compatibility with older server releases.
          'V2_STORAGE_BINDING_CHANGED',
          'V2_LEASE_LOST',
          'V2_PLAN_CANCELLED',
          'V2_REPLAN_LOCAL',
        }.contains(failure.code)) {
          rethrow;
        }
        if(editorial!=null)rethrow; // no implicit replan or downgrade of a frozen editorial intent
        check();
        final previous = state['plan'] as Map?;
        if (previous != null) {
          state['descriptors'] = previous['meta']?['files'];
          if (previous['transfer'] != null) {
            await client.transfer(P22TransferAction.cancel, {
              'operationId': previous['operationId'],
            });
          }
        }
        state['round'] = (state['round'] as int? ?? 0) + 1;
        for (final key in [
          'request',
          'plan',
          'snapshotId',
          'transferReceipt',
          'pending',
        ]) {
          state.remove(key);
        }
        await save();
      }
    }
    throw AlchemistFailure.server(503, 'V2_REPLAN_WAIT');
  }

  // Child intent is an explicit variant of the existing queue executor.
  // No queue producer/automatic course installation or parent-ready update.
  static String childEvidenceKey(String owner, Map request) =>
    'p22-v2-child-evidence:' + contentDigest([completionDeployment,owner,request]);

  Future<Map<String,dynamic>> _executeChild(
    Map<String,dynamic> intent, Map<String,dynamic> state, String owner, {
    required void Function() check, required bool Function() stopped,
    required Future<void> Function() save, required void Function(String) stage,
    required void Function(int,int) progress,
  }) async {
    final target=p22Map(intent['child']);
    if(intent['direction']!='download' || intent['course']!=null || intent['meta']!=null ||
        !p22Id(intent['requestId']) || target.length!=4 ||
        !const ['snapshotId','projectionId','node','subgraphHash'].every(target.containsKey)) {
      throw const FormatException('V2_CHILD_INTENT');
    }
    final context=<String,dynamic>{'scope':P22StagingClient.scope,
      'requestId': 'child-'+contentDigest([intent['requestId'],target,intent['pin']]),
      ...target,'parentPin':p22Map(intent['pin'])};
    final authorized=await _authorizedLocal(owner);
    final savedFiles=(state['childVerifiedFiles']??=<String,dynamic>{}) as Map;
    check();
    if(state['childRequest']==null){
      final offered=authorized.take(64).toList();
      final paths=await _remainingFiles(owner,offered,await _candidates(offered,savedFiles));
      check();
      state['childRequest']={...context,'present':[for(final f in offered) if(paths.containsKey(f['sha256'])) f]};
      await save();
    }
    final request=p22Map(state['childRequest']);
    if(!p22Equal({...request}..remove('present'),context)) {
      throw const FormatException('V2_CHILD_REQUEST_CHANGED');
    }
    Future<P22VerifiedChildPlan> current() async {
      check();
      final raw=await client.contentV2(P22ContentAction.childAdmit,request);
      check();
      final plan=P22VerifiedChildPlan(raw,request:request);
      if(state['childPlan']!=null && !p22Equal(state['childPlan'],plan.raw)){
        throw const FormatException('V2_CHILD_PLAN_CHANGED');
      }
      state['childPlan']=plan.raw;
      return plan;
    }
    stage('catalog_checking');
    final plan=await current();
    await save();
    Object? transferId=state['childTransferReceipt'];
    if(state['childPending']==null){
      final allowed={...authorized.map((f)=>f['sha256']),...savedFiles.keys};
      final files=plan.meta.files;
      final local=await _remainingFiles(owner,files,await _candidates(
        files.where((f)=>allowed.contains(f['sha256'])).toList(),savedFiles));
      check();
      if(p22List(plan.raw['reused']).any((f)=>!local.containsKey(f['sha256']))){
        throw AlchemistFailure.server(409,'V2_REPLAN_LOCAL');
      }
      if(plan.transfer!=null && transferId==null){
        stage('transferring');
        final result=await transfer.execute(plan.transfer!,serverAdmitted:true,localFiles:const {},
          interrupted:stopped,progress:progress,onDownloaded:(hash,path) async {
            savedFiles[hash]=path; await save();
          });
        transferId=result.receipt['receiptId'];
        local.addAll(result.downloaded);
        state['childTransferReceipt']=transferId;
        await save();
      }
      final verified=await _remainingFiles(owner,files,local);
      if(verified.length!=files.length) throw AlchemistFailure.server(409,'V2_REPLAN_LOCAL');
      final body=plan.finish(transferId);
      await current();
      stage('installing');
      final preview=await capsules.inspectDetached(plan.importManifest(),verified,cancelled:stopped);
      try {
        // Default conflict=cancel; no repair/overwrite of local or active revisions.
        // Avoid a network RPC while the local importer owns its database.
        // Current server authority is checked immediately before import
        // and again before finish/use; imported bytes alone grant nothing.
        await capsules.restore(preview,cancelled:stopped,beforeCommit:() async {check();});
      } finally {await preview.close();}
      check();
      if(!await LocalCatalogSource.installedRevision(capsules,plan.meta.root,
          allowRetainedModels:false)) throw const FormatException('V2_CHILD_LOCAL_NOT_READY');
      state['childPending']=body;
      await save();
    }
    final body=plan.finish(transferId);
    if(!p22Equal(state['childPending'],body)){
      throw const FormatException('V2_CHILD_FINISH_CHANGED');
    }
    if(!await LocalCatalogSource.installedRevision(capsules,plan.meta.root,
        allowRetainedModels:false)) throw AlchemistFailure.server(409,'V2_REPLAN_LOCAL');
    await current();
    final receipt=await client.contentV2(P22ContentAction.install,body);
    check();plan.verifyReceipt(receipt,body);
    final value={'ownerBinding':owner,'request':request,'plan':plan.raw,'finish':body,'receipt':receipt};
    await _db.transaction((tx) async {
      check();
      final key=childEvidenceKey(owner,request);
      final old=await tx.query('app_settings',where:'name=?',whereArgs:[key]);
      if(old.isNotEmpty && !p22Equal(jsonDecode(old.single['value'] as String),value)) {
        throw const FormatException('V2_CHILD_EVIDENCE_CONFLICT');
      }
      if(old.isEmpty)await tx.insert('app_settings',{'name':key,'value':jsonEncode(value)});
      check();
    });
    check();
    return receipt;
  }

  /// A local receipt is not an entitlement. The use port requires current
  /// authorized plan/receipt replay and physical verification, never cached ready.
  Future<bool> installedChild(Map<String,dynamic> request) async {
    final owner=client.owner(),generation=client.epoch();
    if(owner==null || owner=='public' || !P22StagingClient.r1Enabled)return false;
    bool current()=>client.owner()==owner&&client.epoch()==generation;
    try{
      if(!(await client.contentCapabilities()).contains(p22ChildCapability)||!current())return false;
      final rows=await _db.query('app_settings',where:'name=?',whereArgs:[childEvidenceKey(owner,request)]);
      if(rows.length!=1||!current())return false;
      final e=p22Map(jsonDecode(rows.single['value'] as String));
      if(e['ownerBinding']!=owner||!p22Equal(e['request'],request))return false;
      final saved=P22VerifiedChildPlan(p22Map(e['plan']),request:request);
      final fresh=P22VerifiedChildPlan(await client.contentV2(P22ContentAction.childAdmit,request),request:request);
      if(!current()||!p22Equal(saved.raw,fresh.raw))return false;
      final body=p22Map(e['finish']);
      saved.verifyReceipt(p22Map(e['receipt']),body);
      if(!await LocalCatalogSource.installedRevision(capsules,saved.meta.root,
          allowRetainedModels:false)||!current())return false;
      final receipt=await client.contentV2(P22ContentAction.install,body);
      fresh.verifyReceipt(receipt,body);
      return current()&&p22Equal(receipt,e['receipt']);
    }catch(_){return false;}
  }

  Future<Map<String, String>> _uploadPaths(
    String owner,
    Map intent,
    List<Map<String, dynamic>> files,
  ) async {
    final id = intent['stageId'];
    if (!p22Id(id)) throw const FormatException('V2_STAGE_ID');
    final directory = publicationDirectory(capsules, owner, id);
    final root = await directory.resolveSymbolicLinks();
    final libraryRoot = await capsules.library.directory.parent
        .resolveSymbolicLinks();
    final expectedRoot = p.join(
      libraryRoot,
      'alchemist_packages',
      'v2',
      contentDigest(owner),
      id as String,
    );
    if (expectedRoot != root) {
      throw const FormatException('V2_STAGE_PATH');
    }
    final paths = <String, String>{};
    for (final f in files) {
      final hash = f['sha256'] as String;
      final local = await File(p.join(root, 'blobs', hash))
          .resolveSymbolicLinks();
      if (!p.isWithin(root, local)) {
        throw const FormatException('V2_STAGE_PATH');
      }
      paths[hash] = local;
    }
    return paths;
  }

  void _validateReceipt(
    Map receipt,
    P22VerifiedPlan plan,
    Map body,
    String status,
  ) {
    final kind = switch (status) {
      'PUBLISHED' => 'publish',
      'VERIFIED' => 'prepare',
      _ => 'install',
    };
    final id = receipt['receiptId'];
    if (receipt['source'] != 'authoritative-sql' ||
        receipt['status'] != status ||
        id is! String ||
        !RegExp('^v2-$kind:[a-f0-9]{64}\$').hasMatch(id) ||
        receipt['operationId'] != body['operationId'] ||
        receipt['planHash'] != body['planHash'] ||
        receipt['transferReceiptId'] != body['transferReceiptId'] ||
        !p22Equal(receipt['pin'], plan.pin)) {
      throw const FormatException('V2_FINAL_RECEIPT');
    }
    if(status=='PUBLISHED'&&plan.raw['projectionEditorial']!=null){
      final projection=p22Map(receipt['projectionHead']),h=p22Map(receipt['head']);
      if(projection['schemaVersion']!=2||projection['baseSnapshotId']!=h['snapshotId']||
          projection['catalogRevision']!=h['catalogRevision']||
          !p22Equal(receipt['projectionEditorial'],plan.raw['projectionEditorial'])||
          (body['schemaVersion']==2&&receipt['cascadeHash']!=body['cascadeHash'])){
        throw const FormatException('PROJECTION_PUBLICATION_RECEIPT');
      }
    }
    if (status == 'PUBLISHED') {
      final head = p22Map(receipt['head']);
      final rev = head['catalogRevision'];
      if (head['scope'] != P22StagingClient.scope ||
          !p22Sha(head['snapshotHash']) ||
          head['snapshotId'] != 'sha256-${head['snapshotHash']}' ||
          rev is! int ||
          rev < body['expectedRevision'] ||
          rev > body['expectedRevision'] + 1) {
        throw const FormatException('V2_FINAL_RECEIPT');
      }
    }
    if (status == 'INSTALLED' &&
        receipt['localEvidence'] != 'client-reported-atomic-commit') {
      throw const FormatException('V2_FINAL_RECEIPT');
    }
  }

  Future<void> _recordInstall(
    String owner,
    P22VerifiedPlan plan,
    Map<String, dynamic>? course,
    Map<String, dynamic> receipt,
    void Function() check,
  ) async {
    if (!await LocalCatalogSource.installedRevision(
      capsules,
      plan.meta.root,
      allowRetainedModels: true,
    )) {
      throw AlchemistFailure.server(409, 'V2_REPLAN_LOCAL');
    }
    check();
    await _db.transaction((tx) async {
      check();
      final key = installedKey(owner, plan.pin);
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [key],
      );
      final previously = rows.isEmpty
          ? null
          : p22Map(jsonDecode(rows.single['value'] as String));
      final steps = p22List(previously?['courseSteps'] ?? []);
      await tx.insert('app_settings', {
        'name': key,
        'value': jsonEncode({
          'pin': plan.pin,
          'root': plan.meta.root.key.toMap(),
          'receipt': receipt,
          'courseSteps': [
            ...steps,
            if (course != null && !steps.any((v) => p22Equal(v, course)))
              course,
          ],
        }),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      if (course != null && P22StagingClient.r1Enabled) {
        final base = plan.raw['snapshotId'];
        if (base is! String || !RegExp(r'^sha256-[a-f0-9]{64}$').hasMatch(base) ||
            !p22Equal(course['pin'],plan.pin) || !p22Equal(plan.raw['course'],course)) {
          throw const FormatException('COMPLETION_LOCAL_PROOF_REQUIRED');
        }
        final evidence = {
          'ownerBinding':owner,'deployment':completionDeployment,
          'baseSnapshotId':base,'courseStep':course,'pin':plan.pin,
          'root':plan.meta.root.key.toMap(),'receipt':receipt,
        };
        final exactKey = courseEvidenceKey(owner,course);
        final immutableKey = exactKey+':'+contentDigest(receipt['receiptId']);
        final old = await tx.query('app_settings',where:'name=?',whereArgs:[immutableKey]);
        if (old.isNotEmpty && !p22Equal(
            p22Map(jsonDecode(old.single['value'] as String)),evidence)) {
          throw const FormatException('COMPLETION_LOCAL_PROOF_CONFLICT');
        }
        if (old.isEmpty) await tx.insert('app_settings',{
          'name':immutableKey,'value':jsonEncode(evidence),
        });
        await tx.insert('app_settings',{'name':exactKey,'value':jsonEncode(evidence)},
          conflictAlgorithm:ConflictAlgorithm.replace);
      }
      final modelsKey = _modelKey(owner);
      final loaded = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [modelsKey],
      );
      final known = loaded.isEmpty
          ? <String, dynamic>{}
          : p22Map(jsonDecode(loaded.single['value'] as String));
      for (final revision in plan.meta.revisions) {
        final type = revision.key.content.type;
        if (type == ContentType.track) continue;
        final table = LocalCatalogSource.table(type),
            id = revision.key.content.id;
        final current = await tx.query(table, where: 'id=?', whereArgs: [id]);
        if (current.isNotEmpty &&
            p22Equal(
              jsonDecode(current.single['payload'] as String),
              revision.payload,
            )) {
          known['$table:$id'] = contentDigest(revision.payload);
        }
      }
      await tx.insert('app_settings', {
        'name': modelsKey,
        'value': jsonEncode(known),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      final filesKey = 'p22-v2-local-files:${contentDigest(owner)}';
      final prior = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [filesKey],
      );
      final descriptors = {
        for (final file
            in (prior.isEmpty
                    ? []
                    : p22List(jsonDecode(prior.single['value'] as String)))
                .map(p22Map))
          file['sha256']: file,
      };
      for (final f in plan.meta.files) {
        descriptors.remove(f['sha256']);
        descriptors[f['sha256']] = f;
      }
      await tx.insert('app_settings', {
        'name': filesKey,
        'value': jsonEncode(descriptors.values.toList().reversed.toList()),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
      check();
    });
  }
}
