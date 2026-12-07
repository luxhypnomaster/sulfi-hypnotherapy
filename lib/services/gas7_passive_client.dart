import 'dart:convert';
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
  }) : _endpoint=endpoint,_native=null,_ownerBinding=null,_api = AlchemistApi(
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
  }) : _endpoint=endpoint,_native=credentials,_ownerBinding=ownerBinding,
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
      {bool includeProof=false}) async {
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
    final action=<String,dynamic>{'operation':operation,'request':request};
    final hash=contentDigest(action);
    final identity=await native.gas7Identity(owner:owner,epoch:epoch);
    check();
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
    final result=await api.call(operation,{...request,if(includeProof)'proof':proof});
    check();
    return result;
  }
  Future<Map<String,dynamic>> previewRecovery(String action,String requestId) =>
      _independent('gas7.recoveryPreview',{'targetRef':targetRef,'action':action,'requestId':requestId});
  /// Caller persists exact intent/requestId before confirm; lost reply -> status only.
  Future<Map<String,dynamic>> confirmRecovery(Map<String,dynamic> intent) =>
      _independent('gas7.recoveryConfirm',{'targetRef':targetRef,'intent':intent},includeProof:true);
  Future<Map<String,dynamic>> recoveryStatus(String requestId) =>
      _independent('gas7.recoveryStatus',{'targetRef':targetRef,'requestId':requestId});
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
  Future<Map<String,dynamic>> mutateAuthority({
    required String operation,required String requestId,required String expectedDigest,
    required Map<String,dynamic> request,
  }) => _independent('gas7.authorityMutate',{
    'targetRef':targetRef,'operation':operation,'requestId':requestId,
    'expectedDigest':expectedDigest,'request':request,
  },includeProof:true);
}
