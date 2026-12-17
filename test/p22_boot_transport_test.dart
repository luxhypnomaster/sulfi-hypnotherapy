import 'package:flutter_test/flutter_test.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_api.dart';
import 'package:sulfi_hypnotherapy/services/alchemist_errors.dart';

void main() {
  final endpoint = Uri.parse('https://protocol22-staging-protokol22.onreza.app');
  for (final edition in ['master', 'client']) {
    test('R1 $edition cold identity binding does not invoke GAS', () async {
      var called = false;
      final api = AlchemistApi(endpoint, r1IdentityOnly: true,
        identityScope: () => 'public',
        credential: () async { called = true; return null; },
        connection: (method, uri, headers, body) async {
          called = true;
          throw StateError('Unexpected legacy request');
        });
      expect(api.ownerBinding, isNull);
      await expectLater(api.call('catalog.list', {}),
        throwsA(isA<AlchemistFailure>().having((e) => e.code, 'code',
          'GAS_LEGACY_IDENTITY_UNBOUND')));
      expect(called, isFalse);
    });
  }
  test('legacy GAS validation remains strict', () {
    expect(() => AlchemistApi(endpoint), throwsFormatException);
    expect(() => AlchemistApi(Uri.parse('https://script.google.com/macros/s/test/exec')),
      returnsNormally);
  });
  test('R1 rejects unapproved endpoints', () {
    for (final url in ['http://protocol22-staging-protokol22.onreza.app',
      'https://example.com', 'https://protocol22-staging-protokol22.onreza.app/exec']) {
      expect(() => AlchemistApi(Uri.parse(url), r1IdentityOnly: true),
        throwsFormatException);
    }
  });
}
