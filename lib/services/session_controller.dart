import 'package:crypto/crypto.dart';

import 'native_transfer_bridge.dart';
import 'alchemist_install.dart';

import 'dart:io';

import 'package:path/path.dart' as p;

import 'diary_api.dart';
import 'alchemist_announcement.dart';
import 'alchemist_work_queue.dart';
import 'alchemist_diary_api.dart';
import 'alchemist_identity_session.dart';
import 'alchemist_catalog.dart';
import 'alchemist_api.dart';
import 'catalog_snapshot_sync.dart';
import 'alchemist_errors.dart';
import 'metadata_runtime.dart';
import 'metadata_gateway.dart';
import 'project22_runtime.dart';
import 'p22_staging_client.dart';
import 'p22_native_credentials.dart';
import 'p22_admin_signals.dart';
import 'gas7_passive_client.dart';
import 'p22_package_transfer.dart';
import 'p22_capsule_meta.dart';
import 'p22_v2_transfer.dart';
import 'p22_v2_course.dart';
import 'course22_store.dart';
import 'drive_direct_transfer.dart';
import 'feedback22_store.dart';
import 'p22_client_events.dart';
import 'p22_event_dispatch.dart';
import 'playback22_evidence.dart';


import 'dart:convert';
import 'dart:async';

import 'diary_controller.dart';

import 'package:flutter/foundation.dart';

import '../data/session_repository.dart';
import '../data/module_catalog.dart';
import '../models/modular_plan.dart';
import '../models/audio_asset.dart';
import '../models/session_plan.dart';
import '../models/execution_identity.dart';
import '../models/composition_identity.dart';
import '../models/content_revision.dart';
import '../data/content_revision_store.dart';
import 'library_service.dart';
import 'capsule_service.dart';
import 'access_policy.dart';
import 'history_attachments.dart';
import 'preview_player.dart';

class SessionController extends ChangeNotifier {
  SessionController({
    required this.repository,
    required this.library,
    ModuleCatalog? modules,
    this.diary,
    this.capsules,
    this.historyAttachments,
    this.preview,
    this.backgroundWorker = false,
    this.backgroundR1Client = false,
    this.snapshotTransport,
    this.metadataRpc,
    this.project22Rpc,
    this.requireP22NetworkLease,
    this.p22Request,
    this.p22Clock,
    Gas7PassiveClient? gas7PassiveClient,
    bool? project22Enabled,
    bool? metadataEnabled,
  }) : project22Enabled =
           project22Enabled ?? const bool.fromEnvironment('SULFI_PROJECT22'),
       metadataEnabled =
           metadataEnabled ?? const bool.fromEnvironment('SULFI_METADATA_V1'),
       _gas7PassiveClient=gas7PassiveClient,
       modules = modules ?? ModuleCatalog(null, library.policy) {
    library.policy.addListener(_notify);
    if (!backgroundWorker &&
        capsules != null &&
        NativeTransferBridge.available) {
      diary?.beforeAccountLogout = NativeTransferBridge.revoke;
      final api = diary?.api;
      if (api is AlchemistDiaryApi) {
        api.enqueueReaderSync = _enqueueReaderSync;
        diary?.enqueueCloudOperation = (entry, published) async {
          if (api.usesR1Identity) throw AlchemistFailure.server(403,'GAS_LEGACY_IDENTITY_UNBOUND');
          await ensurePublicationIdentity();
          await api.enqueueDurablePublication(entry, published: published);
          await cloudQueue.enqueue('alchemist_diary_queue:${entry.id}');
        };
        diary?.enqueueCloudMutation = (entry, action) async {
          if (api.usesR1Identity) throw AlchemistFailure.server(403,'GAS_LEGACY_IDENTITY_UNBOUND');
          await ensurePublicationIdentity();
          await api.enqueueDurableMutation(entry, action);
          await cloudQueue.enqueue('alchemist_diary_queue:${entry.id}');
        };
        api.downloadInBackground = (descriptor, target) =>
            downloadAsset(descriptor, target: target);
      }
    }
    if (diary != null && diary!.onAccountLogout == null) {
      diary!.onAccountLogout = () {
        _catalogIdentity?.invalidate();
        _cloudQueue?.invalidateOwner();
        if (_cloudQueue != null) {
          unawaited(_cloudQueue!.pauseAll(reason: 'OWNER_CHANGED'));
        }
        if (preview != null) unawaited(preview!.stop());
      };
    }
  }
  // A production composition must supply an independently authorized GAS7
  // credential/target; P22 identity or a legacy GAS credential is not proof.
  // This gate is not an environment option. Joint B07/R06 admission required.
  // Release-only config: OFF until actual GAS7 endpoint and target are admitted.
  static const _gas7PassiveEffectsEnabled=bool.fromEnvironment('SULFI_GAS7_R1');
  static const _gas7TargetRef=String.fromEnvironment('SULFI_GAS7_TARGET_REF');
  final Gas7PassiveClient? _gas7PassiveClient;
  Gas7PassiveClient? _gas7R1Client;
  Gas7PassiveClient? get gas7PassiveObserver {
    if(!_gas7PassiveEffectsEnabled||!P22NativeCredentials.enabled||backgroundWorker||isEditor||policy.clientEdition)return null;
    final api=diary?.api;
    if(api==null||!RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(_gas7TargetRef))return null;
    bool allowed()=>!backgroundWorker&&!isEditor&&!policy.clientEdition&&
      RegExp(r'^[a-f0-9]{64}$').hasMatch(transferOwner??'');
    return _gas7PassiveClient??(_gas7R1Client??=Gas7PassiveClient.r1(
      endpoint:api.base,targetRef:_gas7TargetRef,allowed:allowed,
      identityScope:()=>transferOwner??'',identityEpoch:()=>api.identityGeneration,
      credentials:P22NativeCredentials(api.base.toString()),ownerBinding:()=>transferOwner,
      recoveryDatabase:capsules?.database,
      prepareArchive:(operationId,commitSha) async {
        final client=_p22;
        if(!allowed()||client==null)throw const FormatException('GAS7_RELEASE_PREPARATION_DISABLED');
        return client.prepareReleaseArchive(operationId,commitSha);
      },
    ));
  }
  final bool backgroundWorker;
  // Set only by the headless worker after native R1 session verification.
  // This is a local event-queue hint, not a GAS or server authorization.
  final bool backgroundR1Client;
  final bool metadataEnabled;
  final MetadataRpc? metadataRpc;
  final bool project22Enabled;
  final MetadataRpc? project22Rpc;
  final Future<void> Function()? requireP22NetworkLease;
  final DiaryRequest? p22Request;
  final DateTime Function()? p22Clock;
  Project22Runtime? _project22;
  Feedback22Store? get feedback22 => capsules == null
      ? null
      : Feedback22Store(
          capsules!.database,
          owner: () => transferOwner,
          epoch: () => diary?.api?.identityGeneration ?? 0,
          runtime: project22,
          queue: cloudQueue,
          clientEvents: p22ClientEvents,
        );
  Project22Runtime? get project22 {
    if (diary?.api?.usesR1Identity == true || !project22Enabled || capsules == null || catalog.api == null) {
      return null;
    }
    if (_project22 != null) return _project22;
    final result = Project22Runtime(
      db: capsules!.database,
      rpc: project22Rpc ?? ExistingMetadataRpc(catalog.api!),
      owner: () => transferOwner,
      epoch: () => diary?.api?.identityGeneration ?? 0,
      scope: policy.clientEdition ? 'client:public' : 'master:public',
      readAdminOverview: () => p22Admin == null,
    );
    result.addListener(_notify);
    diary?.addListener(result.identityChanged);
    return _project22 = result;
  }

  MetadataRuntime? _metadataRuntime;
  MetadataRuntime? get metadata {
    if (diary?.api?.usesR1Identity == true || !metadataEnabled || capsules == null || catalog.api == null) {
      return null;
    }
    if (_metadataRuntime != null) return _metadataRuntime;
    final api = catalog.api!;
    final runtime = MetadataRuntime(
      db: capsules!.database,
      gateway: MetadataGateway(
        rpc: metadataRpc ?? ExistingMetadataRpc(api),
        owner: () => transferOwner,
        epoch: () => diary?.api?.identityGeneration ?? 0,
        scope: policy.clientEdition ? 'client:public' : 'master:public',
      ),
      owner: () => transferOwner,
      settingsAccount: () => diary?.api?.readerScope ?? transferOwner,
      canEdit: () => policy.isAuthor,
      applyConfig: (value) => diary?.applyMetadataConfig(value),
    );
    runtime.addListener(_notify);
    return _metadataRuntime = runtime;
  }

  /// Explicit negotiated/staging adapter only. GAS6 has no HEAD contract, so
  /// default null preserves the existing catalog and Android worker path.
  final CatalogSnapshotTransport? snapshotTransport;
  CatalogSnapshotSync? _snapshotSync;
  CatalogSnapshotSync? get snapshotSync =>
      snapshotTransport == null || capsules == null
      ? null
      : _snapshotSync ??= CatalogSnapshotSync(
          db: capsules!.database,
          transport: snapshotTransport!,
          owner: () => transferOwner,
        );
  P22StagingClient? _p22Client;
  P22StagingClient? get _p22 {
    final api = diary?.api;
    final store = capsules;
    if (api == null || store == null) return null;
    return _p22Client ??= P22StagingClient(
      db: store.database,
      owner: () => transferOwner,
      epoch: () => api.identityGeneration,
      googleCredential: api.verifiedIdentityToken,
      gas7Roles:()=>gas7PassiveObserver,
      r1Credentials: P22StagingClient.r1Enabled && NativeTransferBridge.available
          ? P22NativeCredentials(api.base.toString()) : null,
      requireNetworkLease: requireP22NetworkLease,
      request: p22Request,
      clock: p22Clock,
    );
  }

