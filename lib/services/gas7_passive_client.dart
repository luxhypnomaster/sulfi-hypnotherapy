import 'dart:convert';
import 'dart:math';
import 'package:sqflite/sqflite.dart';
import '../models/content_revision.dart';
import 'alchemist_api.dart';
import 'p22_native_credentials.dart';

/// Existing /exec envelope and redirect policy; no new login or HTTP stack.
/// currentCredential is the approved independent IAM credential, not an
/// ordinary legacy GAS login or ONREZA API key.
class Gas7PassiveClient {
  Gas7PassiveClient({
    required Uri endpoint,
    required this.targetRef,
    required this.allowed,
    required this.identityScope,
    required this.identityEpoch,
    required Future<String?> Function() currentCredential,
  }) : _endpoint=endpoint,_native=null,_ownerBinding=null,_recoveryDb=null,_prepareArchive=null,_api = AlchemistApi(
    endpoint,
    identityScope: identityScope,
    identityEpoch: identityEpoch,
    maxAttempts: 1,
    callTimeout: const Duration(seconds: 15),
    credential: () async {
      if (!allowed()) throw const FormatException('OBSERVER_ACCESS_DENIED');
      final credential = await currentCredential();
      if (!allowed() || credential == null || credential.isEmpty || credential.length > 8192) {
        throw const FormatException('OBSERVER_ACCESS_DENIED');
      }
      return credential;
    },
  ) {
    if (!RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(targetRef)) {
      throw const FormatException('OBSERVER_TARGET');
    }
  }
  Gas7PassiveClient.r1({
    required Uri endpoint,
    required this.targetRef,
    required this.allowed,
    required this.identityScope,
    required this.identityEpoch,
    required P22NativeCredentials credentials,
    required String? Function() ownerBinding,
    Database? recoveryDatabase,
    Future<Map<String,dynamic>> Function(String,String)? prepareArchive,
  }) : _endpoint=endpoint,_native=credentials,_ownerBinding=ownerBinding,_recoveryDb=recoveryDatabase,_prepareArchive=prepareArchive,
      _api=AlchemistApi(endpoint,identityScope:identityScope,
        identityEpoch:identityEpoch,maxAttempts:1,callTimeout:const Duration(seconds:15)) {
    if(!RegExp(r'^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$').hasMatch(endpoint.toString())||
      !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(targetRef)) {
      throw const FormatException('OBSERVER_TARGET');
    }
  }
  final Uri _endpoint;
  final P22NativeCredentials? _native;
  final String? Function()? _ownerBinding;
  final AlchemistApi _api;
  final Database? _recoveryDb;
  final Future<Map<String,dynamic>> Function(String,String)? _prepareArchive;
  bool get managed => _native!=null&&_recoveryDb!=null;
  // RELEASE HOLD: compile-time enablement is not server admission. The
  // exact release.update preview/confirm/status contract must be accepted
  // by GAS7 and REL before setting this flag. Existing recovery is unchanged.
  static const releaseBranch='release/protocol22';
  bool get releaseUpdateEnabled=>managed&&const bool.fromEnvironment('SULFI_GAS7_RELEASE_UPDATE');
  static const _terminal={'PASS','FAIL','CANCELLED'};
  static String newRequestId() {
    final r=Random.secure(),b=List<int>.generate(16,(_)=>r.nextInt(256));
    final ms=DateTime.now().millisecondsSinceEpoch;
    for(var i=0;i<6;i++) {b[i]=(ms>>((5-i)*8))&255;}
    b[6]=(b[6]&15)|112;b[8]=(b[8]&63)|128;
    final h=b.map((v)=>v.toRadixString(16).padLeft(2,'0')).join();
    return '${h.substring(0,8)}-${h.substring(8,12)}-${h.substring(12,16)}-${h.substring(16,20)}-${h.substring(20)}';
  }
  final String targetRef;
  final bool Function() allowed;
  final String Function() identityScope;
  final int Function() identityEpoch;
  Object get identityFence => (identityScope(), identityEpoch());
  Future<Map<String, dynamic>> read() async {
    final fence = identityFence;
    if (!allowed() || identityScope().isEmpty || identityScope() == 'public') {
      throw const FormatException('OBSERVER_ACCESS_DENIED');
    }
    final result = _native==null
        ? await _api.call('gas7.status', {'targetRef': targetRef})
        : await _independent('gas7.status', {'targetRef':targetRef});
    if (!allowed() || identityFence != fence || result['targetRef'] != targetRef ||
        result['version'] != 1 || result['mode'] != 'PASSIVE') {
      throw const FormatException('OBSERVER_ACCESS_DENIED');
    }
    return result;
  }

