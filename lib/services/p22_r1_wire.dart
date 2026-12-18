import '../models/content_revision.dart';
import 'p22_admin_commands.dart';

/// Native R1 credential boundary shared by foreground and headless clients.
/// Implementation must validate the exact server transcript, enforce the
/// account/epoch fence, use nonce-bound Credential Manager and an attested
/// non-exportable Keystore key, and atomically protect resume state.
/// A headless caller must not launch UI. No legacy fallback.
abstract interface class P22R1Credentials {
  Future<({String token, String uid, String installationId, String product,
      int expiresAt})> restore({
    required String owner, required int epoch, required String product,
    required int minValidityMs,
  });
  Future<void> assertCurrent({required String owner,required int epoch,required String product,required String token});
  Future<void> discardAccess({required String owner,required int epoch,required String product,required String token});
  Future<Map<String, dynamic>> prove({
    required String owner, required int epoch, required String product,
    required Map<String, dynamic> challenge,
    required Map<String, dynamic> action,
  });
}

/// Exact route and one-use step-up mapping of GAS7-IAM-09.
class P22R1Wire {
  const P22R1Wire._(this.path, this.action, this.stepUpPath, this.stepUpBody);
  final String path;
  final Map<String, dynamic>? action;
  final String? stepUpPath;
  final Map<String, dynamic>? stepUpBody;
  static const prefix = '/_iam/r1/';
  static const _protected = {
    'catalog/publish-committed', 'catalog/metadata-apply',
    'catalog/metadata-batch-apply', 'course/publish', 'course/publish-v2',
    'content/v2/upload-plan', 'content/v2/prepare', 'content/v2/publish',
    'admin/catalog-rebuild', 'admin/catalog-integrity', 'admin/incident-ack',
    'admin/contact-ack', 'ratings/v1/epoch', 'admin/release-prepare',
  };
  static const _ordinary = {
    'catalog/metadata-preview', 'catalog/metadata-batch-preview',
    'course/get', 'course/admit', 'course/install',
    'content/v2/capabilities', 'content/v2/download-plan',
    'content/v2/course-admit', 'content/v2/install', 'content/v2/child-admit',
    'content/v2/cascade-preview',
    'capsules/v2/submit', 'capsules/v2/status', 'capsules/v2/run',
    'transfer/status', 'transfer/cancel', 'transfer/file',
    'transfer/open-upload', 'transfer/upload-offset', 'transfer/upload-chunk',
    'transfer/commit-upload', 'transfer/read-chunk', 'transfer/finish-download',
    'admin/overview', 'admin/overview-v1', 'admin/catalog-detail',
    'admin/statistics', 'admin/diagnostics', 'admin/resources-refresh',
    'admin/iam-detail', 'admin/contact-list', 'admin/ratings-detail',
    'contact/v1/ingest', 'ratings/v1/ingest', 'ratings/v1/read',
    'completion/v1/admit', 'completion/v1/ingest', 'completion/v1/read',
  };

  static P22R1Wire resolve(String route, Map<String, dynamic> request,
      {String? transferDirection}) {
    if (route == 'catalog/sql-head') {
      return const P22R1Wire._(prefix + 'catalog/head', null, null, null);
    }
    if (route == 'catalog/snapshot') {
      return const P22R1Wire._(prefix + 'catalog/snapshot', null, null, null);
    }
    if (route == 'admin/iam-lookup') {
      if (!const {'accountId', 'installationId'}.contains(request['by'])) {
        throw const FormatException('IAM_R1_LOOKUP_UNSUPPORTED');
      }
      return const P22R1Wire._(prefix + 'admin/lookup', null, null, null);
    }
    if (route == 'admin/staff-admit') {
      return const P22R1Wire._(prefix + 'admin/staff-admit', null, null, null);
    }
    if (route == 'admin/iam-role') {
      // MVP role mutation is independently admitted by the existing GAS7
      // client; R1 SQL admin/mutate is disabled. Never silently fall back.
      throw const FormatException('IAM_R1_ROLE_REQUIRES_GAS7');
    }
    var needsProof = _protected.contains(route);
    if (route == 'transfer/admit' || route == 'transfer/finish-package') {
      final direction = route == 'transfer/admit'
          ? request['direction'] : transferDirection;
      if (!const {'upload', 'download'}.contains(direction)) {
        throw const FormatException('IAM_R1_TRANSFER_DIRECTION_REQUIRED');
      }
      needsProof = direction == 'upload';
    } else if (!needsProof && !_ordinary.contains(route)) {
      throw const FormatException('IAM_R1_ROUTE_NOT_ADMITTED');
    }
    final path = prefix + 'p22/' + route;
    if (!needsProof) return P22R1Wire._(path, null, null, null);
    final requestHash = contentDigest(request);
    return P22R1Wire._(path, {
      'operation': 'P22_PROTECTED', 'path': path, 'requestHash': requestHash,
    }, prefix + 'p22/stepup', {'path': path, 'requestHash': requestHash});
  }

  Map<String, dynamic> wrap(Map<String, dynamic> request,
      Map<String, dynamic> challenge, Map<String, dynamic> proof,
      {required String uid, required String iid}) {
    if (action == null || challenge['uid'] != uid ||
        challenge['iid'] != iid ||
        challenge['actionHash'] != contentDigest(action) ||
        proof.length != (challenge['deviceProof'] == true ? 2 : 3) ||
        proof['challengeId'] != challenge['challengeId'] ||
        proof['challengeId'] is! String || (challenge['deviceProof'] == true ? proof.containsKey('idToken') : proof['idToken'] is! String) ||
        proof['signature'] is! String) {
      throw const FormatException('IAM_R1_PROOF_MISMATCH');
    }
    return {'request': request, 'proof': proof};
  }

  /// Existing UI can display only one exact, unambiguous principal.
  static Map<String, dynamic> projectLookup(Map<String, dynamic> response,
      Map<String, dynamic> request) {
    final rows = response['accounts'];
    if (response['source'] != 'authoritative-sql' ||
        response['accountsTruncated'] != false || rows is! List ||
        rows.length > 1) {
      throw const FormatException('IAM_R1_LOOKUP_AMBIGUOUS');
    }
    if (rows.isEmpty) return {
      'source': 'authoritative-sql', 'account': null,
      'installations': <Object>[], 'installationsTruncated': false,
    };
    final row = rows.single;
    if (row is! Map || row['installations'] is! List ||
        row['installationsTruncated'] is! bool ||
        (row['installations'] as List).length > 20 ||
        (request['by'] == 'accountId' && row['accountId'] != request['value']) ||
        (request['by'] == 'installationId' &&
            !(row['installations'] as List).any((v) =>
                v is Map && v['installationId'] == request['value']))) {
      throw const FormatException('IAM_R1_LOOKUP_MISMATCH');
    }
    final principal = P22IamAccount({
      for (final k in const ['accountId', 'role', 'roleVersion',
        'canManageSubordinateRoles']) k: row[k],
    });
    return {
      'source': 'authoritative-sql', 'account': principal.toMap(),
      'installations': row['installations'],
      'installationsTruncated': row['installationsTruncated'],
    };
  }
}