  P22StagingClient? get p22Admin =>
      P22StagingClient.adminEnabled && !policy.clientEdition ? _p22 : null;

  P22AdminSignals? _p22AdminSignals;
  P22AdminSignals? get p22AdminSignals {
    if (backgroundWorker || isEditor) return null;
    final client = p22Admin;
    if (client == null) return null;
    if (_p22AdminSignals case final existing?) return existing;
    final signals = P22AdminSignals(client, clock: p22Clock, allowed: () =>
        !policy.clientEdition && (policy.isAuthor || project22?.admin == true),
      readApprovedOverview: P22StagingClient.adminV1Enabled ? client.adminOverviewV1 : null);
    _p22AdminSignals = signals;
    signals.addListener(_notify);
    diary?.addListener(_refreshAdminIdentity);
    policy.addListener(_refreshAdminIdentity);
    _project22?.addListener(_refreshAdminIdentity);
    return signals;
  }

  void _refreshAdminIdentity() {
    final signals = _p22AdminSignals;
    if (signals == null) return;
    final changed = signals.updateIdentity();
    if (changed && signals.available) {
      unawaited(signals.restoreCached().catchError((Object _) {}));
    }
  }

  static const _clientEventsEnabled = bool.fromEnvironment(
    'SULFI_P22_CLIENT_EVENTS',
  );
  static const _eventPolicyApproved = bool.fromEnvironment(
    'SULFI_P22_EVENT_POLICY_APPROVED',
  );
  P22ClientEvents? _clientEvents;
  P22EventDispatch? _eventDispatch;
  P22RatingCache? _ratingCache;
  (String?, int)? _lastEventIdentity;
  Future<void>? _eventRecovery;

  bool get _verifiedClient =>
      policy.clientEdition &&
      (diary?.api?.verifiedRole == 'CLIENT' ||
          (P22StagingClient.r1Enabled && backgroundWorker && backgroundR1Client)) &&
      transferOwner != null &&
      transferOwner != 'public';

  P22ClientEvents? get p22ClientEvents {
    if (!_clientEventsEnabled ||
        !_eventPolicyApproved ||
        !policy.clientEdition ||
        isEditor ||
        _p22 == null) {
      return null;
    }
    return _clientEvents ??= P22ClientEvents(
      capsules!.database,
      deployment: 'https://${P22StagingClient.host}/_staging',
      owner: () => transferOwner,
      generation: () => _p22!.epoch(),
      canCapture: () => !backgroundWorker && _verifiedClient,
      canDeliver: () => _verifiedClient,
      clock: p22Clock,
      wake: (urgent) => recoverP22ClientEvents(immediate: urgent),
      stageDispatch: (tx, b, event) => _dispatchEvents!.stage(tx, b, event),
    );
  }

  // Source-ready wiring only. Do not switch official prefix admission.
  static const _completionBindingEnabled = bool.fromEnvironment(
    'P22_COMPLETION_BINDING',defaultValue:false);
  OfficialPreparedContext? _officialPrepared;
  (String?,int)? _officialPreparedOwner;
  OfficialPreparedContext? get officialPreparedContext=>_officialPrepared;

  // Local selected context, not admission. Keep even a stale selection
  // distinct from a personal draft; start must reject it.
  void prepareOfficialStart(OfficialPreparedContext context,VerifiedCatalogProjection projection,
      OfficialCourseProgress progress,Map evidence,{
      required String expectedOwner,required int expectedEpoch}) {
    final client=_p22;
    if(client==null||!policy.clientEdition||isEditor||backgroundWorker||
        client.owner()!=expectedOwner||client.epoch()!=expectedEpoch||
        transferOwner!=expectedOwner||expectedOwner=='public'){
      throw const FormatException('ACCOUNT_CHANGED');
    }
    context.verify(projection,progress,evidence);
    _officialPrepared=context;
    _officialPreparedOwner=(expectedOwner,expectedEpoch);
    notifyListeners();
  }

  void requireOfficialStart(OfficialPreparedContext context) {
    final client=_p22;
    if(!identical(context,_officialPrepared)||client==null||
       _officialPreparedOwner!=(client.owner(),client.epoch())){
      throw const FormatException('OFFICIAL_CONTEXT_CHANGED');
    }
    if(!P22StagingClient.projectionEffectsEnabled||!_completionBindingEnabled||
        officialCompletionStore==null)throw const FormatException('OFFICIAL_START_HOLD');
    throw const FormatException('OFFICIAL_PREFIX_USE_HOLD');
  }

  Future<void> bindPreparedOfficialRun(OfficialPreparedContext context,SessionRun run) async {
    if(!identical(context,_officialPrepared))throw const FormatException('OFFICIAL_CONTEXT_CHANGED');
    // Do not invoke completion admission until actual current prefix/use
    // authority and exact physical readiness have been qualified.
    throw const FormatException('OFFICIAL_PREFIX_USE_HOLD');
  }

  Course22Store? get officialCompletionStore {
    if (!_completionBindingEnabled || !P22StagingClient.r1Enabled ||
        backgroundWorker || !_verifiedClient || !policy.clientEdition || isEditor) return null;
    final events = p22ClientEvents, client = _p22;
    if (events == null || client == null) return null;
    return Course22Store(events.db,owner:events.owner,epoch:events.generation,
      completionEvents:events,completionRpc:client.clientEventRpc);
  }

  P22EventDispatch? get _dispatchEvents {
    final events = p22ClientEvents;
    final client = _p22;
    if (events == null || client == null) return null;
    return _eventDispatch ??= P22EventDispatch(
      events,
      client.clientEventRpc,
      android: nativeTransfers || backgroundWorker,
    );
  }

  P22RatingCache? get p22RatingCache {
    final events = p22ClientEvents;
    if (events == null || backgroundWorker) return null;
    return _ratingCache ??= P22RatingCache(
      events,
      canRead: (_) => _verifiedClient,
      rpc: _p22!.clientEventRpc,
    );
  }

  P22RatingPin? ratingPinForCatalog(Map item) {
    final metadata = item['capsuleV2'],
        roots = metadata is Map ? metadata['roots'] : null;
    if (roots is! List ||
        roots.length != 1 ||
        roots.single is! Map ||
        roots.single['type'] != 'template' ||
        roots.single['logicalId'] is! String) {
      return null;
    }
    try {
      return P22RatingPin(roots.single['logicalId'] as String, p22Pin(item));
    } on FormatException {
      return null;
    }
  }

  P22RatingViewBinding? _currentRatingView;
  int _ratingViewSerial = 0;

  /// Build a disclosure view only from a hash-verified immutable snapshot and
  /// a fresh authorized R1 HEAD. Identity flags are preguards, not authority.
  Future<P22RatingViewBinding?> openP22RatingView(
      Map head, Map snapshot, {
      required bool Function() foreground,
      VerifiedCatalogProjection? projection,
    }) async {
    final serial = ++_ratingViewSerial;
    _currentRatingView?.close();
    final cache = p22RatingCache, client = _p22;
    final b = cache?.events.capture();
    if (cache == null || client == null || b == null ||
        !P22StagingClient.r1Enabled || client.r1Credentials == null ||
        isEditor || backgroundWorker || !_verifiedClient || !foreground()) return null;
    bool current() => !_disposed && serial == _ratingViewSerial &&
        foreground() && !isEditor && !backgroundWorker && _verifiedClient &&
        cache.events.current(b) && client.owner() == b.owner &&
        client.epoch() == b.generation;
    try {
      CatalogSnapshotSync.verify(head,snapshot,P22StagingClient.scope);
      final headDigest = contentDigest(head);
      final projectionDigest = projection == null ? null : contentDigest(projection.head);
      if (projection != null &&
          (contentDigest(projection.baseHead) != headDigest ||
           contentDigest(projection.baseSnapshot) != contentDigest(snapshot))) return null;
      final pins = <P22RatingPin>[];
      for (final item in snapshot['items'] as List) {
        final pin = ratingPinForCatalog(item as Map);
        if (pin != null) pins.add(pin);
      }
      if (pins.isEmpty || !current()) return null;
      final sync = p22Catalog, diarySource = diary, policySource = policy;
      late final P22RatingViewBinding view;
      void identityChanged() { if (!current()) view.close(); }
      // CatalogSnapshotSync notifies on a newly committed observed HEAD.
      // Conservatively close the view rather than rebinding its rating leases.
      void catalogChanged() => view.close();
      view = P22RatingViewBinding(
        binding:b, head:head, pins:pins, currentIdentity:current,
        readCurrentHead:() async {
          if (!current()) return false;
          final latest = await client.head(P22StagingClient.scope);
          if (!current() || contentDigest(latest) != headDigest) return false;
          if (projectionDigest != null) {
            final latestProjection = await client.headV2(P22StagingClient.scope);
            if (!current() || contentDigest(latestProjection) != projectionDigest) return false;
          }
          return current();
        },
        onClose:() {
          sync?.removeListener(catalogChanged);
          diarySource?.removeListener(identityChanged);
          policySource.removeListener(identityChanged);
          cache.releaseCurrentView(view);
          if (identical(_currentRatingView,view)) _currentRatingView = null;
        },
      );
      _currentRatingView = view;
      sync?.addListener(catalogChanged);
      diarySource?.addListener(identityChanged);
      policySource.addListener(identityChanged);
      if (!await view.checkHead()) return null;
      return view.isCurrent ? view : null;
    } catch (_) {
      if (serial == _ratingViewSerial) _currentRatingView?.close();
      return null;
    }
  }