  /// One explicit action, one independent R1 proof, one network attempt.
  Future<Map<String,dynamic>> _independent(String operation,Map<String,dynamic> input,
      {bool includeProof=false,Future<void> Function()? beforeSend,Future<Map<String,dynamic>> Function(Map<String,dynamic>)? deliverStaff}) async {
    final native=_native,owner=_ownerBinding?.call(),epoch=identityEpoch();
    final fence=identityFence;
    void check() {
      if(!allowed()||fence!=identityFence||owner!=_ownerBinding?.call()) {
        throw const FormatException('ACCOUNT_CHANGED');
      }
    }
    if(native==null||owner==null||!RegExp(r'^[a-f0-9]{64}$').hasMatch(owner)) {
      throw const FormatException('OBSERVER_ACCESS_DENIED');
    }
    check();
    final request=Map<String,dynamic>.from(jsonDecode(jsonEncode(input)) as Map);
    final identity=await native.gas7Identity(owner:owner,epoch:epoch);
    check();
    if(deliverStaff!=null){
      if(operation!='gas7.authorityMutate'||request['operation']!='STAFF_ADMIT'||!includeProof)throw const FormatException('STAFF_ACTION');
      request['request']={...(request['request'] as Map<String,dynamic>),'actorUid':identity.uid,'actorIid':identity.iid};
    }
    final action=<String,dynamic>{'operation':operation,'request':request};
    final hash=contentDigest(action);
    final challenge=await _api.call('gas7.masterChallenge',{
      'targetRef':targetRef,'uid':identity.uid,'iid':identity.iid,'actionHash':hash,
    });
    check();
    if(challenge['uid']!=identity.uid||challenge['iid']!=identity.iid||challenge['actionHash']!=hash||
       challenge['sid']!="gas7-${challenge['challengeId']}") {
      throw const FormatException('IAM_R1_PROOF_MISMATCH');
    }
    final proof=await native.proveGas7(owner:owner,epoch:epoch,challenge:challenge,action:action);
    check();
    final credential=jsonEncode(proof);
    if(credential.length>32768)throw const FormatException('IAM_R1_PROOF_MISMATCH');
    final api=AlchemistApi(_endpoint,identityScope:identityScope,identityEpoch:identityEpoch,
      maxAttempts:1,callTimeout:const Duration(seconds:15),credential:() async {check();return credential;});
    if(beforeSend!=null)await beforeSend();
    check();
    final payload={...request,if(includeProof)'proof':proof};
    final result=deliverStaff==null?await api.call(operation,payload):await deliverStaff(payload);
    check();
    return result;
  }
  static bool _validSha(Object? x)=>x is String&&RegExp(r'^[a-f0-9]{40}$').hasMatch(x);
  static bool _validUuid(Object? x)=>x is String&&RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$').hasMatch(x);
  static bool _validRequestId(Object? x)=>x is String&&RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$').hasMatch(x);
  void _validateIntent(Map<String,dynamic> frozen){
    final update=frozen['action']=='release.update';
    final keys={'action','requestId','projectId','environmentId','serviceId','expectedGeneration','commitSha','releaseId'};
    if(frozen.keys.toSet().length!=keys.length||!frozen.keys.toSet().containsAll(keys)||
      !const {'recovery.redeploy','recovery.activate-release','release.update'}.contains(frozen['action'])||
      !_validRequestId(frozen['requestId'])||!_validSha(frozen['commitSha']))throw const FormatException('GAS7_INTENT_INVALID');
    if(update&&(!releaseUpdateEnabled||frozen['releaseId']!=null||
      !['projectId','environmentId','serviceId'].every((k)=>_validUuid(frozen[k]))||
      frozen['expectedGeneration'] is! String||!RegExp(r'^(0|[1-9][0-9]{0,19})$').hasMatch(frozen['expectedGeneration'] as String)))
      throw const FormatException('GAS7_RELEASE_INTENT_INVALID');
  }
  Future<Map<String,dynamic>> releasePreparationStatus() async {
    if(!releaseUpdateEnabled)throw const FormatException('GAS7_RELEASE_PREPARATION_DISABLED');
    final r=await _independent('gas7.releasePreparationStatus',{'targetRef':targetRef});
    if(!const {'NEEDS_ARCHIVE','PREPARED','IN_PROGRESS'}.contains(r['state'])||
       !const {'ONREZA_AUTO','MASTER_NATIVE'}.contains(r['deliveryMode'])||
       !_validRequestId(r['operationId'])||!_validSha(r['commitSha'])||
       r['validUntil'] is! int||r['validUntil']<=DateTime.now().millisecondsSinceEpoch||
       r['previous'] is! Map||!_validSha(r['previous']['commitSha']))throw const FormatException('GAS7_RELEASE_PREPARATION_INVALID');
    return r;
  }
  Future<void> prepareReleaseArchive(Map<String,dynamic> draft) async {
    if(!releaseUpdateEnabled||_prepareArchive==null||draft['state']!='NEEDS_ARCHIVE'||!_validRequestId(draft['operationId'])||!_validSha(draft['commitSha']))
      throw const FormatException('GAS7_RELEASE_PREPARATION_INVALID');
    final fence=identityFence,owner=_boundOwner();
    final result=await _prepareArchive!(draft['operationId'] as String,draft['commitSha'] as String);
    if(fence!=identityFence||owner!=_boundOwner()||result['state']!='PREPARED'||
       result['operationId']!=draft['operationId']||result['commitSha']!=draft['commitSha']||result['deliveryMode']!=draft['deliveryMode'])
      throw const FormatException('GAS7_RELEASE_PREPARATION_UNKNOWN');
  }
  Future<Map<String,dynamic>> previewRecovery(String action,String? requestId) async {
    if(!const {'recovery.redeploy','recovery.activate-release','release.update'}.contains(action)||
      action=='release.update'&&!releaseUpdateEnabled||
      !(action=='release.update'&&requestId==null||_validRequestId(requestId)))throw const FormatException('GAS7_INTENT_INVALID');
    final p=await _independent('gas7.recoveryPreview',{'targetRef':targetRef,'action':action,'requestId':requestId});
    _validateIntent(p);
    if(p['action']!=action||requestId!=null&&p['requestId']!=requestId)throw const FormatException('GAS7_INTENT_INVALID');
    return p;
  }
  String _recoveryKey(String owner)=>'gas7-recovery-'+contentDigest({'owner':owner,'targetRef':targetRef});
  String _boundOwner(){
    final owner=_ownerBinding?.call();
    if(!managed||!allowed()||owner==null||!RegExp(r'^[a-f0-9]{64}$').hasMatch(owner)){
      throw const FormatException('OBSERVER_ACCESS_DENIED');
    }
    return owner;
  }
  Future<Map<String,dynamic>?> _readPending(DatabaseExecutor db,String owner) async {
    final rows=await db.query('app_settings',columns:['value'],where:'name=?',whereArgs:[_recoveryKey(owner)]);
    if(rows.isEmpty)return null;
    final p=Map<String,dynamic>.from(jsonDecode(rows.single['value'] as String) as Map);
    if(p['owner']!=owner||p['targetRef']!=targetRef||p['intent'] is! Map||
       p['intentDigest']!=contentDigest(p['intent'])||p['state'] is! String) {
      throw const FormatException('GAS7_PENDING_CORRUPT');
    }
    return p;
  }
  Future<Map<String,dynamic>?> pendingRecovery() async {
    final owner=_boundOwner(),fence=identityFence;
    final record=await _readPending(_recoveryDb!,owner);
    if(fence!=identityFence||owner!=_boundOwner())throw const FormatException('ACCOUNT_CHANGED');
    return record;
  }
  Future<void> _recordResult(String owner,Object fence,Map<String,dynamic> intent,Map<String,dynamic> result) async {
    if(result['targetRef']!=targetRef||result['requestId']!=intent['requestId']||
       result['action']!=intent['action']||result['state'] is! String)throw const FormatException('GAS7_RECEIPT_MISMATCH');
    if(intent['action']=='release.update'){
      // GAS7's authenticated durable terminal state is emitted only after
      // common DEPLOY settlement. A later status may omit the observation.
      // STARTUP_CONFIRMED is not end-to-end practical application acceptance.
      final state=result['state'],receipt=result['providerReceipt'],observation=result['observation'];
      final terminal=state=='PASS'||state=='FAIL';
      if(terminal&&(receipt is! Map||receipt['kind']!='ACCEPTED'||
        receipt['commitSha']!=intent['commitSha']||!_validUuid(receipt['operationId'])||
        !_validUuid(receipt['deploymentId'])||receipt['generation'] is! String||
        !RegExp(r'^(0|[1-9][0-9]{0,19})$').hasMatch(receipt['generation'] as String)))
        throw const FormatException('GAS7_RELEASE_READBACK_REQUIRED');
      if(state=='PASS'&&(result['applicationReadiness']!='STARTUP_CONFIRMED'||
        observation!=null&&(observation is! Map||receipt is! Map||
          observation['state']!='SERVING_CONFIRMED'||observation['operationId']!=receipt['operationId']||
          observation['deploymentId']!=receipt['deploymentId']||observation['generation']!=receipt['generation'])))
        throw const FormatException('GAS7_RELEASE_READBACK_REQUIRED');
      // FAIL is GAS7's settled terminal failure, not a local rollback claim.
      // Its actual protected rollback evidence is kept on the server.
      if(state=='FAIL'&&result['applicationReadiness']!='NOT_ATTESTED')
        throw const FormatException('GAS7_RELEASE_SETTLEMENT_REQUIRED');
      if(state=='CANCELLED'&&(receipt!=null||result['applicationReadiness']!='NOT_ATTESTED'))
        throw const FormatException('GAS7_RELEASE_SETTLEMENT_REQUIRED');
    }
    if(fence!=identityFence||owner!=_boundOwner())throw const FormatException('ACCOUNT_CHANGED');
    await _recoveryDb!.transaction((tx) async {
      final current=await _readPending(tx,owner);
      if(fence!=identityFence||owner!=_boundOwner()||current==null||
         current['intentDigest']!=contentDigest(intent))throw const FormatException('GAS7_PENDING_MISMATCH');
      // Keep exact intent and receipt on the original account only. UNKNOWN
      // and provider acceptance are not a terminal result.
      await tx.update('app_settings',{'value':jsonEncode({...current,'state':result['state'],'receipt':result})},
        where:'name=?',whereArgs:[_recoveryKey(owner)]);
    });
  }
  /// Save intent durably before sending the one confirmation. Lost response
  /// permits status only; a second confirm cannot overwrite an unresolved job.
  Future<Map<String,dynamic>> confirmRecovery(Map<String,dynamic> intent) async {
    final owner=_boundOwner(),fence=identityFence;
    final frozen=Map<String,dynamic>.from(jsonDecode(jsonEncode(intent)) as Map);
    _validateIntent(frozen);
    final result=await _independent('gas7.recoveryConfirm',{'targetRef':targetRef,'intent':frozen},includeProof:true,beforeSend:() async {
      await _recoveryDb!.transaction((tx) async {
        if(fence!=identityFence||owner!=_boundOwner())throw const FormatException('ACCOUNT_CHANGED');
        final previous=await _readPending(tx,owner);
        if(previous!=null&&(!_terminal.contains(previous['state'])||previous['intentDigest']==contentDigest(frozen))) {
          throw const FormatException('GAS7_RECOVERY_STATUS_REQUIRED');
        }
        final saved={'owner':owner,'targetRef':targetRef,'intent':frozen,'intentDigest':contentDigest(frozen),'state':'UNKNOWN'};
        await tx.insert('app_settings',{'name':_recoveryKey(owner),'value':jsonEncode(saved)},conflictAlgorithm:ConflictAlgorithm.replace);
        final observed=await _readPending(tx,owner);
        if(observed==null||observed['intentDigest']!=saved['intentDigest'])throw const FormatException('GAS7_PENDING_WRITE_UNKNOWN');
      });
    });
    await _recordResult(owner,fence,frozen,result);
    return result;
  }
  Future<Map<String,dynamic>> recoveryStatus(String requestId) async {
    final owner=_boundOwner(),fence=identityFence,record=await pendingRecovery();
    if(record==null||record['intent']['requestId']!=requestId)throw const FormatException('GAS7_PENDING_MISMATCH');
    final result=await _independent('gas7.recoveryStatus',{'targetRef':targetRef,'requestId':requestId});
    await _recordResult(owner,fence,Map<String,dynamic>.from(record['intent'] as Map),result);
    return result;
  }
  Future<Map<String,dynamic>> pendingEnrollmentOffers() =>
      _independent('gas7.enrollmentList',{'targetRef':targetRef});

