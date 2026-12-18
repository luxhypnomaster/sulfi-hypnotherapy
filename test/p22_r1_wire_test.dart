import 'package:flutter_test/flutter_test.dart';
import '../lib/models/content_revision.dart';
import '../lib/services/p22_r1_wire.dart';

void main() {
  test('device proof accepted only for matching challenge format', () {
    final request = <String,dynamic>{'requestId':'one'};
    final wire = P22R1Wire.resolve('catalog/publish-committed',request);
    final challenge = <String,dynamic>{'uid':'u','iid':'i','actionHash':contentDigest(wire.action),
      'challengeId':'challenge','deviceProof':true};
    final proof = <String,dynamic>{'challengeId':'challenge','signature':'fixture'};
    expect(wire.wrap(request,challenge,proof,uid:'u',iid:'i'),{'request':request,'proof':proof});
    expect(()=>wire.wrap(request,{...challenge,'deviceProof':false},proof,uid:'u',iid:'i'),throwsFormatException);
    expect(()=>wire.wrap(request,challenge,{...proof,'idToken':'fixture'},uid:'u',iid:'i'),throwsFormatException);
    expect(()=>wire.wrap(request,challenge,proof,uid:'u',iid:'other'),throwsFormatException);
  });

  test('exact protected route and action-bound proof', () {
    expect(P22R1Wire.resolve('catalog/sql-head', {}).path, '/_iam/r1/catalog/head');
    final request = <String, dynamic>{'requestId': 'one', 'expectedRevision': 1};
    final wire = P22R1Wire.resolve('catalog/publish-committed', request);
    expect(wire.path, '/_iam/r1/p22/catalog/publish-committed');
    expect(wire.stepUpPath, '/_iam/r1/p22/stepup');
    expect(wire.stepUpBody, {'path': wire.path, 'requestHash': contentDigest(request)});
    final challenge = {'uid': 'u', 'iid': 'i', 'actionHash': contentDigest(wire.action),
      'challengeId': 'challenge'};
    final proof = <String, dynamic>{'challengeId': 'challenge', 'idToken': 'fixture',
      'signature': 'fixture'};
    expect(wire.wrap(request, challenge, proof, uid: 'u', iid: 'i'),
      {'request': request, 'proof': proof});
    expect(() => wire.wrap(request, challenge, proof, uid: 'wrong', iid: 'i'),
      throwsFormatException);
  });

  test('legacy backup, old login and unsupported lookup fail closed', () {
    for (final route in ['admin/backup/list', 'session/google', 'unmapped']) {
      expect(() => P22R1Wire.resolve(route, {}), throwsFormatException);
    }
    expect(() => P22R1Wire.resolve('admin/iam-lookup', {'by': 'verifiedEmail'}),
      throwsFormatException);
  });

  test('finish package requires explicit direction, upload needs proof', () {
    final request = <String, dynamic>{'operationId': 'x', 'manifestHash': 'h'};
    expect(() => P22R1Wire.resolve('transfer/finish-package', request), throwsFormatException);
    expect(P22R1Wire.resolve('transfer/finish-package', request,
      transferDirection: 'download').action, isNull);
    expect(P22R1Wire.resolve('transfer/finish-package', request,
      transferDirection: 'upload').action!['requestHash'], contentDigest(request));
  });

  test('MVP R1 role mutation cannot fall back to SQL admin/mutate', () {
    final request = <String, dynamic>{'requestId': 'r', 'accountId': 'u'};
    expect(() => P22R1Wire.resolve('admin/iam-role', request), throwsFormatException);
  });

  test('only one exact non-truncated principal maps to current UI', () {
    final account = {'accountId': 'u', 'role': 'ADMIN', 'roleVersion': 1,
      'canManageSubordinateRoles': false, 'installations': <Object>[],
      'installationsTruncated': false, 'blocked': false};
    final response = <String, dynamic>{'source': 'authoritative-sql',
      'accounts': [account], 'accountsTruncated': false};
    final request = <String, dynamic>{'by': 'accountId', 'value': 'u'};
    expect(P22R1Wire.projectLookup(response, request)['account'],
      {'accountId': 'u', 'role': 'ADMIN', 'roleVersion': 1,
       'canManageSubordinateRoles': false});
    expect(() => P22R1Wire.projectLookup({...response, 'accounts': [account, account]},
      request), throwsFormatException);
    expect(() => P22R1Wire.projectLookup(response, {...request, 'value': 'other'}),
      throwsFormatException);
  });
}