  Future<void> refreshP22RatingView(P22RatingViewBinding view,
      P22RatingPin pin) async {
    final cache = p22RatingCache;
    if (cache == null || !identical(_currentRatingView,view) || !view.isCurrent) return;
    try {
      await cache.refreshForCurrentView(view,pin);
    } catch (_) {
      // No legacy downgrade, durable-cache fallback or stale label.
      // A rejected/failed refresh invalidates this exact open view.
      view.close();
    }
  }

  Future<P22RatingOverlay?> readP22CatalogProgramRating(
    P22RatingPin pin,
  ) async {
    final cache = p22RatingCache;
    final binding = cache?.events.capture();
    if (cache == null || binding == null) return null;
    try {
      return await cache.refresh(binding, pin);
    } catch (_) {
      // An ACL/withdraw receipt marks this exact pointer unavailable in the cache.
      // A transport failure may fall back to the last verified same-account value.
      return cache.cached(binding, pin);
    }
  }

  Future<void> freezeP22ProgramRating(SessionRun run) async {
    final rating = p22RatingCache, transport = p22V2;
    final b = rating?.events.capture(), id = run.snapshot.baseTemplateId;
    if (rating == null || b == null || transport == null || id == null) return;
    final origin = policy.catalogOrigins
        .where(
          (o) =>
              o['sourceEndpoint'] ==
                  'https://${P22StagingClient.host}/_staging' &&
              o['key']['type'] == 'template' &&
              o['key']['logicalId'] == id,
        )
        .singleOrNull;
    if (origin == null) return;
    final root = RevisionKey.fromMap(
      Map<String, dynamic>.from(origin['key'] as Map),
    );
    final view = await p22Catalog?.lastGood(P22StagingClient.scope);
    if (!rating.events.current(b) || view == null) return;
    final items = view['snapshot']['items'] as List;
    final slots = items
        .where(
          (o) =>
              o is Map &&
              ratingPinForCatalog(o)?.programId == id &&
              contentDigest(o['capsuleV2']['roots'].single) ==
                  contentDigest(root.toMap()),
        )
        .cast<Map>()
        .toList();
    if (slots.isEmpty || slots.length > 32) return;
    final selected = slots
        .where((o) => o['contentId'] == origin['catalogItemId'])
        .singleOrNull;
    if (selected == null) return;
    final pin = ratingPinForCatalog(selected)!;
    final names = [
      for (final slot in slots)
        P22V2Transfer.installedKey(b.owner, ratingPinForCatalog(slot)!.pin),
    ];
    final installs = await capsules!.database.query(
      'app_settings',
      columns: ['name'],
      where: 'name IN (${List.filled(names.length, '?').join(',')})',
      whereArgs: names,
    );
    if (installs.length != 1 ||
        installs.single['name'] !=
            P22V2Transfer.installedKey(b.owner, pin.pin) ||
        !rating.events.current(b)) {
      return;
    }
    if (!await transport.installed(pin.pin, root) || !rating.events.current(b)) {
      return;
    }
    final exact = await ContentRevisionStore(capsules!.database).get(root);
    if (exact == null || !rating.events.current(b)) return;
    final factory = SessionTemplate.fromMap(exact.payload).plan;
    await freezeP22Rating22(
      rating.events,
      rating,
      b,
      run,
      pin,
      isVerifiedFactoryExecution: (execution, selected) =>
          selected.programId == root.content.id &&
          matchesFactoryRatingPlan22(execution.snapshot.plan, factory),
    );
  }

  void _recoverP22EventIdentity() {
    final identity = (transferOwner, diary?.api?.identityGeneration ?? 0);
    if (_lastEventIdentity == identity) return;
    _lastEventIdentity = identity;
    unawaited(recoverP22ClientEvents().catchError((Object _) {}));
  }

  Future<void> recoverP22ClientEvents({bool immediate = false}) {
    if (backgroundWorker || !(_clientEventsEnabled && _eventPolicyApproved)) {
      return Future.value();
    }
    final pending = _eventRecovery;
    if (pending != null) {
      // A HANDOFF committed during a concurrent cold/resume wake must still get
      // its own priority hint at the next safe dispatch boundary.
      return immediate
          ? pending.then((_) => recoverP22ClientEvents(immediate: true))
          : pending;
    }
    final task = _resumeP22Events(immediate: immediate);
    _eventRecovery = task;
    return task.whenComplete(() {
      if (identical(_eventRecovery, task)) _eventRecovery = null;
    });
  }

  Future<void> _resumeP22Events({required bool immediate}) async {
    final dispatch = _dispatchEvents;
    final events = dispatch?.events;
    final binding = events?.binding();
    if (binding == null || events == null || !events.canDeliver()) return;
    await officialCompletionStore?.recoverAdmittedCompletions();
    await cloudQueue.refresh();
    if (!events.current(binding) || !events.canDeliver()) return;
    final rows = cloudQueue.rows
        .where(
          (row) =>
              row['download']?['kind'] == P22EventDispatch.kind &&
              const [
                'queued',
                'waiting_auth',
                'waiting_network',
                'retry_scheduled',
                'waiting_policy',
              ].contains(row['_work']?['phase']),
        )
        .toList();
    if (rows.isEmpty) return;
    if (nativeTransfers) {
      await _authorizeTransfer();
      if (!events.current(binding) || !events.canDeliver()) return;
      await NativeTransferBridge.wakeExisting(
        binding.owner,
        urgent:
            immediate ||
            rows.any(
              (row) =>
                  row['download']['urgent'] == true &&
                  row['_work']?['phase'] == 'queued',
            ),
      );
    } else {
      for (final row in rows) {
        if (!events.current(binding) || !events.canDeliver()) return;
        if (row['_work']?['phase'] == 'queued' &&
            row['_work']?['runnerEpoch'] == null) {
          await cloudQueue.enqueue(row['_name'] as String);
        }
      }
    }
  }

  P22StagingClient? get p22Media =>
      P22StagingClient.transferEnabled ? _p22 : null;

  P22V2Transfer? get p22V2 {
    final transport = p22Media, store = capsules;
    if (!P22StagingClient.filesV2Enabled || transport == null || store == null) return null;
    return P22V2Transfer(transport, store, P22PackageTransfer(transport, store,
      directDrive: DriveDirectTransfer.enabled ? const DriveDirectTransfer() : null));
  }

  P22V2Course? get p22CoursesV2 {
    final v2 = p22V2;
    return v2 == null ? null : P22V2Course(v2);
  }

  CatalogSnapshotSync? _p22Catalog;
  CatalogSnapshotSync? get p22Catalog {
    if (!P22StagingClient.enabled) return null;
    final transport = _p22;
    if (transport == null) return null;
    return _p22Catalog ??= CatalogSnapshotSync(
      db: transport.db,
      owner: transport.owner,
      epoch: transport.epoch,
      cacheDomain: 'catalog-p22-staging',
      jobKind: 'catalogP22Staging',
      transport: transport,
      deadline: null, // NET-CORE owns connect and response deadlines for ONREZA.
    );
  }

  bool get nativeTransfers =>
      !backgroundWorker && NativeTransferBridge.available &&
      // R1 MASTER requires interactive exact-action step-up. Reuse the
      // foreground queue executor instead of trying to open UI headlessly.
      (!P22StagingClient.r1Enabled || policy.clientEdition);
  AccessPolicy get policy => library.policy;
  SessionController? _editorSource;
  String? _editorBaseline;
  bool get isEditor => _editorSource != null;
  static String _draftToken(CurrentSessionDraft d) =>
      jsonEncode(d.toMap()..remove('updatedAt'));
  bool get hasEditorChanges =>
      isEditor && _draftToken(draft) != _editorBaseline;

  /// Isolated working copy. It shares the catalogue/library, never the current
  /// configuration or history writes. Opening an editor never interrupts a run.
  Future<SessionController> beginEditing() async {
    await flush();
    final editor = SessionController(
      repository: repository,
      library: library,
      modules: modules,
      diary: diary,
      historyAttachments: historyAttachments,
    );
    editor._editorSource = this;
    editor.draft = CurrentSessionDraft.fromMap(draft.toMap());
    editor._editorBaseline = _draftToken(draft);
    editor.assets = List.of(assets);
    editor.templates = List.of(templates);
    editor._templateRevisions.addAll(_templateRevisions);
    editor.runs = List.of(runs);
    editor.nextNumber = nextNumber;
    return editor;
  }

  Future<void> applyEditor() async {
    if (!isEditor) throw StateError('Не открыт редактор');
    await flush();
    final snapshot = CurrentSessionDraft.fromMap(draft.toMap());
    final expected = _editorBaseline;
    await _editorSource!._edit((current) {
      if (_draftToken(current) != expected) {
        throw const LibraryException(
          'Текущая конфигурация изменилась. Закройте редактор без применения и откройте его снова.',
        );
      }
      return snapshot;
    });
    _editorBaseline = _draftToken(snapshot);
    _notify();
  }

  final ModuleCatalog modules;
  final CapsuleService? capsules;
  final HistoryAttachments? historyAttachments;
  final PreviewPlayer? preview;
  final DiaryController? diary;
  final SessionRepository repository;
  AlchemistCatalog? _catalog;
  AlchemistIdentitySession? _catalogIdentity;
  Future<void> signInAlchemistReader() async {
    if (diary?.api?.supportsServerIdentity ?? false) {
      await diary!.signInAuthor(interactive: true);
      notifyListeners();
      return;
    }
    final identity = diary?.identity;
    if (identity == null) {
      throw const FormatException('Вход Google не настроен');
    }
    final token = await (_catalogIdentity ??= AlchemistIdentitySession(
      identity,
    )).token();
    await diary!.api?.authenticateReader(token);
    await diary!.load();
    await diary!.sync();
  }

  Future<void> signOutAlchemist() async {
    await diary?.logout();
    _catalogIdentity?.invalidate();
  }

