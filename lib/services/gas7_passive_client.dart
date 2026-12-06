import 'alchemist_api.dart';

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
  }) : _api = AlchemistApi(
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
    final result = await _api.call('gas7.status', {'targetRef': targetRef});
    if (!allowed() || identityFence != fence || result['targetRef'] != targetRef ||
        result['version'] != 1 || result['mode'] != 'PASSIVE') {
      throw const FormatException('OBSERVER_ACCESS_DENIED');
    }
    return result;
  }
}
