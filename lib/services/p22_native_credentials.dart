import 'package:flutter/services.dart';

import '../models/content_revision.dart';
import 'alchemist_errors.dart';
import 'p22_r1_wire.dart';

/// No resume secret, Keystore alias or attestation chain crosses into Dart.
class P22NativeCredentials implements P22R1Credentials {
  P22NativeCredentials(this.scopeEndpoint);
  final String scopeEndpoint;
  static const channel = MethodChannel('ru.sulfi/iam_r1');
  static const enabled = bool.fromEnvironment('SULFI_P22_IAM_R1');
  static const environment = String.fromEnvironment('SULFI_P22_IAM_ENVIRONMENT');
  static const audience = String.fromEnvironment('SULFI_P22_IAM_AUDIENCE');
  static const googleAudience = String.fromEnvironment('SULFI_GOOGLE_WEB_CLIENT_ID');

  Map<String, dynamic> _binding(String owner, int epoch, String product) => {
    'owner':owner,'epoch':epoch,'product':product,'scopeEndpoint':scopeEndpoint,
    'environment':environment,'audience':audience,'googleAudience':googleAudience,
  };
  static Future<T?> _invoke<T>(String method, [Map<String,dynamic>? body]) async {
    try {
      return await channel.invokeMethod<T>(method,body);
    } on PlatformException catch(e) {
      final code=RegExp(r'^[A-Z][A-Z0-9_]{2,70}$').hasMatch(e.code)
          ? e.code : 'IAM_R1_UNAVAILABLE';
      final failure=AlchemistFailure.server(
        const {'AUTH_REQUIRED','ACCOUNT_CHANGED','IAM_R1_DENIED',
          'IAM_R1_INTERACTIVE_REQUIRED','IAM_R1_LOGOUT_PENDING','IAM_ENROLLMENT_PENDING'}.contains(code)
          ? 401 : const {'SESSION_REVOKED','IAM_RESUME_DENIED','IAM_EXTERNAL_GRANT_DENIED'}.contains(code) ? 403 : 503,code);
      throw AlchemistFailure('Protocol22 R1: ${failure.message} (код: $code)',
        failure.status,code,failure.kind,failure.retryable);
    } on MissingPluginException {
      throw AlchemistFailure.server(503,'IAM_R1_NATIVE_NOT_READY');
    }
  }

  // Foreground only: native selects the Google account using the existing
  // nonce-bound enrollment and returns identity only after P22 admission.
  Future<({String subject,String role,int expiresAt})?> openIdentity({required bool interactive, bool forceOnline = false}) async {
    const edition=String.fromEnvironment('SULFI_EDITION');
    final product=edition=='master'?'MASTER':edition=='client'?'CLIENT':null;
    if(product==null)throw AlchemistFailure.server(503,'IAM_R1_PRODUCT_REQUIRED');
    final Map? q;
    try {
      q=await _invoke<Map>('openIdentity',{
        ..._binding('',0,product),'interactive':interactive,'minValidityMs':5000,
        if(forceOnline) 'forceOnline':true,
      });
    } on AlchemistFailure catch(e) {
      if(!interactive && e.code=='IAM_R1_INTERACTIVE_REQUIRED')return null;
      rethrow;
    }
    if(q==null||q['product']!=product||q['subject'] is! String||
        !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(q['subject'] as String)||
        !const {'OWNER','ADMIN','EDITOR','CLIENT'}.contains(q['role'])||
        (product=='CLIENT'&&q['role']!='CLIENT')||q['expiresAt'] is! int) {
      throw AlchemistFailure.server(503,'IAM_R1_IDENTITY_MISMATCH');
    }
    return (subject:q['subject'] as String,role:q['role'] as String,expiresAt:q['expiresAt'] as int);
  }

  @override
  Future<({String token,String uid,String installationId,String product,int expiresAt})> restore({
    required String owner,required int epoch,required String product,required int minValidityMs,
  }) async {
    final q=await _invoke<Map>('restore',{..._binding(owner,epoch,product),'minValidityMs':minValidityMs});
    if(q==null)throw const FormatException('IAM_R1_SESSION');
    return (token:q['token'] as String,uid:q['uid'] as String,installationId:q['installationId'] as String,
      product:q['product'] as String,expiresAt:q['expiresAt'] as int);
  }
  @override
  Future<void> assertCurrent({required String owner,required int epoch,required String product,required String token}) async {
    await _invoke<void>('assertCurrent',{..._binding(owner,epoch,product),'token':token});
  }
  @override
  Future<void> discardAccess({required String owner,required int epoch,required String product,required String token}) async {
    await _invoke<void>('discardAccess',{..._binding(owner,epoch,product),'token':token});
  }
  @override
  Future<Map<String,dynamic>> prove({required String owner,required int epoch,required String product,
    required Map<String,dynamic> challenge,required Map<String,dynamic> action}) async {
    final q=await _invoke<Map>('prove',{..._binding(owner,epoch,product),
      'challenge':challenge,'actionHash':contentDigest(action)});
    final device=challenge['deviceProof']==true;
    if(q==null||q.length!=(device?2:3)||q['challengeId']!=challenge['challengeId']||
      (device?q.containsKey('idToken'):q['idToken'] is! String)||q['signature'] is! String) {
      throw const FormatException('IAM_R1_PROOF_MISMATCH');
    }
    return Map<String,dynamic>.from(q);
  }
  // No P22 restore or access token prerequisite. Only the existing
  // registered MASTER installation in the current encrypted native state.
  Future<({String uid,String iid})> gas7Identity({
    required String owner,required int epoch,
  }) async {
    final q=await _invoke<Map>('gas7Identity',_binding(owner,epoch,'MASTER'));
    if(q==null||q['product']!='MASTER'||q['uid'] is! String||q['iid'] is! String) {
      throw const FormatException('IAM_R1_PROOF_MISMATCH');
    }
    return (uid:q['uid'] as String,iid:q['iid'] as String);
  }
  Future<Map<String,dynamic>> proveGas7({
    required String owner,required int epoch,
    required Map<String,dynamic> challenge,required Map<String,dynamic> action,
  }) async {
    final q=await _invoke<Map>('proveGas7',{..._binding(owner,epoch,'MASTER'),
      'challenge':challenge,'actionHash':contentDigest(action)});
    if(q==null||q.length!=3||q['challengeId']!=challenge['challengeId']||
      q['idToken'] is! String||q['signature'] is! String) {
      throw const FormatException('IAM_R1_PROOF_MISMATCH');
    }
    return Map<String,dynamic>.from(q);
  }
  static Future<String?> revoke() => enabled ? _invoke<String>('revoke') : Future.value(null);
}