  AlchemistApi alchemistApi({bool authenticated = true}) {
    final endpoint = (diary?.api?.supportsServerIdentity ?? false)
        ? diary!.api!.base.toString()
        : const String.fromEnvironment('SULFI_ALCHEMIST_API');
    if (endpoint.isEmpty) {
      throw const FormatException(
        'Облачный сервер ещё не подключён в этой сборке. Локальные данные доступны.',
      );
    }
    return AlchemistApi(
      Uri.parse(endpoint),
      r1IdentityOnly: diary?.api?.usesR1Identity == true,
      connection: diary?.api is AlchemistDiaryApi
          ? (diary!.api as AlchemistDiaryApi).connection
          : null,
      identityScope: () => diary?.api?.readerScope ?? 'public',
      identityEpoch: () => diary?.api?.identityGeneration ?? 0,
      onUnauthorized: diary?.api?.refreshRejectedIdentity,
      onAuthenticationFailure: diary?.api?.rejectIdentity,
      credential: !authenticated
          ? () async {
              final api = diary?.api;
              if (api?.supportsServerIdentity == true &&
                  (api!.readerAuthenticated || api.readerScope != 'public')) {
                return api.verifiedIdentityToken();
              }
              return null;
            }
          : () async {
              if (diary?.api?.supportsServerIdentity ?? false) {
                return diary!.api!.verifiedIdentityToken();
              }
              final identity = diary?.identity;
              if (identity == null) {
                throw const FormatException('Вход Google ещё не настроен');
              }
              return (_catalogIdentity ??= AlchemistIdentitySession(
                identity,
              )).token();
            },
    );
  }

  AlchemistCatalog get catalog => _catalog ??= AlchemistCatalog(
    this,
    api:
        (diary?.api?.supportsServerIdentity ?? false) ||
            const String.fromEnvironment('SULFI_ALCHEMIST_API').isNotEmpty
        ? alchemistApi()
        : null,
  );
  Future<void> ensurePublicationIdentity() async {
    if (diary?.api?.supportsServerIdentity ?? false) {
      await diary!.restoreSignIn();
      if (diary!.api!.usesR1Identity) {
        await diary!.api!.refreshIdentity();
      } else {
        await diary!.api!.verifiedIdentityToken();
      }
      policy.applyVerifiedServerRole(diary!.api!.verifiedRole);
      if (!diary!.api!.readerAuthenticated ||
          diary!.api!.verifiedRole != 'MASTER' ||
          policy.clientEdition) {
        throw const DiaryApiException(
          'Сервер не разрешил публикацию для этого аккаунта.',
          DiaryFailure.blocked,
        );
      }
    }
  }

  AlchemistWorkQueue? _cloudQueue;
  String? get transferOwner =>
      catalog.api?.ownerBinding ?? (catalog.api == null ? null : 'public');
  Future<void> _authorizeTransfer() async {
    final rows = await capsules!.database.query(
      'app_settings',
      where: 'name=?',
      whereArgs: ['transfer_network_policy18'],
    );
    final networkPolicy = rows.isEmpty ? 'any' : rows.single['value'] as String;
    await NativeTransferBridge.authorize(
      catalog.api!,
      diary?.api,
      networkPolicy: networkPolicy,
    );
  }

  Future<void> applyTransferNetworkPolicy() async {
    if (!nativeTransfers) return;
    await _authorizeTransfer();
    await cloudQueue.refresh();
    if (cloudQueue.rows.any(
      (r) =>
          r['_work']?['executor'] == 'android18' &&
          const [
            'queued',
            'running',
            'preparing',
            'waiting_network',
            'retry_scheduled',
            'waiting_policy',
          ].contains(r['_work']?['phase']),
    )) {
      await NativeTransferBridge.start();
    }
  }

  AlchemistWorkQueue get cloudQueue => _cloudQueue ??= AlchemistWorkQueue(
    db: capsules!.database,
    owner: () => transferOwner,
    prepareTask: prepareCloudTask,
    dispatch: nativeTransfers ? NativeTransferBridge.start : null,
    canAutoRecover: nativeTransfers
        ? () async {
            final status = await NativeTransferBridge.channel
                .invokeMapMethod<String, dynamic>('status');
            return status == null || status['needsUserStart'] != true;
          }
        : null,
    nativeControl: nativeTransfers
        ? (name, action) async {
            if (action == 'resume') await _authorizeTransfer();
            await NativeTransferBridge.control(name, action, transferOwner!);
          }
        : null,
    send: sendCloudTask,
    worker: backgroundWorker,
  );
  Future<void> prepareCloudTask(String name, Map<String, dynamic> row) async {
    if (row['download']?['kind'] == P22EventDispatch.kind) {
      final dispatch = _dispatchEvents;
      if (dispatch == null) throw AlchemistFailure.server(403,'P22_EVENT_POLICY_REQUIRED');
      dispatch.checkAvailable();
      return;
    }
    if (name.startsWith('alchemist_download:') ||
        name.startsWith('alchemist_read_sync_queue:')) {
      return;
    }
    await ensurePublicationIdentity();
  }