  /// Explicit owner/scoped-admin approval of one previously verified offer.
  Future<Map<String,dynamic>> admitEnrollment({
    required String offerId,required String offerDigest,
    required String expectedDigest,required String requestId,
  }) => _independent('gas7.enrollmentAdmit',{
    'targetRef':targetRef,'offerId':offerId,'offerDigest':offerDigest,
    'expectedDigest':expectedDigest,'requestId':requestId,
  },includeProof:true);
  Future<Map<String,dynamic>> admitStaff({
    required String uid,required String iid,required String requestId,required String expectedDigest,
    required int expectedRoleVersion,required String expectedTrustRevision,
    required Future<Map<String,dynamic>> Function(Map<String,dynamic>) deliver,
  }) => _independent('gas7.authorityMutate',{
    'targetRef':targetRef,'operation':'STAFF_ADMIT','requestId':requestId,'expectedDigest':expectedDigest,
    'request':{'uid':uid,'iid':iid,'expectedRoleVersion':expectedRoleVersion,'expectedTrustRevision':expectedTrustRevision},
  },includeProof:true,deliverStaff:deliver);
  Future<Map<String,dynamic>> readAuthorityRole(String? accountId) =>
      _independent('gas7.authorityRole',{'targetRef':targetRef,'accountId':accountId});
  Future<Map<String,dynamic>> mutateAuthority({
    required String operation,required String requestId,required String expectedDigest,
    required Map<String,dynamic> request,
    Future<void> Function()? beforeSend,
  }) => _independent('gas7.authorityMutate',{
    'targetRef':targetRef,'operation':operation,'requestId':requestId,
    'expectedDigest':expectedDigest,'request':request,
  },includeProof:true,beforeSend:beforeSend);
}
