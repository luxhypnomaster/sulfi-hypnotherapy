import 'package:flutter_test/flutter_test.dart';

// Synthetic policy prototype, not wired to production HTTP or native R1.
enum Stage { connect, tlsRejected, iamRejected, requestStarted, unknown }
bool maySwitch({required bool enabled, required bool networkAllowed,
    required Stage stage, required bool provenNoRequestBytes}) =>
    enabled && networkAllowed && stage == Stage.connect && provenNoRequestBytes;

void main() {
  test('only proven pre-request connection failure allows alternate transport', () {
    for (final stage in Stage.values) {
      for (final enabled in [false, true]) {
        for (final allowed in [false, true]) {
          for (final noBytes in [false, true]) {
            expect(maySwitch(enabled: enabled, networkAllowed: allowed,
                stage: stage, provenNoRequestBytes: noBytes),
                enabled && allowed && noBytes && stage == Stage.connect);
          }
        }
      }
    }
  });
  test('uncertain mutation cannot be replayed', () {
    expect(maySwitch(enabled: true, networkAllowed: true,
        stage: Stage.unknown, provenNoRequestBytes: false), isFalse);
  });
}