  Future<void> sendCloudTask(
    String name,
    Map<String, dynamic> value,
    bool Function() stop,
    void Function(String) stage,
    void Function(int, int) progress,
  ) async {
    if (value['download']?['kind'] == P22EventDispatch.kind) {
      final dispatch = _dispatchEvents;
      if (dispatch == null) throw AlchemistFailure.server(403,'P22_EVENT_POLICY_REQUIRED');
      stage('p22_event_sending');
      await dispatch.execute(name,value,stop);
      return;
    }
    if (value['download']?['kind'] == 'feedback22') {
      final store = feedback22;
      if (store == null || project22 == null) {
        throw const FormatException('PROJECT22_UNAVAILABLE');
      }
      stage('feedback_sending');
      await store.execute(value, stop);
      return;
    }
    if (value['download']?['kind'] == 'projectMetadata22') {
      final runtime = project22;
      if (runtime == null) throw const FormatException('PROJECT22_UNAVAILABLE');
      stage('catalog_checking');
      await runtime.execute(value, stop);
      return;
    }
    if (value['download']?['kind'] == 'p22CoursePublishV2') {
      final courses = p22CoursesV2, account = transferOwner;
      if (courses == null || !policy.isAuthor || account == null || account != value['ownerBinding']) {
        throw AlchemistFailure.server(403,'PUBLISH_DENIED');
      }
      if (stop()) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      stage('publishing');
      final receipt = await courses.publish(p22Map(value['download']['body']));
      if (stop() || account != transferOwner) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      await capsules!.database.transaction((tx) async {
        final rows = await tx.query('app_settings',where:'name=?',whereArgs:[name]);
        if (rows.isEmpty || stop()) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
        final row = p22Map(jsonDecode(rows.single['value'] as String));
        final work = p22Map(row['_work']);
        if (row['ownerBinding'] != account || work['revision'] != value['_work']?['revision']) {
          throw const FormatException('P22_JOB_CHANGED');
        }
        row['_work'] = {...work,'receipt':receipt};
        await tx.update('app_settings',{'value':jsonEncode(row)},where:'name=?',whereArgs:[name]);
        if (stop()) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      });
      stage('catalog_committed');
      return;
    }
    if (value['download']?['kind'] == 'p22FilesV2') {
      final transport = p22V2, account = transferOwner;
      if (transport == null) throw AlchemistFailure.server(409, 'V2_CAPABILITY_REQUIRED');
      if (account == null || account != value['ownerBinding']) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      final epoch = transport.client.epoch(), intent = p22Map(value['download']);
      final state = Map<String, dynamic>.from(value['_work']?['p22V2'] ?? {});
      bool interrupted() => stop() || transferOwner != account || epoch != transport.client.epoch();
      Future<void> save(Map<String, dynamic> state, {Map<String,dynamic>? receipt}) async {
        await capsules!.database.transaction((tx) async {
          final rows = await tx.query('app_settings', where:'name=?', whereArgs:[name]);
          if (rows.isEmpty || interrupted()) throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
          final row = p22Map(jsonDecode(rows.single['value'] as String));
          final work = p22Map(row['_work']);
          if (row['ownerBinding'] != account || work['revision'] != value['_work']?['revision']) {
            throw const FormatException('P22_JOB_CHANGED');
          }
          row['_work'] = {...work, 'p22V2':state, 'receipt':?receipt};
          await tx.update('app_settings', {'value':jsonEncode(row)}, where:'name=?', whereArgs:[name]);
          if (interrupted()) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
        });
      }
      final receipt = await transport.execute(intent,state,checkpoint:save,
        interrupted:interrupted,stage:stage,progress:progress);
      await save(state,receipt:receipt);
      stage(intent['direction'] == 'upload' ? 'catalog_committed' : 'installed');
      return;
    }
    if (value['download']?['kind'] == 'p22Package') {
      final transport = p22Media;
      final account = transferOwner;
      if (transport == null ||
          account == null ||
          value['ownerBinding'] != account) {
        throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
      }
      final generation = transport.epoch();
      final task = Map<String, dynamic>.from(value['download']);
      final command = Map<String, dynamic>.from(task['command']);
      final local = Map<String, String>.from(task['localFiles'] ?? const {});
      if (command['direction'] == 'upload') {
        if (policy.clientEdition) {
          throw AlchemistFailure.server(403, 'PACKAGE_PUBLISH_DENIED');
        }
        final directory = task['publishCapsule'] == null
            ? library.directory
            : Directory(
                p.join(library.directory.parent.path, 'alchemist_packages'),
              );
        final root = await directory.resolveSymbolicLinks();
        for (final entry in local.entries.toList()) {
          final resolved = await File(entry.value).resolveSymbolicLinks();
          if (!p.isWithin(root, resolved)) {
            throw const FormatException('P22_SOURCE_OUTSIDE_LIBRARY');
          }
          local[entry.key] = resolved;
        }
      }
      stage('transferring');
      final package = P22PackageTransfer(
        transport,
        capsules!,
        directDrive: DriveDirectTransfer.enabled
            ? const DriveDirectTransfer()
            : null,
      );
      bool interrupted() =>
          stop() || transferOwner != account || transport.epoch() != generation;
      final result = await package.execute(
        command,
        localFiles: local,
        interrupted: interrupted,
        progress: progress,
      );
      final selection = task['capsuleSelection'] as List?;
      final publish = task['publishCapsule'] as Map?;
      Map<String, dynamic>? publishedHead;
      if (selection != null) {
        stage('installing');
        await package.installCapsule(
          command,
          selection
              .map((raw) => RevisionKey.fromMap(Map<String, dynamic>.from(raw)))
              .toList(),
          result.downloaded,
          interrupted: interrupted,
        );
      } else if (publish != null) {
        stage('publishing');
        publishedHead = await package.publishCapsule(
          Map<String, dynamic>.from(publish),
          result.receipt,
          interrupted: interrupted,
        );
      }
      await capsules!.database.transaction((tx) async {
        final rows = await tx.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [name],
        );
        if (rows.isEmpty ||
            stop() ||
            transferOwner != account ||
            transport.epoch() != generation) {
          throw AlchemistFailure.server(401, 'ACCOUNT_CHANGED');
        }
        final record = Map<String, dynamic>.from(
          jsonDecode(rows.single['value'] as String),
        );
        final original = (record['_work'] as Map?)?['revision'];
        if (record['ownerBinding'] != account ||
            original != (value['_work'] as Map?)?['revision']) {
          throw const FormatException('P22_JOB_CHANGED');
        }
        record['_work'] = {
          ...Map<String, dynamic>.from(record['_work']),
          'receipt': result.receipt,
          'p22Downloaded': result.downloaded,
          'p22Installed': ?selection,
          'p22PublishedHead': ?publishedHead,
        };
        await tx.update(
          'app_settings',
          {'value': jsonEncode(record)},
          where: 'name=?',
          whereArgs: [name],
        );
      });
      stage(
        selection != null
            ? 'installed'
            : publishedHead != null
            ? 'catalog_committed'
            : 'package_transferred',
      );
      return;
    }
    if (value['download']?['kind'] == 'catalogP22Staging') {
      final sync = p22Catalog;
      if (sync == null) throw const FormatException('P22_CATALOG_UNAVAILABLE');
      stage('catalog_checking');
      await sync.execute(value, stop);
      return;
    }
    if (value['download']?['kind'] == 'catalogSnapshot20') {
      final runtime = metadata;
      if (runtime != null) {
        stage('catalog_checking');
        await runtime.execute(value, stop);
        return;
      }
      final sync = snapshotSync;
      if (sync == null) {
        throw const AlchemistFailure(
          'Новый протокол каталога ещё не подключён.',
          422,
          'SNAPSHOT_PROTOCOL_UNAVAILABLE',
          DiaryFailure.invalidData,
        );
      }
      stage('verifying');
      await sync.execute(value, stop);
      final scope = value['download']['scope'] as String;
      final view = await sync.lastGood(scope);
      if (!stop() && transferOwner == value['ownerBinding'] && view != null) {
        diary?.applyVerifiedVitrine(view, scope);
      }
      return;
    }
    if (name.startsWith('alchemist_read_sync_queue:')) {
      final parameters = <String, dynamic>{
        for (final key in ['requestId', 'ifMatch', 'entries']) key: value[key],
      };
      final receipt = await catalog.api!.call('sync.push', parameters);
      await capsules!.database.transaction((tx) async {
        final rows = await tx.query(
          'app_settings',
          where: 'name=?',
          whereArgs: [name],
        );
        if (rows.isEmpty) return;
        final record = Map<String, dynamic>.from(
          jsonDecode(rows.single['value'] as String),
        );
        if (record['ownerBinding'] != transferOwner ||
            record['requestId'] != value['requestId']) {
          throw const FormatException('Очередь синхронизации изменилась');
        }
        record['_work'] = {
          ...Map<String, dynamic>.from(record['_work']),
          'receipt': receipt,
        };
        await tx.update(
          'app_settings',
          {'value': jsonEncode(record)},
          where: 'name=?',
          whereArgs: [name],
        );
      });
      stage('reader_synced');
      return;
    }
    if (name.startsWith('alchemist_download:')) {
      final d = Map<String, dynamic>.from(value['download']);
      stage('transferring');
      final install = AlchemistInstall(capsules!, catalog.api!);
      if (d['kind'] == 'install') {
        await install.install(
          Map<String, dynamic>.from(d['card']),
          interrupted: stop,
          progress: progress,
        );
      } else if (d['kind'] == 'media') {
        final descriptor = Map<String, dynamic>.from(d['descriptor']);
        final f = await install.downloadAsset(
          descriptor,
          interrupted: stop,
          progress: progress,
        );
        if (stop()) throw const FormatException('Передача приостановлена');
        if (d['target'] case final String target) {
          final allowed = p.join(library.directory.parent.path, 'diary_media');
          if (!p.isWithin(allowed, target)) {
            throw const FormatException('Путь медиа вне приватного хранилища');
          }
          final destination = File(target);
          await destination.parent.create(recursive: true);
          if (await destination.exists()) {
            if ((await sha256.bind(destination.openRead()).first).toString() !=
                descriptor['sha256']) {
              throw const FormatException(
                'Прежний файл не заменён: конфликт контрольной суммы',
              );
            }
          } else {
            final tmp = File('$target.transfer18.part');
            await f.copy(tmp.path);
            if (stop()) throw const FormatException('Передача приостановлена');
            await tmp.rename(target);
          }
        }
        d['localPath'] = f.path;
        await capsules!.database.transaction((tx) async {
          final current = await tx.query(
            'app_settings',
            where: 'name=?',
            whereArgs: [name],
          );
          if (current.isEmpty) {
            throw const FormatException('Задача отсутствует');
          }
          final record = Map<String, dynamic>.from(
            jsonDecode(current.single['value'] as String),
          );
          if (record['ownerBinding'] != transferOwner) {
            throw const FormatException('Аккаунт изменился');
          }
          record['download'] = d;
          await tx.update(
            'app_settings',
            {'value': jsonEncode(record)},
            where: 'name=?',
            whereArgs: [name],
          );
        });
      } else {
        throw const FormatException('Неизвестный вид загрузки');
      }
      stage('installed');
      return;
    }
    if (name.startsWith('alchemist_card:')) {
      if (value['requestedAction'] case final String action) {
        await catalog.transition(value, action);
        return;
      }
      await catalog.publish(
        value,
        interrupted: stop,
        onStage: stage,
        progress: progress,
      );
    } else {
      final api = diary?.api;
      if (api is! AlchemistDiaryApi) {
        throw const FormatException('Сервер не подключён');
      }
      final previous = api.beforePublication;
      api.beforePublication = (entry) => commitAnnouncementDependency(
        catalog,
        entry,
        interrupted: stop,
        onStage: stage,
        progress: progress,
      );
      try {
        await api.sendQueued(
          name,
          interrupted: stop,
          onStage: stage,
          progress: progress,
        );
      } finally {
        api.beforePublication = previous;
      }
      await diary!.load();
    }
  }

  Future<void> _enqueueReaderSync(String name) async {
    final owner = transferOwner;
    if (owner == null || owner == 'public') return;
    await capsules!.database.transaction((tx) async {
      final rows = await tx.query(
        'app_settings',
        where: 'name=?',
        whereArgs: [name],
      );
      if (rows.isEmpty) return;
      final record = Map<String, dynamic>.from(
        jsonDecode(rows.single['value'] as String),
      );
      if (record['ownerBinding'] != null && record['ownerBinding'] != owner) {
        throw const FormatException('Другой владелец синхронизации');
      }
      record['ownerBinding'] = owner;
      record.putIfAbsent('_work', () => initialQueuedWork(record, owner));
      await tx.update(
        'app_settings',
        {'value': jsonEncode(record)},
        where: 'name=?',
        whereArgs: [name],
      );
    });
    await cloudQueue.enqueue(name);
  }

  Future<String> queueP22Package(
    Map<String, dynamic> command, {
    required String title,
    Map<String, String> localFiles = const {},
    Map<String, dynamic>? publishCapsule,
    List<RevisionKey>? capsuleSelection,
  }) async {
    final transport = p22Media;
    final account = transferOwner;
    if (transport == null || account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    final operationId = command['operationId'];
    if (operationId is! String ||
        !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(operationId)) {
      throw const FormatException('P22_PACKAGE_OPERATION');
    }
    if (command['direction'] == 'upload' && !policy.isAuthor) {
      throw AlchemistFailure.server(403, 'PACKAGE_PUBLISH_DENIED');
    }
    final selected = capsuleSelection?.map((key) => key.toMap()).toList();
    final suffix = selected == null ? '' : ':${contentDigest(selected)}';
    final name = 'alchemist_download:$account:p22-package:$operationId$suffix';
    await cloudQueue.enqueueDownload(name, {
      'kind': 'p22Package',
      'title': title,
      'command': command,
      'localFiles': localFiles,
      'publishCapsule': ?publishCapsule,
      'capsuleSelection': ?selected,
    });
    return name;
  }


  /// Foreground editor confirms the exact already persisted preview, without
  /// replacing the frozen download intent or generating a new requestId.
  Future<void> confirmP22Cascade(String name,Map preview,{
    required String expectedRevision, required String expectedOwner,required int expectedEpoch,
  }) async {
    final client=p22V2?.client;
    bool current()=>client!=null&&!backgroundWorker&&!isEditor&&policy.isAuthor&&
      transferOwner==expectedOwner&&client.owner()==expectedOwner&&client.epoch()==expectedEpoch;
    if(!current())throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    client!.requireProjectionEffects();
    await capsules!.database.transaction((tx) async {
      if(!current())throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
      final rows=await tx.query('app_settings',where:'name=?',whereArgs:[name]);
      if(rows.length!=1)throw const FormatException('P22_JOB_CHANGED');
      final row=p22Map(jsonDecode(rows.single['value'] as String));
      final work=p22Map(row['_work']),intent=p22Map(row['download']),state=p22Map(work['p22V2']);
      if(row['ownerBinding']!=expectedOwner||work['revision']!=expectedRevision||
        work['code']!='V2_CASCADE_CONFIRM_REQUIRED'||work['phase']!='waiting_auth'||
        intent['kind']!='p22FilesV2'||intent['direction']!='upload'||intent['cascade']!=true||
        state['pending']!=null||state['receipt']!=null||
        !p22Equal(state['cascadePreview'],preview)||!p22Sha(preview['cascadeHash'])){
        throw const FormatException('P22_JOB_CHANGED');
      }
      state['confirmedCascade']=p22Map(jsonDecode(jsonEncode(preview)));
      row['_work']={...work,'p22V2':state,'autoResume':false,'code':'WAITING_AUTH',
        'phase':'waiting_auth','state':'WAITING_AUTH'};
      await tx.update('app_settings',{'value':jsonEncode(row)},where:'name=?',whereArgs:[name]);
      if(!current())throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
    });
    // Existing foreground authentication/resume must be used explicitly.
    await cloudQueue.refresh();
  }

  Future<String> queueP22V2(Map<String, dynamic> intent) async {
    final v2 = p22V2, account = transferOwner;
    if (v2 == null || account == null || account == 'public') {
      throw AlchemistFailure.server(401, 'AUTH_REQUIRED');
    }
    if (intent['direction'] == 'upload' && !policy.isAuthor) {
      throw AlchemistFailure.server(403, 'PUBLISH_DENIED');
    }
    final epoch = v2.client.epoch();
    final child=intent['child'];
    if(child!=null){
      if(!policy.clientEdition||intent['direction']!='download'||intent['course']!=null||
          child is! Map||child.length!=4||
          !const ['snapshotId','projectionId','node','subgraphHash'].every(child.containsKey)){
        throw const FormatException('V2_CHILD_INTENT');
      }
      if(!P22StagingClient.r1Enabled||
          !(await v2.client.contentCapabilities()).contains(p22ChildCapability)){
        throw AlchemistFailure.server(409,'V2_CHILD_EFFECT_HOLD');
      }
    }
    final fingerprint = contentDigest(intent['direction'] == 'upload'
        ? intent : child!=null
        ? [intent['pin'],child['snapshotId'],child['projectionId'],child['node'],child['subgraphHash']]
        : [intent['pin'],intent['course']]);
    final prefix = 'alchemist_download:$account:p22-v2:$fingerprint';
    await cloudQueue.refresh();
    final existing = cloudQueue.rows.where((row) => row['ownerBinding'] == account &&
      (row['_name'] == prefix || (row['_name'] as String).startsWith('$prefix:')) &&
      !(const ['complete','cancelled','failed_permanent'].contains(row['_work']?['phase']))).firstOrNull;
    if (account != transferOwner || epoch != v2.client.epoch()) throw AlchemistFailure.server(401,'ACCOUNT_CHANGED');
    if (existing != null) return existing['_name'] as String;
    final upload = intent['direction'] == 'upload';
    final identity = upload ? fingerprint : newId();
    final name = upload ? prefix : '$prefix:$identity';
    await cloudQueue.enqueueDownload(name, {'kind':'p22FilesV2',...intent,'requestId':identity});
    return name;
  }

  Future<String> queueP22CoursePublication(Map<String,dynamic> body, String title) async {
    final account = transferOwner;
    if (p22CoursesV2 == null || account == null || !policy.isAuthor) {
      throw AlchemistFailure.server(403,'PUBLISH_DENIED');
    }
    final name = 'alchemist_download:$account:p22-v2-course:${body['requestId']}';
    await cloudQueue.enqueueDownload(name, {'kind':'p22CoursePublishV2','title':title,'body':body});
    return name;
  }

  Future<String> installInBackground(Map<String, dynamic> card) async {
    final name =
        'alchemist_download:$transferOwner:install:${card['catalogItemId']}:${card['immutableRevisionId']}';
    await cloudQueue.enqueueDownload(name, {
      'kind': 'install',
      'card': card,
      'title': card['card']?['title'],
    });
    return name;
  }

  Future<File> downloadAsset(
    Map<String, dynamic> descriptor, {
    String? target,
  }) async {
    if (!nativeTransfers) {
      return AlchemistInstall(
        capsules!,
        catalog.api!,
      ).downloadAsset(descriptor);
    }
    final name =
        'alchemist_download:$transferOwner:media:${descriptor['assetRevisionId']}:${descriptor['sha256']}:${contentDigest({'target': target})}';
    await cloudQueue.enqueueDownload(name, {
      'kind': 'media',
      'descriptor': descriptor,
      'target': target,
      'title': 'Медиа дневника или обложка',
    });
    final until = DateTime.now().add(const Duration(minutes: 3));
    while (DateTime.now().isBefore(until)) {
      await cloudQueue.refresh();
      final row = cloudQueue.rows.where((r) => r['_name'] == name).firstOrNull;
      if (row?['_work']?['phase'] == 'complete' &&
          row?['download']?['localPath'] is String) {
        return File(row!['download']['localPath']);
      }
      if (const [
        'failed',
        'failed_permanent',
        'cancelled',
        'waiting_auth',
      ].contains(row?['_work']?['phase'])) {
        throw const FormatException(
          'Откройте очередь передач: загрузка требует внимания',
        );
      }
      await Future<void>.delayed(const Duration(milliseconds: 750));
    }
    throw const FormatException(
      'Загрузка продолжается в Android. Состояние доступно в очереди передач.',
    );
  }

  final LibraryService library;
  CurrentSessionDraft draft = CurrentSessionDraft(
    plan: SessionPlan(steps: const []),
    updatedAt: DateTime.now().toUtc(),
  );
  List<SessionTemplate> templates = [];
  List<AudioAsset> assets = [];
  List<SessionRun> runs = [];
  int nextNumber = 1;
  bool saving = false;
  String? saveError;
  bool _disposed = false;
  Future<void> _tail = Future.value();
  AudioAsset? asset(String? id) => assets.where((a) => a.id == id).firstOrNull;
  SessionTemplate? get baseTemplate =>
      templates.where((t) => t.id == draft.baseTemplateId).firstOrNull;

  // Audio length is measured library metadata, not an editable trim. A cache
  // refresh must not turn every occurrence into a composition edit.
  int? _comparisonAudioDuration(SessionStep step) =>
      asset(step.audioAssetId)?.durationMs ?? step.durationMs;
  bool moduleDiffersFromSource(PhaseChild instance) {
    if (!instance.isModule || instance.definitionVersion == null) return false;
    final source = modules.source(
      instance.definitionId!,
      instance.definitionVersion!,
      revision: instance.sourceRevision,
    );
    return source != null &&
        stepsComposition(
              source.items,
              audioDuration: _comparisonAudioDuration,
            ) !=
            stepsComposition(
              instance.items,
              audioDuration: _comparisonAudioDuration,
            );
  }

  final List<SessionTemplate> _templateRevisions = [];
  bool get templateDiffersFromSource {
    final matches = [..._templateRevisions, ...templates]
        .where(
          (t) =>
              t.id == draft.baseTemplateId &&
              t.version == draft.baseTemplateVersion,
        )
        .toList();
    final source =
        matches.isNotEmpty &&
            matches
                    .map(
                      (t) => planComposition(
                        t.plan,
                        audioDuration: _comparisonAudioDuration,
                      ),
                    )
                    .toSet()
                    .length ==
                1
        ? matches.first
        : null;
    return source != null &&
        draft.baseTemplateVersion == source.version &&
        planComposition(source.plan, audioDuration: _comparisonAudioDuration) !=
            planComposition(
              draft.plan,
              audioDuration: _comparisonAudioDuration,
            );
  }

  Future<void> initialize({void Function(String)? onStage}) async {
    onStage?.call('LD-11A');
    if (!isEditor) await repository.interruptUnfinished();
    await reload(onStage: onStage);
    onStage?.call('LD-11H');
    final extension = project22;
    if (extension != null) {
      await extension.restore();
      unawaited(extension.refresh(cloudQueue).catchError((Object _) {}));
    }
    final signals = p22AdminSignals;
    if (signals != null) {
      await signals.restoreCached().catchError((Object _) {});
    }
    if (p22ClientEvents != null) {
      diary?.addListener(_recoverP22EventIdentity);
      _recoverP22EventIdentity();
    }
    onStage?.call('LD-11I');
    final runtime = metadata;
    if (runtime != null) {
      await runtime.restoreConfig();
      unawaited(() async {
        try {
          await runtime.refresh(cloudQueue);
        } catch (_) {
          /* LastGood and queue remain. */
        }
      }());
    }
  }

  Future<void> reload({void Function(String)? onStage}) async {
    await flush();
    onStage?.call('LD-11B');
    await modules.load();
    onStage?.call('LD-11C');
    assets = await library.repository.list();
    onStage?.call('LD-11D');
    templates = await repository.templates();
    onStage?.call('LD-11E');
    if (repository is SqliteSessionRepository) {
      _templateRevisions.clear();
      for (final r in await ContentRevisionStore(
        (repository as SqliteSessionRepository).database,
      ).list()) {
        if (r.key.content.type == ContentType.template) {
          _templateRevisions.add(SessionTemplate.fromMap(r.payload));
        }
      }
    }
    onStage?.call('LD-11F');
    runs = await repository.history();
    nextNumber = await repository.nextNumber();
    if (isEditor) {
      final refreshed = draft.plan.allSteps.map((s) {
        final actual = asset(s.audioAssetId);
        return s.kind == StepKind.audio &&
                actual != null &&
                actual.durationMs != s.durationMs
            ? s.copyWith(durationMs: actual.durationMs)
            : s;
      }).toList();
      if (refreshed.any(
        (s) =>
            draft.plan.allSteps.firstWhere((v) => v.id == s.id).durationMs !=
            s.durationMs,
      )) {
        draft = draft.copyWith(plan: draft.plan.copyWith(steps: refreshed));
      }
      _notify();
      return;
    }
    onStage?.call('LD-11G');
    final stored = await repository.loadDraft();
    if (stored != null) {
      draft = stored;
    } else {
      final base = templates.where((t) => t.isDefault).firstOrNull;
      var usable = base != null;
      if (base != null) {
        for (final s in base.plan.steps) {
          if (s.kind == StepKind.audio) {
            final a = asset(s.audioAssetId);
            if (a == null || !await library.fileFor(a).exists()) usable = false;
          }
        }
      }
      draft = usable && base != null
          ? CurrentSessionDraft.fromTemplate(base)
          : CurrentSessionDraft(
              plan: SessionPlan(steps: const []),
              updatedAt: DateTime.now().toUtc(),
            );
      await repository.saveDraft(draft);
    }
    _notify();
  }

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  Future<void> flush() => _tail;
  Future<void> _edit(CurrentSessionDraft Function(CurrentSessionDraft) change) {
    final result = _tail.then((_) async {
      saving = true;
      saveError = null;
      _notify();
      try {
        final next = change(draft);
        _validate(next.plan);
        if (!isEditor) await repository.saveDraft(next);
        draft = next;
      } catch (_) {
        saveError = 'Изменения не сохранены. Повторите действие.';
        rethrow;
      } finally {
        saving = false;
        _notify();
      }
    });
    _tail = result.catchError((Object _) {});
    return result;
  }

  void _validate(SessionPlan plan) {
    if (plan.allSteps.map((s) => s.id).toSet().length != plan.allSteps.length) {
      throw const LibraryException('Повторяется ID элемента.');
    }
    for (final s in plan.allSteps) {
      if (s.delayBeforeSeconds < 0 || s.delayBeforeSeconds > 5995) {
        throw const LibraryException(
          'Пауза должна быть от 00:00 до 99:55 с шагом 1 секунда.',
        );
      }
      if (s.durationMs != null && s.durationMs! < 0) {
        throw const LibraryException('Неверная длительность.');
      }
      if (s.kind == StepKind.audio && s.audioAssetId == null) {
        throw const LibraryException('Не выбран аудиофайл.');
      }
    }
  }

  Future<void> changePhases(
    List<PhaseInstance> Function(List<PhaseInstance>) change,
  ) => _edit(
    (d) => d.copyWith(
      plan: modularize(d.plan)
          .copyWith(phases: change(modularize(d.plan).phases!)),
    ),
  );
  Future<String> createPhase(String typeId) async {
    final type = phaseTypes.firstWhere((p) => p.id == typeId);
    final id = newId();
    await changePhases(
      (p) => [...p, PhaseInstance(id: id, typeId: typeId, title: type.title)],
    );
    return id;
  }

  Future<void> updatePhase(PhaseInstance phase) =>
      changePhases((p) => p.map((v) => v.id == phase.id ? phase : v).toList());
  Future<void> addModule(String phaseId, ModuleDefinition module) =>
      changePhases(
        (phases) => phases
            .map(
              (p) => p.id == phaseId
                  ? p.copyWith(
                      children: [...p.children, module.instantiate(p.id)],
                    )
                  : p,
            )
            .toList(),
      );
  Future<void> addLoose(String phaseId, SessionStep step, {String? childId}) =>
      changePhases(
        (phases) => phases
            .map(
              (p) => p.id != phaseId
                  ? p
                  : p.copyWith(
                      children: childId == null
                          ? [
                              ...p.children,
                              PhaseChild(
                                id: newId(),
                                title: step.title,
                                items: [
                                  step.copyWith(id: newId(), groupId: p.id),
                                ],
                              ),
                            ]
                          : p.children
                                .map(
                                  (c) => c.id == childId
                                      ? c.copyWith(
                                          items: [
                                            ...c.items,
                                            step.copyWith(
                                              id: newId(),
                                              groupId: p.id,
                                            ),
                                          ],
                                        )
                                      : c,
                                )
                                .toList(),
                    ),
            )
            .toList(),
      );
  Future<void> updateChild(String phaseId, PhaseChild child) => changePhases(
    (p) => p
        .map(
          (v) => v.id == phaseId
              ? v.copyWith(
                  children: v.children
                      .map((c) => c.id == child.id ? child : c)
                      .toList(),
                )
              : v,
        )
        .toList(),
  );
  Future<void> removeChild(String phaseId, String id) => changePhases(
    (p) => p
        .map(
          (v) => v.id == phaseId
              ? v.copyWith(
                  children: v.children.where((c) => c.id != id).toList(),
                )
              : v,
        )
        .toList(),
  );
  Future<void> setText({String? topic, String? notes}) =>
      _edit((d) => d.copyWith(topicText: topic, notes: notes));
  Future<void> addAudio(AudioAsset a, {String? afterId, String? groupId}) =>
      _edit((d) {
        final list = [...d.plan.steps];
        final index = afterId == null
            ? list.length
            : list.indexWhere((s) => s.id == afterId) + 1;
        final group = groupId == null
            ? d.plan.availableGroups
                  .where((g) => g.category == a.category)
                  .firstOrNull
            : d.plan.availableGroups.where((g) => g.id == groupId).firstOrNull;
        list.insert(
          index,
          SessionStep(
            id: newId(),
            kind: StepKind.audio,
            title: a.title,
            audioAssetId: a.id,
            description: a.description,
            durationMs: a.durationMs,
            groupId: group?.id ?? groupId,
          ),
        );
        return d.copyWith(
          plan: d.plan.copyWith(
            steps: list,
            groups: _registerGroup(d.plan, group),
          ),
        );
      });
  List<StageGroup> _registerGroup(SessionPlan plan, StageGroup? group) => [
    ...plan.groups,
    if (group != null && !plan.groups.any((g) => g.id == group.id)) group,
  ];
  Future<void> addBlock(StepKind kind, int? durationMs, {String? groupId}) =>
      _edit((d) {
        final group = d.plan.availableGroups
            .where(
              (g) => groupId == null
                  ? g.category == AudioCategory.work
                  : g.id == groupId,
            )
            .firstOrNull;
        return d.copyWith(
          plan: d.plan.copyWith(
            groups: _registerGroup(d.plan, group),
            steps: [
              ...d.plan.steps,
              SessionStep(
                id: newId(),
                kind: kind,
                title: kind.label,
                durationMs: durationMs,
                groupId: group?.id ?? groupId,
              ),
            ],
          ),
        );
      });
  Future<void> updateStep(SessionStep step) => _edit(
    (d) => d.copyWith(
      plan: d.plan.copyWith(
        steps: d.plan.allSteps.map((s) => s.id == step.id ? step : s).toList(),
      ),
    ),
  );
  Future<void> setDelay(String id, int seconds) => _edit(
    (d) => d.copyWith(
      plan: d.plan.copyWith(
        steps: d.plan.allSteps
            .map(
              (s) => s.id == id ? s.copyWith(delayBeforeSeconds: seconds) : s,
            )
            .toList(),
      ),
    ),
  );
  Future<void> remove(String id) => _edit(
    (d) => d.copyWith(
      plan: d.plan.copyWith(
        steps: d.plan.allSteps.where((s) => s.id != id).toList(),
        clearExit: d.plan.exitStepId == id,
      ),
    ),
  );
  Future<void> duplicate(String id) => _edit((d) {
    final list = [...d.plan.steps];
    final index = list.indexWhere((s) => s.id == id);
    if (index >= 0) list.insert(index + 1, list[index].copyWith(id: newId()));
    return d.copyWith(plan: d.plan.copyWith(steps: list));
  });
  Future<void> reorder(int oldIndex, int newIndex) => _edit((d) {
    final list = [...d.plan.steps];
    if (newIndex > oldIndex) newIndex--;
    list.insert(newIndex, list.removeAt(oldIndex));
    return d.copyWith(plan: d.plan.copyWith(steps: list));
  });
  Future<void> setGroup(String id, String? groupId) => _edit((d) {
    final group = d.plan.availableGroups
        .where((g) => g.id == groupId)
        .firstOrNull;
    return d.copyWith(
      plan: d.plan.copyWith(
        groups: _registerGroup(d.plan, group),
        steps: d.plan.steps
            .map(
              (s) => s.id == id
                  ? s.copyWith(groupId: groupId, ungroup: groupId == null)
                  : s,
            )
            .toList(),
      ),
    );
  });
  Future<void> addGroup(String name, {String description = ''}) => _edit((d) {
    final existing = d.plan.availableGroups
        .where((g) => g.name.toLowerCase() == name.trim().toLowerCase())
        .firstOrNull;
    final group =
        existing ??
        StageGroup(
          id: newId(),
          name: name.trim(),
          description: description.trim(),
        );
    return d.copyWith(
      plan: d.plan.copyWith(groups: _registerGroup(d.plan, group)),
    );
  });
  Future<void> setExit(String? stepId) => _edit(
    (d) => d.copyWith(
      plan: d.plan.copyWith(exitStepId: stepId, clearExit: stepId == null),
    ),
  );
  Future<SessionTemplate> saveAsTemplate(
    String name,
    String description, {
    SessionPlan? plan,
    SessionTemplate? parent,
  }) async {
    await flush();
    if (name.trim().isEmpty) {
      throw const LibraryException('Введите название программы.');
    }
    final now = DateTime.now().toUtc();
    final template = SessionTemplate(
      id: newId(),
      parentRevision: parent == null
          ? null
          : ContentRevisionStore.revisionForRow('session_templates', {
              'id': parent.id,
              'payload': jsonEncode(parent.toMap()),
            })!.key,
      name: name.trim(),
      description: description.trim(),
      plan: SessionPlan.fromMap((plan ?? draft.plan).toMap()),
      createdAt: now,
      updatedAt: now,
    );
    await repository.saveTemplate(template);
    templates = await repository.templates();
    if (repository is SqliteSessionRepository) {
      _templateRevisions.clear();
      for (final r in await ContentRevisionStore(
        (repository as SqliteSessionRepository).database,
      ).list()) {
        if (r.key.content.type == ContentType.template) {
          _templateRevisions.add(SessionTemplate.fromMap(r.payload));
        }
      }
    }
    _notify();
    return template;
  }

  Future<void> loadTemplate(SessionTemplate t) => _edit(
    (d) => CurrentSessionDraft.fromTemplate(
      t,
      topicText: d.topicText,
      notes: d.notes,
    ),
  );

  Future<void> overwriteBase() async {
    await flush();
    final old = baseTemplate;
    if (old == null) {
      throw const LibraryException('Исходная программа недоступна.');
    }
    if (!policy.canEditMaterial('template', old.id, old.origin)) {
      throw const LibraryException(
        'Общую программу изменяет только автор. Сохраните как новую.',
      );
    }
    final updated = SessionTemplate(
      id: old.id,
      name: old.name,
      description: old.description,
      plan: draft.plan,
      createdAt: old.createdAt,
      updatedAt: DateTime.now().toUtc(),
      version: old.version + 1,
      isDefault: old.isDefault,
      origin: old.origin,
      parentRevision: old.parentRevision,
      baseRevision: old.baseRevision,
      author: old.author,
    );
    await repository.saveTemplate(updated);
    templates = await repository.templates();
    if (repository is SqliteSessionRepository) {
      _templateRevisions.clear();
      for (final r in await ContentRevisionStore(
        (repository as SqliteSessionRepository).database,
      ).list()) {
        if (r.key.content.type == ContentType.template) {
          _templateRevisions.add(SessionTemplate.fromMap(r.payload));
        }
      }
    }
    await loadTemplate(updated);
  }

  Future<void> restore() async {
    final t = baseTemplate;
    if (t == null) {
      throw const LibraryException(
        'Исходная программа недоступна. Сохраните текущую конфигурацию как новую.',
      );
    }
    await loadTemplate(t);
  }

  Future<List<String>> replayIssues(SessionRun run) async {
    final issues = <String>[];
    for (final id
        in run.snapshot.plan.steps
            .where((s) => s.kind == StepKind.audio)
            .map((s) => s.audioAssetId)
            .toSet()) {
      final a = asset(id);
      final expected = run.snapshot.audioMetadata[id]?['contentHash'];
      if (a == null) {
        issues.add('Аудио $id удалено');
        continue;
      }
      try {
        final verified = await library.identify(a, verify: true);
        if (expected == null) {
          issues.add(
            '«${a.title}»: старая история без подтверждённой идентичности аудио',
          );
        } else if (verified.contentHash != expected) {
          issues.add('«${a.title}»: содержимое отличается от исходной сессии');
        }
      } catch (_) {
        issues.add('«${a.title}»: файл недоступен или повреждён');
      }
    }
    return issues;
  }

  Future<void> useRun(SessionRun run, {bool rebuild = false}) async {
    if (!rebuild) {
      final issues = await replayIssues(run);
      if (issues.isNotEmpty) throw LibraryException(issues.join('\n'));
    }
    final t = templates
        .where((t) => t.id == run.snapshot.baseTemplateId)
        .firstOrNull;
    final metadata = <String, dynamic>{};
    final unavailable = <String>[];
    if (rebuild) {
      for (final step in run.snapshot.plan.steps.where(
        (s) => s.kind == StepKind.audio,
      )) {
        final a = asset(step.audioAssetId);
        try {
          if (a == null ||
              run.snapshot.audioMetadata[a.id]?['contentHash'] == null ||
              (await library.identify(a, verify: true)).contentHash !=
                  run.snapshot.audioMetadata[a.id]?['contentHash']) {
            unavailable.add(step.id);
          }
        } catch (_) {
          unavailable.add(step.id);
        }
      }
    }
    if (t != null) {
      for (final id
          in t.plan.steps
              .map((s) => s.audioAssetId)
              .whereType<String>()
              .toSet()) {
        final a = asset(id);
        if (a != null) {
          try {
            metadata[id] = {
              'contentHash': (await library.identify(a)).contentHash,
            };
          } catch (_) {
            /* Missing changed-template audio implies archival fallback. */
          }
        }
      }
    }
    final matching =
        !rebuild &&
        t != null &&
        run.snapshot.executionFingerprint != null &&
        executionFingerprint(t.plan, metadata) ==
            run.snapshot.executionFingerprint;
    await _edit(
      (d) => matching
          ? CurrentSessionDraft.fromTemplate(
              t,
              topicText: run.snapshot.topicText,
              notes: run.notes,
            ).copyWith(audioMetadata: run.snapshot.audioMetadata)
          : CurrentSessionDraft(
              plan: archivalPlan(run.snapshot.plan),
              updatedAt: DateTime.now().toUtc(),
              topicText: run.snapshot.topicText,
              notes: run.notes,
              archiveName: run.snapshot.baseTemplateName ?? run.name,
              unavailableStepIds: unavailable,
              audioMetadata: run.snapshot.audioMetadata,
            ),
    );
  }

  Future<void> clearPlan() => _edit(
    (d) => CurrentSessionDraft(
      plan: SessionPlan(steps: const []),
      updatedAt: DateTime.now().toUtc(),
      topicText: d.topicText,
      notes: d.notes,
    ),
  );
  Future<CurrentSessionDraft> snapshotForStart() async {
    await flush();
    if (saveError != null) {
      throw const LibraryException(
        'Есть несохранённые изменения. Повторите сохранение перед запуском.',
      );
    }
    if (draft.plan.steps.isEmpty) {
      throw const LibraryException(
        'Добавьте хотя бы один трек или интервал в структуру.',
      );
    }
    final frozen = <SessionStep>[];
    final verified = <String, AudioAsset>{};
    final activeIds = draft.plan.steps.map((s) => s.id).toSet();
    for (final s in draft.plan.allSteps) {
      if (activeIds.contains(s.id) && draft.unavailableStepIds.contains(s.id)) {
        throw LibraryException(
          '«${s.title}»: замените или удалите недоступный архивный трек.',
        );
      }
      if (s.kind == StepKind.voiceRecording && activeIds.contains(s.id)) {
        throw const LibraryException(
          'Запись во время сессии будет доступна на следующем этапе. Замените этот элемент тишиной или самостоятельной работой.',
        );
      }
      if (s.kind == StepKind.audio) {
        final a = asset(s.audioAssetId);
        if ((a == null || !await library.fileFor(a).exists()) &&
            activeIds.contains(s.id)) {
          throw LibraryException(
            'Файл «${s.title}» недоступен. Замените его в структуре.',
          );
        }
        if (a != null && activeIds.contains(s.id)) {
          final identified = verified[a.id] ??= await library.identify(
            a,
            verify: true,
          );
          final expected = draft.audioMetadata[a.id]?['contentHash'];
          if (expected != null && expected != identified.contentHash) {
            throw LibraryException(
              'Для «${a.title}» изменились байты. Замените или удалите этот трек.',
            );
          }
        }
        frozen.add(
          a == null
              ? s
              : s.copyWith(
                  title: s.title,
                  description: s.description.isEmpty
                      ? a.description
                      : s.description,
                  durationMs: a.durationMs,
                ),
        );
      } else {
        frozen.add(s);
      }
    }
    assets = await library.repository.list();
    final metadata = <String, dynamic>{
      for (final a in assets.where(
        (a) => frozen.any((s) => s.audioAssetId == a.id),
      ))
        a.id: {
          'title': a.title,
          'durationMs': a.durationMs,
          'format': a.format,
          'contentHash': a.contentHash,
        },
    };
    return CurrentSessionDraft.fromMap({
      ...draft
          .copyWith(
            plan: draft.plan.copyWith(steps: frozen),
            audioMetadata: metadata,
          )
          .toMap(),
      'executionFingerprint': executionFingerprint(
        draft.plan.copyWith(steps: frozen),
        metadata,
      ),
    });
  }

  @override
  void dispose() {
    _ratingViewSerial++;
    _currentRatingView?.close();
    library.policy.removeListener(_notify);
    _cloudQueue?.dispose();
    _snapshotSync?.dispose();
    _p22Catalog?.dispose();
    diary?.removeListener(_refreshAdminIdentity);
    diary?.removeListener(_recoverP22EventIdentity);
    policy.removeListener(_refreshAdminIdentity);
    _project22?.removeListener(_refreshAdminIdentity);
    _p22AdminSignals?.removeListener(_notify);
    _p22AdminSignals?.dispose();
    if (_project22 != null) diary?.removeListener(_project22!.identityChanged);
    _project22?.removeListener(_notify);
    _project22?.dispose();
    _metadataRuntime?.removeListener(_notify);
    _metadataRuntime?.dispose();
    _disposed = true;
    super.dispose();
  }
}
